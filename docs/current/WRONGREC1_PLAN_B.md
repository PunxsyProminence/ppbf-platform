STATUS: WAITING-FOR-OVERWATCH

# WRONGREC-1, PR b plan: a late answer for the previous person used by a write

```text
SESSION: WRONGREC-1 PR b (claude/wrongrec1-pr-b-floor)
MIGRATIONS: NONE
STACKED ON: NONE (PR a merged as b6b71cae)
CONTESTED: NONE (open PRs #2539, #2479, #2408, #2364 hold none of the files below; read with gh api on 2026-12-10)
SCOPE: OD-2026-10-01-002 section 5, "The cross-athlete draft bug", Jason: "we need to fix this"; App Overwatch lane brief WRONGREC-1 of 2026-12-10, PR b
```

Ruling this rests on: OD-2026-10-01-002 section 5 (Jason: *"we need to fix this"*). The video-compliance queue's playback consent check is OD-2026-10-05-016 (option B). Its consent-check rule stays as ruled; this PR only changes which child it is checked for. Checked, no ruling found that keeps a read across a change of person: `docs/current/OWNER_DECISIONS.md` on main 95d8be2 (searched "floor hours", "activity_log_adjust", "floor plan", "floor groups", "video-compliance", "ATHLETE_MISMATCH", "filmed athlete"), this brief, Overwatch's comments on #2537.

Base: origin/main `95d8be2`. The outside review read `10d4462`. Since then, #2537 (PR a) and #2538 (CONSENTFIX-1 plan) merged, and neither touches these files. Nothing is dropped. Each finding below was re-read in code at `95d8be2` (OBSERVED = read in code, file:line; not run). All paths are under `apps/web/`.

## Findings, confirmed at origin/main 95d8be2

- **9A-F1 (= 14F-F1)**, OBSERVED.
  - `app/admin/floor-hours/page.tsx:178-205`: `loadPerson` keeps whatever answer comes back last. It is not checked against the person who is open now.
  - `:207-214`: `openPerson` switches the heading at once (`:378`, "Sessions for {name}") and does not clear `activities`.
  - Result: when A's read lands after B was opened, A's sessions show under "Sessions for B". Each row's "Correct this session" (`:504`) and `fileCorrection` (`:225-281`) then post A's `activity_id`, so the correction is saved on A's session while the screen says B.
  - "Open sessions" (`:362`) is not held while a correction is out. A correction's own re-read (`:274`, `loadPerson(row.person_account_id, …)`) can therefore land under the next person. So can its "Correction recorded" notice.
  - A failed late read sets "unavailable" under the new person.
  - Server: `src/server/pilot/floorHours.ts:64-83` inserts the adjustment by `activity_id` alone. The route (`app/api/pilot/admin/floor-hours/route.ts:76-92`) takes no person, so nothing ties the correction to the person the operator is looking at.
- **13F-F1**, OBSERVED.
  - `app/coach/floor-groups/page.tsx:68-81`: `reloadGroups` sets `groups` from whatever plan's answer comes back last. A failed read for the old plan also marks the new one unreadable.
  - The plan picker (`:250-257`) is not held while a write is out. `handlePlace`/`handleRemove` (`:163-181`) then `setGroups(result.groups)` for the plan the write was for, under whichever plan is now picked.
  - So plan A's groups show under plan B. Remove (`:350`) posts `plan_id: B` with an athlete from A's list, and Add group's station order (`:156`, `groups.length + 1`) counts A's groups for B.
  - Server: `src/server/pilot/floorGroups.ts:191-202` `removeAthlete` deletes by plan and athlete only. If that athlete is also placed in plan B, a Remove pressed on A's stale card takes them out of B.
  - `placeAthlete` already refuses a group that is not in the plan (`:165-170`), so Place is bound on the server.
- **10B-F1**, OBSERVED.
  - `app/api/pilot/admin/video-compliance/route.ts:149-196`: each queue item names `publication.athlete_id` (`:153`, `:181-182`) and mints playback under that athlete's consent (`:174`). It never reads the athlete the video session is attributed to.
  - A publication drafted before create began refusing a mismatch (the route's own comment at `:430-432`, f8729bf4) can name child A on child B's video. The queue then plays B's footage under A's name and A's consent label.
  - Approve already refuses that row (`:434-436`, `VIDEO_ATHLETE_MISMATCH`), so nothing is published. But the reviewer is shown, and plays, footage under the wrong child's name and consent.

## The fix, per finding

One rule, the PR a rule: a read is held with the person (or plan) it was asked for, and an answer for one no longer open is dropped, whether it is a success or a failure. A write for the previous person cannot land under the next one: the switch is held while the write is out. That is the same hold Overwatch accepted in PR a for the competition switch and the capture picker. No save changes its route or meaning.

- **9A-F1** floor-hours page:
  - A ref holds the open person and activity, set in `openPerson`/`openActivity`.
  - `loadPerson` drops an answer (rows, trail, "unavailable") whose person or activity is not the one open now.
  - `openPerson` clears `activities` with the state it already resets.
  - "Open sessions" is `disabled={busy}`, so a correction's notice and re-read always land under the person it was for.
  - The correction POST also sends `person_account_id` (see the server binding below).
- **13F-F1** floor-groups page:
  - A ref holds the picked plan.
  - `reloadGroups` drops an answer, or a failure, for a plan no longer picked.
  - The plan picker is `disabled={busy}`, so a place, remove or add-group answer always lands under its own plan.
  - Remove also sends the member's `group_id` (see the server binding below).
- **10B-F1** video-compliance route, queue items only:
  - When the video session names an athlete who differs from the one the publication names, the item names the filmed athlete (`athlete_id`, `athlete_name`) and playback is minted under the filmed athlete's consent (OD-2026-10-05-016's check, applied to the child on screen).
  - When the two agree, or the video names nobody, nothing changes.
  - Approve still refuses the mismatch with its existing words, so the reviewer can still reject or send it back.
  - No page change and no new text. It holds whether or not such rows exist.
  - The drafts, published and retracted lists carry no playback and are unchanged.

**Server binding (question below; A recommended).**
- floor-hours: the POST takes an optional `person_account_id`. When given, `recordActivityAdjustment` inserts only if the activity is that person's (`insert … select … where exists (pilot.activity_log … person_account_id = $n)`); otherwise it refuses with the route's existing error path. *Built as:* a read before the insert, through `pilot.v_activity_effective_minutes` (the view the screen lists a person's sessions from), refused with 409 `ACTIVITY_PERSON_MISMATCH`. The raw table is not read, because the CT-13 guard (`attendancePrecedence.test.ts`) refuses a new reader of it.
- floor-groups: `remove` takes an optional `group_id`. When given, the delete matches only that group of that plan, and nothing deleted answers the route's existing `hiddenNotFound()`.
- Both are optional, so every existing caller's save keeps its meaning.

**Late answers.** No new text. A late read is dropped. A late write cannot cross people because the switch is held while it is out. So the ruled "previous athlete" line (OD-2026-10-01-003 item 3) is not needed here. Floor-hours people include adults, so that line would not fit them anyway.

Not changed: no role, gate (`requireRole`/`allowedRoles` lines untouched), reader, new route or migration. No new warning. Nothing new for athletes or families to see. No AI. The training export filter is not touched.

## File allowlist, PR b (all under `apps/web/`)

Source: `app/admin/floor-hours/page.tsx`, `app/coach/floor-groups/page.tsx`, `app/api/pilot/admin/video-compliance/route.ts`. With A: also `src/server/pilot/floorHours.ts`, `app/api/pilot/admin/floor-hours/route.ts`, `src/server/pilot/floorGroups.ts`, `app/api/pilot/coach/floor-groups/route.ts`.

Tests (cases added, titles start `WRONGREC-1 PR b`): `app/admin/floor-hours/page.test.tsx`, `app/coach/floor-groups/page.test.tsx`, `app/api/pilot/admin/video-compliance/route.test.ts`. With A: also `app/api/pilot/coach/floor-groups/route.test.ts`, `src/server/pilot/floorHours.pg.test.ts`, `src/server/pilot/floorGroups.pg.test.ts` (pg cases; these run in CI's pg job).

Plan file: `docs/current/WRONGREC1_PLAN_B.md` (this text).

## Named test

`cd apps/web && npx jest -t "WRONGREC-1 PR b" app/admin/floor-hours/page.test.tsx app/coach/floor-groups/page.test.tsx app/api/pilot/admin/video-compliance/route.test.ts` (plus `app/api/pilot/coach/floor-groups/route.test.ts` with A). PASS = every `WRONGREC-1 PR b` case passes:
- (floor-hours) A's read held until B is open never shows under B, a correction is never posted with A's activity while B is open, a late failed read is dropped, and "Open sessions" is held while a correction is out.
- (floor-groups) plan A's late groups and a late failure never show under plan B, Remove and Add group never act on B with A's list, and the picker is held while a write is out.
- (video-compliance) a mismatched row names the filmed athlete and mints under the filmed athlete's id; a matching row is unchanged.

Negative control: the same cases run against the origin/main source of the touched files must fail; recorded in the PR. The pg cases with A are run by CI's pg job.

## Size

Estimated 90-140 changed lines outside tests (floor-hours page ~30, floor-groups page ~30, video-compliance route ~20; with A, server and routes ~35). Tests about 300 lines. Under the 400-line rule.

## Questions

QUESTION FOR App Overwatch: Should PR b also bind the two writes on the server (floor-hours correction to the person, floor-groups remove to the group), or fix the screens only?
- **A (recommended): screens plus the server binding.** The brief cites `floorHours.ts:62-79` and `floorGroups.ts:196-201` and says "on the server check the record belongs to the person the request names where a check is missing". Both inputs are optional, so old callers keep their meaning. The only new behaviour is refusing a wrong-person write, which the brief allows. Adds four files: two server modules and two routes. These are body fields on existing routes: no new route, no permission line.
- **B: screens only.** The screen guards above close every path the findings describe. The server keeps taking a correction by activity id and a remove by plan and athlete, as today.

Plain English: A adds a second lock on the server, so even a stale screen cannot save a correction on the wrong person's session or remove someone from the wrong group. B relies on the screen fix alone.

Checked, not answered in: OWNER_DECISIONS on main 95d8be2, the WRONGREC-1 brief, Overwatch's comments on #2537.

ACK PROCEDURE 2026-11-24
