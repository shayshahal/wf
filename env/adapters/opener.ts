// Who opens a worktree (seams.opener): the Pi session that ran `wf new`, recorded as the round's
// `opened_by.session` and shown by `wf status --inspect` ("opened by session=…"), so a round can be
// traced to the agent that started it. Inside Herdr (herdr-core terminals carry HC_TERMINAL_ID) the
// opener's hc terminal address is kept too, as `opened_by.hc_terminal`: `hc get <address>` finds it.
export function sessionOpener(env: NodeJS.ProcessEnv = process.env): Record<string, string> | null {
	const opener: Record<string, string> = {};
	if (env.PI_SESSION_ID) opener.session = env.PI_SESSION_ID;
	if (env.HC_TERMINAL_ID) opener.hc_terminal = env.HC_TERMINAL_ID;
	return Object.keys(opener).length ? opener : null;
}
