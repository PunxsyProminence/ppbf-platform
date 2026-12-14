# HALFSAVE-1 plan: writes that can half-finish, double, or lose what was typed

Lane HALFSAVE-1 (App Overwatch brief, 2026-12-11; findings from the outside
review REVIEW-3P, each a design call Overwatch ruled a fix). Read-only plan;
nothing is built before "OVERWATCH: GO".

Every finding below was re-read at **origin/main `53cb9e52`** (2026-12-11).
Paths are under `apps/web/` unless they start with `infra/` or `.github/`.
Labels: OBSERVED (read in code, file:line at `53cb9e52`), INFERRED, UNVERIFIED.

## Findings, confirmed at origin/main

| Finding | At origin/main | Evidence (OBSERVED) |
|---|---|---|
| 19F-F1 email alert can go twice | CONFIRMED | `src/server/pilot/emailAlertSender.ts:15-16` says a send cut off after Graph took it can go twice; `src/server/pilot/emailAlertQueue.ts:212-226` puts every lease-expired `sending` row back to `queued` (or `failed` on try 5) whether or not its Graph call ran; `emailAlertSender.ts:301-316` re-queues a Graph timeout or 5xx after the call; `infra/azure/pilot_slice_postgres_email_alert_sends_migration.sql:46-51` lists both as known second sends. |
| 14C-F9 self-removal unguarded | CONFIRMED | `app/api/pilot/profile/photo/route.ts:160-167`: DELETE reads the profile, deletes the blob at the account-stable path, then calls `clearPhoto` with no guard; `src/server/pilot/profileDb.ts:580-582` says omitted guards make the write unconditional, "correct only for ... the self-serve DELETE". The request names no photo: `components/ProfileSettings.tsx:177-180` sends a bare DELETE. |
| 5B-F4 form clears on an uncertain save | CONFIRMED | `components/SparringIncidentsPanel.tsx:301-306`: on `'unknown'` the form closes and `setRecord(EMPTY_RECORD)` drops the typed text. The route takes no client id (`app/api/pilot/coach/sparring-incidents/route.ts`: no request key read). No SPAR-3 PR is open (open-PR list read 2026-12-11). |
| 14F-F8 redelivered disconnect gets 400 | CONFIRMED | `src/server/pilot/paymentConnect.ts:261-268` updates only `status = 'connected'` rows; `app/api/pilot/payments/webhook/route.ts:86-90` answers 400 "Account not on file." when none changed, so an account already disconnected is refused like an unknown one. |
| 19I-F5 failed bootstrap leaves an empty study | CONFIRMED | `src/server/pilot/calibration/bootstrap.ts:401-407` inserts the study; `:428-436` and `:452-471` throw and leave it ("still exists, with no clips"); `scripts/pilot-bootstrap-calibration-clip.ts:53` calls it. `bootstrap.ts:453-457` says the writes cannot share a transaction because `createCalibrationProject` / `createCalibrationClip` (`calibration/projects.ts:155`, `:378`) take no client. `writePilotAuditEvent` already takes one (`src/server/pilot/audit.ts:26`), and `withTransaction` exists (`src/server/pilot/db.ts:173`). |

None is already fixed. No ruling in `docs/current/OWNER_DECISIONS.md` blocks
any of them; OW27-03 B ("one email per event per person") and OW27-06 (the
send log keeps who was emailed and when, "so a restart neither resends nor
skips") back the 19F-F1 fix.

## The fix per finding

### 14F-F8 (PR a)
- `paymentConnect.ts`, disconnect path only: a read `isStripeAccountDisconnectedOnFile(stripeAccountId)`
  (true when a `pilot.payment_accounts` row holds that account id and is `disconnected`).
- Webhook route: when `markAccountDisconnected` changed nothing and that read is true, answer
  200 `{ received: true, handled: true, lanes_disconnected: 0 }`, write nothing and no audit row.
  An unknown account keeps 400 "Account not on file.". Signature, payload, other event types,
  and the audit row for a real disconnect are unchanged.

### 5B-F4 (PR a)
`SparringIncidentsPanel.tsx`, the record form only.
- **Unknown keeps the text.** On `'unknown'` the form stays open with what was typed and the
  existing "may not have saved" line.
- **The re-read decides.**
  - Before a record save, the panel notes which incident ids the list already shows.
  - After an unknown answer it re-reads (as it does today).
  - If the list now has a new incident that matches the typed one, the form closes and clears as
    a saved one does. A match is the same segment, type, who was involved, body area and note.
- **A second tap cannot record it twice.**
  - While an unknown save is pending, Save first re-reads the list and checks for that match.
  - If it is found, nothing is sent and the form closes.
  - Only when it is not found is the incident sent again.
  - Every control stays disabled while a write is out, as today.
  - The route takes no client id, so none is sent (brief: "send a client id if the route takes one").
- Refused saves (4xx) and confirmed saves behave as today.

### 14C-F9 (PR b) -- needs a file outside the allowlist, see Question 1
- DELETE takes the version of the photo it removes: `photo_uploaded_at` as text, the identity
  `clearPhoto` already guards on for the reviewer paths (`profileDb.ts:584-593`).
- The route reads the row, and if it no longer names that version (or names no photo) it answers
  409 and deletes nothing.
- Otherwise it clears the row with `clearPhoto(..., expectedPhotoUploadedAt, expectedPhotoSha256)`.
  It deletes the blob only after that guarded clear succeeds. Today the blob goes first, so a
  replacement at the account-stable path is deleted with it.
- `clearPhoto` itself is unchanged; the guards exist.
- The member's screen has to send that version, and today it never receives one: Question 1.
- One edge stays, and the PR will say so:
  - An upload writes its blob before its row (`route.ts:97-105`).
  - A removal that lands between those two steps can still delete the new blob just before the
    row names it.
  - The member then sees no photo rather than a wrong one. No unreviewed bytes are left
    (INFERRED from the order of writes).

### 19I-F5 (PR b) -- needs a file outside the allowlist, see Question 2
- The study insert, its audit row, the clip insert and the clip's audit row run in one
  `withTransaction`. A failure anywhere leaves no study and no audit row.
- To do that, `createCalibrationProject` and `createCalibrationClip` take an optional client
  (`calibration/projects.ts`; omitted = today's behaviour for every other caller).
- The audit rows are the same rows with the same fields, written on the same client.
- The "still exists" error wording in `bootstrap.ts` changes to say nothing was left behind.
- The script needs no change (`scripts/pilot-bootstrap-calibration-clip.ts:53` already
  reports a throw as FAIL).

### 19F-F1 (PR c) -- migration; see Question 3 for the staff view
**Provider key.** None exists. Microsoft Graph `sendMail` documents two request headers only,
`Authorization` and `Content-Type`, and nothing on idempotency or repeat requests.
- Read in the published doc source on 2026-12-11:
  https://github.com/microsoftgraph/microsoft-graph-docs-contrib/blob/main/api-reference/v1.0/api/user-sendmail.md
  ("Request headers").
- The rendered page, https://learn.microsoft.com/en-us/graph/api/user-sendmail?view=graph-rest-1.0,
  could not be fetched from this container (host not allowed). So it is claim-before-send.

**Claim before send.**
- Migration `email-alert-send-started`:
  - adds `send_started_at timestamptz null` to `pilot.email_alert_sends`;
  - adds a sixth status, `unsure` ("may not have sent"), finished like `sent`, `skipped` and
    `failed`;
  - extends the named CHECKs (status list, finished set, a queued row carries no
    `send_started_at`);
  - comes with a runner on the existing pattern, which pins `set local search_path to pg_catalog`
    before its readiness read.
- The sender's lease check (`emailAlertSender.ts:276-282`) becomes one UPDATE: it stamps
  `send_started_at` only while the claim still holds its lease with four minutes left. Graph is
  called only if that UPDATE returned the row.

**Lease recovery** (`emailAlertQueue.ts:212-226`):
- an expired `sending` row with `send_started_at` set becomes `unsure` and is never re-queued;
- an expired row with no `send_started_at` never reached Graph, so it is re-queued (or failed on
  its fifth try) as today.

**A failed try after the Graph call started** (`emailAlertSender.ts:301-316`):
- a timeout, a dropped connection or a 5xx becomes `unsure`, not a retry. Graph may have taken
  the mail.
- A 4xx (a final refusal) and a 429 (throttled, not taken) behave as today.
- Failures before the call (the token fetch) retry as today.

**Effects.**
- No alert goes twice, and none is dropped without a record: every claim that may have reached
  Graph ends as `unsure`.
- The gym_notice re-offer (`emailAlertQueue.ts:143-161`) never matches `unsure`, because it takes
  only `skipped` and once-failed rows.
- The trade: a Graph 5xx or timeout is no longer retried. That follows the ruling "no double send".
- The comments that list the known second sends (`emailAlertSender.ts:15-16`, the migration
  header) are corrected in the new migration's header and the sender.

## PR split, files, size

| PR | Findings | Files | Size outside tests (estimate) |
|---|---|---|---|
| a (this PR) | 14F-F8, 5B-F4 | `src/server/pilot/paymentConnect.ts`, `app/api/pilot/payments/webhook/route.ts`, `components/SparringIncidentsPanel.tsx`; tests `app/api/pilot/payments/webhook/route.test.ts`, `components/SparringIncidentsPanel.test.tsx` | about 80 |
| b | 14C-F9, 19I-F5 | `app/api/pilot/profile/photo/route.ts`, (per Q1) `app/api/pilot/profile/me/route.ts`, `components/profileClient.ts`, `components/ProfileSettings.tsx` removal hunk; `src/server/pilot/calibration/bootstrap.ts`, (per Q2) `src/server/pilot/calibration/projects.ts`; tests `app/api/pilot/profile/photo/route.test.ts`, `src/server/pilot/calibrationBootstrap.pg.test.ts`, `src/server/pilot/calibration/bootstrap.test.ts` | about 140 |
| c | 19F-F1 | `src/server/pilot/emailAlertSender.ts`, `src/server/pilot/emailAlertQueue.ts`, new `infra/azure/pilot_slice_postgres_email_alert_send_started_migration.sql`, new `scripts/pilot-apply-email-alert-send-started-migration.mjs`; shared add-a-line `package.json`, `.github/workflows/apply-migrations.yml`, `src/server/pilot/migrationDispatchCoverage.test.ts`; tests `emailAlertSender.pg.test.ts`, `emailAlertQueue.pg.test.ts`, a new migration pg test | about 300 |

PR b and PR c each open as their own draft PR with their own plan and GO after the previous one merges.
`profileDb.ts` is not expected to change (`clearPhoto` already has the guards).

**Collisions.**
- None of these files is in any open PR: the file lists of all 28 open PRs were read on
  2026-12-11.
- None is held in the brief's open-lanes list, apart from this lane's own.

## Named tests (pass/fail) and negative controls

**PR a:**
```
cd apps/web && npx jest app/api/pilot/payments/webhook/route.test.ts components/SparringIncidentsPanel.test.tsx
```
New cases:
- "a redelivered disconnect for an account already disconnected answers 200 and writes nothing";
- "an unknown account still answers 400";
- "an unknown save keeps the typed text";
- "an unknown save the re-read shows closes the form";
- "a second Save after an unknown save the re-read shows sends nothing".

Negative control: the same cases run against origin/main's source must fail.

**PR b:**
- `cd apps/web && npx jest app/api/pilot/profile/photo/route.test.ts src/server/pilot/calibration/bootstrap.test.ts`
- `npm run test:migrations:calibration-bootstrap` (a refused clip leaves no study and no audit
  row).

**PR c:** `npm run test:migrations:email-alert-sender`, plus the queue suite and the new
migration suite:
- an expired claim whose call started becomes `unsure` and is not claimed again;
- an expired claim that never started is re-queued;
- a timeout after the call is `unsure`.

**CAN (checked 2026-12-11).** Real-database suites run in this cloud container.
- `npm ci` installs `@embedded-postgres/linux-x64`.
- `npm run test:migrations:email-alert-sender` passed 46/46 at `53cb9e52`.
- So each PR's `.pg.test.ts` named test is run here, not left to CI.
- This updates AGENT_KERNEL's "no Postgres" note for this container; that note is not edited by
  this lane.

## Rules that stay
- Roles, readers, gates and consent rules are unchanged.
- Audit rows are unchanged: the same rows, and none added or removed.
- Payments behaviour is unchanged apart from the redelivery answer.
- No new warnings, and no AI.

## Questions (posted as PR comments)
1. QUESTION FOR App Overwatch: 14C-F9 needs the member's screen to send the photo version.
   - Recommended A: add `profile/me`'s version field, and the Remove button's request body, to
     the allowlist. Those are `app/api/pilot/profile/me/route.ts`, `components/profileClient.ts`
     and the `ProfileSettings.tsx` removal hunk, about 10 lines, held by no open lane.
   - B: guard on the server alone, comparing the version read at the start of the same request.
     This narrows the window but does not let the removal name the photo the member saw.
2. QUESTION FOR App Overwatch: 19I-F5 needs `calibration/projects.ts` (an optional client on two
   create functions).
   - Recommended A: add it to the allowlist.
   - B: clean-up on failure from `bootstrap.ts` alone. That needs a delete of a study whose
     creation audit row is already written, plus an audit row for the delete, which changes the
     audit rows.
3. QUESTION FOR App Overwatch: 19F-F1 asks that a crashed claim be shown to staff as "may not
   have sent". No staff screen or route reads `pilot.email_alert_sends` today (grep of `app/`,
   `components/`, `src/`).
   - Recommended A: this lane records it (`unsure` in the send log, plus a log line carrying the
     send id only). The staff view becomes its own lane, because it adds a reader and needs
     a decision on who reads it.
   - B: build the staff view here. That widens the allowlist (a route, a page) and needs the
     reader role named.
