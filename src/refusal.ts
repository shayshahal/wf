// refusal.ts — exit 2, the code for a refusal wf makes before it has read the round: argv it will not
// take, a worktree with no round in it. Call it where the caller's slip, not the round, is the reason.
export function refuseCaller(): never {
	process.exit(2);
}
