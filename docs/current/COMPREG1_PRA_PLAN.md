STATUS: READY-FOR-MERGE-CHECK

# COMPREG-1 PR a plan: the compliance register (App build lane, 2026-12-14)

Read-only plan. Nothing is built until a comment starting "OVERWATCH: GO". Brief: COMPREG-1 in `docs/lane-briefs/WAVE5_2026-12-14.md` (branch `overwatch/lane-briefs`, commit `b5389d7118dd9d2f2729f197237e8811b80ab40d`), plus "Every lane" in `WAVE3_2026-12-13.md` and "Every lane, added" in WAVE5.

All paths are under `apps/web`. Checked at origin/main `794bd80bb7fe6e2d45a5d1d522abb211aa3cb127`. No migration. No role, gate or permission change: the GET keeps `requireRole(principal, ['organization_admin', 'admin', 'coach'])` (`route.ts:43`), the coach's roster scope (`route.ts:64-66`) and the athlete check (`route.ts:52-54`); the page keeps `allowedRoles={['admin']}` (`page.tsx:280`).

## Brief header

```text
SESSION: COMPREG-1 (claude/stoic-hopper-2qcc3x)
MIGRATIONS: NONE
STACKED ON: NONE
CONTESTED: src/server/pilot/compliance.ts with #2773 (CAPS-2 PR a, open): it adds a `statuses` filter to the same read. I keep my lines clear of its hunk and merge main in once it lands.
SCOPE: COMPREG-1 PR a, WAVE5 brief (App build lane, 2026-12-14), under "i give you permission to get lanes going in its cloude" (2026-12-11)
```

## Findings at origin/main (all OBSERVED)

| # | Finding | At main? | Where |
|---|---|---|---|
| 1 | 8D-F1: each tab shows only its newest 50; nothing older reachable | Confirmed | `compliance.ts:639-640` `order by created_at desc limit` (default 50); route `route.ts:47` cap 50/100, no position parameter; page `page.tsx:149, 156` reads once and replaces the list; no "older" control anywhere in `page.tsx` |
| 1b | Order has no tiebreak; dates lose microseconds | Confirmed | `compliance.ts:639` orders by `created_at` alone; `created_at timestamptz` (`infra/azure/pilot_slice_postgres_compliance_migration.sql:70`); `db.ts:9` overrides only DATE (1082), so a timestamptz arrives as a JS Date (milliseconds) |
| 2 | 8D-F2: Severity filters only the loaded rows | Confirmed | route reads `athlete_id`, `status`, `limit` only (`route.ts:45-47`) and never passes `severity` (`:56-67`), though the read takes it (`compliance.ts:586, 634-637`); page filters client-side (`page.tsx:181-187`) and the select changes nothing but state (`:386`) |
| 3 | An action re-reads the tab and replaces the list | Confirmed | `page.tsx:212` (escalate) and `:262` (transition) call `readTab(..., true)`, which `setViolations(data.items)` (`:156`) |
| 4 | 8D-F5: a failed close throws away the typed reason | Confirmed | `page.tsx:234` `closeClosingDialog()` (clears `closingNote`, `:96-100`) runs before the PATCH at `:239`; a failure lands in the header alert (`:251`, `:307-315`) behind nothing, the words gone |
| 4b | The escalate dialog shows its failure behind itself | Confirmed | `page.tsx:203-209`: on failure it sets the header `errorMessage` and returns with the modal still open over it; no `res.status` distinction; a dropped reply reads as "Failed to escalate violation" |
| 5 | 8D-F3: the page reads `v.description`, which no read returns | Confirmed | `page.tsx:19, 453`; the read's select list (`compliance.ts:599-611`) has no `description`; the table has no such column (migration `:57-73`); Film Study filings store `{ source, proposal_id }` (`compliance.ts:335-337`, route `:146-170`) |
| 6 | Count words | Confirmed | tiles count `violations` (`page.tsx:111-120`); "Showing X of Y loaded" (`:400`, `:407`); the window sentence names `readLimit` and says "most recently filed" (`:354-360`) |

Nothing in these files has merged since the brief's check at `794bd80b` (that is current main). Not already ruled: searched `docs/current/OWNER_DECISIONS.md` for compliance center, compliance-center, 8D-F, COMPREG, cursor, show older; nothing covers these.

## Item 1: "Show older" on every tab, by position

**Server, the read** (`compliance.ts`, `getOrganizationViolations` only). Two new optional filters and one opt-in column set:
- `before?: { createdAt: string; violationId: string }` adds `and (created_at, violation_id) < ($n::timestamptz, $m)`. Bound parameters, never interpolated.
- The order becomes `order by created_at desc, violation_id desc`. This is the only change other callers see (a fixed order among rows filed at the same instant); their filters, limits and columns are otherwise unchanged (list below).
- `register?: true` adds two columns, for the register route only: `to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as position_at` (the exact instant as text, microseconds kept) and `filed_from_film_study` (item 5). Without the flag the select list is as now, so Safety Review's answer gains no field.
- The new clauses go after the `severity` block and on the `order by` line, clear of #2773's insertion between `status` and `severity`.

**Server, the route** (`route.ts`, GET only). New parameter `before`, the position as text `<position_at>|<violation_id>`. It must be both parts: the instant matching `^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$` and parsing as a date, and the id matching `^[A-Za-z0-9_-]{1,128}$` (ids are `violation_<ms>_<hex>`, `compliance.ts:332`). Anything else (missing half, extra `|`, bad date, bad id) is 400, `Unsupported before: ...` through `jsonError` (`http.ts:236`). The route reads `limit + 1` rows; when the extra row exists it drops it and returns `next_before` built from the last row it keeps (`position_at|violation_id`), otherwise `next_before: null`. `position_at` is removed from each item before it is sent; only `next_before` carries the position. Response: `{ items, limit, next_before }`.

**Page.** Under the list, "Show older" (existing `btn btn--ghost` class) when `next_before` is not null. It sends the same status and severity with `before=next_before` and appends rows, skipping any `violation_id` already shown. A row closed between pages leaves its tab without moving any other row's position, so the next page neither skips nor repeats; a row filed after the first read is newer than every position and is not in later pages (it is seen on the next fresh read).

## Item 2: Severity on the server

Route reads `severity`; one of `critical | high | medium | low` or absent, else 400 `Unsupported severity: ...`. It is passed to the read with `status` and `before`. The page sends both on every read; changing either starts a new list (no `before`). The existing read-number rule (`latestReadRef`, `page.tsx:131, 142-143, 155`) already drops a late answer for an old tab; it now covers severity too, and a "Show older" answer is dropped the same way when the tab or severity has changed since it was sent. The client-side `getFilteredViolations` is removed: the rows shown are the rows read.

## Item 3: after an action on any row, the list stays

No tab re-read after an action. Instead the page reads that one row again: the GET takes `violation_id` (same validation as the cursor id, 400 otherwise) and adds `and violation_id = $n` to the same read, so the same organization filter, deleted-athlete filter and coach roster scope apply (the page is admin-only; the scope is kept for the coach role anyway). Then:
- the row came back and still matches the tab and severity: it is replaced in place with the server's row;
- the row came back and no longer matches (e.g. Dismissed from the "new" tab), or came back empty: it is removed from the list; nothing else moves;
- the row read failed: the row stays as it was, with a line on its card "Its current state could not be read. Reload to see it." and the figures carry the same warning (item 6).
Pages already loaded stay loaded, so an action on a row from page 3 does not fall back to page 1.

What a second action costs the server: one indexed single-row read (`violation_id` is the primary key) instead of a 50-row tab read.

## Item 4: the close and escalate dialogs keep their words until the server answers

**Close (resolve, dismiss).** The dialog stays open, its textarea keeps what was typed, and its confirm button is disabled while the PATCH is out. Then:
- 2xx: the dialog closes, the row is re-read (item 3).
- 4xx: a refusal, shown inside the dialog with the server's words (the existing in-dialog `alert alert--warning alert--tight` slot, `page.tsx:608-616`), words kept, the row re-read so its badge is current. A 409 (already moved by someone else, `route.ts:281-284`) is a 4xx and is shown the same way.
- 5xx or a dropped connection: not a refusal. The dialog says "It is not known whether this was recorded. The violation is being read again." and the row is re-read; when that answers, the dialog says what the record shows ("It is now resolved." / "It is still acknowledged: nothing was recorded. Your words are kept; you can try again."). If the re-read fails too, it says so and keeps the words. The PATCH is never re-sent automatically.

**Escalate.** The same rule inside its own dialog: failure shown in the dialog, not behind it; 5xx or dropped reply is "not known" plus a row re-read.

**What a second escalate of the same row does on the server** (OBSERVED, `compliance.ts:420-434`, `escalate/route.ts:26-38`): the compare-and-set update matches only `new | acknowledged`; an escalated row matches zero rows, the function throws `Unsupported: violation is not in an escalatable state` before the escalation row is inserted, the transaction rolls back, and `jsonError` answers 400. So a second escalate writes nothing and is a refusal; after an unknown first answer, the row re-read shows "escalated" and the dialog says so. The escalate route is not changed.

## Item 5: the dead description line, and where the record came from

`filed_from_film_study` (only with `register: true`) is `coalesce(details->>'source' = 'film_study_proposal', false)`, the constant `FILM_STUDY_PROPOSAL_SOURCE` (`compliance.ts:29`) bound as a parameter. Only that boolean leaves the server; `details` is never selected. The card shows "Filed from a Film Study suggestion" when true and nothing when false. `description` is removed from the page's type and its line (`page.tsx:19, 453`).

## Item 6: the count words stay true

- Tiles: "Total (this view)" and the four severity tiles count the rows shown (all of them, every loaded page). The severity tile for a filtered list shows its count; the other three show 0 of what is shown, which is true of what is shown and is labelled "(this view)".
- The window sentence becomes: "These figures cover the N violations shown{ for this tab and severity}, newest first, not this gym's whole compliance record." plus, when `next_before` is set, "Older ones are on file: Show older reads the next {limit}."; when it is null, "That is every one on file for this view."
- "Showing X of Y loaded" becomes "Showing N" (the client filter is gone, so X = Y).
- When a "Show older" read or an item-3 row read fails, the list stays, and each figure above that uses it says so: the window sentence adds "An older page or a row could not be read, so these figures may be out of date." and the tiles keep their numbers with that sentence beside them. A failed first read keeps today's rule: no list, figures `--` (`page.tsx:267-271, 316-324, 419-425`).

## Every read, added or changed ("Every lane, added")

| Read | While it runs | When it fails | Server work |
|---|---|---|---|
| Tab or severity change (fresh read) | List shows "Loading…", figures `...` (as now) | List says it could not be loaded; figures `--` (as now) | One read of 51 rows, same table, now with `severity` in the predicate |
| Show older | Nothing leaves; the button is disabled | Rows stay; "Older violations could not be read. Try again."; figures warn (item 6) | One read of 51 rows by `(created_at, violation_id) <` position; `idx_compliance_violations_org_athlete` covers per-athlete only; the org-wide cost is UNVERIFIED (no query plan read) |
| Row re-read after an action | Nothing leaves | Row stays with its own line; figures warn | One primary-key read |

## Other callers of `getOrganizationViolations`, and what changes for them

1. `src/server/pilot/safetyReview.ts:170`: passes `limit` (and `statuses` after #2773). Gets the second sort key only; no new column, no new filter. Its 200-row window is chosen by the same instants; only the order among rows filed at the same instant is now fixed.
2. `src/server/pilot/coachIntelligence.ts:250`: a comment only; runs its own query. Unchanged.
3. `src/server/pilot/deletionScopeB.pg.test.ts:764`: `athleteIds`; reads ids as a set. Unchanged.
4. Mocks: `compliance.test.ts`, `boardRoleBoundaries.test.ts`, `safetyReview.test.ts`. `compliance.test.ts` SQL-shape cases are checked and updated where they pin the order (grep found no `order by created_at` pin there at main).

## Files (PR a)

Source: `src/server/pilot/compliance.ts` (the read only), `app/api/pilot/compliance/violations/route.ts` (GET only), `app/admin/compliance-center/page.tsx`, `docs/current/COMPREG1_PRA_PLAN.md` (this plan), `package.json` (one line wiring the new pg suite into `test:migrations`; a registration file).
Tests: `src/server/pilot/complianceRegisterPaging.pg.test.ts` (new; it also applies `infra/azure/pilot_slice_postgres_data_retention_deletion_migration.sql` to its own throwaway database, for `athletes.deleted_at`), `src/server/pilot/compliance.test.ts`, `app/api/pilot/compliance/violations/route.test.ts`, `app/admin/compliance-center/page.test.tsx`, `app/admin/compliance-center/registerPaging.test.tsx` (new: the dialogs, Show older, severity, the card, focus and the order of answers).

Collision check (all open PRs, file lists read with `gh api` on 2026-12-14): only #2773 touches any of these (`compliance.ts`), as the brief says. None touches the route, the page or their tests. `ShadowDataDeletionQueue.tsx` is PR b's and is not touched here.

## Named test and negative control

Named test: `src/server/pilot/complianceRegisterPaging.pg.test.ts` (real database, through the route's GET handler and the read):
- 130 violations in the `new` tab read in three pages (50, 50, 30) with every row exactly once and in order, including ten rows filed in the same millisecond with different microseconds and rows sharing one exact instant;
- the same, with five rows on not-yet-read pages dismissed between page 1 and page 2: no row repeated, none skipped among those still `new`;
- an old critical violation behind 120 newer non-critical ones is found with `severity=critical`;
- a bad or half `before`, and `severity=urgent`, are 400.
Page cases in `page.test.tsx`: a failed close (500, then a dropped connection) keeps the typed words and says "not known", then shows what the re-read row says; a 409 keeps the words and shows the refusal in the dialog; an escalate failure is in the dialog; "Show older" appends and an action on an appended row keeps both pages; changing severity drops a late answer for the old one; no `description` line, and the Film Study words show for a true flag.
Negative control: the pg suite and the page cases run against origin/main's three source files (copied over the branch's, tests kept) and must fail; I record which cases fail.
Where it runs: this container has no Postgres (AGENT_KERNEL.md, "Running the tests"), so the pg suite runs in CI's `test:migrations` shard (`ci.yml:742`), which the classifier turns on for a changed `.pg.test.ts` (I will confirm with `node scripts/ci-classify-paths.mjs` before pushing). Its negative control runs there too, on a throwaway commit I name in the PR, or I mark it UNVERIFIED if I cannot get that run.

## Size

About 45 lines in `compliance.ts`, 60 in the route, 210 in the page: about 315 changed lines outside tests. Tests about 400.

As built (Overwatch answered "A, keep it as one PR"): 845 changed lines outside tests, measured with `git diff --numstat origin/main`: `page.tsx` +524/-190, `route.ts` +74/-7, `compliance.ts` +47/-2, `package.json` +1. Most of it is one page file: the GO's dialog and ordering rules (items 3-12) and the review fixes all live there, and the row re-read is shared by the dialogs and the list.

## Questions

None. Each choice above is tied to the brief or the code. One choice for Overwatch to see, not a question: item 5's flag and the exact position are opt-in (`register: true`) so Safety Review's payload is unchanged.

---

PR b (the deletion-request queue) is planned separately, in its own draft PR, after this one is read (the brief allows that; the two share no source file).
