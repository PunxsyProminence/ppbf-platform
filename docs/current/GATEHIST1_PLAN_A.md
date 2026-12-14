# GATEHIST-1 PR a plan: an entry and its gate-history row save together

Lane GATEHIST-1 (App Overwatch, 2026-12-11), from the outside review REVIEW-3P.
Read-only plan; nothing is built until "OVERWATCH: GO".

## Finding, re-checked at origin/main 3cd90091

**12E-F11 (= 19C-F7)**: "Entry committed, then the gate-history write fails:
error shown, retry says already entered."

CONFIRMED (OBSERVED). `apps/web/src/server/pilot/competitionSafetyGates.ts` is
unchanged since fb5bbcdd, so the cited lines still hold:

- `:395-399` the doc comment: "If it fails after the entry committed, the
  caller gets the error -- loud rather than an entry whose gate history
  silently lacks its row."
- `:410-416` `withTransaction` runs lock, gates and `write(client)` and commits.
- `:425-427` after the commit, `await recordTrainingHoldEvaluation(evaluation)`
  for each collected row, through the pool, with no catch. A failure there
  throws out of `runCompetitionEntryUnderSafetyLock` after the entry row is
  committed.
- Both callers, `app/api/pilot/operations/external-competition/entries/route.ts:82`
  and `app/api/pilot/operations/wrestling-league/roster/route.ts:80`, return that
  error to the coach. A retry then reaches the duplicate-entry refusal
  ("This athlete is already entered in this competition.", entries route 409).
- `recordTrainingHoldEvaluation` (`:154-189`) reads the gate row through the
  pool (`getSafetyGateDefinition`, `safetyGateMatrix.ts:55`) and inserts through
  the pool (`recordSafetyGateEvaluation`, `safetyGateMatrix.ts:82-99`, which
  calls `query`, `db.ts:127`, a fresh pool connection). Neither takes a client.

## Fix (Overwatch ruling: one transaction)

One transaction is possible. The entry and its 'passed' row are written on
the same connection, so both commit or neither does.

In `runCompetitionEntryUnderSafetyLock`:

1. After gate 1 and before `BEGIN`, read the training_hold gate row through
   the pool once (same 42P01 tolerance as today: a gym without the safety-gate
   tables records nothing and still enters). This keeps the rule in the
   existing comment that nothing inside the transaction takes a second pool
   connection, and keeps a missing-table error out of the transaction, where
   it would abort it.
2. Inside the transaction, after `write(client)` returns, insert each
   collected evaluation on the transaction's client (only the 'passed' row
   reaches this point; a 'blocked' row always comes with a thrown refusal). If
   that insert fails, the transaction rolls back: no entry, an error, and the
   retry works.
3. Refusal path unchanged: when the transaction throws (a gate refusal, a
   duplicate entry, or now a failed history insert), the collected rows are
   written through the pool after the rollback, best effort and logged, and
   the original error is what the caller sees. A 'passed' row written that way
   keeps today's meaning ("the hold gate was checked and cleared", not "the
   entry went ahead", `:313-323`).
4. Rewrite the `:395-399` comment to say the row now commits with the entry.

Unchanged: every gate, its order, its check and its refusal text and status;
`assertAthleteMayBeEnteredInCompetition`; the 'blocked' rows; the routes (their
error handling needs no change: the failure is now a plain thrown error before
anything is saved).

## QUESTION FOR App Overwatch: may PR a add `safetyGateMatrix.ts` (optional client argument) to its allowlist?

Step 2 needs the evaluation insert to run on the transaction's client.
`recordSafetyGateEvaluation` (`safetyGateMatrix.ts:82`) only uses the pool,
and that file is not on this lane's allowlist.

- **A (recommended)**: add `apps/web/src/server/pilot/safetyGateMatrix.ts` to
  the allowlist for one change: an optional last argument `client?: PoolClient`
  on `recordSafetyGateEvaluation`, used instead of the pool when given (about 6
  lines, the same shape as `findContactEventBlockingHold(org, athlete, client?)`,
  `trainingHolds.ts:560-563`). The other three callers
  (`contactClearanceGate.ts:235,293`, `scheduler/route.ts:1242`) pass nothing
  and are unchanged. No open PR touches the file (checked every open PR's files).
- **B**: stay inside the allowlist and repeat the insert SQL in
  `competitionSafetyGates.ts`. Works, but is a second copy of the evaluation
  insert, which this module's own header warns against.

Checked, not answered in: docs/current/OWNER_DECISIONS.md, docs/current/CLOUD_LANE_RULES.md,
docs/content-review/w4-sizing/W4_SIZING.md, docs/research/, this lane's brief.

## Files (allowlist)

- `apps/web/src/server/pilot/competitionSafetyGates.ts`
- `apps/web/src/server/pilot/competitionSafetyGates.test.ts`
- `apps/web/src/server/pilot/competitionEntryRace.pg.test.ts`
- `apps/web/src/server/pilot/safetyGateMatrix.ts` (only with option A)

The entry routes are not touched. No migration, no route, no role or gate line.

## Named test

`cd apps/web && npx jest src/server/pilot/competitionEntryRace.pg.test.ts -t "gate-history write fails"`

New pg case, through the shipped entries and roster routes against embedded
Postgres: a trigger makes the `pilot.safety_gate_evaluations` insert fail; the
entry call errors and NO entry row exists; with the trigger dropped the retry
succeeds with exactly one entry and one 'passed' row. Unit cases in
`competitionSafetyGates.test.ts`: the event order becomes
`gate1, gate-row, begin, lock, hold-read, travel-read, insert, record, commit`;
a failing in-transaction record rolls back; the pre-migration and no-gate-row
cases still enter and record nothing.

Negative control: the new pg case run against origin/main's
`competitionSafetyGates.ts` fails (the entry row exists after the error and the
retry gets 409).

## Size

About 40-60 changed lines outside tests (competitionSafetyGates.ts, plus about
6 in safetyGateMatrix.ts with option A). One PR.
