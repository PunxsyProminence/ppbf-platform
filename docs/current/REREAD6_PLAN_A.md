# REREAD-6 plan: screens that keep or show stale data after a failed read

Lane REREAD-6 (App Overwatch, 2026-12-11), from the outside review REVIEW-3P. Read-only plan; nothing is built until "OVERWATCH: GO". Checked at origin/main `53cb9e5d`. Rule for the lane (Overwatch technical ruling, not Jason's): a failed or stale read says so ("couldn't load" or "not checked since <time>", with Retry where a person can press it), never a silent empty, never an old value as current; no polling; re-read on return with `useRereadOnReturn`.

## Findings at origin/main (all five CONFIRMED, OBSERVED; none already fixed)

| id | confirmed at | fix | PR |
|---|---|---|---|
| 12A-F8 | gymTvs.ts:640 (comment), :672-677 (failed quote read returns null); WallDisplay.tsx:487 (`if (library !== null) quotesRef.current = library`), :488 (saying drawn from the kept list), no read-state anywhere for quotes | Keep the last quotes. Add a ref + state "quotes last read at"; on a failed quote read (`library === null`) the Marquee saying carries a small "Quotes not checked since <time>" line. A good read clears it. Nothing before the first good read (the built-in sayings were never "read"). No Retry (a TV has none); the next poll retries. Server unchanged (null stays the failure signal). | a |
| 14B-F4 | ParentFamilyThreads.tsx:25-26 (comment), :235-238 (`failed` only removes the post from `sent`); the watch effect (:216-249) re-runs only when `read`, `markSeen` or `readsSent` change, so nothing watches it again until some unrelated read | A failed read-mark bumps a small `retry` counter after 30 s (not at once; max 3 tries per post per visit) so the effect re-arms; it also re-arms whenever the panel remounts (Messages reopened) because unseen is recomputed from `seen` and `sent`. After 3 failures the reply stays "New" and is retried on the next visit. Chosen: timed re-arm plus reopen; the "next read" path alone is not reliable (UNVERIFIED that any re-read happens while Messages stays open), so it is not relied on. | a |
| 21E-F4 | athlete-safety/page.tsx:245-251 (overdue timer fills only `undefined`: `now === undefined ? ... : now`); only the end-date timer (:281-290) writes CLEARANCE_UNREAD with the date | When a return read is overdue (READ_WAIT_MS) or fails while a hold or clearance is already shown, mark that reading "not checked since <time of its last answer>" using the page's existing not-checked wording, cleared when an answer lands. Same line on all three paths: first read, return read, end-date read. | b |
| 12C-F2 | OnTheFloorClassesLine.tsx:11 (comment), :116-139 (`useOnTheFloorClasses` reads once on mount) | Move the read into `useRereadOnReturn` (no `everyMs`, no polling). A failed re-read replaces the line with the existing "could not be checked" words (no old count shown as current). | b, **only if the question below is answered yes** |
| 18C-F9 | roomNames.ts:4, :118-122 (one read per sign-in; later reads only after a failure, 30 s), :131; room-names route.ts:29 GET, :42 PUT. OBSERVED: no browser code calls the PUT at origin/main (grep of apps/web; only route and tests) | Re-read on return (one module-level visibility/focus listener, 1 s gap like the hook, names kept while it runs; a failed re-read keeps the names, they are words). Export `refreshRoomNames()` for a rename in this browser to call (the PUT answer already carries the new names). No rename screen exists to wire it to, so the export is tested only; see question 2. | b |

## Questions

QUESTION FOR App Overwatch: 12C-F2 (FN0-Q2 A) forbids or allows a re-read on return?
1. (Recommended) Allow: OD-2026-11-25-002 item 1 says "refreshes when the page opens or is refreshed, not pushed live"; a re-read when the reader comes back is the reader's own return, not a push, and no polling is added. Failed re-read shows "could not be checked".
2. Drop 12C-F2 with CONFLICT: the line stays read-once (FN-0 review section on FN0-Q2 notes an open page can be out of date and an "as of" time would give back the timing F14 limits).
Checked, not answered in: OWNER_DECISIONS.md (OD-2026-11-25-002), FN-0_FLOOR_LINE_PRIVACY_REVIEW.md (FN0-Q2 text, lines ~850 and ~1367; no row labelled "QF" exists there, the brief's "QF A" is read as the refresh question asked with FN0-Q2), the code comment at OnTheFloorClassesLine.tsx:11.

QUESTION FOR App Overwatch: 18C-F9 "after a rename in this browser": no rename caller exists, so build only the exported `refreshRoomNames()` with a test?
1. (Recommended) Yes.
2. Drop that half and ship return re-read only.
Checked, not answered in: the brief, apps/web grep for the room-names PUT.

## Split, allowlist, size
- PR a (12A-F8, 14B-F4): WallDisplay.tsx (quotes state and line only), gymTvs.ts (comment only, if at all), ParentFamilyThreads.tsx, their tests. About 150 lines outside tests.
- PR b (21E-F4, 12C-F2, 18C-F9): app/coach/athlete-safety/page.tsx (return-read hunks), OnTheFloorClassesLine.tsx, src/client/roomNames.ts, tests. About 200 lines outside tests. Opens after a merges, with its own plan and GO.
- Held by other lanes and not touched: wallDisplayDb.ts (SCHED-1 #2597), the athlete-safety test fixture (RETURN-1 #2626). WallDisplay.tsx, gymTvs.ts and the others are on this lane's list only.
- No role, gate, reader, consent or audit change; no migration; no API route change; no new warning beyond the read-state line; no AI.

## Named test and negative control
PR a: `cd apps/web && npx jest components/WallDisplayQuotesStale.test.tsx components/ParentFamilyThreadsMarkRetry.test.tsx`. Cases: failed quote read after a good one shows "not checked since"; a later good read clears it; a failed read-mark is re-armed after 30 s and on reopen and stops at 3. Negative control: the same cases are run against origin/main's source and recorded failing.
