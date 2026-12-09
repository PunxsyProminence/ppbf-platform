STATUS: BUILDING

# CONF-1 plan: confidence stability (CAP-J-003)

```text
SESSION: CONF-1 (claude/exciting-dirac-yfbpwe)
MIGRATIONS: confidence-entries
STACKED ON: NONE
CONTESTED: NONE held by an open PR beyond the shared add-a-line files (package.json, apply-migrations.yml, apiRouteInventory.json, migrationDispatchCoverage.test.ts, privacyTiers.ts, privacyTiers.test.ts): lines added, origin/main merged in before READY. CONF-1c needs app/coach/passbook/page.tsx, which RESET-1c (#2511's lane) will hold: CONF-1c starts only after RESET-1c has merged. Checked against the files of open PRs #2511, #2506, #2479, #2408, #2364 on 2026-12-08
SCOPE: CAP-J-003 "Confidence stability" (domain J). Lane CONF-1 started by App Overwatch on 2026-12-08 under the approved finish plan ("Q1 A, Q2 A") and OD-2026-12-03-011 ("i want to get everything started that missing")
```

**OVERWATCH: GO on #2512 at `58fca359`** for CONF-1 as planned, option (b) only, three PRs in order: 1a storage,
1b module and route `/api/pilot/coach/confidence-entries` (coach, organization_admin, admin; hidden not-found; no
account id returned), 1c the passbook panel only after RESET-1c has merged. Staff only, as section 6 says.
Q1 = A: OD-2026-10-17-026 ruling 3 governs; no athlete check-in item, no QUESTION FOR Jason. This PR (#2512) is CONF-1a.

Labels: OBSERVED (read in a file at `main` `354454a`, re-checked on this branch after merging `main` `60b5591` (RESET-1a), file:line given), INFERRED, UNVERIFIED.

## 1. What exists already (OBSERVED)

- **CONFIRM-XW:** CAP-J-003 NOT BUILT (`docs/current/CORE_CAPABILITY_CONFIRM_2026-12.md:83`): confidence
  appears only as evidence-tier wording and skill-family notes (`apps/web/src/server/pilot/skillFamilies.ts:111,139`).
- **Capability text:** CAP-J-003 "Confidence stability", domain intent "... confidence, resilience, and
  whole-person development without clinical labeling"; privacy boundary "Sensitive/youth information is
  role-scoped and purpose-limited" (`PRODUCT_CAPABILITIES.json:6015-6026`).
- **The athlete check-in has no confidence item.** `WELLNESS_SCALES` (`apps/web/src/shared/wellnessScales.ts:57-112`)
  holds energy, soreness, focus, motivation, mood, hydration, mental_clarity, stress, nutrition_compliance,
  each 1-5 with word anchors and a recorded direction.
- **A ruling already covers an athlete-side confidence question.** OD-2026-10-17-026 ruling 3
  (`docs/current/OWNER_DECISIONS.md:9012`), Jason *"A: That order (Rec.)"* (heading `:8994`; question `:9002`): "The ADD LATER items
  are queued in the card's order, none built until ADD NOW is live: 1 weekly injury/illness check,
  2 monthly sport hours + exam-week tag, **3 bout-day nerves/confidence**, 4 quarterly burnout screen,
  5 bedtime/screen time." An athlete-answered confidence item is that queue's item 3 (INFERRED: "bout-day"
  is narrower than a daily item, but it is the same athlete self-report of confidence). Whether ADD NOW is
  live is UNKNOWN from here (a cloud container cannot load a deployed page, `AGENT_KERNEL.md` capability
  table); items 1 and 2 of the queue were not searched for as built. OD-2026-12-03-011 (*"i want to get
  everything started that missing"*) gives every missing item a lane; it does not name the D3 queue or
  reorder it (`OWNER_DECISIONS.md`, OD-2026-12-03-011, Overwatch's reading section).
- **Coach-recorded mental records on main:** FRUST-1 `pilot.frustration_responses` (migration
  `infra/azure/pilot_slice_postgres_frustration_responses_migration.sql`, module `frustrationResponses.ts`,
  route `app/api/pilot/coach/frustration-responses`, panel `components/FrustrationResponses.tsx` on the
  passbook `app/coach/passbook/page.tsx:375`). RESET-1 `pilot.reset_entries`: storage on main since RESET-1a (#2511, `60b5591`); its module, route and panel are still to come.
- **Other withdrawn or ruled measures:** learning styles and personality scores withdrawn
  (`OWNER_DECISIONS.md:654`); "mental-toughness scale" is on the D4 list kept in the app but queued after
  D3, nothing built until ADD NOW is live (OD-2026-10-17-026 ruling 4, `:9013`). This lane builds neither.

## 2. Where the confidence entry comes from (the product choice)

| Option | What it is | Ruling position |
|---|---|---|
| **(b) the coach records it (recommended, built here)** | A coach's dated observation: the moment, one plain word for how sure of themselves the athlete looked, and optional words | No ruling blocks it. Same shape and rules as FRUST-1, which Overwatch GO'd (#2505) |
| (a) the athlete says it | One more 1-5 check-in item with word anchors | **Already ruled:** queued as D3 item 3, "none built until ADD NOW is live", behind items 1 and 2 (OD-2026-10-17-026 ruling 3). Building it now would reorder a ruled queue: not done |
| (c) both, side by side | (b) now; (a) when D3 item 3 is reached | (c) is (b) plus a later lane; the side-by-side view is built when (a) exists |

**Recommendation: (b) now.** It needs nothing from Jason, changes nothing an athlete or family sees, and
leaves (a) where his queue put it. Because the athlete-side choice is already ruled, this plan posts **no
QUESTION FOR Jason**; it asks Overwatch to confirm that reading (Q1, section 10). If Overwatch reads
OD-2026-12-03-011 as moving D3 item 3 forward, that is Overwatch's call to put to Jason, and the coach
side is still built first.

## 3. Readers of the athlete check-in (the record not reused), and what changes for each

`grep -rln athlete_check_ins` and `WELLNESS_SCALES|WELLNESS_SCALE_KEYS` over `apps/web` (non-test) at `354454a`:

| Reader | What it reads | Under (b), this plan | Would change under (a) (not built) |
|---|---|---|---|
| `src/server/pilot/athleteCheckIns.ts` `checkIn` `:187`, `getTodayCheckIn` `:306`, `listAthleteIdsCheckedInToday` `:318`, `listRecentCheckIns` `:335` | writes and reads the row | nothing | a new column and validation |
| `app/api/pilot/athlete/check-in/route.ts` | the athlete's own check-in | nothing | accepts the new item |
| `components/AthleteCheckInPanel.tsx:99-100,150` | renders every `WELLNESS_SCALES` item, minimal or extended | nothing | **the athlete would see a new question** (minors included) |
| `app/api/pilot/coach/athlete-check-in/route.ts` + `components/CoachWorkspace.tsx:852,3877` | coach reads every key in `WELLNESS_SCALE_KEYS` | nothing | the item would appear on the coach's check-in card automatically |
| `app/api/pilot/coach/athlete-sleep-trend/route.ts` | sleep hours via `listRecentCheckIns` | nothing | nothing |
| `app/api/pilot/coach/readiness-board/route.ts:19` | who checked in today (ids only) | nothing | nothing |
| `src/server/pilot/wellnessTrend.ts:36` | `WELLNESS_TREND_ITEMS = ['energy','soreness']` only, each read alone | nothing | nothing unless added to that list |
| `src/server/pilot/progressionSuggestions.ts:21-25,556` (Rule 7, `load_up_wellness_down`), through `readWellnessDeclines` | energy and soreness averages, to suggest a gap a coach confirms | nothing | nothing: `RULE7_SIGNAL_ITEMS` (`:746`) is a fixed list |
| **Family reach of Rule 7:** `familyGapDescription` → `minorLoadSentence` → `wellnessChangesShown` (`progressionSuggestions.ts:673-767`, "Check-ins changed: ..." `:722`), served by `app/api/pilot/progression/gaps/route.ts` (athlete and parent admitted, `:17,33`) and `passbook.ts:632-643` | an athlete or parent reads the energy/soreness change of a **confirmed** gap | nothing | nothing unless added to `RULE7_SIGNAL_ITEMS` |
| `app/api/pilot/athlete/check-in/route.ts:6,144` → `recordCheckInBodyMass`; read by `app/api/pilot/parent/body-mass` | body mass given at check-in (not a 1-5 item) | nothing | nothing |
| `src/server/pilot/formulas/checkInBaseline.ts` + `formulas/types.ts:83-89` (MVP-09, shown on `app/coach/athlete-intelligence/page.tsx`) | the five listed metrics only | nothing | nothing unless added to `CHECK_IN_BASELINE_METRICS` |
| `src/server/pilot/sessionAutoClose.ts:144` | a check-in's `created_at` as activity | nothing | nothing |
| `components/SessionScriptLiveDelivery.tsx:103`, `sessionRunAthletes.ts:30` | comments only: check-ins are self-only / not read there | nothing | nothing |
| Other family views | No `app/api/pilot/parent` route reads the 1-5 check-in rows directly (grep found only `parent/body-mass`); MVP-09 results have no parent surface (`checkInBaseline.ts:19-21`). Corrected after review: check-in **averages** do reach families through Rule 7 (row above) | nothing | nothing |
| Pattern and lesson evaluators (`patterns/`, `patternStanding.ts`, `learningPolicy*.ts`) | **none**: no check-in reference (grep) | nothing | nothing |

**Under this plan no check-in reader changes; the check-in is not touched.**

## 4. Does an existing record fit the coach's entry? (reuse first)

| Record | Readers (from FRUST1_PLAN.md section 2, re-checked at `354454a` and `60b5591`) | Why not reused |
|---|---|---|
| `pilot.frustration_responses` (FRUST-1) | `frustrationResponses.ts` (only reader), its route, `FrustrationResponses.tsx`, `privacyTiers.ts:663-684` | Every entry presumes frustration: `set_off_by` and `response_word` are required (migration `:68-69`, word list `:92`). A confidence reading before sparring has no frustration; it would show in FRUST-1's list as a frustration response, changing what its one reader means |
| `pilot.reset_entries` (RESET-1a, on main since `60b5591`) | no reader yet (RESET-1b's module and route are to come) | Every entry presumes a setback: `setback` and `reset_how` are `not null` (migration `:71,:73`). Confidence before sparring has no setback. Its later files belong to RESET-1 |
| Behaviour observations (`behaviourObservations.ts`) | pattern and lesson evaluators (`patterns/fromStore.ts`, `patternStanding.ts`, `learningPolicyApprovedV1.ts`, `behaviourSampleWindows.ts`), `sessionScriptRuns.ts`, coach route, `BehaviourReportsList.tsx`, the purge | Each report needs a skill code and becomes an episode the evaluators **count** toward a habit: confidence would be counted into a pattern, which the brief forbids ("no ... count computed") |
| `pilot.coach_observations` | about 20 readers, some staff reads take every `note_type` (`intake/domain-get/route.ts:127`, decision loop) | One free-text column: the moment and the word would be packed into prose and shown as an unlabelled note |
| Session staff notes | `sessionStaffNotes.ts` and route, `sessionScriptRuns.ts:218` | Must hang on one session or run (`session_staff_notes` migration `:40,55-59`); a camp-long or after-a-bout reading may have none; one free-text field |
| Attempt log (`pilot.training_attempts`) | the athlete reads their own rows (`app/api/pilot/training-attempts/route.ts:17-24`) | Would reach the athlete, breaking staff only; confidence is not an attempt |
| Mental skills log (`athleteMentalSkills.ts`) | athlete-written; linked guardians read it (OD-2026-10-04-011) | A coach entry there would reach the family |
| Behaviour standards / recognition (`behaviorStandards.ts:23-28`) | praise tags | A recognition says "well done", not what the coach saw |

**Conclusion: a new sibling table, `pilot.confidence_entries`, with FRUST-1's rules copied.** No existing
table is altered; no existing reader joins it.

## 5. What an entry holds, and its proposed words

| Field | Required | Content |
|---|---|---|
| `observed_on` | yes | The day. Defaults to today; the coach may pick an earlier day; not later than tomorrow (FRUST-1's rule) |
| `moment` | yes | One plain word for when (list below) |
| `looked` | yes | One plain word for how sure of themselves the athlete looked to the coach (list below) |
| `what_showed_it` | no | What the coach saw, in their words, at most 500 characters (for example "kept leading with the jab after getting caught") |
| `context_note` | no | What was going on, in the coach's words, at most 500 characters (for example "week 3 of camp", "first spar back") |
| author account and role, `created_at`, `removed_at`, `removed_by_account_id` | system | As FRUST-1: author account id stored, never returned; readers see the author's display name |

**Proposed words** (copy PROPOSED; what the coach saw at that moment, never a trait, a mood label or a finding):

| Field | Stored | Shown |
|---|---|---|
| `moment` | `before_sparring` | Before sparring |
| | `after_sparring` | After sparring |
| | `before_a_bout` | Before a bout |
| | `after_a_loss` | After a loss |
| | `after_a_win` | After a win |
| | `in_training` | In training |
| | `something_else` | Something else |
| `looked` | `looked_sure` | Looked sure of themselves |
| | `looked_settled` | Looked settled |
| | `looked_unsure` | Looked unsure |
| | `looked_shaken` | Looked shaken |
| | `hard_to_tell` | Hard to tell |

`looked` is stored as a word, not a number, on purpose: nothing can average or total it. The words carry
no computed order. **"Stability" is for the coach to read**: the panel lists the athlete's entries over
time, newest day first, each with day, moment, word, the coach's words and author. No stability score,
index, streak, trend arrow, count or summary is computed or shown; no AI; nothing labelled as a trait,
mental-health or personality finding; nothing diagnostic; no learning-style label. An entry is fixed once
written; only its author may hide it; a correction is a new entry. An entry is not linked to a FRUST-1 or
RESET-1 entry, a behaviour report, a recognition, a camp/development block or the check-in ("across a
camp" is read from the dates and the coach's `context_note`).

## 6. Who reads and who writes

- **Write, read, hide:** `coach`, `organization_admin`, `admin` with an active membership in the athlete's
  gym, for an athlete `assertActorCanAccessAthlete` lets them reach, using `sessionStaffNotes.ts`'s
  exported `staffRoleReachingAthlete`, `lockStaffMembership`, `lockLiveAthlete` unchanged, as FRUST-1 does
  (`frustrationResponses.ts:10-15,81`). Not about oneself (an athlete login that also holds a staff seat).
  Only the author hides. Out of reach, another gym, or an unknown athlete answers the shared hidden not-found.
- **Never:** athlete, parent/guardian, volunteer, board, platform_owner, any public surface. **Staff only.**
  No ruling lets a coach's observation of a minor's behaviour of this kind reach the family:
  OD-2026-10-10-003 ruling 3 (`OWNER_DECISIONS.md:10466`, "A coach's own session note is staff only: no
  athlete or parent view"), OD-2026-10-17-022 ruling 2 (patterns about an athlete are staff only,
  `:9095`), behaviour observations staff only (Jason 2026-10-18 "A: Staff only",
  `app/api/pilot/coach/behaviour-observations/route.ts:14-16`). The same reading Overwatch GO'd for
  FRUST-1 (#2505) and RESET-1 (#2511), so no family question is raised.
- **No new reader of athlete records** beyond the staff set the frustration-responses route already
  admits. No existing reader changes.
- **Audit:** create and hide write a `pilot.audit_events` row, entity `confidence_entry`, ids only, kept off
  `COACH_ALLOWED_AUDIT_ENTITY_TYPES` and `FAMILY_ALLOWED_AUDIT_ENTITY_TYPES` (`auditReadAllowlist.ts:24`, `:70`), as FRUST-1.
- **Deletion:** entries cascade with the athlete and the gym; an account purge sets the author to null.
  The purge script is not changed (FRUST-1 did not change it).
- **Privacy tiers:** `pilot.confidence_entries` in `PUBLIC_SURFACE_FORBIDDEN_TABLES`
  (`privacyTiers.ts:768`); its two text columns get `organization` tiers in **CONF-1b** (with the reader that enforces them), as FRUST-1's are (`:663-684`); CONF-1a adds none.
- **No warnings, gates or blocks added.** Nothing reads or reacts to an entry except the list.

## 7. What will be built: three PRs, in order, each its own draft PR

### CONF-1a: storage (this PR, after GO)

| File | Change | Lines (est.) |
|---|---|---|
| `infra/azure/pilot_slice_postgres_confidence_entries_migration.sql` | new table `pilot.confidence_entries` modelled line for line on FRUST-1's: composite athlete FK cascade, author FKs `on delete set null`, checks on the two word lists, text lengths and author role, guard trigger (writer of this gym, not about oneself, live athlete, not later than tomorrow, born live, fixed once written, only the author hides, cascade only detaches, direct DELETE refused), read index, table comment; idempotent | ~220 |
| `apps/web/scripts/pilot-apply-confidence-entries-migration.mjs` | runner on FRUST-1's pattern; `set local search_path to pg_catalog` before its readiness read | ~175 |
| `apps/web/package.json` | `pilot:apply-confidence-entries`, `test:migrations:confidence-entries` (registration) | +2 |
| `.github/workflows/apply-migrations.yml` | the slug in its three lists (registration) | +3 |
| `apps/web/src/server/pilot/privacyTiers.ts` | `pilot.confidence_entries` in `PUBLIC_SURFACE_FORBIDDEN_TABLES` | +2 |
| `docs/current/CONF1_PLAN.md` | this plan | (docs) |
| tests: new `src/server/pilot/confidenceEntries.pg.test.ts`; `migrationDispatchCoverage.test.ts`; `privacyTiers.test.ts` | | (tests) |

Size outside tests and the plan doc: about 400 lines (FRUST-1's migration and runner are 221 and 175, `wc -l`).

### CONF-1b: server module and route (after 1a merges; new draft PR from origin/main)

| File | Change | Lines (est.) |
|---|---|---|
| `apps/web/src/server/pilot/confidenceEntries.ts` | `MOMENT_WORDS`, `LOOKED_WORDS`; `recordConfidenceEntry`, `listConfidenceEntries` (newest day first, hidden left out, author display name, no account id, 100 a page with `more`), `hideConfidenceEntry` (author only, in the UPDATE's own WHERE); audit rows | ~220 |
| `apps/web/app/api/pilot/coach/confidence-entries/route.ts` | **new route**: GET `?athleteId=[&before=]`, POST (record), DELETE `?entryId=` (hide own); roles `coach`, `organization_admin`, `admin`; hidden not-found | ~120 |
| `apps/web/src/server/pilot/apiRouteInventory.json` | the route's entries (registration) | ~+50 |
| `apps/web/src/server/pilot/privacyTiers.ts` | tiers for `confidence_entries.what_showed_it`, `confidence_entries.context_note` | ~+12 |
| tests: `confidenceEntries.pg.test.ts` (extended, through the real route); `app/api/pilot/coach/confidence-entries/route.test.ts`; `privacyTiers.test.ts` if its coverage asks | | (tests) |

Size outside tests: about 400 lines, inventory included.

### CONF-1c: the coach's panel (after 1b merges AND RESET-1c has merged)

| File | Change | Lines (est.) |
|---|---|---|
| `apps/web/components/ConfidenceEntries.tsx` | on the coach passbook: a short form (day; "When" word buttons; "How sure of themselves they looked" word buttons; optional "What you saw" and "What was going on") and the athlete's entries over time, newest first: day, moment, word, the coach's words, author; hide on the author's own; save disabled while a save is in flight. Words, not colour alone; `--locked` never used; tap and text minimums kept | ~250 |
| `apps/web/app/coach/passbook/page.tsx` | render it beside FRUST-1's and RESET-1's panels | +3 |
| tests: `components/confidenceEntries.test.tsx`; `app/coach/passbook/page.test.tsx` if its mocks need the new fetch | | (tests) |

Changed actions, named per the UI rule: one panel added to the coach passbook; nothing moved or removed.

## 8. File allowlist, routes, roles, migration

- **Allowlist:** exactly the files in each PR's table above. Anything else is a stop. Not touched: the
  check-in (`wellnessScales.ts`, `athleteCheckIns.ts`, `AthleteCheckInPanel.tsx`, `wellnessTrend.ts`,
  `checkInBaseline.ts`, `CoachWorkspace.tsx`); FRUST-1's and RESET-1's files (`frustrationResponses.ts`,
  `resetEntries.ts`, their routes, migrations and panels); SKREG-2's and PMD-1's files;
  `behaviourObservations.ts`, `sessionStaffNotes.ts`, `intake.ts`, `passbook.ts`, `auditReadAllowlist.ts`;
  `scripts/pilot-cleanup-deleted-data.mjs`; `docs/current/ACTIVE_WORK.md`.
- **New route:** `/api/pilot/coach/confidence-entries` (CONF-1b), GET/POST/DELETE, roles `coach`,
  `organization_admin`, `admin`.
- **Roles and gates:** no change to any existing `requireRole`, `allowedRoles`, `RoleSessionGate` or page
  gate; the passbook page gate (`app/coach/passbook/page.tsx:192`) is unchanged.
- **Migration:** `confidence-entries` (CONF-1a). Overwatch applies it; this lane never does. It must be
  applied before CONF-1b deploys.

## 9. The named pass/fail test

**CONF-1a and 1b: `apps/web/src/server/pilot/confidenceEntries.pg.test.ts`**
(`npm run test:migrations:confidence-entries`). Passes only if all hold, on a real Postgres:
1. (1a) the table refuses: a word outside either list, a blank or over-long text, an author role outside
   the three, an athlete of another gym (composite FK), a writer without a live staff seat in the gym, an
   entry about oneself, a soft-deleted athlete, a day later than tomorrow; an in-place UPDATE of any column
   but the hide is refused; hiding twice or by a non-author is refused; a direct DELETE is refused;
   deleting the athlete deletes the entries; purging the author's account nulls the author;
2. (1a) the migration runs twice cleanly; the runner's readiness read fails when the guard trigger is gone;
3. (1b) through the real route: `coach`, `organization_admin`, `admin` record and read; `athlete`, `parent`,
   `volunteer`, `board`, `platform_owner` are refused on GET, POST and DELETE and nothing is written; a coach
   of another gym gets the hidden not-found; the list carries no account id; a hidden entry is gone from
   the list; only the author can hide;
4. (1b) no existing reader changes: the frustration-responses list and the athlete's check-in read
   return the same rows with an entry present.

Where it runs: CI's `pg` job; locally if this container can start the embedded Postgres (FRUST1_PLAN.md
section 8 records a pg suite passing in a cloud container on 2026-12-08; re-checked here before relying on it).
**CONF-1c:** `apps/web/components/confidenceEntries.test.tsx` (jest).

Reviewers per build PR: two fresh-context subagents, one on who can read and write what across
organizations and roles with families and minors in mind, one on whether every existing reader in
sections 3 and 4 still means what it meant.

## 10. Questions (recommended option first)

**QUESTION FOR App Overwatch: Q1. Is the athlete-side confidence item (option a) covered by OD-2026-10-17-026 ruling 3, so CONF-1 builds only the coach's entry and asks Jason nothing?**
- **A (recommended): yes.** The D3 queue's item 3, "bout-day nerves/confidence", is the athlete-side
  confidence item; Jason put it third, "none built until ADD NOW is live". CONF-1 builds (b) only; (a) and
  the side-by-side view of (c) wait for that queue. No QUESTION FOR Jason.
- B: Overwatch reads OD-2026-12-03-011 as starting D3 item 3 now: CONF-1 still builds (b) first, and posts
  a QUESTION FOR Jason (official form, then plain English) on adding a confidence item to the athlete check-in.
- C: (b) is not wanted either; CONF-1 stops after this plan.

Plain English: Jason already said an athlete-answered nerves/confidence question waits its turn in a
queue. This lane builds the coach's side now and leaves the athlete's question in that queue, unless you
read his "get everything started" as jumping it.

Checked, not answered in: `docs/current/OWNER_DECISIONS.md` (searched "confiden", "nerves", "ADD LATER",
"check-in", OD-2026-10-17-023, -026, OD-2026-12-03-011), `docs/research/` and `docs/content-review/`
("confiden", "nerves": drill and imagery text only), `docs/content-review/w4-sizing/` (no confidence item),
`docs/current/CLOUD_LANE_RULES.md`, this lane's brief. This PR has no OVERWATCH comments yet.

## 11. Out of scope (named, not built)

- The athlete check-in confidence item and any side-by-side view (D3 queue, Q1).
- Any count, trend, summary, score, streak, arrow, flag or AI reading of entries; linking entries to
  patterns, lessons, recognition, development blocks or competition entries.
- The athlete or family seeing entries.
- Editing an entry in place; another coach hiding someone else's entry.
- Other domain-J capabilities.

## 12. Session check

This session schedules its own check about every 30 minutes while the PR is open (a one-shot scheduled
message back into this session, renewed at each check). ACK PROCEDURE 2026-11-24.
