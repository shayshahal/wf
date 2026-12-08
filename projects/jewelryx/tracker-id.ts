// The project's own Jira key, the only one wf post can address (#276 review L1: `ABC-5` was accepted as a
// ticket id, and the round then counted as ticketless).
const JIRA_KEY = /^JX-\d+$/;

/** Whether an ID can name an issue in a saved tracker-note section. */
export const isTrackerId = (id: string): boolean => JIRA_KEY.test(id);

// Only the project's own Jira key names a ticket: `JX-<n>` (the Monday boards' BJEW-/TJEW- keys ended on
// 2026-10-07, and wf post cannot address them). A key starts a path segment in any case (`fix/jx-1449`,
// `jx-274-short-pages`), or is upper-case anywhere it starts a word (`feat/foo-JX-12`). Any other
// `<word>-<n>` is not a key: `chore/verify-tool-gaps-2`, and `docs/bz-0-cr-einat-answers`, whose `bz-0`
// read as one and kept a ticketless round waiting on a post (#275 follow-up, 2026-12-08).
const KEY_UPPER = /(?<![A-Za-z0-9])JX-\d+/;
const KEY_SEGMENT_START = /(?:^|\/)jx-\d+/i;

/**
 * A round with no tracker ticket: `wf ticket none` said so (state.ticketless), or its state records no `ids` and neither its id, round nor branch
 * names a key anywhere (`fix/jx-1449`, `fix/JX-1534-gap` count as naming one). It has no tracker
 * note and nothing to post. A branch with a key but no `ids` is not ticketless: that is the #234 case.
 */
export function isTicketless(state: { ids?: readonly string[]; id?: string; round?: string; ticketless?: true } | null, branch?: string): boolean {
	if (state?.ticketless === true) return true;
	if (!state || state.ids !== undefined) return false;
	return ![state.id, state.round, branch].some((name) => name !== undefined && (KEY_UPPER.test(name) || KEY_SEGMENT_START.test(name)));
}

/**
 * Why a round on `branch` cannot be made ticketless (`wf ticket none`), or null. On a `fix/*` branch the
 * repo's commit-msg hook (scripts/ticket-guard.mjs) requires every commit subject to open with its ticket
 * key, and the round's record commits are named for its id: a ticketless `fix/*` round's `docs(fix/…)`
 * record subject was refused only after the record was pushed (#276 review M2).
 */
export function ticketRequiredGap(branch: string | null | undefined): string | null {
	if (!branch?.startsWith('fix/')) return null;
	return `${branch} is a fix/* branch: JewelryX's commit-msg hook (scripts/ticket-guard.mjs) requires every commit subject on it to open with its Jira key, and the round's record commits are named for its ticket, so this round needs one — give the right key (wf ticket JX-<n>), or run the work on a branch that is not fix/*`;
}

/** Refuse IDs that wf post cannot address; a branch name is not a ticket key. */
export function trackerIdsGap(ids: readonly string[]): string | null {
	const invalid = ids.filter((id) => !isTrackerId(id));
	return !ids.length ? 'no tracker ticket IDs recorded' : invalid.length ? `invalid tracker ticket IDs: ${invalid.join(', ')}` : null;
}
