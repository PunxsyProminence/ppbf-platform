# CONSENTFIX-1 plan: consent saved on the person the screen names, with the values it shows

Lane CONSENTFIX-1 (fix, plan first), started by App Overwatch on 2026-12-10.
Wrong-person saves are ruled must-fix: OD-2026-10-01-002 section 5, "The
cross-athlete draft bug", Jason: *"we need to fix this"*.

Two PRs. **PR a** (this plan): a consent or waiver record saved on the wrong
person, or with a value the screen does not show. **PR b**: consent screens'
words matched to what the gates enforce. PR b opens as its own draft PR with
its own plan and GO, after PR a merges; its findings are re-checked at the
origin/main of that day, not here.

## PR a: findings re-read at origin/main `10d44629` (OBSERVED, read in code)

### 3D-F2 `app/parent/consent/page.tsx`: confirmed

- `:67` `videoByAthlete` state; `:165` the grant sends
  `covers_video: videoByAthlete[athleteId] ?? true`.
- `:333-338` the "Include video" box is uncontrolled (`defaultChecked`); its
  `onChange` only writes the state.
- `:305` the box is rendered only while the guardian has not signed. Untick +
  Grant stores `false` in state; the card flips to signed and the box unmounts;
  Withdraw flips it back and the box remounts **ticked** (`defaultChecked`)
  while the state still holds `false`. Grant then sends `covers_video: false`
  under a ticked box.
- **Fix:** the box becomes controlled from the same state the send reads:
  `checked={videoByAthlete[item.athlete_id] ?? true}`. One source: the box
  shows exactly what Grant sends. Default stays ticked (unchanged).

### 8C-F4 `app/admin/athlete-consent/page.tsx`: confirmed

- `:91-100` one form's state: guardian, decision, covers video, public use,
  date, notes. `:151-166` `openRecorder` resets them all.
- `:642-646` the Guardian select's `onChange` sets only `selectedParentId`.
  Guardian A's decision, video, public use, date and notes stay in the form;
  `:735-737` Record sends them (`:275-288`) with `parent_id` = B.
- A carried-over Withdraw on B runs B's takedown: the route's withdrawal sweep,
  `app/api/pilot/admin/athlete-consent/route.ts:89-93`
  (`guardian_consent_withdrawn`, `publication_retracted_on_consent_withdrawal`).
- **Fix:** changing the Guardian select resets the paper decision to the same
  defaults `openRecorder` sets (grant, covers video ticked, public use
  unticked, no date, no notes) and clears the form error. One helper shared by
  `openRecorder` and the select, so the defaults have one copy. The defaults
  are the existing ones (`:93-97`, owner decision noted there; public-use box
  kept by the A-Q14 follow-up ruling, OWNER_DECISIONS line ~10544).

### 8C-F2 `app/admin/consent/page.tsx`: confirmed

- `:142-148` the waiver form's state (what was signed, who, capacity, date,
  version, status, notes); `:150-152` save state, `:152` `saved`.
- `:345-349` the Athlete select's `onChange` sets only `athleteId`.
  `:242-262` Record sends the typed form with `athlete_id` = the new athlete.
  `:268` "Recorded." is never cleared on a change of athlete, so A's message
  shows under B (`:486-491`).
- A save still in flight when the athlete changes also lands its message, and
  its reload (`:271`, `loadWaivers(athleteId)` with A's id), under B.
- **Fix:** changing the athlete resets the form to its initial values
  (general, empty signer, guardian, today, `v1`, signed, empty notes) and
  clears the save message and save error. The save result (message or error)
  is kept with the athlete it was for and shows only while that athlete is
  selected; the after-save reload runs only if that athlete is still selected.

### 8C-F3 `app/admin/consent/page.tsx`: confirmed

- `:188-216` `loadWaivers` writes `waivers`, `waiversError`, `waiversLoaded`
  with no check of which athlete the answer is for. `:224-228` the effect
  starts a read per athlete change.
- `:531-543` the register renders `waivers` under
  "Consent records for {the selected athlete}". From the change to B until B's
  read answers, A's rows show under B's name; if A's read answers after B's,
  A's rows stay under B for good. No request guard.
- **Fix:** each read carries a sequence number and the athlete it is for; an
  answer is applied only if it is the newest read and its athlete is still the
  selected one. The loaded rows are held with the athlete they belong to, and
  the register (rows, "Nothing filed yet", the error) renders only when that
  athlete is the selected one; between a change and its answer nothing from the
  previous athlete shows.

### Already fixed

None of the four. Checked at `10d44629` by reading the lines above; no merged
PR since the review's base touches these files (the review's base is this same
commit).

## What does not change

No route, role, gate, migration, takedown or publish rule. The three pages send
the same request shapes to the same routes; the only difference is which values
reach them after a change of person. Families see nothing new: on the guardian
page the box now shows what is sent. No new warning, block or confirmation.

## File allowlist (PR a)

- `apps/web/app/parent/consent/page.tsx`
- `apps/web/app/parent/consent/page.test.tsx`
- `apps/web/app/admin/athlete-consent/page.tsx`
- `apps/web/app/admin/athlete-consent/page.test.tsx`
- `apps/web/app/admin/consent/page.tsx`
- `apps/web/app/admin/consent/page.test.tsx`
- `docs/current/CONSENTFIX1_PLAN.md` (this file)

None is held by an open PR (open PRs at plan time: #2479, #2408, #2364, all
docs-only) or by WRONGREC-1's held list. No shared add-a-line file.

## Named test

`cd apps/web && npx jest app/parent/consent/page.test.tsx app/admin/athlete-consent/page.test.tsx app/admin/consent/page.test.tsx`

New cases, each watched failing on the origin/main page first:

1. parent: untick video, grant, withdraw, grant again: the box reads unticked
   and the POST carries `covers_video: false`; ticking it sends `true`.
2. athlete-consent: on guardian A set withdraw, untick video, date, notes;
   switch to B: the form reads the defaults, and Record posts B with
   `decision: grant`, `covers_video: true`, `public_use_allowed: false`, no date,
   no notes.
3. admin/consent: type a waiver for athlete A, switch to B: every field is back
   to its initial value and the button stays disabled until a signer is typed;
   A's "Recorded." does not show under B.
4. admin/consent: A's read held, switch to B; B answers, then A's late read
   answers: only B's rows show under B's name, before and after.

Plus `npm run typecheck` and eslint on the changed files.

## Size

About 60-90 changed lines outside tests (page code), about 150-250 in tests.
