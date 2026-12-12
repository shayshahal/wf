// t3-fixture.ts — a local HTTP MCP server that answers the four T3 tools wf's thread archiving calls, for
// selfchecks only (nothing else imports it). No real T3 server, credentials or threads. It keeps T3's
// rules that archiving depends on, as measured in the t3-land report (2026-12-12): t3_thread_list shows
// active threads only and no worktreePath (t3_thread_read has it), and a thread with an unarchived
// delegated child cannot be archived ("has running delegated tasks").
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { ServerResponse } from 'node:http';

export type FakeThread = {
	id: string;
	title: string;
	worktreePath: string | null;
	parent?: string | null;
	archived?: boolean;
	/** t3_thread_read of it fails with this text. */
	readFails?: string;
	/** t3_thread_organize archive of it fails with this text. */
	archiveFails?: string;
};
export type FakeCall = { tool: string; args: Record<string, unknown>; session: string };

export const FIXTURE_TOKEN = 'fixture-thread-secret';
const VERSION = '2025-06-18';

export async function fakeT3(threads: FakeThread[], { current = null, pageSize = 100 }: { current?: string | null; pageSize?: number } = {}) {
	const calls: FakeCall[] = [];
	const sessions: string[] = [];
	const text = (value: unknown) => ({ content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value });
	const failure = (message: string) => ({ isError: true, content: [{ type: 'text', text: message }] });
	const answer = (tool: string, args: Record<string, unknown>) => {
		if (tool === 't3_thread_list') {
			assert.equal(args.allProjects, true, 'all projects');
			const active = threads.filter((t) => !t.archived);
			const at = typeof args.cursor === 'number' ? args.cursor : 0;
			const size = Math.min(typeof args.limit === 'number' ? args.limit : pageSize, pageSize);
			const page = active.slice(at, at + size);
			return text({ projectId: null, currentThreadId: current, threads: page.map((t) => ({ threadId: t.id, title: t.title, parentThreadId: t.parent ?? null })), nextCursor: at + size < active.length ? at + size : null, total: active.length });
		}
		if (tool === 't3_thread_read') {
			assert.equal(args.beforePosition, 0, 'a read that takes no item: reading a final result marks it delivered');
			const thread = threads.find((t) => t.id === args.threadId);
			if (!thread) return failure(`Thread ${String(args.threadId)} not found`);
			if (thread.readFails) return failure(thread.readFails);
			return text({ thread: { threadId: thread.id, title: thread.title, worktreePath: thread.worktreePath, archived: thread.archived === true, parentThreadId: thread.parent ?? null }, items: [] });
		}
		if (tool === 't3_thread_organize') {
			assert.equal(args.action, 'archive', 'wf only archives');
			const thread = threads.find((t) => t.id === args.threadId);
			if (!thread) return failure(`Thread ${String(args.threadId)} not found`);
			if (thread.archiveFails) return failure(thread.archiveFails);
			if (threads.some((t) => t.parent === thread.id && !t.archived)) return failure(`Thread ${thread.id} has running delegated tasks`);
			thread.archived = true;
			return text({ sequence: 1 });
		}
		return failure(`unknown tool ${tool}`);
	};
	const json = (response: ServerResponse, value: unknown, headers: Record<string, string> = {}) => {
		response.writeHead(200, { 'content-type': 'application/json', ...headers });
		response.end(JSON.stringify(value));
	};
	const server = createServer(async (request, response) => {
		let body = '';
		for await (const chunk of request) body += chunk;
		const message = JSON.parse(body) as { id?: number; method: string; params?: { name?: string; arguments?: Record<string, unknown> } };
		if (request.headers.authorization !== `Bearer ${FIXTURE_TOKEN}`) { response.writeHead(401); response.end(); return; }
		if (request.method !== 'POST') { response.writeHead(405); response.end(); return; }
		if (message.method === 'initialize') {
			const session = `session-${sessions.length + 1}`;
			sessions.push(session);
			json(response, { jsonrpc: '2.0', id: message.id, result: { protocolVersion: VERSION, capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } } }, { 'mcp-session-id': session });
		} else if (message.method === 'notifications/initialized') { response.writeHead(202); response.end(); }
		else {
			const session = String(request.headers['mcp-session-id']);
			assert.ok(sessions.includes(session), 'calls ride an initialized session');
			const tool = message.params?.name ?? '';
			const args = message.params?.arguments ?? {};
			calls.push({ tool, args, session });
			json(response, { jsonrpc: '2.0', id: message.id, result: answer(tool, args) });
		}
	});
	server.listen(0, '127.0.0.1');
	await once(server, 'listening');
	const address = server.address();
	assert.ok(address && typeof address !== 'string');
	return {
		env: { T3_MCP_URL: `http://127.0.0.1:${address.port}/mcp?thread=fixture`, T3_MCP_BEARER_TOKEN: FIXTURE_TOKEN } as NodeJS.ProcessEnv,
		calls, sessions, threads,
		close: async () => {
			const closed = new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
			server.closeAllConnections();
			await closed;
		},
	};
}
