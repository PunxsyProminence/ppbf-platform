# HALFSAVE-1 PR b plan: a removal names its photo; a failed bootstrap leaves nothing

PR a (14F-F8, 5B-F4) merged as #2635 (`d6cfa1eb`). The lane plan is
`docs/current/HALFSAVE1_PLAN.md`. This is PR b, as Overwatch answered on #2635:
- Q1 A: the member's screen sends the photo version, so `profile/me`,
  `profileClient.ts` and the removal hunk of `ProfileSettings.tsx` join the
  allowlist.
- Q2 A: `calibration/projects.ts` joins the allowlist, with an optional client.

Paths are under `apps/web/`. Labels: OBSERVED (file:line at `d6cfa1eb`),
INFERRED.

## Findings at origin/main d6cfa1eb

None of the cited files has changed since the lane plan read them at `53cb9e52`:
`git diff 53cb9e5 d6cfa1e` over them is empty.

| Finding | At d6cfa1eb | Evidence (OBSERVED) |
|---|---|---|
| 14C-F9 | CONFIRMED | `app/api/pilot/profile/photo/route.ts:160-167`: DELETE reads the profile, deletes the blob, then runs `clearPhoto` unguarded. The path is account-stable (`route.ts:82-86`; `profilePhotoPolicy.ts:141` `generatedFileName: 'portrait'`), so a replacement uploaded at the same moment is the file deleted. The screen sends a bare DELETE (`components/ProfileSettings.tsx:177-180`), and `profile/me` gives it no version (`app/api/pilot/profile/me/route.ts` settings block). |
| 19I-F5 | CONFIRMED | `src/server/pilot/calibration/bootstrap.ts:401-407` inserts the study. `:428-436` and `:452-471` throw and leave it. `calibration/projects.ts:155`, `:378` take no client. `writePilotAuditEvent(event, client?)` already does (`audit.ts:26`). |

## The fix

### 14C-F9: the removal names the photo it removes

**`profile/me` GET.** `settings` gains `photo_version`. Its value is the
member's own `photo_uploaded_at` as text (`profileDb.ts:115-122` reads it as
text: "the exact microsecond-precision value IS the photograph's identity"), or
null when there is no photo. It covers the caller's own row only; the route
takes no account id.

**`profileClient.ts`.** The settings type gains `photo_version: string | null`.

**`ProfileSettings.tsx`, removal hunk only.** Remove sends
`{ photo_version }` as it was last loaded. A 409 shows "A newer photo replaced
that one. Look again before removing." and reloads.

**`profile/photo` DELETE:**
- `photo_version` is required: a missing or non-string one gets 400 and
  nothing is deleted.
- The route reads the row. If it names no photo, or another version, the
  answer is 409, and nothing is deleted or written.
- Otherwise `clearPhoto(org, me, 'removed', me, undefined, version, sha256)`
  runs with the version and sha256 just read. These are the guards the review
  paths already use (`profileDb.ts:584-611`). If it returns false (replaced in
  between), the answer is 409 and nothing is deleted.
- **The blob is deleted only after that guarded clear succeeds.** Today the
  blob goes first, and that is the defect.
- The audit row (`photo_removed_by_self`) is written as today, on a removal
  that happened.

`clearPhoto` and `profileDb.ts` are unchanged; the guards exist.

**One race stays (INFERRED from the order of writes).** An upload writes its
blob before its row (`route.ts:97-105`). A removal landing between those two
steps clears the old row, then deletes the new blob, and the upload's
`setPhoto` then names a missing file. The member sees no photo, not a wrong
one, and no unreviewed bytes are left. Closing it needs the upload path, which
is not in this finding.

### 19I-F5: a failed bootstrap leaves no study

**`calibration/projects.ts`.** `createCalibrationProject(input, client?)` and
`createCalibrationClip(input, client?)` run their INSERT on the given client.
With no client they use the pool, as today, for every other caller: the
calibration projects and clips routes.

**`bootstrap.ts`.**
- Unchanged before the transaction: the creator and source checks, and the
  role read.
- One `withTransaction` (`db.ts:173`) covers four writes:
  - the study insert;
  - its audit row (`writePilotAuditEvent(..., client)`);
  - the clip insert;
  - the clip's audit row.
- The audit rows have the same fields as today.
- Any failure rolls back all four, and the error says nothing was left behind.
- The "still exists ... Re-run with a different --project-name" wording goes.
- The comments that say the writes cannot share a transaction are corrected.

`assertVideoClippable` still reads on the pool: it reads committed video rows
that this transaction does not write.

**The script.** `scripts/pilot-bootstrap-calibration-clip.ts` is unchanged; it
already reports any throw as FAIL.

## Files and size

**14C-F9:**
- `app/api/pilot/profile/photo/route.ts`
- `app/api/pilot/profile/me/route.ts`
- `components/profileClient.ts`
- `components/ProfileSettings.tsx` (removal hunk)

**19I-F5:**
- `src/server/pilot/calibration/bootstrap.ts`
- `src/server/pilot/calibration/projects.ts`

**Tests:**
- `app/api/pilot/profile/photo/route.test.ts`
- `app/api/pilot/profile/me/route.test.ts`
- `src/server/pilot/calibrationBootstrap.pg.test.ts`
- `src/server/pilot/calibration/bootstrap.test.ts`
- a ProfileSettings removal test

**Estimated size outside tests:** about 140 lines, of which about 60 are the
corrected comments in `bootstrap.ts`.

**Collisions:**
- No open PR touches these files: the file lists of all 36 open PRs were read
  on 2026-12-12.
- No other lane in the brief holds them.

## Named tests and negative control

**Named test:**
```
cd apps/web && npx jest app/api/pilot/profile/photo/route.test.ts app/api/pilot/profile/me/route.test.ts src/server/pilot/calibration/bootstrap.test.ts
```
plus `npm run test:migrations:calibration-bootstrap`. Real Postgres runs in
this container.

**New cases:**
- a removal naming a replaced version gets 409 and deletes nothing;
- the blob is deleted only after the guarded clear;
- a removal with no version gets 400;
- `profile/me` returns the member's own `photo_version`;
- the bootstrap leaves no study and no audit row when the clip is refused, and
  none when the clip's audit write fails (a real database refusal).

**Negative control:** the same cases fail against origin/main's source.

## Rules that stay
- Roles, readers, gates and consent rules are unchanged.
- Payments are untouched.
- No new warnings, and no AI.
- Audit rows are unchanged, apart from the two points in Q4.

## Question
QUESTION FOR App Overwatch, Q4: two audit points in 14C-F9.

**(1) A blob deletion that fails after the guarded clear.**
- **Recommended A:** answer 200 (the photo is no longer named or served). The
  audit row carries `photo_bytes_deleted: false`, which is the upload route's
  own precedent (`previous_photo_deleted`, `route.ts:107-131`), so the leftover
  file can be found.
- **B:** answer 500 with a log line only. The row is already cleared, so the
  file is then named nowhere.

**(2) A removal when no photo is on file** (or the named one was replaced).
- **Recommended A:** 409 and no audit row, since nothing was removed.
- **B:** keep today's behaviour, where a DELETE with no photo still writes
  `photo_removed_by_self`.
