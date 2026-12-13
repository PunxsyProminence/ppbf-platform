# HOLDFORM-1 PR b plan: the injury form on Athlete Safety after a lost reply

Lane HOLDFORM-1 (App Overwatch wave 3 brief, 2026-12-13). PR a (#2716) merged. PR b covers
`apps/web/app/coach/athlete-safety/page.tsx` only. PR c (contact cap / minor limits; return-plan
race) opens later as its own draft with its own plan, after this one merges.

All line numbers below were read at origin/main `55eff04` (the merge of #2716), OBSERVED with
`sed -n`. The brief's line numbers are older: the file has moved, and the cited code is at the
lines given here.

## Findings, re-checked at main

### 4D-F1: the lost-answer check on an injury EDIT compares 6 fields. CONFIRMED

`LISTED_FIELDS` (`:118`) is injury date, body area, type, context, reported by and staff note.
In `post`'s catch block, an update is judged `saved` when the listed row matches the sent body on
those six (`:596-601`). An edit that changed only Expected back, Returned on, or one of the four
links (plan, hold, clearance, pain report) matches on all six whether or not it landed, so a lost
answer reads "saved" when it may not have.

**Fix.** An update is `saved` only when the listed row equals what was sent on every form field
(`FORM_FIELDS`), compared as the server stores them: staff note trimmed (the route trims it), an
empty field as empty (the page sends `''` as `null`; the list returns `null`, read as `''`). The
staff list returns every one of these fields as text (`athleteInjuries.ts:89-95`, `::text` on
dates and ids). A row that differs on any field is `unknown`, never `not_saved` (another person
may have changed it), as today. The record (new injury) check is unchanged.

### 4D-F2: "Entered in error" on one injury clears an unfinished new-injury form. CONFIRMED

The button (`:790`) calls `post({ action: 'mark_entered_in_error', ... })`. On success `post`
runs the same ending as a record or update (`:575-579`): `recordKey.current = null`,
`setForm(EMPTY_FORM)`, `setEditing(null)`. A half-written new injury, or an open edit of a
DIFFERENT injury, is emptied. Dropping `recordKey` also throws away the key of a record whose
earlier press may have landed, so the next press could record a second injury.

**Fix.** On a successful "Entered in error", the form, the edit and the record key are left as
they are, except when the injury marked is the one open in Edit: that record has left the list,
so its edit ends (form emptied, as Cancel does). Record and update keep today's ending.

### 4D-F8: text typed after pressing save is wiped when the save succeeds. CONFIRMED

The form's fields stay open while a press is out (comment at `:566`). On success the plain path
(`:575-579`) empties the whole form, so anything typed after the press is lost without a word
("Injury recorded." / "Injury updated.").

**Fix, held by a ruling.** Overwatch's ruling on the keyed record paths (comment 7399446355, under
OD-2026-11-19-009 "small honesty fixes"; built in #2457) says: when an earlier press is shown
saved and the form was changed after it, close the form and say "the change made after that was
not saved". That governs the keyed record paths: the 409 REUSED path (`:563-571`), the lost-answer `saved`
path for a keyed record (`:623-630`) and the read in `load` (`:480-489`). This plan does not
change those. (Built: reviewer 1 found that the same lost-answer `saved` path also wiped later
typing for an UPDATE and for a record with no key, which the ruling does not cover; those now
follow the rule below.)

For the plain success path (`:575-579`), "clear only what was sent":
- form unchanged since the press (equal on every field to what was sent): emptied, as today;
- form changed after the press:
  - **update**: the edit stays open on the same injury, holding what is typed now; the line says
    the injury was updated as sent and the later changes are still in the form, not saved yet;
  - **record**: the new injury is saved; the form stays open as an Edit of THAT injury (the
    route answers `{ ok: true, injury }`, `route.ts:172`), holding what is typed now, with the
    same kind of line. It never stays a new-record form, which would record the injury twice
    from one entry (the one-entry-one-injury rule, P3, OD-2026-11-19-009).

  If Overwatch rules that this plain path should follow 7399446355 instead (close and say the
  later change was not saved), say so in the GO; that is the fallback.

Edit-after-press of a record needs the response's `injury.injury_id`; if the response carries no
usable injury, the form closes and the ruled line is said (nothing is offered as an edit of an
unknown record).

## Also observed, not in the brief (QUESTION below)

A lost answer on "Entered in error" goes through the record branch of the catch block
(`:602-611`): with no new row on the list it is judged `not_saved` ("did not save"), even when
the read shows the injury has left the list, which is exactly what a saved mark looks like. Not
fixed unless Overwatch adds it.

## Not changed

No route, server module, role, gate, reader, audit row or migration. No new warning, outgoing
message or AI. Existing button and text classes only; no dates are touched.

## File allowlist

- `apps/web/app/coach/athlete-safety/page.tsx`
- `apps/web/app/coach/athlete-safety/page.test.tsx`

Open PRs checked at planning (21 open, `gh api pulls?state=open`, each one's file list): none
touches either file, nor any PR c file.

## Test

Pass/fail: `cd apps/web && npx jest app/coach/athlete-safety/page.test.tsx`, with a new
`describe('HOLDFORM-1 b: injury form after a lost reply')`:
- 4D-F1: an edit of only Expected back (and one of only a link) whose answer drops and whose
  read shows the old value: not "saved"; one whose read shows the new value: saved.
- 4D-F2: a half-written new injury survives "Entered in error" on a listed injury; an open Edit
  of another injury survives; an Edit of the injury marked ends; the record key survives (a
  retry sends the same `request_key`).
- 4D-F8: typing after pressing Save changes keeps the typing in the open edit; typing after
  Record injury opens an edit of the new injury holding the typing; an unchanged form is emptied
  as today; the ruled keyed paths keep their tests.

Negative control: the same cases fail against origin/main's `page.tsx` (recorded in the build PR).

## Size

About 60 to 100 changed lines in `page.tsx`; about 200 lines of tests.
