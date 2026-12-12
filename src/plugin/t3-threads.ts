// t3-threads.ts — archive the T3 threads bound to a checkout, so wf can remove the checkout for good.
// 2026-12-12 (t3-land report, tested on a throwaway server): wf deleting a checkout under an open thread
// removes nothing for T3 — the thread keeps its worktreePath, and its next message recreates the worktree
// at the same path and branch (T3's restoreMissingWorktree). An archived thread cannot receive messages
// ("is archived and cannot receive messages"), so archive first, remove second, and the checkout stays gone.
// A coordinator may archive any thread within its own limits (T3's McpToolAccess.writesThreads), through
// the thread-scoped MCP credentials t3-workspace.ts already reads; no thread id is stored anywhere, because
// a checkout has one to twelve threads (47 records measured) and wf adopted it from only one of them.
// t3_thread_list does not say which checkout a thread is on: t3_thread_read does (`thread.worktreePath`),
// so every active thread is read, once, in one MCP session.
import { t3Credentials, withT3Session } from './t3-workspace.ts';
import type { RpcReply, T3ToolCall } from './t3-workspace.ts';

/** A T3 thread bound to the checkout. */
export type ThreadOnCheckout = { readonly id: string; readonly title: string; readonly parent: string | null };

/**
 * What archiving did. `no-credentials`: wf is not inside a T3 thread, so it cannot archive (the caller keeps
 * its refusal). `own-thread`: the calling thread itself is on the checkout; archiving it would end this very
 * session and its folder lock would fail the removal, so nothing was touched. `refused`: T3 or the transport
 * said no, or answered something wf cannot read; `archived` are the threads that were archived before it
 * (an archived thread stays archived: a rerun lists the rest).
 */
export type ArchiveOutcome =
	| { readonly kind: 'no-credentials' }
	| { readonly kind: 'archived'; readonly threads: readonly ThreadOnCheckout[] }
	| { readonly kind: 'own-thread'; readonly thread: ThreadOnCheckout }
	| { readonly kind: 'refused'; readonly why: string; readonly archived: readonly ThreadOnCheckout[] };

// Calls the T3 server may take: archive stops the thread's idle sessions. One bound for the whole session.
const SESSION_TIMEOUT_MS = 180_000;
const PAGE = 100; // t3_thread_list's largest page.
const MAX_PAGES = 200; // 20,000 threads: a runaway cursor must end.
const READ_CONCURRENCY = 8;
const MAX_FAILURE_TEXT = 300;

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Pure: whether two paths name one checkout: `\` is `/`, no trailing slash, case folded on Windows (a drive letter's case differs between T3 and git). */
export function sameWorktreePath(a: string, b: string, foldCase = process.platform === 'win32'): boolean {
	const key = (p: string) => { const s = p.replace(/\\/g, '/').replace(/\/+$/, ''); return foldCase ? s.toLowerCase() : s; };
	return key(a) === key(b);
}

/**
 * Pure: the order to archive in, children before their parents. T3 refuses to archive a thread "that has
 * running delegated tasks", and a delegated child counts as one until it is archived or ends (the report's
 * (c) limits). A thread whose parent is not on the checkout is its own root.
 */
export function archiveOrder(threads: readonly ThreadOnCheckout[]): ThreadOnCheckout[] {
	const byId = new Map(threads.map((thread) => [thread.id, thread]));
	const depth = (thread: ThreadOnCheckout): number => {
		let steps = 0;
		const seen = new Set<string>([thread.id]);
		for (let up = thread.parent === null ? undefined : byId.get(thread.parent); up && !seen.has(up.id); up = up.parent === null ? undefined : byId.get(up.parent)) { seen.add(up.id); steps++; }
		return steps;
	};
	return threads.map((thread) => ({ thread, depth: depth(thread) })).sort((a, b) => b.depth - a.depth).map(({ thread }) => thread);
}

/** The structured result of a tool call, or why not: a tool failure (`isError`) says its text, an unreadable one says so. */
type Structured = { readonly kind: 'ok'; readonly value: Json } | { readonly kind: 'failed'; readonly why: string };

function structuredResult(reply: RpcReply | { readonly kind: 'unavailable'; readonly why: string }, tool: string, secrets: readonly string[]): Structured {
	if (reply.kind === 'unavailable') return { kind: 'failed', why: reply.why };
	const result = reply.result;
	if (!isRecord(result)) return { kind: 'failed', why: `${tool} answered something wf cannot read` };
	if (result.isError !== undefined && result.isError !== false) {
		const content = Array.isArray(result.content) ? result.content.find((part): part is Json => isRecord(part) && typeof part.text === 'string') : undefined;
		let text = typeof content?.text === 'string' ? content.text : 'no reason given';
		for (const secret of secrets) if (secret) text = text.split(secret).join('[redacted]');
		return { kind: 'failed', why: `${tool} was refused: ${text.replace(/\s+/g, ' ').trim().slice(0, MAX_FAILURE_TEXT)}` };
	}
	return isRecord(result.structuredContent) ? { kind: 'ok', value: result.structuredContent } : { kind: 'failed', why: `${tool} answered without a result wf can read` };
}

/** Every active thread and where it is bound, as one read of the server saw it. */
type Scan = { readonly current: string | null; readonly threads: { id: string; title: string; parent: string | null; worktreePath: string | null; archived: boolean }[] };

/**
 * Archives threads by checkout. One archiver keeps what it read of the server, so a sweep over many
 * checkouts (`wf reap --released`: 27 of them) reads the threads once, not once per checkout. A read costs
 * a projection per thread (hundreds), and a stale entry can only name a thread that was archived since.
 */
export function t3ThreadArchiver(env: NodeJS.ProcessEnv = process.env) {
	const credentials = t3Credentials(env);
	const secrets = [env.T3_MCP_BEARER_TOKEN ?? '', env.T3_ACP_MCP_AUTHORIZATION ?? '', env.T3_MCP_URL ?? '', env.T3_ACP_MCP_ENDPOINT ?? ''].map((s) => s.trim());
	let scan: Scan | null = null;
	return {
		/**
		 * Archive every active T3 thread whose worktreePath is `path`, children first. Nothing is archived
		 * unless every thread was read and none is the calling thread. A failure at any thread stops there: the
		 * rest are not tried, and the caller leaves the checkout.
		 */
		async archiveOn(path: string): Promise<ArchiveOutcome> {
			if (!credentials) return { kind: 'no-credentials' };
			const outcome = await withT3Session(credentials, SESSION_TIMEOUT_MS, async (call): Promise<ArchiveOutcome> => {
				if (scan === null) {
					const read = await scanThreads(call, secrets);
					if (read.kind === 'refused') return read;
					scan = read.scan;
				}
				return archiveWithin(call, path, scan, secrets);
			});
			return outcome.kind === 'unavailable' ? { kind: 'refused', why: outcome.why, archived: [] } : outcome;
		},
	};
}

/** Archive every active T3 thread on `path` (a one-off archiver: see t3ThreadArchiver). */
export const archiveThreadsOn = (path: string, env: NodeJS.ProcessEnv = process.env): Promise<ArchiveOutcome> => t3ThreadArchiver(env).archiveOn(path);

const refusal = (why: string, archived: readonly ThreadOnCheckout[] = []): Extract<ArchiveOutcome, { kind: 'refused' }> => ({ kind: 'refused', why, archived });

async function scanThreads(call: T3ToolCall, secrets: readonly string[]): Promise<{ kind: 'scanned'; scan: Scan } | Extract<ArchiveOutcome, { kind: 'refused' }>> {
	// Every active thread, every project: a round's thread is a subagent of another project's coordinator.
	const listed: { id: string; parent: string | null }[] = [];
	let current: string | null = null;
	for (let cursor: number | null = 0, pages = 0; cursor !== null; pages++) {
		if (pages >= MAX_PAGES) return refusal(`t3_thread_list did not end after ${MAX_PAGES} pages`);
		const page = structuredResult(await call('t3_thread_list', { allProjects: true, limit: PAGE, cursor }), 't3_thread_list', secrets);
		if (page.kind === 'failed') return refusal(page.why);
		const { threads, nextCursor, currentThreadId } = page.value;
		if (!Array.isArray(threads) || (nextCursor !== null && typeof nextCursor !== 'number')) return refusal('t3_thread_list answered an unexpected shape');
		if (typeof currentThreadId === 'string') current = currentThreadId;
		for (const thread of threads) {
			if (!isRecord(thread) || typeof thread.threadId !== 'string') return refusal('t3_thread_list listed a thread without an id');
			listed.push({ id: thread.threadId, parent: typeof thread.parentThreadId === 'string' ? thread.parentThreadId : null });
		}
		cursor = nextCursor as number | null;
	}
	// Which checkout each is on. `beforePosition: 0` asks for no items at all: a read of a child's final
	// result marks it delivered to its parent (the tool says so), and wf must not take anyone's result.
	const threads: Scan['threads'] = [];
	let failure: string | null = null;
	let next = 0;
	const worker = async () => {
		for (let i = next++; i < listed.length && failure === null; i = next++) {
			const read = structuredResult(await call('t3_thread_read', { threadId: listed[i].id, beforePosition: 0, limit: 1, runLimit: 1, maxCharsPerItem: 1 }), `t3_thread_read ${listed[i].id}`, secrets);
			if (read.kind === 'failed') { failure ??= read.why; return; }
			const thread = read.value.thread;
			if (!isRecord(thread)) { failure ??= `t3_thread_read ${listed[i].id} answered an unexpected shape`; return; }
			threads.push({ id: listed[i].id, parent: listed[i].parent, title: typeof thread.title === 'string' ? thread.title : '', worktreePath: typeof thread.worktreePath === 'string' ? thread.worktreePath : null, archived: thread.archived === true });
		}
	};
	await Promise.all(Array.from({ length: Math.min(READ_CONCURRENCY, listed.length) }, worker));
	// A thread wf could not read might be on the checkout: removing it would leave that thread to recreate it.
	if (failure !== null) return refusal(`could not tell which threads are on the checkout, so none was archived: ${failure}`);
	return { kind: 'scanned', scan: { current, threads } };
}

async function archiveWithin(call: T3ToolCall, path: string, scan: Scan, secrets: readonly string[]): Promise<ArchiveOutcome> {
	const found = scan.threads.filter((thread) => !thread.archived && thread.worktreePath !== null && sameWorktreePath(thread.worktreePath, path));
	const own = found.find((thread) => thread.id === scan.current);
	if (own) return { kind: 'own-thread', thread: { id: own.id, title: own.title, parent: own.parent } };
	const archived: ThreadOnCheckout[] = [];
	for (const thread of archiveOrder(found.map(({ id, title, parent }) => ({ id, title, parent })))) {
		const done = structuredResult(await call('t3_thread_organize', { action: 'archive', threadId: thread.id }), `t3_thread_organize archive ${thread.id}`, secrets);
		if (done.kind === 'failed') return refusal(`${done.why} (thread "${thread.title}")`, archived);
		archived.push(thread);
		const entry = found.find((candidate) => candidate.id === thread.id);
		if (entry) entry.archived = true;
	}
	return { kind: 'archived', threads: archived };
}
