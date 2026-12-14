# SHOWOLDER-1 plan: "Show older" keeps your place

Read-only plan. Nothing is built. Checked at origin/main 794bd80b (apps/web paths).

## Rulings checked
Searched OWNER_DECISIONS.md for focus, aria-disabled, older: no ruling covers this work and none is reversed. No role, gate, reader, consent rule, route, migration or stored data changes.

## Findings, each re-read at origin/main
1. CONFIRMED. Nine "Show older" buttons use `disabled`:
   - app/coach/attempt-log/page.tsx:959 (`disabled={olderLoading}`; guard is state)
   - app/coach/development-blocks/page.tsx:2172 (`runOptionsOlder === 'loading'`; guard is state)
   - app/coach/video-analysis/page.tsx:1181 (guard is state)
   - app/coach/video-publications/page.tsx:442 (guard is state)
   - components/AthleteAttemptLog.tsx:456 (guard is state)
   - components/CapacityNotesPanel.tsx:414 (`disabled={busy}`; no guard in `showOlder` at all)
   - components/ConfidenceEntries.tsx:279, FrustrationResponses.tsx:257, ResetEntries.tsx:271 (`disabled={busy !== null}`; their `hold()` already guards by a ref, `inFlight`)
   - The three #2777 buttons (SentRecognitions, AthleteAchievements, EarnedItemsCard): PR 2777 is still open, so they are left out. If it merges before the build, they are added with the same helper.
   - House pattern confirmed: app/coach/stopped-coming/page.tsx `ReachedOutMark` uses `aria-disabled`; `.btn[aria-disabled="true"]` is styled at app/globals.css:1387.
2. CONFIRMED. After the last page the button unmounts (`hasMore`/`more`/`olderNotes` false) and nothing moves focus. None of the nine moves focus after the read today.
3. CONFIRMED for the six pages that keep a failure line while a retry runs: CapacityNotesPanel sets `olderFailed` false at the start (already fine); attempt-log, AthleteAttemptLog, video-analysis, video-publications clear it at the start already (`setOlderError(null)` / `setOlderVideosFailed(false)`). NOT REAL for those, so no change. REAL for development-blocks: `showOlderRuns` leaves `runOptionsOlder === 'failed'` on screen until the read ends; and the three entry panels: `hold()` clears `refusal` at start (fine). So only development-blocks needs the clear. The button there shows "Loading…" while the line says failed.
4. CONFIRMED. components/ParentHub.tsx:2307 `AthleteAchievements` has no `key`. On a child switch it keeps `awards`, `recognitions`, `mentorships` and state `ready` of the first child until the new read lands, under the second child's `athleteName`. Fix: `key={activeChildId}`.
   - `ParentAssignmentList` (:1952): NOT affected. Its read and ticks are stored with the child id and shown only when `loaded.athleteId === athleteId`. No key needed; none added.
   - `ParentProgressSummary` (:2324): NOT affected. `standing` is stored with the child id and shown only when it matches. No key needed; none added.

## Fix
- One small shared file, `src/lib/showOlderFocus.ts` (makes the change smaller than nine copies): `focusIfFree(el)`: focuses with `preventScroll: true` only when `document.activeElement` is null or `document.body`. Plus `lastPageFocus(list, firstAddedKey, heading)`.
- Each button: `aria-disabled={loading}`, no `disabled`; the handler returns first while a ref says a read is out (a `useRef` set before the first await and cleared in `finally`); the visible state stays for the words. Only the nine "Show older" buttons change; Save buttons stay. The tap floor (`min-h-[var(--tap)]`) and classes stay as they are; no new class.
- Last page: after the answer shows more is false, focus the first added row (rows get `tabIndex={-1}` and a data key), or the list heading when no row was added (heading gets `tabIndex={-1}`). Only if nothing else holds focus. Done after render (effect), so a field the person typed in is never left.
- A failure in a read keeps focus on the button (aria-disabled never drops it). A failed read does not move focus.
- development-blocks: clear the failed state when the read starts.
- ParentHub: add the key.
- No word on any page changes, other than the failure line clearing sooner on development-blocks.

## Reads: what they take off the screen, what they make the server do
No read is added or repeated: the same existing "older" read fires, once per press, and now a quick second press sends none. Nothing leaves the screen while it runs or when it fails (the shown rows stay). The server work falls (no duplicate reads). Failed-read lines: no count, badge or "nothing needs you" line depends on these lists changing here, so none needs a new "failed" line.

## Files (allowlist)
app/coach/attempt-log/page.tsx, app/coach/development-blocks/page.tsx, app/coach/video-analysis/page.tsx, app/coach/video-publications/page.tsx, components/AthleteAttemptLog.tsx, components/CapacityNotesPanel.tsx, components/ConfidenceEntries.tsx, components/FrustrationResponses.tsx, components/ResetEntries.tsx, components/ParentHub.tsx (one line), src/lib/showOlderFocus.ts (new), and tests. Not touched: app/admin/compliance-center/page.tsx (#2778), app/schedule/page.tsx (#2776), the three #2777 files. Overlap with open PRs checked by file list: none of the allowlist appears in an open PR's list I looked at (#2777's files are excluded; AthleteAchievements.tsx is not touched here).

## Tests
Named test: `components/showOlderFocus.test.tsx` (helper and the five component panels) plus a "show older" case in each of the four page test files and the ParentHub test. For each button: `aria-disabled="true"` and no `disabled` while the read is out; a second press sends no second request; the last page moves focus to the first added row (heading if none); not when an input holds focus; a failed read leaves focus on the button. ParentHub: switching children shows no row of the first child. Negative control: the same cases against origin/main's source must fail. jsdom keeps focus on a disabled button, so the focus tests assert the attribute, not a browser drop; this is a blind spot, not looked at in a real browser.

## Size
About 160 lines outside tests, under the 200 allowed. One PR. Two parts if it grows: the four pages, then the five components.

## PR b
ONELINE-1 opens after this PR is built (no plan).

## Questions
None.

## After the GO (build notes)
Built as "OVERWATCH: GO, with these changes" asked (comment on this PR). Differences from the plan above:
- Finding 3 is not real anywhere. In `development-blocks` the read's start sets the state to "loading", which already takes the failure line away; the other pages and panels clear theirs at the start too. No change was made for it. The plan's line above that said development-blocks keeps its line was wrong.
- The guard is a ref that holds what the read is for (the athlete, the date filter) and which read it is. A read for another athlete or filter starts at once; a read ends only its own mark. `AthleteAttemptLog` and the attempt-log page also hold the Loading words and the failure line to the athlete the read was for.
- `CapacityNotesPanel` got a ref for "anything is out" (save, withdraw, older page). The three entry panels already guarded by `inFlight`; they only changed the attribute and the focus.
- The two `<select>` lists (older sessions, publish picker) put focus on the select.
- `ParentHub`: the new key on `AthleteAchievements` collided with the same key already on its two neighbours (`IndependentSkills`, `AthleteGoalsReadOnly`), so React warned and kept the old panel. The three keys now have their own prefix. Nothing else in that file changed.
