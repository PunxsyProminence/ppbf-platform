STATUS: WAITING-FOR-OVERWATCH

# WRONGREC-1, PR a plan: a form or draft kept when the person changes

```text
SESSION: WRONGREC-1 (claude/gallant-darwin-p9he73)
MIGRATIONS: NONE
STACKED ON: NONE
CONTESTED: NONE (open PRs #2479, #2408, #2364 touch only docs files, read with gh api on 2026-12-10; CONSENTFIX-1's held files are not in this allowlist)
SCOPE: OD-2026-10-01-002 section 5, "The cross-athlete draft bug", Jason: "we need to fix this"; App Overwatch lane brief WRONGREC-1 of 2026-12-10 (Jason's "A: Start now")
```

Ruling this rests on: OD-2026-10-01-002 section 5 (Jason: *"we need to fix this"*). OD-2026-10-01-003 item 3 already rules the line shown when a submission for the previous athlete fails after a switch (option A, used below in "Late answers"). Checked, no ruling found that keeps a draft across a change of person: `docs/current/OWNER_DECISIONS.md` on main 10d4462 (searched "draft", "switch", "carry over", "wrong athlete", "stale", the screen names), this brief.

Base: origin/main `10d4462` (the SHA the outside review read). Nothing merged since, so no finding is dropped for being already fixed. Each finding below was re-read in code at that SHA by this lane (OBSERVED = read in code, file:line; not run).

## Findings, confirmed at origin/main 10d4462

All paths are under `apps/web/`.

| ID | Confirmed? | Where (OBSERVED) | What happens |
|---|---|---|---|
| 3D-F1 | Yes | `components/ParentHub.tsx:891-892` draft state has no child; `:900-915` send posts the draft with whatever `activeChildId` is now; `:1553-1554` picker calls `setActiveChildId` and nothing resets the draft; `:921-922` a late "Sent" lands under the newly chosen child | Barrier report typed for child A is filed on child B |
| 4A-F2 | Yes | `components/CoachWorkspace.tsx:1110-1111` decision and notes; `:2507-2526` `selectReviewAthlete` clears the session but not decision or notes; `:2557-2567` submit sends them; `:2575-2581` a late "saved" or refusal shows under the new athlete | Notes and decision for A filed on B's session |
| 6B-F2 | Yes | `app/coach/intervention-review/page.tsx:124-127` one `reviewForm` for every execution; `:454-460` opening a review does not reset it; `:519` Cancel does not reset it; `:247-252` submit sends it with the new `execution_id`. Same class, same file: `linkForm` (`:118`, opened at `:450` without reset, Cancel `:489`) | Review (and evidence link) typed for A recorded on B's execution |
| 7D-F1 | Yes | `components/CoachRecognitionPad.tsx:76-77` note and toggle; `:232` picking a name changes only `selectedId`; `:134-140` send posts the note with the new athlete | A's personal note sent with B's recognition (athletes read these) |
| 7D-F2 | Yes | `components/CoachMilestoneMarker.tsx:49-52` program, count, awards untagged; `:61-84` no stale-answer guard, and a failed read clears only `awards` (program and count stay); `:142` switch; `:101-110` `mark` posts the current id; `:158-177` buttons come from whatever list is on screen | A's program and awards under B, for good if B's read fails; marks send B's id against A's list |
| 12E-F2 | Yes | `app/operations/external-competition/page.tsx:90-91` one `resultFor`/`resultForm`; `:481` opening an entry's form does not reset it; `:521` Cancel does not reset it; `:286` submit; `:444-445` switching competition resets neither; `:247/265/294/330` reloads after a write have no competition guard | Result and lesson for A saved on B's entry |
| 12B-F1 | Yes | `app/schedule/page.tsx:432-433` goals and time; `:1174`, `:1457` child/athlete change; `:1496-1504` submit sends them for the new athlete | Coaching request goals/time carried to another child |
| 12B-F2 | Yes | `app/schedule/page.tsx:447-448` status and note; `:1568` athlete change; `:1634-1641` save; nothing clears them, before or after a save | Staff attendance status and note carried to the next athlete |
| 12B-F5 | Yes | `app/schedule/page.tsx:987`, `:1532` class change; same state as 12B-F2 | Same status and note carried to another class |
| 14E-F1 | Yes | `app/coach/attempt-log/page.tsx:353-357` form and partial fields; `:394-400` `selectAthlete` clears rows, not the form; `:476` posts with the new athlete; `:489-492` clears after save | A's attempt values saved on B |
| 10D-F11 | Yes | `app/coach/video-analysis/capture/page.tsx:104` the athlete is fixed in the recorder context at Record; `:192`, `:205` picker and title stay editable while recording/uploading; `:51` the title is read at upload time (`useCameraRecorder` calls the latest callback, `components/useCameraRecorder.ts:130-132`); `:36` never cleared | Footage saved on A with a title naming B |

## The fix, per finding (one rule everywhere)

A draft belongs to the person (and record) it was typed for. Each form's state carries the id it was typed for; the form shows and sends it only while that id is still the one selected, and otherwise shows the empty form. Reads already tagged by athlete stay as they are; untagged ones get the same tag. No save changes its payload, route or meaning: the same fields go to the same route for the same person; only a value typed for somebody else can no longer ride along.

- **3D-F1** ParentHub: the barrier draft (type, description) and its sent/failed line are held with the child id they belong to; switching child shows an empty form; the send posts only a draft whose child id is the active child. The in-flight guard stays.
- **4A-F2** CoachWorkspace: `selectReviewAthlete` also resets decision to its default (`approved`) and clears notes; changing from one session to a different one does the same (notes about session 1 do not ride onto session 2; picking the first session keeps what was typed). The result line after a submit is shown only if the coach is still on that session (a ref check, the pattern already used at `:2420`).
- **6B-F2** intervention-review: opening "Review outcome"/"Re-review" and opening "Link evidence" on an execution starts from the empty form; Cancel clears it. Submit is unchanged.
- **7D-F1** CoachRecognitionPad: choosing a different name (or un-choosing) clears the note and closes the note toggle. After a send, the note and selection are cleared only if they still belong to the athlete the send was for.
- **7D-F2** CoachMilestoneMarker: the loaded program, count and awards are held with the athlete id they were read for, plus a state (`loading`/`loaded`/`failed`); a ref drops any answer for an athlete no longer selected; the tracks and mark buttons render only for `loaded` data of the selected athlete; the "That did not load." and "Marked." lines are tied to that athlete. `mark` posts unchanged.
- **12E-F2** external-competition: opening an entry's result form starts from the empty form; Cancel clears it; opening another competition (or closing one) clears `resultFor`, `resultForm` and the picked `entryAthleteId`; `reloadEntries` drops an answer for a competition no longer open (ref).
- **12B-F1/F2/F5** schedule: the coaching draft (goals, time) is held with the athlete id; the attendance draft (status, note) with class id and athlete id. Shown and sent only while both match the current selection, otherwise the defaults (`present`, empty note). After a successful save the attendance draft stays on screen, showing the mark just stored for that athlete and class, so a second press stores the same mark (corrected by OVERWATCH: B on #2540, 2026-12-10T17:09Z; clearing it would show Present for an athlete just marked Absent, and one more press would store that).
- **14E-F1** attempt-log: `selectAthlete` resets the whole form (metric, context, target, achieved, note) and the partly-done fields to their defaults. After a save, the form is cleared only if the coach is still on that athlete.
- **10D-F11** film study capture: the title is captured with the athlete in the recorder's context at Record (and at "Choose a file instead"), and the upload uses those; the athlete picker and title are disabled while a recording or upload is under way; the title is cleared after a successful upload and when the athlete changes.

**Late answers.** Where a send for the previous person comes back after a switch: a success is not shown under the new person; a failure shows the line Jason already ruled for this case on the decision screen (OD-2026-10-01-003 item 3, A): "Something you submitted for the athlete you were on before did not go through. Go back to them and check." INFERRED: applying that ruled line on these screens is within the ruling; if Overwatch prefers, strike it and a late failure is simply not shown (say which in the GO).

Not changed: no route, role, gate, reader, migration or server file; no new warning or block; nothing new for athletes or families to see; no AI.

## File allowlist, PR a (all under `apps/web/`)

Source: `components/ParentHub.tsx`, `components/CoachWorkspace.tsx`, `app/coach/intervention-review/page.tsx`, `components/CoachRecognitionPad.tsx`, `components/CoachMilestoneMarker.tsx`, `app/operations/external-competition/page.tsx`, `app/schedule/page.tsx`, `app/coach/attempt-log/page.tsx`, `app/coach/video-analysis/capture/page.tsx`.

Tests (cases added, titles start `WRONGREC-1`): `components/parentHubChildSwitch.test.tsx`, `components/coachWorkspaceHonesty.test.tsx`, `app/coach/intervention-review/page.test.tsx`, `components/coachRecognitionPad.test.tsx`, `components/coachMilestoneMarker.test.tsx`, `app/operations/external-competition/page.test.tsx`, `app/schedule/wrongPersonDrafts.test.tsx` (new; set-up copied from the existing schedule tests), `app/coach/attempt-log/page.test.tsx`, `app/coach/video-analysis/capture/page.test.tsx`.

Plan file: `docs/current/WRONGREC1_PLAN.md` (this text; the PR body is the same).

## Named test

`cd apps/web && npx jest -t "WRONGREC-1" <the nine test files above>`. PASS = every `WRONGREC-1` case passes. Each case types or loads for person A, switches to B (or opens B's record), and asserts that what is shown and what is POSTed for B carries nothing of A's (and, for 7D-F2/12E-F2, that a late answer for A is dropped). Negative control: the same cases run against the unfixed source (origin/main files restored in a scratch worktree) and must fail; recorded in the PR.

## Size

Estimated 250-350 changed lines outside tests across the nine source files (largest: schedule ~60, CoachMilestoneMarker ~50, ParentHub ~40). Tests about 450 lines. Under the 400-line rule.

## PR b and PR c (later, each its own draft PR, plan and GO, after PR a merges)

- PR b: 9A-F1/14F-F1 (`app/admin/floor-hours/page.tsx`, `src/server/pilot/floorHours.ts`), 13F-F1 (`app/coach/floor-groups/page.tsx`, `src/server/pilot/floorGroups.ts`), 10B-F1 (`app/api/pilot/admin/video-compliance/route.ts`). Confirmed at their own plan time.
- PR c: 11E-F9/F6/F4 (teach-shadow capture, video upload route, `takeMarks.ts`), 10A-F1 (`intake.ts`, intake review-action route). Planned with most care; the 10A-F1 plan names the fix and why.

## Questions

None. Checked, not answered in: nothing open; OWNER_DECISIONS on main 10d4462, this brief.

ACK PROCEDURE 2026-11-24
