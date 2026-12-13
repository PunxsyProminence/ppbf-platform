# HOLDFORM-1 PR a plan: the Clearance Board hold form after a lost reply

Lane HOLDFORM-1 (App Overwatch wave 3 brief, 2026-12-13). PR a covers
`apps/web/app/coach/sports-medicine/page.tsx` only. PR b (`app/coach/athlete-safety/page.tsx`)
and PR c (contact cap / minor limits; return-plan race) each open later as their own
draft with their own plan, after the previous one merges.

All line numbers below were read at origin/main `721ae84bfa1ebd86ce148d878e8eda974a4abc8a`
(OBSERVED, `sed -n` on the file).

## Findings, re-checked at main

### 6A-F2: "Hold Not Lifted" stays after the re-read shows the hold gone. CONFIRMED

`liftHold`, catch block at `:558-571`. On a connection drop the row is stamped
"Hold Not Lifted" with the not-known line, then `refreshHold(athleteId, 'keep')`
reads the hold again. The read's result is not used: if it finds no active hold,
the stamp and the typed lift note (`liftNotes[athleteId]`) both stay beside a row
that now shows no hold.

**Fix.** On a connection drop, read first, then say what the record shows:
- read finds no active hold, or a different hold than the one being lifted: the
  hold that was on screen is no longer active. No "Hold Not Lifted" stamp; the
  lift note for that row is cleared; the row shows what the read returned (as
  the confirmed-lift and unconfirmed-2xx paths already do at `:534-546`). Where
  a different hold is now active, the row shows that hold with its own empty
  lift note box (built: no stamp and no extra line, after reviewer 1 found that
  a "Not Lifted" stamp there contradicted the read).
- read finds the same hold still active: stamp stays, worded as checked:
  the connection dropped, the screen checked again, the hold is still active;
  the note is kept.
- read fails: unchanged from today (stamp, not-known line, note kept, row kept).

### 6A-F3: a failed placement's kept sentences are lost by opening another athlete's form. CONFIRMED

After a dropped placement whose read finds no hold, or cannot read, the page says
"Your sentences are kept" (`:492-496`) and the form stays open in `placing`.
The "Place a training hold" button on another row (`:1258-1262`) replaces
`placing` with the new athlete's empty form; the first athlete's typed form is
gone. `droppedDraftRef` (`:196`) only keeps one draft, and only in the
"a different hold is active" case (`:487`).

**Fix.** Replace the single `droppedDraftRef` with a per-athlete map of kept
drafts (a ref keyed by athlete id). When another row's form is opened while a
form is open whose athlete carries a "Hold Not Placed" refusal from a failed
placement, that form is stored under its own athlete id. Opening a row's form
restores only that row's own entry. A draft is never read for any other athlete
id, so it cannot show under another athlete (OD-2026-10-01-002 section 5, the
cross-athlete draft bug: *"we need to fix this"*). An entry is dropped when that
athlete's Cancel is pressed (an explicit discard, as today) or when the read
shows the coach's own hold saved. The existing "a different hold is active"
case moves onto the same map.

Scope reading: only a form after a failed placement is kept, because that is
the case where the page promised it. An ordinary half-typed form with no failed
placement is still discarded when another row is opened, as the comment at
`:1252-1257` says. If Overwatch prefers every typed draft to be kept per
athlete, say so in the GO.

### 6A-F4: "my hold saved" decided by the explanation text alone. CONFIRMED

`:482-486`: after a dropped placement, `ownHold` is true when the active hold's
`athlete_explanation` equals the typed sentence. Another hold with the same
sentence but a different scope, reason or lift condition is read as this one;
the stamp is cleared and the form dropped.

**Fix.** `ownHold` also requires `scope`, `reason_category` and
`lift_condition_text` to equal what was sent (sent values trimmed, as the route
stores them: `route.ts` trims `athlete_explanation`, `lift_condition_text` and
`reason_text`). The staff GET returns the full row (`listTrainingHolds`, columns
`trainingHolds.ts:104`), so `reason_category` is present at runtime; it is read
as an unknown field, not added to the shared `ActiveHold` type. `reason_text` is
also compared when it was sent (same row, same read). A hold that differs in any
of these is "a different hold is already active", with the kept draft as today.

## Not changed

No route, server module, role, gate, reader, audit row or migration. No new
warning beyond the reworded drop lines above; no new outgoing message; no AI.
Existing button and text classes only; no dates are touched.

## File allowlist

- `apps/web/app/coach/sports-medicine/page.tsx`
- `apps/web/app/coach/sports-medicine/page.test.tsx`

Open PRs checked at planning (8 open, `gh api pulls?state=open`, each one's file
list): none touches either file, nor any file of PR b or PR c.

## Test

Pass/fail: `cd apps/web && npx jest app/coach/sports-medicine/page.test.tsx`,
with a new `describe('HOLDFORM-1 a: hold form after a lost reply')` covering:
- lift drop, read finds no hold: no "Hold Not Lifted", note cleared;
- lift drop, read finds a different hold: no stamp for the old one, the
  different-hold line, the new hold shown;
- lift drop, read finds the same hold: stamp kept, checked-again wording, note kept;
- place drop with no hold found, open another athlete's form, return: the first
  athlete's sentences are back; the second athlete's form never shows them;
- place drop, read finds a hold with the same explanation but a different scope
  (and one with a different lift condition, and a different reason): read as a
  different hold, not "saved".

Negative control: the same new cases run against origin/main's `page.tsx` and
the cases above fail (recorded in the build PR).

## Size

About 60 to 90 changed lines in `page.tsx`; about 200 lines of tests.
