// Who opens a worktree (seams.opener): the Pi session that ran `wf new`, recorded as the round's
// `opened_by.session` and shown by `wf status --inspect` ("opened by session=…"), so a round can be
// traced to the agent that started it. Until 2026-12-06 this was the herdr adapter, which also kept the
// Herdr pane for herdr-pi-tree's sidebar; Shay no longer uses herdr (Inbox thread "Worktrees without
// herdr"), so only the host-neutral session is kept.
export function sessionOpener(env: NodeJS.ProcessEnv = process.env): Record<string, string> | null {
	return env.PI_SESSION_ID ? { session: env.PI_SESSION_ID } : null;
}
