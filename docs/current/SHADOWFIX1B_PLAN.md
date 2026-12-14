# SHADOWFIX-1 PR b plan: a hold-out waits for a running export, and the export list marks a boxer held out since (11F-F2)

Plan only. No code is written before a PR comment starting "OVERWATCH: GO".

- Brief: `docs/lane-briefs/WAVE5_2026-12-14.md`, section "SHADOWFIX-1", on branch `overwatch/lane-briefs` (rulings there are App Overwatch's technical rulings, not Jason's).
- Rules: `docs/current/CLOUD_LANE_RULES.md`; "Every lane" in `WAVE3_2026-12-13.md`; "Every lane, added" in `WAVE5_2026-12-14.md`.
- Re-read at origin/main `8b62a91c3990bb528232b770014d2e4a522ec084` (the brief's findings were read at `bbd316e0`). Paths are under `apps/web`. Labels: OBSERVED, INFERRED, UNVERIFIED.
- Not a W4 item (`W4_SIZING.md` has no match for 11F-F2). Opened from main separately from PR a, as the brief splits them; it shares no file with PR a.

## 11F-F2, part 1: a boxer held out while an export runs can land in that export's training part

**Confirmed at 8b62a91c (OBSERVED, by reading; the race itself is to be shown by the test below).**

- The export, `app/api/pilot/teach-shadow/training-exports/route.ts:84-93`: one REPEATABLE READ transaction; the snapshot is taken at the `pg_try_advisory_xact_lock(hashtext('pilot.teach_training_export'), hashtext(org))` select (`:88-92`, namespace at `:47`). The split is then read from that snapshot (`src/server/pilot/teachShadow/trainingExport.ts:340`, held-out test inside the take query; `splitOf`, `:140-141`).
- The hold-out, `src/server/pilot/calibration/gold.ts:797-834` (`holdOutBoxerGroup`): its own transaction, first write the insert into `pilot.teach_heldout_boxer_groups` (`:802-804`), then the take row locks (`:815-821`) and the gold tighten (`:822-829`). It takes no advisory lock. Its only caller is `app/api/pilot/calibration/held-out-boxers/route.ts:85`.
- So a hold-out that commits after the export's snapshot is not seen by the export: the boxer's takes are split `train`/`validation`, and the export commits them there. The export writes only its own rows, so REPEATABLE READ raises no serialization failure for it (INFERRED from `trainingExport.ts:437-454`: inserts into the two export tables only).

**Fix (per the ruling).**

- One definition of the lock: new `src/server/pilot/teachShadow/exportLock.ts` with the namespace and two functions, `tryTakeTrainingExportLock(client, org)` (the export's non-waiting `pg_try_advisory_xact_lock`) and `takeTrainingExportLock(client, org)` (the waiting `pg_advisory_xact_lock`), both on `(hashtext(namespace), hashtext(org))`. The route's `EXPORT_LOCK_NAMESPACE` and inline SQL move there; nothing else defines the key.
- `holdOutBoxerGroup` calls `takeTrainingExportLock` as the first statement of its transaction, before the insert. It waits for a running export of the same gym to commit or roll back, then holds the lock to its own commit, so an export cannot start while a hold-out is mid-way. Other gyms are not blocked (the org is in the key).
- Deadlock check (INFERRED, to be shown by the test): the export only ever *tries* the lock and never waits on it, so no cycle runs through it; the hold-out takes the advisory lock before any row lock, in one fixed order.
- The export's 409 must also be true when a hold-out holds the lock. Today's words, "An export is already running. Try again when it finishes." (`route.ts:48`), would be false then. See question Q1 for the words; the code `TEACH_TRAINING_EXPORT_BUSY` is unchanged. The per-process flag (`route.ts:51`, `:77-78`) is unchanged; it only ever means an export.
- Edge: an export that started before this deploy is not affected (the lock is transaction-scoped). A hold-out request now waits up to the length of a running export before it answers; the page already disables its buttons while a request is out (`app/teach-shadow/export/page.tsx:116`, `:236-268`).

## 11F-F2, part 2: a boxer held out after an export is not marked on the export list

**Confirmed at 8b62a91c (OBSERVED).** `listTrainingExports`, `trainingExport.ts:471-490`, returns two marks read now, `footage_withdrawn_since` and `no_longer_confirmed_adults_only` (`:477-478`); the GET passes them through (`route.ts:63-65`); the page shows them as two lines (`app/teach-shadow/export/page.tsx:210-211`). Nothing reads `teach_heldout_boxer_groups` there.

**Fix (per the ruling).**

- One more mark in the same query, read now like the other two, through the takes (no migration): `bool_or(i.split in ('train', 'validation') and t.capture_take_id is not null and exists (select 1 from pilot.teach_heldout_boxer_groups h where h.organization_id = t.organization_id and h.boxer_group_id in (t.fighter_1_boxer_group_id, t.fighter_2_boxer_group_id)))` as `held_out_since_in_training`. The test split does not count.
- "Since" holds without a time comparison (INFERRED): a boxer already held out when the export ran is split `test` (`splitOf`), so a train/validation item of a held-out boxer was held out afterwards, or in the race part 1 closes.
- Through the GET (`route.ts:58-66`, one field added) to the page: one more line in the same place and style as the two above it, `<p>{`Trained on a boxer held out since: ${yesNo(...)}`}</p>` (PROPOSED words, Q2).
- Known limit, said in the PR: if an item's take row is gone, its boxers cannot be read through the takes, so this mark cannot say yes for that item (the same `t.capture_take_id is not null` limit the adults-only mark has, `:478`). Checked after GO: a take row can go while its export item stays, because the item's key is `on delete set null (capture_take_id)` (`infra/azure/pilot_slice_postgres_teach_training_exports_migration.sql:343-345`). Such an item reads No for this mark.

## Who can

Held footage stays adults only, and only the gym admin exports or holds out (OD-2026-12-03-016): `route.ts:56` and `:76` (`requireRole(principal, ['organization_admin'])`) and `held-out-boxers/route.ts:47` and `:69` (`HELD_OUT_ROLES`) stay unchanged. No role, gate or permission line changes.

## Tests

Named pass/fail database tests, in `src/server/pilot/teachTrainingExport.pg.test.ts` (already in the `test:migrations` chain as `test:migrations:teach-training-export`, package.json:389; no new registration; the new `exportLock.ts` is under `src/server/pilot/`, which `scripts/ci-classify-paths.mjs` already routes to the pg suites, so no PG_SUITE_DEPENDENCIES line):

1. **Run at the same time, hold-out first.** Start `holdOutBoxerGroup` with a `recordWithin` that pauses until the test releases it (the hold-out is mid-transaction, after its first write). POST an export for the same gym meanwhile: 409 `TEACH_TRAINING_EXPORT_BUSY` with the new words, and no export row. Release; the hold-out commits. The next export puts that boxer's takes in `test` only. Negative control on origin/main: the POST answers 200 and puts the boxer's takes in `train` (the test fails).
2. **Export holding the lock, hold-out waits.** A second client opens a transaction and takes the export lock the way the route does (simulating a running export). `holdOutBoxerGroup` is called and is still pending after the lock is seen in `pg_locks` as waited on; it resolves only after that transaction commits. Negative control on origin/main: the hold-out resolves at once (the test fails).
3. **The mark.** An export with the boxer's take in `train`: mark false; hold the boxer out: mark true; an export where that boxer was already held out (take in `test` only): mark false; the other gym's exports are untouched. Negative control: the field does not exist on main (the test fails).

Unit tests updated in the same PR: `app/api/pilot/teach-shadow/training-exports/route.test.ts` (the new 409 words, the new field passed through), `app/teach-shadow/export/page.test.tsx` (the new line, Yes and No; the busy case's words at `:214`, `:488`).

## Every lane, added

- Reads: no new request. The existing list GET (`page.tsx:126-140`, on open and after an export or hold-out) gains one `exists` per export item against `teach_heldout_boxer_groups`' primary key `(organization_id, boxer_group_id)`. Nothing on screen changes while it runs.
- A failed list read already clears the list and shows the error (`page.tsx:132-133`, `:201`): no old list stays, so the new mark never stands on a failed read.
- After a 5xx or dropped connection on the hold-out POST, the result is not known. The page today says the refusal it was given (`page.tsx:179-181`, then no re-read). That is outside this finding; I name it, do not fix it here, and ask in Q3.

## Allowlist and size

| File | Change | About |
|---|---|---|
| `src/server/pilot/teachShadow/exportLock.ts` | new: the one lock definition | +25 |
| `app/api/pilot/teach-shadow/training-exports/route.ts` | use the shared lock; 409 words; one field | +5 / -6 |
| `src/server/pilot/calibration/gold.ts` | take the lock first in `holdOutBoxerGroup` | +6 |
| `src/server/pilot/teachShadow/trainingExport.ts` | the mark in the list query and type | +8 / -1 |
| `app/teach-shadow/export/page.tsx` | type field and one line | +2 |
| `src/server/pilot/teachTrainingExport.pg.test.ts` | three cases | test |
| `app/api/pilot/teach-shadow/training-exports/route.test.ts` | words, field | test |
| `app/teach-shadow/export/page.test.tsx` | the line; busy words | test |
| `docs/current/SHADOWFIX1B_PLAN.md` | this plan | doc |

About 50 changed lines outside tests. MIGRATIONS: NONE.

## Collisions

Checked 2026-12-14 against the files of all 13 open PRs (`gh api` pulls and pulls/N/files): none touches any file above.

## CAN / CAN'T / NOT SURE

- Unit tests here: CAN after `npm ci`. `npm test` in full is OOM-killed here (kernel); I run by path.
- The pg suite here: NOT SURE (no Postgres server in this container per the kernel; `embedded-postgres` not installed yet). Smallest test, first after GO: `npm ci`, then run `teachTrainingExport.pg.test.ts` as it is on main. If it cannot run, I say so and the negative controls rest on CI's migration gate.

## Questions

QUESTION FOR App Overwatch: Q1, the export's 409 words when a hold-out holds the lock.
- A (Recommended): "An export or a hold-out is running. Try again when it finishes." One sentence true in both cases; same code.
- B: two answers, "An export is already running..." and "A boxer is being held out. Try again in a moment.", which needs the hold-out to say it holds the lock (a second lock check or a lock table read) - more code.
Plain English: today the message says an export is running; after this change a hold-out can be the reason, so the words must cover both.

QUESTION FOR App Overwatch: Q2, the new line's words.
- A (Recommended): "Trained on a boxer held out since: Yes/No" - the same "<what>: Yes/No" form as the two lines above it.
- B: "A boxer held out since is in train or validation: Yes/No".

QUESTION FOR App Overwatch: Q3, the hold-out's lost reply (`page.tsx:179-181`).
- A (Recommended): out of scope here; leave it to a later item.
- B: fix it in this PR: after a 5xx or dropped connection, say the hold-out is not known, re-read the held-out list and say what it shows (about +10 lines on the page and its test).

Checked, not answered in: `docs/current/OWNER_DECISIONS.md` (OD-2026-12-03-016 covers who, not these words), `docs/research/` (grep "held out since", "hold-out"), `docs/content-review/w4-sizing/W4_SIZING.md`, the brief, this PR's comments (none yet).
