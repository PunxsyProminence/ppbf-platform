# GUARDREC-1 plan: guardian records and consent shown right

Lane GUARDREC-1, started by App Overwatch 2026-12-12 from the outside review (REVIEW-3P) round 29 ranking.
Read at `origin/main` `6cd0b92`. Rulings checked in `docs/current/OWNER_DECISIONS.md` (consent defaults, recorder,
retained restriction, two guardian records, re-invite, guardian removal): none rules on these four findings. The
2026-10-05 ruling "Keep the 'no' (Recommended)" (a purged guardian's no still counts) and the recorder's owner
defaults (video ticked, public use unticked; `athlete-consent/page.tsx:93-98`) are kept, not reversed.
CONSENTFIX-1 is closed: PRs #2538 and #2539 are both closed (merged); no open PR holds a file below.

Labels: OBSERVED = read in code at `6cd0b92` with file:line. INFERRED = my reading.

## Findings at origin/main

All paths are under `apps/web/`.

| Finding | At origin/main 6cd0b92 | Verdict |
|---|---|---|
| 8C-F6: saved consent scope not shown; recorder opens at defaults | OBSERVED. The route already sends each guardian's `covers_video`, `public_use_allowed`, `signed_at` (`app/api/pilot/admin/athlete-consent/route.ts:308-310`), but the page never renders them. The row lists names only (`app/admin/athlete-consent/page.tsx:500-504`); the recorder's Guardian select shows only the raw status (`:717`); `openRecorder` and the guardian change both run `resetPaperDecision()` (`:172`, `:711`), which sets video on, public use off (`:181-189`). So staff cannot see whether the form on file covers video or public use. | CONFIRMED |
| 8C-F7: a refusal retained from a removed (purged) guardian shows plain "Missing" with no reason | OBSERVED. `checkGuardianMediaConsent` fails `ok` on a retained refusal (`src/server/pilot/guardianConsent.ts:641-648`), but the route sends only `consent_ok`, the counts and `per_guardian` (`route.ts:277-312`), never `retained`. The page then shows e.g. "2/2 consented" beside a "Missing" badge (`page.tsx:494`, `:567-569`), with nothing saying why. | CONFIRMED |
| 8A-F2: a login holding two guardian records gets a re-invite written to the first | OBSERVED. `pilot.parents` has no unique key on `account_id` (`infra/azure/pilot_slice_postgres.sql:287-297`), so one login can hold two records. The invite reads them `order by parent_id asc` (`src/server/pilot/staffProvisioning.ts:687-703`) and takes the first owned one (`:705`), then upserts the link on it (`:752-759`). If the athlete is already linked through the second record, the athlete ends up with two guardian records for one person, and consent then needs two signatures from one person. | CONFIRMED |
| 8A-F3: removing a guardian's access deletes one link while another record keeps it; screen says access ended | OBSERVED. `removeGuardianLink` by account reads every record the login holds (`staffProvisioning.ts:1014-1017`) but `links.rows.find(...)` takes one link to the athlete (`:1050`), locks, checks and deletes only that one (`:1090`, `:1129-1138`, `:1157-1160`). The People page then says "<name> can no longer see <athlete>" (`app/admin/people/page.tsx:1164`), which is false while the second record's link stands. | CONFIRMED |

None was already fixed.

## Split

Two PRs, each its own draft with its own plan and GO, the second after the first merges.

### PR a: consent screen (8C-F6, 8C-F7)

**8C-F6 fix (show what was saved).** The defaults stay as they are (a design call, per the review note; the code
calls them an owner decision). The fix is showing what is on file:
- In the Guardians cell, under each guardian's name: what their current form says, from fields the route already
  sends: `Signed, recorded <date> · video: yes|no · public use: yes|no`, or `Withdrawn, recorded <date>`, or
  `Nothing on file`. The status word is the raw stored word, displayed, never compared (the page's own rule,
  `page.tsx:18-22`). The date is labelled "recorded" because `signed_at` here is the row's `created_at`
  (`guardianConsent.ts:424`, `:607`), not the date on the paper.
- In the open recorder, above Decision: "On file for <guardian>: …" with the same words, so the person filling in
  the form sees what the new record will replace.
- Nothing about what is sent changes.

**8C-F7 fix (say why).** Route: on a minor's row only, add `retained_refusal: true` when the server's own answer says
a retained refusal is what blocks: `consent.ok === false`, every linked guardian consented
(`missingParentIds.length === 0`) and at least one guardian is linked. `ok` is defined as
`missing == 0 && retainedRefusals == 0` (`guardianConsent.ts:644`), so this reads the rule's answer and does not copy
the rule. No former guardian's key, name or record goes to the client. Adult rows are unchanged (their badge is
already their own state). Page: on such a row the badge reads "Missing: a former guardian's no stands" and a line
under it says: "A former guardian, whose account was deleted, did not consent. That stands until a current guardian
records a new signed consent that covers video." (the same facts as `GuardianConsentMissingError`,
`guardianConsent.ts:236-237`, and the lift rule at `:478-482`).
- Edge, stated: when a current guardian is ALSO missing, the row keeps showing which current guardians are missing
  and the retained reason appears once they are recorded. Showing both at once needs the retained count, which
  only `guardianConsent.ts` computes (not exported); see Q1.

**Unchanged:** roles (`requireRole` admin, organization_admin, coach on GET and POST), who reads, the POST, the
consent gates, audit rows, the recorder defaults.

**Allowlist (PR a):** `app/admin/athlete-consent/page.tsx`, `app/admin/athlete-consent/page.test.tsx`,
`app/api/pilot/admin/athlete-consent/route.ts`, `app/api/pilot/admin/athlete-consent/route.test.ts`,
`docs/current/GUARDREC1_PLAN.md` (this file).

**Named test (PR a):**
`cd apps/web && npx jest app/admin/athlete-consent/page.test.tsx app/api/pilot/admin/athlete-consent/route.test.ts -t "GUARDREC-1"`
Cases: the row and recorder show video/public use/withdrawn/nothing as stored; the recorder's sent body is unchanged;
the route sets `retained_refusal` only when the retained restriction is the sole blocker on a minor's row, never on an
adult row, never with no guardians; the page shows the reason only then. Negative control: the same cases against
origin/main's page and route source, recorded as failing.

**Size (PR a):** about 70-100 changed lines outside tests.

### PR b: guardian records (8A-F2, 8A-F3)

**8A-F2 fix.** In the invite, when the login holds more than one guardian record, use the one already linked to the
invited athlete (one extra read of `pilot.guardian_links` for the owned record ids). With none linked, keep today's
choice (first by `parent_id`). No new refusal. The claim path and the "record id already in use" refusal are
unchanged.

**8A-F3 fix.** `removeGuardianLink` by account removes EVERY link the login's records hold to that athlete, in one
transaction: lock all of them in one statement in the shared order (`lockConsentSet` shared, then
`order by parent_id collate "C" for update`, as `lockGuardianLinksForAthlete` does), refuse if ANY of them has a
standing withdrawal (the existing refusal, unchanged words), keep the last-link rule counted over distinct athletes,
then delete them all. Returns all removed record ids. The paper-only path (by `parent_id`) is unchanged.
People page: the "can no longer see" notice is shown only when the re-read shows no link left for that login and
athlete; otherwise it says access remains.

**Allowlist (PR b):** `src/server/pilot/staffProvisioning.ts`, `src/server/pilot/staffProvisioning.test.ts`,
`app/admin/people/page.tsx`, its page test, and (only if Q2 is A) `app/api/pilot/admin/staff/route.ts` and its test.

**Named test (PR b):** `cd apps/web && npx jest src/server/pilot/staffProvisioning.test.ts -t "GUARDREC-1"`, plus the
People page case. Negative control as above.

**Size (PR b):** about 80-120 changed lines outside tests.

MIGRATIONS: NONE in either PR. No role, gate, reader or consent rule changes.

## Questions

QUESTION FOR App Overwatch (Q1): 8C-F7 edge, show the retained reason even while a current guardian is also missing?
- **A (recommended):** no, as planned: derive it from the server's own `ok` with no new file; the reason shows once
  the current guardians are recorded.
- **B:** yes: export the existing `retainedRefusesConsent` from `src/server/pilot/guardianConsent.ts` (one word, a
  file not on the allowlist) and send `retained_refusal_count`.

QUESTION FOR App Overwatch (Q2): 8A-F3 removes possibly two links in one press, and the audit row
(`app/api/pilot/admin/staff/route.ts:247-261`, not on the allowlist) names one `guardian_parent_id`.
- **A (recommended):** add `guardian_parent_ids` (every removed record id) to that row's details, keeping
  `guardian_parent_id` as today (the first), so the row tells the truth about what was deleted. One hunk in the staff
  route plus its test.
- **B:** write one audit row per removed link in that route.
- **C:** no route change: refuse the removal with a Conflict when the login holds the athlete through two records
  (the admin then cannot remove that access from the screen at all).

Checked, not answered in: docs/current/OWNER_DECISIONS.md, docs/current/CLOUD_LANE_RULES.md, this lane's brief,
docs/research/ (grep for retained, guardian record, re-invite), PR comments (none yet). Not a W4 item, so
docs/content-review/w4-sizing/W4_SIZING.md has no section for it.
