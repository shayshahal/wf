// proxy-start.ts — start the one portless proxy every stack shares, so that it outlives the caller.
//
// On Windows a T3 Code agent runs inside a job object: T3 puts the agent's process and its descendants
// in a job (windowsKillJob in T3's server) and calls TerminateJobObject when that provider process stops,
// which for pi is the end of every turn. A child joins its creator's job, and Node's `detached` does not
// break away, so the proxy that `portless proxy start` leaves running is in that job too. The first agent
// to run `wfk serve` while the proxy was down owned it, and the proxy died for every stack when that
// agent's turn ended: 2026-12-20 23:44 and 2026-12-21 09:12, a few seconds after the turn that started it
// (no crash line in ~/.portless/proxy.log: TerminateJobObject kills without one).
//
// Win32_Process.Create starts the launcher from WMI's provider host instead: its parent is WmiPrvSE and
// it is in no job, so neither is the proxy it starts. DETACHED_PROCESS gives node no console, and every
// later spawn is hidden, so no window shows. Elsewhere, and when WMI refuses, the proxy starts as it did.
import { spawnSync } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

const DETACHED_PROCESS = 8;

/** The caller's variables the launcher needs: WMI starts it with the user's stored environment, whose
 * PATH lacks the shell's tool shims (portless and node come from mise). No other value is copied. */
export function proxyEnv(env: NodeJS.ProcessEnv): Record<string, string> {
	const kept: Record<string, string> = { PORTLESS_HTTPS: '0' };
	for (const [key, value] of Object.entries(env)) {
		if (value !== undefined && (key.toUpperCase() === 'PATH' || /^(PORTLESS|MISE)_/i.test(key))) kept[key] = value;
	}
	kept.PORTLESS_HTTPS = '0';
	return kept;
}

const psQuote = (value: string) => `'${value.replace(/'/g, "''")}'`;

/** Pure: the PowerShell that starts `node <this file> <envFile>` through WMI and waits for it to end. */
export function wmiLaunchScript(node: string, script: string, envFile: string, cwd: string): string {
	const commandLine = `"${node}" "${script}" "${envFile}"`;
	return [
		"$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'",
		`$su = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ ShowWindow = [uint16]0; CreateFlags = [uint32]${DETACHED_PROCESS} }`,
		`$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = ${psQuote(commandLine)}; CurrentDirectory = ${psQuote(cwd)}; ProcessStartupInformation = $su }`,
		'if ($r.ReturnValue -ne 0) { exit 2 }',
		'Wait-Process -Id $r.ProcessId -Timeout 40 -ErrorAction SilentlyContinue',
		'exit 0',
	].join('\n');
}

function startHere(env: NodeJS.ProcessEnv): void {
	spawnSync('portless', ['proxy', 'start', '--no-tls'], { cwd: homedir(), stdio: 'ignore', timeout: 30_000, shell: process.platform === 'win32', windowsHide: true, env });
}

/** Start the shared proxy from the home folder; a no-op when it is already up. */
export function startProxyFromHome(): void {
	if (process.platform !== 'win32') return startHere({ ...process.env, PORTLESS_HTTPS: '0' });
	const envFile = join(tmpdir(), `wf-portless-proxy-${randomUUID()}.json`);
	writeFileSync(envFile, JSON.stringify(proxyEnv(process.env)));
	const script = wmiLaunchScript(process.execPath, import.meta.filename, envFile, homedir());
	const r = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { stdio: 'ignore', windowsHide: true, timeout: 60_000 });
	if (r.status !== 0) {
		rmSync(envFile, { force: true });
		startHere({ ...process.env, PORTLESS_HTTPS: '0' }); // WMI refused: the old way, inside the caller's job
	}
}

// The launcher WMI starts: the caller's PATH and portless settings, then the same `portless proxy start`.
if (process.argv[1] === import.meta.filename && process.argv[2]) {
	const envFile = process.argv[2];
	let kept: Record<string, string> = {};
	try { kept = JSON.parse(readFileSync(envFile, 'utf8')) as Record<string, string>; } catch { kept = { PORTLESS_HTTPS: '0' }; /* unreadable: start with this environment */ }
	rmSync(envFile, { force: true });
	const env: NodeJS.ProcessEnv = { ...process.env };
	for (const key of Object.keys(env)) if (key.toUpperCase() === 'PATH' && Object.keys(kept).some((k) => k.toUpperCase() === 'PATH')) delete env[key];
	startHere({ ...env, ...kept });
}
