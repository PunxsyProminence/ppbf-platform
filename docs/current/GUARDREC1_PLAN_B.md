# GUARDREC-1 PR b plan: one login, two guardian records

Lane GUARDREC-1. PR a (8C-F6, 8C-F7) merged as #2699. This is PR b, for 8A-F2 and 8A-F3, read at `origin/main`
`59c43ab`. The plan for both PRs, as approved, is `docs/current/GUARDREC1_PLAN.md`. Overwatch's GO on #2699
(comment 7661495391) already set PR b's shape: "the invite uses the record already linked to that athlete; removal
takes every link that login holds to that athlete in one transaction, refused if any of them has a standing
withdrawal; the audit row gains `guardian_parent_ids`. The staff route hunk and its test are accepted for PR b."

LISTWORDS-1 PR a (#2693), which shared `staffProvisioning.ts` and `app/admin/people/page.tsx`, merged on
2026-12-13 and is in `59c43ab`. No open PR touches a file below: open PRs #2700-#2713 were checked with `gh api`.

Labels: OBSERVED = read in code at `59c43ab` with file:line.

## Findings re-checked at origin/main 59c43ab

All paths are under `apps/web/`. Line numbers moved by +7 since `6cd0b92`; the code did not change.

| Finding | At 59c43ab | Verdict |
|---|---|---|
| 8A-F2: a login holding two guardian records gets a re-invite written to the first | OBSERVED. `pilot.parents` has no unique key on `account_id` (`infra/azure/pilot_slice_postgres.sql:287-297`). The invite reads the login's records `order by parent_id asc` (`src/server/pilot/staffProvisioning.ts:694-710`), takes the first owned one (`:712`) and upserts the link on it (`:759-766`). If the athlete is already linked through the second record, the athlete gets a second guardian record for the same person, so one person must sign twice. | CONFIRMED |
| 8A-F3: removal deletes one link while another record keeps it; the screen says access ended | OBSERVED. `removeGuardianLink` by account reads every record the login holds (`:1021-1024`) and every live link of those records (`:1049-1055`). It then takes one link to the athlete (`:1057`) and locks, checks and deletes only that one (`:1097`, `:1136-1145`, `:1164-1167`). The People page then says "<name> can no longer see <athlete>" (`app/admin/people/page.tsx:1166`). | CONFIRMED |
| 8A-F3 edge, found re-reading | OBSERVED. The last-link rule counts link rows, not athletes (`links.rowCount === 1`, `:1158`). If one login reaches its only athlete through two records, the count is 2, so the rule would let both be removed and strand the login. | NEW, fixed with 8A-F3 |

## Fix

**8A-F2 (`staffProvisioning.ts`, the invite).** When the login owns more than one record, read which of them is
already linked to the invited athlete: one `select parent_id from pilot.guardian_links where organization_id = $1
and athlete_id = $2 and parent_id = any($3)`. Use that record (first by `parent_id` if more than one); with none
linked, keep today's choice (first owned by `parent_id`). No new refusal. The claim path, the ambiguous-claim
refusal and "record id already in use" are unchanged.

**8A-F3 (`staffProvisioning.ts`, `removeGuardianLink` by account).**
- Targets: every live link of the login's records to that athlete.
- Lock: all of them in one statement, in the shared order: `lockConsentSet` shared, then
  `select ... where organization_id = $1 and athlete_id = $2 and parent_id = any($3) order by parent_id collate "C" for update`.
  This is the order `lockGuardianLinksForAthlete` uses. One athlete and one statement, so it cannot meet the
  withdrawal sweep in the opposite order.
- Refusal: if any target's latest media waiver is `withdrawn`, the existing refusal, same words, before anything is
  deleted.
- Last-link rule: counted over distinct athletes, not link rows.
- Delete: every target, in that transaction.
- Return: `{ parentId, parentIds, athleteId }`. `parentId` is the first, as today, so existing callers keep working.
- Unchanged: the paper-only path (by `parent_id`, a record with no login) and every refusal's wording.

**Audit (`app/api/pilot/admin/staff/route.ts`, DELETE; Q2 A, accepted).** The row's details gain
`guardian_parent_ids` (every record id whose link was removed). `guardian_parent_id`, the entity, the action and the
other fields stay as today. The JSON answer also gains `parent_ids`.

**People page (`app/admin/people/page.tsx`).** `load()` returns the fresh guardian links. The notice "<name> can no
longer see <athlete>." is shown only when the re-read finds no link left for that login and athlete. If one is
found, which only happens if someone else linked them again in the meantime, the page shows "<name> can still see
<athlete>: another guardian record still links them." instead. Copy change named per the UI rule: that one new
sentence.

**Unchanged:** who may call the route (`isOrganizationAdminRole`), every gate, who reads guardian links, the consent
rules (a withdrawal still blocks the removal), and the invite's refusals. No migration.

## Allowlist (PR b)

1. `apps/web/src/server/pilot/staffProvisioning.ts`
2. `apps/web/src/server/pilot/staffProvisioning.test.ts`
3. `apps/web/app/api/pilot/admin/staff/route.ts` (DELETE audit hunk only; accepted at GO)
4. `apps/web/app/api/pilot/admin/staff/route.test.ts`
5. `apps/web/app/admin/people/page.tsx`
6. `apps/web/app/admin/people/page.test.tsx`
7. `docs/current/GUARDREC1_PLAN_B.md` (this file)

## Named test (PR b)

`cd apps/web && npx jest src/server/pilot/staffProvisioning.test.ts app/api/pilot/admin/staff/route.test.ts app/admin/people/page.test.tsx -t "GUARDREC-1"`

Cases:
- a re-invite of a login with two records links the record already linked to the athlete;
- with none linked, the invite keeps the first record;
- removal deletes both links and locks them in one ordered statement;
- removal is refused, deleting nothing, when either link carries a standing withdrawal;
- a login whose only athlete is reached through two records is refused by the last-link rule;
- the paper-only path is unchanged;
- the audit row carries `guardian_parent_ids` with both ids;
- the People notice shows only when no link remains.

Negative control: the same cases run against origin/main's source and are recorded as failing.

## Size (PR b)

About 80-120 changed lines outside tests: staffProvisioning about 60-80, staff route about 5, People page about 20.

MIGRATIONS: NONE

## Questions

None. Q2 was answered A at GO. The edge (the last-link count) falls under the same ruling: "removal takes every
link that login holds to that athlete".
