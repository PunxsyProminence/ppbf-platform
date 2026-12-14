STATUS: WAITING-FOR-OVERWATCH

# WRONGREC-1, PR c plan: server binding (Teach Shadow capture, intake re-promotion)

```text
SESSION: WRONGREC-1 PR c (claude/wrongrec1-pr-c-capture)
MIGRATIONS: NONE
STACKED ON: NONE (PR b merged as 458a0286)
CONTESTED: NONE (open PRs #2479, #2408, #2364 hold none of the files below; read with gh api on 2026-12-10)
SCOPE: OD-2026-10-01-002 section 5, "The cross-athlete draft bug", Jason: "we need to fix this"; App Overwatch lane brief WRONGREC-1 of 2026-12-10, PR c; Overwatch notes 17G-F7 and 17G-F8 (#2537 comment 7588019681)
```

Ruling this rests on: OD-2026-10-01-002 section 5 (Jason: *"we need to fix this"*). Rulings this plan must not reverse, and how it keeps them:
- **App Overwatch call PUNCH-1 Q3 A** (OWNER_DECISIONS.md:1360, "the marks panel goes on the cut screen too"). The cut screen marks takes whose footage has been released, which are closed takes. The route says so (`app/api/pilot/video/capture-session/route.ts:189-190`, "A take in a closed session can be marked afterwards"), and a test pins it (`route.test.ts:543`). So a marks write is refused on a closed take **only when the capture screen asks for that**; the cut screen's saves keep their meaning. See Q1.
- **OD-2026-09-30-004 e1** (a withdrawn athlete re-enrolled through intake gets a new login; the 409 at `intake.ts` "promote under a new athlete_id"). The re-promotion refusal below lets a case move off an athlete whose record is withdrawn, so that path keeps working.

Checked, no ruling found that allows a case's promotion to move to another child, or a take's marks to be written from a screen showing another take: `docs/current/OWNER_DECISIONS.md` on main 458a0286 (searched "re-promot", "repromot", "promoted to another", "second promotion", "closed session", "marked afterwards", "closed take", "take marks", "Teach Shadow", "adults only"), this brief, Overwatch's comments on #2537 and #2540.

Base: origin/main `458a0286`. The outside review read `10d4462`; since then PR a (#2537), PR b (#2540) and the CONSENTFIX-1 plans (#2538, #2539) merged, and none touches these files. Nothing is dropped. Each finding below was re-read in code at `458a0286` (OBSERVED = read in code, file:line; not run). All paths are under `apps/web/`. The finding text I have is the brief's (quoted) and Overwatch's 17G notes; the brief cites 11E-F9, 11E-F6 and 11E-F4 together, so they are confirmed together.

## Findings, confirmed at origin/main 458a0286

**11E-F9 / 11E-F6 / 11E-F4 (with 17G-F7 = 11E-F4).** Brief: *"'Add an angle from a file' attaches to whichever take is current when the picker returns, so one pair's footage can land on another pair's take and inherit its boxers and adults-only mark (the training export trusts those marks). Bind the file to the take it was opened for; the marks write must refuse a closed take."* Overwatch (17G-F7): *"a poll in flight when Finish is pressed can restore the closed session … confirm that your fix covers this restore, not only the marks write."*
- OBSERVED, picker: the button opens the file picker (`app/teach-shadow/capture/page.tsx:787`) and the file input's `onChange` uploads to `take.capture_take_id` read **when the picker returns** (`page.tsx:799`). A poll (`page.tsx:394-399`, every 5 s) or another phone's Next take can change `take` while the picker is open. In-app recordings are already bound to the take they began on (`page.tsx:448`, context captured at start; held retry checks it, `page.tsx:571`); the file path is not.
- OBSERVED, late re-read: `refresh` (`page.tsx:245-266`) sets whatever session the server answered (`page.tsx:256-262`). It checks only that a re-read is not older than a marks save; it does not check that the answer is for the session and take still on screen. So:
  - Finish (`page.tsx:819-820`) sets the session to null; a poll begun before it lands after and puts the session back on screen (17G-F7).
  - Next take (`page.tsx:807-808`) sets take N+1; a poll begun before it lands after and puts take N back, with its marks panel (`page.tsx:676-688`, keyed by take N) and the Record / Add file buttons aimed at take N.
  - After an upload, the re-read (`page.tsx:297`, `476`) uses the `session` the upload began with, so it can do the same.
- OBSERVED, upload route: the take is checked open once (`app/api/pilot/video/upload/route.ts:229-250`), then the bytes go to storage (`route.ts:377`, up to 45 MB on gym wifi per the page's own comment), then the row is inserted with no second check. A take closed during the storage upload still gets the file.
- OBSERVED, marks write: `setTakeMarks` (`src/server/pilot/teachShadow/takeMarks.ts:353-370`) updates the take by id with no state condition. A capture screen showing a stale take (above) writes this pair's boxers and adults-only mark onto the previous pair's take. `trainingExport.ts` reads those marks.

**17G-F8.** Overwatch: *"a session closed on another phone stays on screen with Next take enabled, and the server then refuses."*
- OBSERVED: the poll's GET returns the session whatever its state (`app/api/pilot/video/capture-session/route.ts:376-381`; `getSessionById`, `src/server/pilot/captureSessions.ts:277-289`, has no state filter) and no take once all are closed (`getOpenTake`, `captureSessions.ts:267-271`). The page then stops polling (`page.tsx:394`) and keeps the closed session on screen (`page.tsx:662-667`). Record and Add file are off (no take), but Next take is enabled (`page.tsx:802-813`, disabled only by `busy` / `phase`); pressing it is refused by `advanceTake` (`captureSessions.ts:317-318`).

**10A-F1.** Brief: *"a promoted intake case can be rejected, re-approved and promoted to another athlete; the first athlete keeps the guardian link, emergency contact, medical intake, waiver, assessment, attendance, readiness and coach note rows."*
- OBSERVED: reject has no status precondition (`app/api/pilot/intake/review-action/route.ts:207`), so a promoted case can be rejected. Approve refuses only status `promoted` (`route.ts:304`), so a rejected case can be re-approved. Promote needs `approved` (`route.ts:407`; re-checked under the case row lock, `intake.ts:1861-1880`, `1920`) and takes the athlete id from the payload. Its writes (`route.ts:621-760`) are all keyed by `promotion.athlete.athlete_id`; nothing reads or removes the first athlete's rows. `bindIntakeDocumentsToOwner` moves the case and its documents to the new athlete (`intake.ts:534-562`, comment at `552`: "A re-promotion (reject, approve, promote with another athlete_id) moves both") and inserts new `pilot.documents` rows (`intake.ts:585`) while the first athlete's stay. End state: one intake's guardian, emergency contact, medical, waiver, assessment, attendance, readiness, coach note and document rows on child A, and the same intake on child B.

## The fix, per finding

**Capture screen, client (11E-F9, 11E-F4 / 17G-F7, 17G-F8)**, `app/teach-shadow/capture/page.tsx`:
1. **The file is bound to the take the picker was opened for.** The button's click stores `take.capture_take_id` in a ref; `onChange` uploads to that id, never to the take current when the picker returns. If that take has closed meanwhile, the server's existing refusal answers (409, "That attempt is already closed. Start the next take and record again.", `upload/route.ts:241-245`), and the page shows it as it does now.
2. **A re-read lands only on the session and take it was asked for.** A ticket ref is bumped by every step that puts a session on screen or takes it off (start, join, resume, Next take, Finish). `refresh` notes the ticket and the session id when it starts, and its answer (or its failure flag) is dropped if either changed. This covers the Finish restore (17G-F7) and the Next-take restore, for the poll and for the re-read after an upload.
3. **A session closed elsewhere stops offering Next take.** When a re-read answers with a closed session, Next take is disabled. Record and Add file are already off (no take). Finish stays enabled, so the coach leaves as today (closing a closed session is a no-op, `captureSessions.ts:358-385`), and Stop stays usable if this phone is recording; its upload is then refused and kept in the held panel as today. One status line says why (Q2): *"This session was finished on another phone. Press Finish session to leave it."*

**Upload route (11E-F6)**, `app/api/pilot/video/upload/route.ts`: for a take-backed upload, the row insert runs in one transaction that first re-reads the take `for share` and refuses if it is no longer open (the same 409 and words as `route.ts:241-245`), then inserts. `for share` makes a concurrent Next take or Finish (`advanceTake` / `closeRecordingSession` update that row) either wait for the insert or be seen as closed. The facts retry keeps its meaning: each try runs under a savepoint, so a refused fact is set aside and the next try runs as today. On the refusal, the stored bytes are removed (the row does not exist), as the route's insert-failure path already does. Uploads with no take are unchanged.

**Marks write (11E-F9, "the marks write must refuse a closed take")**, Q1 option A:
- `src/server/pilot/teachShadow/takeMarks.ts`: `setTakeMarks` takes an optional `requireOpenTake`. When true, the update also needs `state = 'open'`; if the take exists but is closed, it answers 409 with code `TAKE_CLOSED`: *"That take has closed, so these marks were not saved. The screen now shows the current take."* Without it, the write is as today.
- `app/api/pilot/video/capture-session/route.ts`: `set_take_marks` accepts an optional `open_take_only: true` (added to `refuseOtherFields`'s list) and passes it on.
- `app/teach-shadow/capture/TakeMarksPanel.tsx`: an optional `openTakeOnly` prop, sent as `open_take_only: true`. The capture page passes it; the cut page does not, so its saves on closed takes keep their meaning (Q3 A). On a 409 with code `TAKE_CLOSED` the panel shows the server's sentence instead of the "changed on another screen" one, and re-reads as on every 409.

**Intake re-promotion (10A-F1)**, Q3 option A, `src/server/pilot/intake.ts`: `assertIntakeCaseStillApproved` (already run under the case row lock, first thing in the promotion transaction) also reads the case's `primary_athlete_id` and the athlete ids its documents are bound to. If either names an athlete other than the one being promoted, **and that athlete's record is not withdrawn**, the promotion is refused before any write: 409, code `INTAKE_CASE_PROMOTED_TO_OTHER_ATHLETE`, *"This intake case was promoted to another athlete. Re-running it can only re-promote that athlete. To put this intake on a different athlete, correct the first athlete's records and start a new intake case."* Kept as today: a first promotion (both are NULL / unbound while pending, `intake.ts:318-330`), a re-run onto the same athlete (re-provisioning, `route.ts:285-303`), and a re-run off a withdrawn athlete onto a new athlete id (OD-2026-09-30-004 e1). `bindIntakeDocumentsToOwner` is not changed, so its own test (`intakeCasePrimaryAthlete.pg.test.ts:431`) keeps its meaning.

*Built as (after the reviews, b4c7dab → next commit):* a case that names nobody passes; a re-run onto an athlete the case already names passes (this keeps a legacy case whose documents name two athletes re-runnable onto either); otherwise the promotion is refused if any athlete the case names still has a live record, and, when every athlete it names is withdrawn or purged (no record), it may move only onto a new athlete_id, one with no record yet. A case filed naming an athlete (`createIntakeCase` accepts `primaryAthleteId`) would also be refused a first promotion to a different athlete; its only caller, `app/api/pilot/shadow/upload/route.ts:164-175`, names none, so no first promotion changes today.

Why refuse rather than move every row (option B): the rows the promotion wrote to the first athlete cannot be told apart from rows written since. Assessment, attendance, readiness and coach note rows are inserts with fresh ids and no link back to the case. Waiver, medical and emergency contact are upserts that a later edit may have changed. The guardian link may also be right for the first child (siblings). Moving them would rewrite one child's medical, waiver and guardian records onto another by inference, which is the same wrong-person write in the other direction, and it would delete records from a child's file. A refusal writes nothing and keeps every existing save's meaning; only the wrong-person write is refused.

What this does not do: it does not move or remove rows already left on a first athlete by a past re-promotion. Finding those needs a production read, which this lane does not do.

## File allowlist, PR c (all under `apps/web/`)

Source:
- `app/teach-shadow/capture/page.tsx`
- `app/teach-shadow/capture/TakeMarksPanel.tsx`
- `app/api/pilot/video/upload/route.ts`
- `app/api/pilot/video/capture-session/route.ts`
- `src/server/pilot/teachShadow/takeMarks.ts`
- `src/server/pilot/intake.ts`

Tests:
- `app/teach-shadow/capture/page.test.tsx`
- `app/teach-shadow/capture/TakeMarksPanel.test.tsx`
- `app/api/pilot/video/upload/route.test.ts`
- `app/api/pilot/video/capture-session/route.test.ts`
- `src/server/pilot/captureMarksRoutes.pg.test.ts`
- `src/server/pilot/intakeCasePrimaryAthlete.pg.test.ts`
- `app/api/pilot/intake/review-action/route.test.ts`
- `e2e/coach-capture-frame-size.spec.ts` (added on OVERWATCH: A, issuecomment-7598909255: its one file case now presses "Add an angle from a file" and chooses the file through the file chooser, because the picker binding no longer takes a file set on the hidden input; what the case checks is unchanged)

Docs: `docs/current/WRONGREC1_PLAN_C.md` (this plan).

Not touched: `src/server/pilot/captureSessions.ts` (17G-F8's fix needs no server change), `app/teach-shadow/cut/page.tsx` (it keeps marking closed takes), `app/api/pilot/intake/review-action/route.ts` (the refusal is raised inside the promotion transaction it already runs; `jsonError` maps a `ConflictError` to 409 with its code, `http.ts:202`). No migration, no new route, no role or gate change.

## Named test

`cd apps/web && npx jest -t "WRONGREC-1 PR c" app/teach-shadow/capture/page.test.tsx app/teach-shadow/capture/TakeMarksPanel.test.tsx app/api/pilot/video/upload/route.test.ts app/api/pilot/video/capture-session/route.test.ts app/api/pilot/intake/review-action/route.test.ts`, plus the two pg suites run with `node --experimental-vm-modules ../../node_modules/jest/bin/jest.js --runTestsByPath src/server/pilot/captureMarksRoutes.pg.test.ts src/server/pilot/intakeCasePrimaryAthlete.pg.test.ts -t "WRONGREC-1 PR c"`. PASS = every `WRONGREC-1 PR c` case passes:
- (capture page) a file picked while the take advanced goes to the take the picker was opened for; a poll begun before Finish does not bring the session back; a poll begun before Next take does not bring take N back; a session closed elsewhere disables Next take and says why, with Finish still enabled.
- (marks) with `open_take_only`, a closed take's marks are refused (409 `TAKE_CLOSED`) and unchanged in the database; without it, a closed take is marked as today.
- (upload, pg) a take closed while the bytes are being stored gets no row, the 409, and the bytes removed; an open take's upload stores the row and its facts as today.
- (intake, pg and route) a case promoted to athlete A, rejected and re-approved, is refused when promoted to athlete B, and nothing is written for B; re-promoting it to A passes; re-promoting it off a withdrawn A onto a new athlete id passes.

Negative control: the same cases against the source files at origin/main in a scratch worktree must fail (the "as today" cases are the positive controls and pass both ways).

## Size

Estimated 160-220 changed lines outside tests: capture page ~55, upload route ~50, intake.ts ~35, takeMarks.ts ~20, TakeMarksPanel ~12, capture-session route ~8. Tests ~400-500. Under the 400-line rule.

## Questions

QUESTION FOR App Overwatch (Q1, the marks write on a closed take): the brief says "the marks write must refuse a closed take", but your PUNCH-1 Q3 A put the marks panel on the cut screen, which marks closed takes (`capture-session/route.ts:189-190`, pinned by `route.test.ts:543`).
- **A (Recommended):** refuse a closed take only when the capture screen asks (`open_take_only`); the cut screen keeps marking closed takes.
- **B:** refuse every marks write on a closed take. This stops the cut screen's marks panel from saving, which reverses Q3 A, so I would write CONFLICT and not build it.

Checked, not answered in: OWNER_DECISIONS.md on main 458a0286 (Q3 A at line 1360; no ruling on marking closed takes), this brief, your comments on #2537 and #2540.

QUESTION FOR App Overwatch (Q2, the session closed on another phone, 17G-F8): the brief allows no new warnings.
- **A (Recommended):** disable Next take and show one status line, "This session was finished on another phone. Press Finish session to leave it."
- **B:** disable Next take with no line (the coach sees a disabled button and no reason).

Checked, not answered in: OWNER_DECISIONS.md on main 458a0286 (searched "finished on another", "closed session", "Next take"), this brief, your 17G notes.

QUESTION FOR App Overwatch (Q3, 10A-F1, the brief asks the plan to name the fix): 
- **A (Recommended):** refuse re-promotion to a different athlete; keep same-athlete re-runs and the withdrawn-athlete path (OD-2026-09-30-004 e1). Reasons above.
- **B:** move every row from the first athlete to the new one. Not recommended: the rows cannot be told apart from later ones, and it would rewrite one child's medical, waiver and guardian records onto another by inference.

Checked, not answered in: OWNER_DECISIONS.md on main 458a0286 (searched "re-promot", "repromot", "promoted to another", "second promotion"; e1 read at OD-2026-09-30-004), this brief.
