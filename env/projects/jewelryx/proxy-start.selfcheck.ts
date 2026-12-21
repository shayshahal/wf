// env/projects/jewelryx/proxy-start.selfcheck.ts — node env/projects/jewelryx/proxy-start.selfcheck.ts → exit 0 when green.
// Pure arms of proxy-start.ts: what the WMI launcher is given. Nothing is started.
import { proxyEnv, wmiLaunchScript } from './proxy-start.ts';

let failures = 0;
const check = (name: string, cond: unknown, detail = '') =>
  (console.log(cond ? `  ok   ${name}` : `  FAIL ${name}${detail ? ` — ${detail}` : ''}`) as unknown) || (cond || failures++);

const kept = proxyEnv({ Path: 'C:\\mise\\shims', PORTLESS_STATE_DIR: 'x', MISE_DATA_DIR: 'y', GH_TOKEN: 'secret', PORTLESS_HTTPS: '1' });
check('the launcher gets PATH, portless and mise settings', kept.Path === 'C:\\mise\\shims' && kept.PORTLESS_STATE_DIR === 'x' && kept.MISE_DATA_DIR === 'y', JSON.stringify(kept));
check('no other variable is written to the hand-over file', !('GH_TOKEN' in kept));
check('the proxy stays plain HTTP', kept.PORTLESS_HTTPS === '0');

const script = wmiLaunchScript('C:\\node\\node.exe', "C:\\Users\\O'Neil\\proxy-start.ts", 'C:\\tmp\\e.json', "C:\\Users\\O'Neil");
check('the launcher is created by WMI, not as a child of the caller', script.includes('Invoke-CimMethod -ClassName Win32_Process -MethodName Create'));
check('node starts with no console (DETACHED_PROCESS) and hidden', script.includes('CreateFlags = [uint32]8') && script.includes('ShowWindow = [uint16]0'));
check('a quote in a path is doubled inside the PowerShell string', script.includes(`CommandLine = '"C:\\node\\node.exe" "C:\\Users\\O''Neil\\proxy-start.ts" "C:\\tmp\\e.json"'`) && script.includes(`CurrentDirectory = 'C:\\Users\\O''Neil'`), script);
check('a refused create exits non-zero, so the caller starts the proxy itself', script.includes('if ($r.ReturnValue -ne 0) { exit 2 }'));
check('the caller waits for the launcher, as it waited for `portless proxy start`', script.includes('Wait-Process -Id $r.ProcessId -Timeout 40'));

if (failures) { console.error(`${failures} failed`); process.exit(1); }
console.log('all proxy-start witnesses green');
