# HOLDFORM-1 PR c plan: contact cap and minor limits after a lost reply; two return plans at once

Lane HOLDFORM-1 (App Overwatch wave 3 brief, 2026-12-13). PR a (#2716) and PR b (#2732) merged.
PR c is the last two items. All line numbers were read at origin/main `bbd316e` (the merge of
#2732), OBSERVED with `sed -n` / `grep -n`. Neither item has a ruling in
`docs/current/OWNER_DECISIONS.md` (grep for contact cap, minor limit, return-to-training, rtt,
unlinked, 5B-F5, 20G-F6).

## Findings, re-checked at main

### 5B-F5: a lost reply on a contact cap or minor limit says "Nothing changed". CONFIRMED

- `components/ContactCapPanel.tsx:198`: when the save's connection fails, the panel says "The cap
  was not saved — the connection failed. Nothing changed." It does not read again.
- `components/MinorLimitsPanel.tsx:315`: the same line for a limit.
- The cap server function (`src/server/pilot/athleteContactCaps.ts:196-210`, `setContactCap`, insert
  at :210) appends a row on every save ("Appends; never edits a past row", :197). So does the limit
  function (`src/server/pilot/athleteMinorLimits.ts:293-296`, `setMinorLimit`). So when the lost
  save did land, the retry the line invites adds a second, identical history row. The value in
  force is the same either way.

**Fix (client only; see the question in the PR).** On a connection failure each panel reads again,
then says what the record shows. It never says "Nothing changed" or "not saved" on a guess. The
three cases:

- **The cap or limit in force equals what was sent.** The line: "The connection dropped, and the
  screen checked again: the cap in force is the one you sent." The form is filled from the record
  as after a normal save, and no retry is invited. The line does not claim this press set it: it
  may already have been in force, or another coach may have set it.
- **It differs.** The line: "The connection dropped, and the screen checked again: the cap in force
  is not the one you sent. It is shown above." The coach's typed values stay in the form, so
  pressing again is their choice. Today `read()` refills the form (`ContactCapPanel.tsx:134`,
  `MinorLimitsPanel.tsx:227`), so this re-read shows the record without filling the form.
- **The read fails.** The line: "The connection dropped. It is not known whether the cap saved, and
  the screen could not check. Check again before you save it again." The typed values stay.

The limit lines say "limit" in place of "cap". Equality is judged the way the server stores the
values:
- the cap: the stage, the count and the trimmed note (`athleteContactCaps.ts:203`);
- a limit: the number, or the trimmed text for supervision, plus the trimmed note
  (`athleteMinorLimits.ts:300`, :308). A Clear is equal when nothing is in force.

On the cap panel, when the record was read (equal or different), the panel calls `onSaved` as after
a save. On Sparring and Limits that is `capSaved`, which makes the page and the limits panel read
the cap again (`app/coach/sparring-exposure/page.tsx:829-834`), so no other view keeps an older cap.

The limit in force is exactly as it is today in every case: the server, its history rows and the
sparring check that reads the cap are untouched.

### 20G-F6: two coaches starting a return plan at once leave an extra, unlinked plan. CONFIRMED

`app/api/pilot/coach/return-to-training/route.ts:176-234`, `create_plan`, runs in four steps, each
a separate write:
1. It reads the injury and refuses if it is already linked (:179-182).
2. It inserts the plan (:198, `createReturnToTrainingPlan`, `src/server/pilot/safetyFlags.ts:372-402`,
   a plain `queryOne`).
3. It writes the audit row (:214).
4. It links (:228, `linkInjuryToPlan`, `src/server/pilot/athleteInjuries.ts:464-500`, which locks the
   injury row and is guarded by `linked_rtt_plan_id is null`).

When two coaches start at once, both pass step 1 and both insert a plan; the second link gets a 409.
The doc comment at `athleteInjuries.ts:454-462` says so: "its plan stays unlinked". The page then
lists it under "not linked to an injury" (`components/ReturnPlanBlock.tsx:344-349`).

**Fix.** One new server function in `athleteInjuries.ts`, `createPlanLinkedToInjury`. It runs one
`withTransaction`:
1. It locks the injury row (`selectInjury(client, ..., true)`, the lock `linkInjuryToPlan` takes).
2. If the injury is already linked, it throws the existing
   `ConflictError('This injury already has a return-to-training plan.', 'RTT_PLAN_ALREADY_LINKED')`
   before any write.
3. It runs the same plan check `linkInjuryToPlan` runs (`assertLinksBelongToAthlete`).
4. It inserts the plan through `createReturnToTrainingPlan`, which gains an optional transaction
   client. Its other callers are unchanged.
5. It writes the same audit row on the same client. `writePilotAuditEvent` already takes one
   (`src/server/pilot/audit.ts:26`).
6. It links with the same guarded update.

Either the plan, its audit row and its link all exist, or nothing was written. Today's comment at
route.ts:212-213 ("a link that fails must not leave a health record with no audit row") still
holds, more strictly. The route's `create_plan` calls the new function in place of its steps 2 to 4.
Its earlier read (step 1) and input checks stay.

The second coach gets the 409 with the existing words, which `ReturnPlanBlock` shows as a refusal
(:251-257). The page then reads the injuries again (:349). The injury now carries the first coach's
plan, so its return plan block shows that plan. That is how the second coach "is told a plan was
already started and is shown it". No client file changes for this item. `linkInjuryToPlan` stays
for the other link paths.

`createReturnToTrainingPlan`'s callers are checked with `grep` in the build. The plan id stays a
random UUID, made the same way. No new lock: the injury row is locked first, then the plan is
inserted, the same order as the link today. No migration: the existing columns and guard are
enough.

## Not changed

- No migration, role, gate or reader. `requireRole(principal, [...SHADOW_PHI_ROLES])` stays at
  route.ts:170. No consent rule changes.
- The audit row has the same event type, entity, id and details.
- No new warning beyond the reworded lost-reply lines, no new outgoing message, and no AI.
- Existing button and text classes only.
- `ConflictError`, `jsonError` and the shared error shape are not touched.

## File allowlist

Source files (5):
- `apps/web/components/ContactCapPanel.tsx`
- `apps/web/components/MinorLimitsPanel.tsx`
- `apps/web/app/api/pilot/coach/return-to-training/route.ts`
- `apps/web/src/server/pilot/athleteInjuries.ts`
- `apps/web/src/server/pilot/safetyFlags.ts`

Test files:
- `apps/web/components/ContactCapPanel.test.tsx`
- `apps/web/components/MinorLimitsPanel.test.tsx`
- `apps/web/app/api/pilot/coach/return-to-training/route.test.ts`
- `apps/web/src/server/pilot/athleteInjuries.pg.test.ts`

Plus this plan file. No new shared file, so `scripts/ci-classify-paths.mjs` is unchanged. Every
open PR's files were checked on 2026-12-14: none touch these files or `ReturnPlanBlock.tsx`.

## Test

**Pass/fail (local):**

```
cd apps/web && npx jest components/ContactCapPanel components/MinorLimitsPanel app/api/pilot/coach/return-to-training
```

- Each panel has three lost-reply cases (equal, different, read fails). The words are checked,
  "Nothing changed" is checked to be absent, the form is checked as kept or refilled, and so is
  whether `onSaved` was called.
- The route's `create_plan` calls the one transactional function and nothing else that writes. A
  409 from it comes back as the 409 with the same words and code.

**Pass/fail (CI pg shard):** `athleteInjuries.pg.test.ts`.
- Two `createPlanLinkedToInjury` calls run at once on one injury. Exactly one plan exists for the
  athlete, and it is the linked one. The other call gets `RTT_PLAN_ALREADY_LINKED`. There is
  exactly one `create` audit row for `return_to_training_plan`.
- A refusal on an already-linked injury writes no plan and no audit row.

This suite cannot run in this sandbox (no Postgres); CI's pg shard runs it.

**Negative control:**
- The jest cases run against origin/main's sources and fail.
- The pg case is pushed first, against a stand-in that does today's separate steps, so CI's pg
  shard is seen red. Then the fix is pushed and the same test is seen green.

## Size

About 150 to 200 changed lines outside tests across the five source files.

## After GO (OVERWATCH comment 7684255905)

- Question A: option 1, screen only. No server dedupe, no request key.
- 5B-F5: a server error (500 and up), or a success that comes back unreadable, is read again like a
  dropped connection. A refusal the server explains (400 to 499) keeps its own words.
- 20G-F6: the second coach's typing must stay until they leave it. On main it did not: the page keys
  each return plan block by its plan id (`app/coach/athlete-safety/page.tsx:861`). When the re-read
  after the refusal shows the first coach's plan, the block remounts and its draft is gone. So the
  page now holds a refused start's typing for each injury of the athlete on screen. It is dropped when
  the athlete changes. The block shows that typing under the plan that won, in the same fields,
  with no Save button and a "Clear what I typed" button.
- Added to the allowlist for that point: `apps/web/components/ReturnPlanBlock.tsx`,
  `apps/web/app/coach/athlete-safety/page.tsx` and its `page.test.tsx`. No open PR touches them.

## Added by OVERWATCH (comment 7684722402): 36-F6

- **What went wrong on main.** A coach records one injury, then changes the fields while it is
  still saving. When the save lands, `setEditing(savedId)` turns the form into an edit of the first
  injury, and the next press overwrites every field of that record.
- **Fix.** In `app/coach/athlete-safety/page.tsx`, the injury form's fields are locked while its save
  is out:
  - `field()` sets `disabled: busy` and ignores a change event while `busy`;
  - Expected back keeps its plan lock after the spread;
  - the return-plan select's own `onChange` has the same guard.
- **Removed, because they can no longer happen:**
  - on a save that answers: the three "typed after the press" endings, including the
    `setEditing(savedId)` that made a new entry an edit by itself;
  - on a lost reply that the re-read shows saved: the no-key "kept as an edit" ending;
  - their four line constants.
- **Kept:** the keyed `savedLine` endings. They judge an entry against the form as it stands now
  (the REUSED refusal, a lost reply read as saved, and `load()`'s landed press). The form can still
  change between two presses of one entry after a lost reply, while nothing is out.

## Added by OVERWATCH (comment 7684767143): after a failed second read; lock order

- **The cap or limit after a failed second read** (`ContactCapPanel.tsx`, `MinorLimitsPanel.tsx`).
  Only when a save had no clear answer and the read after it failed too:
  - the cap on screen is introduced as "As last read, before your save:", or "When last read,
    before your save, no cap was set." takes the place of "No cap set."; the limits panel does the
    same with "limit", only in the section of the limit type that was sent;
  - a Check again button under "Check the cap (limit) before you save it again" runs the same read
    again. It never refills the form, so what was typed stays. A good read (Check again, or any
    later read) clears the old-value words and the button;
  - the cap panel calls `onSaved` when that read fails too, so Sparring and Limits reads the cap
    for itself, and so does each Check again (it is the same read, whatever it finds). The limits
    panel has no `onSaved`, as on main.
- **Lock order** (`createPlanLinkedToInjury`). It reads the injury's athlete unlocked, locks the
  athlete (`assertLiveAthlete`, for share), then the injury row, as `updateInjury` does. A deleted
  athlete gets the same "Injury record not found."
- **`page.test.tsx`:** the refused-start test keeps its case (a plan left unlinked from before this
  change is still named) with a comment and title that no longer describe the old route.
