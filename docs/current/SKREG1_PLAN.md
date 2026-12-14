# SKREG-1 plan: a skill rating lower than the one before (CAP-F-009)

Lane SKREG-1, started by App Overwatch on 2026-12-08 under Jason's finish plan
("Q1 A, Q2 A") and OD-2026-12-03-011 ("i want to get everything started that
missing"). Core capability CAP-F-009 "Skill regression"
(`PRODUCT_CAPABILITIES.json:4244`). Lane CONFIRM-XW
(`docs/current/CORE_CAPABILITY_CONFIRM_2026-12.md:53`) found it NOT BUILT.

Read on `origin/main` at `e120aa60a2435bf1865affb91a5c253d0294ef0b`. Every
file:line below was re-read there (OBSERVED unless marked). This file is the
plan; nothing is built until "OVERWATCH: GO".

## 1. What already exists

**Storage.** A coach's skill rating is one row in `pilot.assessments`
(no table of its own), written by `recordSkillRatings`
(`apps/web/src/server/pilot/assessmentResults.ts:278-335`):
`assessment_type = 'skill_rubric'`, `protocol_id = 'ppbf-skill-rating-skill-NN'`
(`skillRubricProtocolId`, :62-64), `protocol_version = 1`,
`result = {level 1-5, scale 'ppbf-skill-1-5-v1', skill_family_id}`,
`administered_on` (the rating date the coach picks, never in the future),
`assessor_account_id`, `assessor_role`, `conditions_note` (the coach's optional
note), `created_at`. The 1-5 wording is OD-2026-10-04-007 (Jason, "Q2 A";
`SKILL_RATING_LEVELS`, :52-58). Rows are only ever inserted; nothing in the
module updates or deletes one.

**Route.** `GET/POST /api/pilot/coach/assessments`
(`apps/web/app/api/pilot/coach/assessments/route.ts`): `requirePrincipal`,
`requireRole(coach, organization_admin, admin)` (:50, :68-69), then
`assertActorCanAccessAthlete` (:71) for the one `athlete_id`; organization is
always the principal's own. GET returns the athlete's history
(`listAthleteAssessmentHistory`, `assessmentResults.ts:398-417`, newest first,
at most 500 rows, `history_truncated` when more exist) plus mobility fields; a
failed mobility read leaves the history standing (`mobility_unavailable`,
:78-91).

**Screen.** `/coach/assessments` (`apps/web/app/coach/assessments/page.tsx`,
`allowedRoles={['coach','admin']}`): a coach picks an athlete, rates any of the
twelve families (:472-528) and reads the dated History, grouped by family
(:529-591). No row there shows who rated (the history entry carries
`assessor_role` but no account or name; `toEntry`, :368-386).

**Retest requests.** The page also lists open `data_collection_requests` of
kind `skill_rubric`/`physical_test` (:101, :194-219). Read only; not touched.

**The lesson blocker.** `POST_INTERVENTION_REGRESSION`
(`apps/web/src/server/pilot/patterns/lessons.ts:452-465`) is raised when an
admitted behaviour *observation* (`polarity === 'occurrence'`) recurs in the
trained task context after an intervention. Its input is observation rows, not
ratings, and it has no caller outside `patterns/` (CONFIRM-XW). **It does not
fit and is not used or wired** by this lane.

**Naming a staff member.** `getStaffDisplayName(organizationId, accountId)`
(`apps/web/src/server/pilot/achievements.ts:335-341`) names a person only
through an active membership in the asking organization, never a deleted
account, and returns null otherwise (`memberName`, :361+). Reused as is.

## 2. Every reader of skill ratings today (meaning must not change)

Search: `grep -rn "pilot\.assessments\b"` and
`grep -rn "listAthleteAssessmentHistory|skillRubricProtocolId|ppbf-skill-rating|SKILL_RATING_SCALE|skill_rubric"`
over `apps/web/app`, `apps/web/src`, `apps/web/components`, `scripts`,
`infra/azure` (tests excluded). Scope: this repository at the SHA above.

| # | Reader | What it reads of a rating row | Changed by this lane? |
|---|---|---|---|
| 1 | `assessmentResults.ts:398-417` `listAthleteAssessmentHistory` -> GET `/api/pilot/coach/assessments` `history` -> `page.tsx` History | level, family, date, note, role | No. Same query, same fields, same order, same limit |
| 2 | `components/MobilityTestsPanel.tsx:61` (same GET) | only the `mobility_*` fields | No |
| 3 | `src/server/pilot/intake.ts:2211-2214` intake case read | whole row, through `assessmentColumnsForReader` (:1512-1518) | No |
| 4 | `app/api/pilot/intake/domain-get/route.ts:109-113` (roles at :29) | whole row, same projection | No |
| 5 | `src/server/pilot/blockReview.ts:349-355` | `administered_on`, `assessment_type` in a block window | No |
| 6 | `src/server/pilot/blockReview.ts:418-423` | count where `administered_on is null` (a rating never matches) | No |
| 7 | `src/server/pilot/interventionEvidence.ts:124-125` | existence of an assessment id for the athlete | No |
| 8 | `app/api/pilot/data-collection-requests/route.ts:195-199` | existence of an assessment id for the athlete | No |
| 9 | `src/server/pilot/assessmentProtocols.ts:133-145` `listDueAssessments` | rows with `administered_on is null` (a rating never matches) | No |
| 10 | `src/server/pilot/privacyTiers.ts:750` | the table named as forbidden on public surfaces | No |

`testDay.ts:258` and `mobilityTests.ts:384` read back their own jump/shuttle and
mobility rows only. No athlete- or family-facing screen renders a skill rating
(grep of `.tsx` for `.assessments` and for the GET path found only the two
consumers above; Skill Path shows drills, not a level,
OD-2026-10-05-013).

This lane adds one new reader (section 4). It changes no existing query,
field, order, limit, label or projection, and writes nothing.

## 3. What counts as "went back", and its source

Source: only the coach-entered rows of section 1 (skill-rating protocol, same
scale `ppbf-skill-1-5-v1`, `administered_on` set), for ONE athlete, in the
principal's organization, athlete not soft-deleted. Nothing else is read and
nothing is computed beyond comparing two stored levels. No AI.

Order: `administered_on`, then `created_at` (two ratings on one day keep the
order they were saved in), then `assessment_id` as a final tie-break.

For each of the twelve families, take the **newest** rating N. It "went back"
when:

- **(a) the rating just before it** (any rater in the gym, the second-newest
  row) has a higher level than N; and/or
- **(b) N's rater's own previous rating** of that family has a higher level
  than N, when that is a different row from (a) (another coach rated in
  between).

At most two pairs per family. Only the newest rating is compared: if a later
rating brought the level back up, nothing is shown. Ratings on a different
scale are never compared. A family with fewer than two ratings shows nothing.
Equal levels are not "went back".

Each pair shown: family name; earlier level + label, its date, who rated; newer
level + label, its date, who rated. "Who rated" is **"you"** when the rater is
the signed-in account, else the name from `getStaffDisplayName`, else the role
word ("a coach", "an organization admin"). No account id leaves the server.

## 4. Who sees it

Exactly who already reads this athlete's ratings: the GET's roles (`coach`,
`organization_admin`, `admin`) after `assertActorCanAccessAthlete`, in their
own organization. The page itself admits `coach` and `admin`, as today.
Athletes and families see nothing new. No new route, role, gate or reader of
athlete records.

## 5. What will be built (one build PR: this one, after GO)

1. **`apps/web/src/server/pilot/skillRatingWentBack.ts`** (new, about 130
   lines):
   - `findSkillRatingsWentBack(rows, viewerAccountId)`: pure function, the
     rule of section 3.
   - `listSkillRatingsWentBack(organizationId, athleteId, viewerAccountId)`:
     one SQL read of that athlete's skill-rating rows (the twelve protocol ids,
     the one scale, `administered_on is not null`, joined to a live athlete in
     the organization, like reader 1), names via `getStaffDisplayName` for the
     distinct raters of the pairs found only.
   - Reads; never writes. A header comment says the comparison is information
     for the coach, not a verdict.
2. **`route.ts` GET**: adds `skill_ratings_went_back: [...]`. If that read
   fails, the history still returns and `skill_ratings_went_back_unavailable:
   true` is set (the mobility pattern). No other field changes. POST untouched.
3. **`page.tsx`**: inside the existing "Skill ratings" section, a short list
   headed "Lower than an earlier rating", one line per pair, e.g. "Jab System:
   4 Applies on 3 Nov (Coach A) -> 2 Developing on 1 Dec (you)", with one
   plain line: "A newer rating is lower than an earlier one for the same skill.
   That can be a hard day, a different standard or a real change; you judge
   it. Nothing here changes either rating." Wording PROPOSED; Jason may change
   it. Not `role="alert"`, no red, no `--locked`, no restricted ink, no count,
   score or badge. When the read failed: "Could not check whether a rating is
   lower than an earlier one." When there are ratings and no pair: "No skill's
   newest rating is lower than an earlier one."
4. **`apiRouteInventory.json`**: the GET entry's `notes` gains the new field
   (registration-file exception). Gate fields unchanged.

**Not built: "mark reviewed" / coach's note on the pair.** No existing storage
fits: `pilot.assessments` cannot be rewritten (this lane never rewrites a
rating, and `conditions_note` is the rating's own note);
`pilot.coach_observations` is a shared bus whose `note_type` filters are what
keep family readers out (family_message_* migrations' headers), so a new type
there is a new minors' record writer; `data_collection_requests` is a capture
prompt. A reviewed mark needs a new table and migration, which the brief does
not authorise. The coach can already add a note to the rating they save. If
Overwatch wants the mark, it is a separate lane with a migration.

## 6. File allowlist

| File | Kind |
|---|---|
| `apps/web/src/server/pilot/skillRatingWentBack.ts` | new |
| `apps/web/src/server/pilot/skillRatingWentBack.test.ts` | new test |
| `apps/web/src/server/pilot/assessmentResults.pg.test.ts` | test (cases added; already in `test:migrations`) |
| `apps/web/app/api/pilot/coach/assessments/route.ts` | edit |
| `apps/web/app/api/pilot/coach/assessments/route.test.ts` | test |
| `apps/web/app/coach/assessments/page.tsx` | edit |
| `apps/web/app/coach/assessments/page.test.tsx` | test |
| `apps/web/src/server/pilot/apiRouteInventory.json` | registration file, notes only |
| `docs/current/SKREG1_PLAN.md` | this plan |

`src/server/pilot/` is already a pg-suite prefix in `scripts/ci-classify-paths.mjs`
(:146-149), so no `PG_SUITE_DEPENDENCIES` line is needed.

## 7. Test

**Named pass/fail test:** `cd apps/web && npx jest src/server/pilot/skillRatingWentBack.test.ts`
(the rule: lower vs higher vs equal; newest-only; restored level shows nothing;
same-rater pair when another coach rated between; different scale ignored;
same-day order by save time; "you" vs name vs role word; no account id in the
output). Also run: `route.test.ts` (field present; read failure leaves history;
gate unchanged) and `page.test.tsx` (list rendered, no alert role, failure and
empty lines). `assessmentResults.pg.test.ts` gains cases for the SQL (other
athlete, other organization, soft-deleted athlete, other scale excluded;
nothing written); a cloud container has no Postgres, so those run in CI's
`test:migrations` only (UNVERIFIED locally).

## 8. Size

About 230 changed lines outside tests (module ~130, route ~20, page ~75,
inventory 1). One PR.

## 9. Routes, roles, migrations

- New route: NONE. One field pair added to an existing GET's response.
- Role, permission or gate change: NONE.
- Migration: NONE.

## 10. Collisions

Open PRs checked with `gh api` on 2026-12-08: #2479 (PMD-1), #2408, #2364.
None touches a file in the allowlist. OUTCOME-1 and ICOMP-1 files named in the
brief (session-scripts runs route, SessionScriptLiveDelivery,
sessionStaffNotes, sessionObjectiveLinks, app/coach/development-blocks,
app/coach/intervention-protocols) are not in the allowlist.
