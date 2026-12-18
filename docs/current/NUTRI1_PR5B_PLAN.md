# NUTRI-1 PR 5b plan (build lane, 2026-12-18): the athlete's after-training card

Status: PLAN ONLY. No code until "OVERWATCH: GO" and both review lanes have read it. Risk HIGH (a minor's own words, and a save that can fail after check-out). It is the part of `docs/current/NUTRI1_PLAN.md` that section 4.3 leaves open: where the words go after check-out, what a failed save looks like, and the labels and anchors (marked PROPOSED there, "in the PR"). Binding rulings are the plan's (OD-2026-12-16-005; "the log records, it never judges").

## NUTRI-1 status (OBSERVED on origin/main 7e0ab914, 2026-12-18)
| PR | What | State |
|---|---|---|
| plan #2819, answers #2828 | the plan and the owner's rulings | merged |
| 1 #2821, 2 #2823 | check-in columns (sleep opportunity, fatigue) and their check-in panel | merged |
| 3 #2822, 3b #2825, 4 #2824 | `athlete_session_logs` table (re-keyed), athlete + coach routes | merged |
| 5a #2830 | coach "After training" list, read only | merged |
| **5b** | **the athlete's after-training card (this plan)** | **not started** |
| 6-10 | nutrition logs migration; modules and routes; the Food and supplements card; parent card | not started |
| 11 | parent recovery card (waits only on PRs 2 and 4, both on main) | not started |
Migrations of PRs 1 and 3 are applied to production before their readers (REPORTED by App Overwatch's release grouping; not read by me).

## Facts (OBSERVED in code at main)
- The route exists and is self-only: `POST /api/pilot/athlete/session-log` upserts ONE row per own session (`session_id`, optional `session_quality` 1-5, `first_technical_failure` and `next_training_adjustment` up to 300 characters, trimmed; a retry overwrites, so a repeated send is safe) (`app/api/pilot/athlete/session-log/route.ts`, `athleteSessionLogs.ts:52-128, 199-210`). `GET` returns the athlete's own logs.
- The check-out block is in `components/AthleteWorkspace.tsx` (the function that ends training, around `:3060-3230` at main): effort, minutes, tag and enjoyment are held as page state keyed to the session id and sent in ONE `POST /api/pilot/sessions/update`; only after it succeeds does it clear the answers, close the session (`setActiveSessionRecord(null)`), and re-read.
- The athlete's own words never leave the athlete's own route (no new module import: the guard `athleteSessionLogsNoReaderYet.test.ts` lists the only importers, and a component is none of them).
- `enjoyment` is the model for a tap: `src/shared/enjoyment.ts`, five labelled levels, optional, null is "not answered".

## The plan
1. **Where.** The card sits in the check-out block after the enjoyment tap: one 1-5 tap, and two text boxes. Everything optional; skipping all three sends nothing. No new heading text beyond the three questions; no warning, colour or "good/bad" wording for a value (plan section 7; cloud-lane rule: no new warnings for minors).
2. **Labels and anchors (PROPOSED, Jason may change them after his live review; the plan marks them PROPOSED).** Quality: "How well did your technique hold up?" with 1 "Fell apart", 2 "Shaky", 3 "Okay", 4 "Solid", 5 "Sharp". Boxes: "What broke down first? (optional)" and "What will you change next time? (optional)", each 300 characters, a counter that only counts.
3. **When it is sent: AFTER the check-out has saved, never before and never inside it.** The check-out write is unchanged (same `sessions/update` body, same failure words). When it succeeds and at least one of the three was answered, the page sends `POST /api/pilot/athlete/session-log` for that session id. A failed log can never fail, block or undo a check-out, and a failed check-out sends no log (the answers stay on screen with the other check-out answers, as today).
4. **A failed log save is its own state, never "your training did not end".** After the check-out the form is gone, so the three answers move into a small component that owns them (`AfterTrainingLog`, new file `components/AfterTrainingLog.tsx`), keyed to the ended session id. If the send fails or its reply is lost: the words stay in the boxes, one line says "Your after-training notes did not save. Nothing else is lost; your training is logged." with "Try again"; a retry is safe because the route upserts. A 4xx refusal shows the route's own words. It never claims "not saved" for a 5xx or lost reply when it might have saved ("it is not known whether it saved; Try again"), the same words rule as saveFailureWords.ts. After it saves: "Saved." and the card closes; the athlete can leave without sending (a "Skip" ends it, nothing is stored).
5. **Nothing is derived or fed anywhere.** The values are stored and shown back only as typed ("Not reported" for a blank). Nothing reads them into a readiness score, baseline, hold, limit or alert (plan section 7 guard tests stay; this PR adds none that loosens them).
6. **No later editing screen in this PR** (the route allows the athlete to change their own row; a "recent sessions" edit is not in plan section 4.3 and is not built here). QUESTION below.
7. **Server cost:** one POST per check-out that answered at least one question; zero GETs added.
8. **Files (about 170 changed lines outside tests):** `components/AfterTrainingLog.tsx` (new), `components/AthleteWorkspace.tsx` (the three answers' state, the card in the check-out block, handing the answers to the component after a successful check-out; no change to the check-out request), `src/shared/sessionLogScale.ts` (new, the anchors, shared like enjoyment). No server code, no migration, no route.
9. **Tests (each fails without the change):** blank = nothing sent; any answer = one POST with exactly the three keys (null for blank, trimmed); sent only after the check-out succeeded (order), and not when the check-out failed; a failed or lost log reply keeps the words, says it is not known whether it saved, and Try again re-sends the same body; a 4xx shows the route's words; a failed log never changes the check-out message; skipping stores nothing; 300-character limit; "Not reported"; no derived or judging text (a scan for bands/flags/colours); the minor path shows the same card with no new warning. A page-level test that `athleteSessionLogs` is not imported by any component (the existing guard covers it).

## QUESTION FOR App Overwatch: GO, or change?
Official: approve (1) the placement and sending order in points 1, 3, 4; (2) the PROPOSED labels and anchors in point 2 (Jason's to change after his live review); (3) no later edit screen in 5b (point 6). Recommended: GO as written; PR 11 (parent recovery card) and PRs 6-10 follow, each with its own plan check against NUTRI1_PLAN.md.
Plain English: after an athlete ends training, three optional questions about how the session went. Their words are saved after the training is logged; if saving fails, the words stay on screen with a "Try again" and the training is never undone or blocked. No scores or judgements are shown or computed from the answers.
Checked, not answered in: NUTRI1_PLAN.md sections 3, 4.2, 4.3, 7; athleteSessionLogs.ts; the check-out function in AthleteWorkspace.tsx.
