# HALFSAVE-1 PR c plan: an email alert never goes twice and never vanishes

PR a merged as #2635 and PR b as #2659. The lane plan is
`docs/current/HALFSAVE1_PLAN.md`. This is PR c, 19F-F1, as Overwatch answered
on #2635:
- **Q3 A:** "PR c records the state: status `unsure` in the send log, never
  resent or re-offered, and a log line with the send id only. The staff view
  becomes its own lane later."

Paths are under `apps/web/` unless they start with `infra/` or `.github/`.
Labels: OBSERVED (file:line at `770955c`), INFERRED.

## Finding at origin/main 770955c: CONFIRMED

None of the cited files has changed since the lane plan read them at
`53cb9e52`: `git diff 53cb9e5 770955c` over `emailAlertSender.ts`,
`emailAlertQueue.ts` and the send log migration is empty. No later migration
alters `pilot.email_alert_sends`.

**Where it can go twice (OBSERVED):**
- **Lease recovery.** `src/server/pilot/emailAlertQueue.ts:212-226` puts
  every `sending` row whose lease ran out back to `queued`, or to `failed` on
  try 5. It does this whether or not that claim's Graph call ran, so a send
  cut off after Graph took it is sent again.
- **Retried failures.** `src/server/pilot/emailAlertSender.ts:301-316`
  re-queues a Graph timeout, network error or 5xx that came after the call
  started. Graph may already have taken the mail.
- **The code says so itself.** `emailAlertSender.ts:15-16` and
  `infra/azure/pilot_slice_postgres_email_alert_sends_migration.sql:46-51`
  both list these as known second sends.

**No provider key.** Microsoft Graph `sendMail` has no idempotency key. It
documents only the `Authorization` and `Content-Type` request headers (doc
source, "Request headers":
https://github.com/microsoftgraph/microsoft-graph-docs-contrib/blob/main/api-reference/v1.0/api/user-sendmail.md;
rendered at https://learn.microsoft.com/en-us/graph/api/user-sendmail?view=graph-rest-1.0,
which is not reachable from this container). So the fix is claim before send.

## The fix

### Migration `email-alert-send-started`

New file `infra/azure/pilot_slice_postgres_email_alert_send_started_migration.sql`.
It is idempotent: `add column if not exists`, and each named CHECK is dropped
if it exists, then added.
- **New column:** `send_started_at timestamptz null` on
  `pilot.email_alert_sends`. It holds the moment this claim was cleared to
  call Graph.
- **Status CHECK** (`pilot_email_alert_send_status_check`) gains a sixth value,
  `unsure`: the claim may have reached Graph and is not known to have sent.
- **Finished CHECK** (`pilot_email_alert_send_finished_check`) counts `unsure`
  as finished, alongside `sent`, `skipped` and `failed`.
- **New CHECK** (`pilot_email_alert_send_queued_unstarted_check`): a queued
  row carries no `send_started_at`.
- **No address column, no content,** and no new person data. A row still
  holds who, when, which event and its state.

**Runner.** `scripts/pilot-apply-email-alert-send-started-migration.mjs`, on
the shape of `pilot-apply-athlete-plan-start-day-migration.mjs`.
- It pins `set local search_path to pg_catalog` before its readiness read.
- That read checks the column, the three CHECKs compared in full, and the
  base table.
- It is registered the way earlier migrations are:
  - `package.json`: `pilot:apply-email-alert-send-started` and
    `test:migrations:email-alert-send-started`;
  - `.github/workflows/apply-migrations.yml`: the dispatch option and the
    list lines;
  - `migrationDispatchCoverage.test.ts`, if it lists names.

**Order.** The migration must be applied before this code is deployed.
INFERRED from the code: without the column, the stamp UPDATE fails. The
sender's catch then logs and leaves the row claimed, and lease recovery
re-queues it. So no mail goes out until the migration is applied; it does not
send twice.

### Sender (`emailAlertSender.ts`)

**Claim before send.** The lease check (`:276-282`) becomes one UPDATE that
stamps `send_started_at = clock_timestamp()`.
- It stamps only while this claim still holds the row's lease with four
  minutes left.
- Graph is called only if that UPDATE returned the row.
- Otherwise the outcome is `lost` and nothing is sent, as today.

**A failed try after the stamp** (`failed()`):
- **Becomes `unsure`, never retried:** a Graph timeout, a dropped connection,
  any error without a Graph status, and a 5xx. Each one may have been taken.
  The row gets `finished_at`, its last status and error code, and one log line
  `{ event: 'pilot-email-alert-unsure', sendId }`, with no address and no
  account.
- **Behaves as today:**
  - a Graph 4xx other than 429 is final, so `failed`;
  - a 429 is throttled, not taken, so it is queued again with
    `send_started_at` cleared;
  - the mailer's own refusals (`RECIPIENT_MALFORMED`, `MESSAGE_EMPTY`) come
    before Graph and are final.
- Failures before the stamp (the token fetch, a skip) behave as today.

A `sent` row keeps its `send_started_at`.

### Queue (`emailAlertQueue.ts`)

**Lease recovery** (`recoverExpiredEmailAlertLeases`):
- An expired `sending` row with `send_started_at` set becomes `unsure`, with
  `LEASE_EXPIRED`, `finished_at` and the same log line. The server stopped
  between the stamp and the record, so the mail may have gone.
- An expired row with no `send_started_at` never reached Graph. It is
  re-queued, or failed on try 5, as today.

**`unsure` is terminal:**
- the claim takes only `queued` rows;
- the gym_notice re-offer (`:143-161`) takes only `skipped` rows and failed
  rows with one try;
- so an `unsure` row is never sent again and never offered again.

**Result.** No alert goes twice. No alert vanishes without a record: every
claim that may have reached Graph ends as `unsure`, in the send log and in the
log.

**The trade.** A Graph 5xx or timeout is no longer retried. That follows the
ruling "no double send". The staff view of `unsure` rows is a later lane
(Q3 A).

## Files and size

**Changed:**
- `src/server/pilot/emailAlertSender.ts` (about 40 lines)
- `src/server/pilot/emailAlertQueue.ts` (about 20 lines)

**New:**
- `infra/azure/pilot_slice_postgres_email_alert_send_started_migration.sql`
  (about 70 lines with its header)
- `scripts/pilot-apply-email-alert-send-started-migration.mjs` (about 100
  lines)

**Shared add-a-line files:**
- `package.json` (2 lines)
- `.github/workflows/apply-migrations.yml` (about 3 lines)
- `migrationDispatchCoverage.test.ts` (1 line, if it lists names)

**Tests:**
- `src/server/pilot/emailAlertSender.pg.test.ts`
- `src/server/pilot/emailAlertQueue.pg.test.ts`
- a new `src/server/pilot/emailAlertSendStartedMigration.pg.test.ts`, wired
  into `test:migrations`
- `scripts/ci-classify-paths.mjs` only if a new shared file needs registering

**Size:** about 235 lines outside tests.

**Collisions.**
- No open PR touches the email alert files: the file lists of all 25 open
  PRs were read on 2026-12-12.
- `package.json`, `apply-migrations.yml` and `migrationDispatchCoverage.test.ts`
  are also in #2553-2557, #2597, #2661, #2668 and #2676. That is the
  registration-file exception: I add my lines and merge origin/main in before
  READY.

## Named test and negative control

**Named test:** `npm run test:migrations:email-alert-sender`, plus the queue
suite and the new migration suite. Real Postgres runs in this container.

**New cases:**
- a claim cut off after the stamp (its lease runs out) becomes `unsure` and
  is never claimed again;
- a claim that ran out before the stamp is re-queued, as today;
- a Graph timeout, or a 5xx, after the call becomes `unsure`, not a retry;
- a 429 after the call is re-queued with no `send_started_at`;
- an `unsure` gym_notice row is not offered again on a restore;
- the migration's CHECKs refuse:
  - a queued row with `send_started_at`;
  - an `unsure` row with no `finished_at`;
  - an unknown status;
- the runner refuses a database without the migration and accepts one with
  it.

**Negative control:** the sender and queue cases fail against origin/main's
`emailAlertSender.ts` and `emailAlertQueue.ts`.

## Rules that stay
- Roles, readers, gates, consent rules and audit rows are unchanged.
- No staff view yet (Q3 A).
- No address is written anywhere new.
- The migration is never applied by me.
- No new warnings, and no AI.

## MIGRATIONS
`MIGRATIONS: email-alert-send-started`
