# CORNERQ-1 PR a: a save sent but never answered is "may have been saved", not "not sent" (28B-F6 = 19B-F2)

Plan only. Read at origin/main 0c89e48 (re-checked 2026-12-11). Paths under apps/web.

## Finding, confirmed at origin/main

**28B-F6: CONFIRMED.**
- `src/lib/saveQueue.ts:266-272` (`dropAll`): every entry still in `entries` is counted into `notSent` (`entries.length - unsure`, `unsure`). An entry stays in `entries` until the server answers, so a save that was sent and never answered is counted as "not sent".
- `src/lib/saveQueue.ts:594` (`head.sends += 1`) runs only after the send settles, so a send still in flight when the drop happens has `sends === 0`. `sends` alone cannot tell "never sent" from "sent, no answer yet". A new flag set just before `head.save.send(...)` (line 582) is needed.
- `components/SaveQueueNotice.tsx:47-51` (`notSentWords`): "N saves on this page were not sent. Check them before saving again." is the only words for the whole count.
- The queue's own file comment (lines 40-42) and the refused-resend rule (Overwatch condition 2 on #2158) already say a save that may have gone through must never read as not saved. The drop path breaks that rule.

## Fix

1. `Entry` gains `attempted: boolean` (false at keep, set true immediately before `save.send` is called, so an in-flight send counts).
2. `notSent` records gain `attempted: boolean`. `dropAll` splits entries two ways (by `attempted`) and by the existing `unsure` split, pushing up to four records. `confirmAccount` keeps its filter/map unchanged (it spreads the record).
3. `SaveQueueState` gains `maybeSaved: number` next to `notSent`. `notify()` sums the two kinds the same way and under the same rule (only a confirmed account sees them; `EMPTY` and the `checking` snapshot carry 0).
4. `SaveQueueNotice.tsx`: new `maybeSavedWords(count)`: "1 save on this page may have been saved: it was sent and no answer came back. Check it before saving again." (plural form too). `notSentWords` is kept, and now counts only saves never sent. `failedLine` also shows when `maybeSaved > 0`. The two lines are separate paragraphs; the maybe-saved line never says "not".
5. `dismissFailedSaves` and sign-out clearing already reset `notSent = []`; the records are one array, so both kinds are cleared together. No other reader of `notSent` exists outside tests (grep'd).

Unchanged: who sees the count (only the confirmed account that made them, no names), when a drop happens, what a drop does to the queue, resend timing, request keys, every gate and role. No new warning: it replaces a wrong line with a right one for the same moment.

## File allowlist

- `src/lib/saveQueue.ts`, `components/SaveQueueNotice.tsx`
- tests: `src/lib/saveQueue.test.ts`, `components/SaveQueueNotice.test.tsx` (existing `toEqual` states gain `maybeSaved: 0`)

No migration, no route, no AthleteCorner.tsx or AthleteWorkspace.tsx change in this PR.

## Named test (pass/fail)

`cd apps/web && npx jest src/lib/saveQueue.test.ts components/SaveQueueNotice.test.tsx`

New cases: (a) a save sent and unanswered (never-resolving fetch) then sign-out: `maybeSaved: 1, notSent: 0`; (b) one sent-unanswered plus one still waiting behind it: `maybeSaved: 1, notSent: 1`; (c) a send in flight at drop time (aborted at drop) counts as maybe-saved; (d) an unsure save that was never sent counts as not sent, and goes to the next confirmed account only; (e) next account sees neither; (f) the notice shows each line with its own words and OK clears both.

Negative control: the same cases run against origin/main's `saveQueue.ts`/`SaveQueueNotice.tsx` (new tests copied over the old source) and must fail (case a reads `notSent: 1`).

## Size

About 60 changed lines outside tests. One build PR.

## Contested files

Open-PR file check done by title/brief: none of the lane list holds saveQueue.ts or SaveQueueNotice.tsx. (Callers of `keepSave` are not changed.) To be re-checked against every open PR's files before I push the build.

## PR b preview (28C-F6, own plan and GO after PR a merges)

**28C-F6: CONFIRMED at origin/main.** `components/AthleteWorkspace.tsx:1872-1887` reads the full goals list once (`goals/list` with no params, default `limit` 200, `app/api/pilot/goals/list/route.ts:25`; `entities.ts:552` `order by created_at desc limit`) and derives `ownWordsActive` and `ownWordsCount` from it, so an older active own-words goal beyond the newest 200 goals is missed; `:1679` adds it into `goalsActive`; `AthleteCorner.tsx:199` shows it.
Proposed fix: a new small read `app/api/pilot/goals/active-count/route.ts` backed by one SQL `count(*) filter (...)` in a new file `src/server/pilot/goalCounts.ts` (not entities.ts), same role gate, `assertActorCanAccessAthlete` and `readsFullGoals` rule as `goals/list` (a role that is not a full reader gets the SMART count only, no own-words number). AthleteWorkspace.tsx: replace the full-list read with this count (goal-count hunk only). Adds one apiRouteInventory.json line. **Collision to settle before PR b:** ATHWORK-1 holds the goals list route and the AthleteWorkspace.tsx goals hunk; PR b will ask Overwatch for an order or a hunk split.
