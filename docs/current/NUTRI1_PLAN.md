# NUTRI-1 plan: a nutrition and recovery log in the athlete check-in

Lane NUTRI-1, plan only. Nothing is built until `OVERWATCH: GO`. Checked at
origin/main `cd02e535`. Paths are under `apps/web` unless they start with
`infra/`, `docs/` or `.github/`. Labels: OBSERVED (read in the file, with
file:line), INFERRED (my reading, said as such), UNVERIFIED (not established),
PROPOSED (copy or a name for Overwatch to confirm at the GO).

The first PR (#2819) added this file. This revision changes only this file. No
code, no migration, no tests.

Revised by lane NUTRI-R after the owner answered the three questions in
section 6 (OD-2026-12-16-005). New citations in the revision were read at
origin/main `216a2543`; the rest stand as checked at `cd02e535`.

## 0. Why, and the rules this plan is built to

The gap: Jason's rule D-PK74-3 (`docs/backbone/DECISION_REGISTER.json:3510`)
says supplement use is logged with the owner's training-nutrition log fields,
and the Long Road doses stay as information and defaults, overridable. Rule
D-PK74-4 (`:3520`) says sleep and recovery are logged with the owner's fields
and the numbers never become clearance rules or readiness thresholds. Both were
applied only as library text (track "Nutrition, Body Composition and
Supplementation", `trk_2df60b2c5aec82`, and "Recovery, Sleep and Load
Management", `trk_46c3800c1f6a8d`, in
`apps/web/seed-data/training-tracks/seed_training_tracks.csv`, lines 12 and 15).
OBSERVED: no table, route or screen stores a supplement. `grep -ri supplement`
over `src/`, `app/`, `components/` and `infra/azure/` finds only a SHADOW reply
pattern (`src/server/pilot/shadowChat.ts:1281`), a search-ranking variable
(`shadowLibrary.ts:2020`) and an unrelated roster comment
(`rosterImport.ts:675`).

Binding rules this plan applies (none is reversed; CONFLICT: none found):

- **The log records; it never judges.** D-PK74-4; OD-2026-10-10-005 ruling 3
  (overwatch adds no gates, flags, stricter readings or warnings on its own
  judgment); the cloud-lane rule "Minors: no new warnings, gates or
  disclaimers" (`docs/current/CLOUD_LANE_RULES.md`). So: every new field is
  optional and absent stays absent (the check-in doctrine,
  `src/server/pilot/athleteCheckIns.ts:30-31`); no field has a band, average,
  target, flag, block or warning; nothing new feeds the MVP-09 baseline
  (`app/api/pilot/athlete/check-in/route.ts:63-69` lists exactly five items and
  stays five), the readiness board, a training hold or any limit. A guard test
  per PR enforces it (section 7).
- **Long Road doses stay information and defaults.** OD-2026-12-16-005 ruling 3b
  lifts this plan's earlier lines that it adds no dose advice and does not read
  the LR-160 table. The Long Road dose is shown beside an entry, with its source
  named, as information and an overridable default (D-PK74-3). The stored dose
  stays text, so no number a threshold could be built on is stored. The library
  text is untouched. D-PK74-4 still applies: no gate, threshold, readiness band
  or alert.
- **The owner's own rows set what is logged, and what is not.** The nutrition
  log row (`W-PHYS-05-A`, csv line 12) has Stop_Rules "Stop/regress when generic
  diet rules, macros, calories, supplement prescriptions, or weight-class tactics
  enter the row" and Work_Rest "Tracking row only; no training dose, macros,
  calories, supplement protocol, or weight-cut tactic". So there is no calorie,
  macro or meal-plan field. The recovery row (`W-PHYS-06-A`, csv line 15) has
  "Stop/regress when numbers become clearance rules, readiness thresholds, or
  medical interpretation".
- **No sleep target.** The evidence registry row A5-057
  (`seed-data/research-evidence/2026-08-07/evidence_registry_boxing_learning.csv:441`):
  "Do not put a sleep-hours target in the app as if validated." The sleep field
  below has no target, band or default.
- No real athlete names or production data appear here or in any test the plan
  names (fixtures only).

## 1. The owner's fields against what the app records

Quoted source text (OBSERVED, `seed_training_tracks.csv`):

- Recovery log, line 15, `W-PHYS-06-A` via DOC-072, `owner_text`: "sleep
  opportunity, perceived fatigue, soreness, energy, mood/context, session
  quality, first technical failure, next training adjustment". Its Rounds:
  "after-session response note; before-session context note; next-session
  SKILL-01 or SKILL-02 check; weekly trend note if repeated data exist". Its
  Equipment: "coach notebook, athlete log, simple spreadsheet, timer optional".
  The quote in the brief matches the file word for word (OBSERVED, so no longer
  only REPORTED).
- Training-nutrition log, line 12, `W-PHYS-05-A` via DOC-072, Logs: "pre/during/post
  intake, hydration note, tolerance, perceived energy, training quality,
  body-mass context if relevant, PHYS-07 handoff". The passage the brief quotes
  ("records energy, tolerance and body-mass context with a PHYS-07 handoff") is
  the `reading_note` on the same line.
- Supplement batch records, line 12, group 2.7 of the Long Road: "Retain records
  of every batch used — product, batch number, dates".

Marks: HAVE = the same quantity is stored. PARTIAL = a related field stores part
of it or a nearby measurement. MISSING = nothing stored. "Evidence" is what the
app does today at origin/main `cd02e535`.

| # | Owner field | Mark | Evidence (OBSERVED) |
|---|---|---|---|
| 1 | Sleep opportunity | PARTIAL | `sleep_hours` is hours slept, a quantity (`athleteCheckIns.ts:48`, check `0..24` at `infra/azure/pilot_slice_postgres_athlete_check_in_measures_migration.sql:93-103`, field on the panel `components/AthleteCheckInPanel.tsx:745-752`). The time set aside for sleep is not stored. |
| 2 | Perceived fatigue | MISSING | No column or scale. `energy` is the owner's separate field (row 5) and its anchors read "Running on empty ... Full tank" (`src/shared/wellnessScales.ts:59-63`). The owner lists fatigue and energy as two fields, so one does not stand in for the other. |
| 3 | Soreness | HAVE | `soreness` 1-5, higher is worse (`wellnessScales.ts:65`, `athleteCheckIns.ts:43`). |
| 4 | Energy | HAVE | `energy` 1-5 (`wellnessScales.ts:59`, `athleteCheckIns.ts:42`). |
| 5 | Mood / context | PARTIAL | `mood` 1-5 (`wellnessScales.ts:84`; column from `pilot_slice_postgres_athlete_self_report_measures_migration.sql:46`). The "context" half is only the free `note` the athlete may type for the coach (`athleteCheckIns.ts:56`, `AthleteCheckInPanel.tsx:806-811`) and `stress` (`wellnessScales.ts:102`). |
| 6 | Session quality (also "training quality" in the nutrition row) | MISSING | After training the app asks effort (`rpe`, `components/AthleteWorkspace.tsx:571-573`), minutes, a session-type tag and an enjoyment tap (`:1583-1589`; `infra/azure/pilot_slice_postgres_athlete_metrics_migration.sql:12-14`). Effort and enjoyment are not quality, and the owner row asks for skill quality ("tied to skill quality", csv line 15). |
| 7 | First technical failure | MISSING | No field. Staff-only words about a drill attempt exist (`pilot.training_attempt_partials`, `privacyTiers.ts:915`), not an athlete's own log. |
| 8 | Next training adjustment | MISSING | No field. |
| 9 | Pre / during / post intake | PARTIAL | `nutrition_compliance` is one whole-day 1-5 answer to "How well have you eaten today?" (`wellnessScales.ts:108`, `athleteCheckIns.ts:53`). Nothing is timed to training and nothing records what was taken. |
| 10 | Hydration note | PARTIAL | `hydration` 1-5 (`wellnessScales.ts:90`); no note text. |
| 11 | Tolerance | MISSING | No field. |
| 12 | Body-mass context if relevant | HAVE | Optional weight at check-in, stored as a `body_weight` observation (`src/server/pilot/athleteBodyMass.ts:108-141`; field `AthleteCheckInPanel.tsx:778`). |
| 13 | PHYS-07 handoff | MISSING | "PHYS-07" is named only on csv line 12 ("PHYS-07 handoff if body-mass decision appears"). OD-2026-12-16-005 ruling 3a: the day's food log gets the optional line "Note for the coach about body mass"; coaches see it as typed, with no flag or alert (section 3). |
| 14 | Supplement: product | MISSING | See the grep in section 0. |
| 15 | Supplement: batch number | MISSING | Same. |
| 16 | Supplement: date or dates | MISSING | Same. |
| 17 | Supplement: dose as entered | MISSING | Same. |

Also noted: the owner's "weekly trend note if repeated data exist" is a derived
note. This plan builds no trend, average or summary (see section 4, coach view).
The existing coach sleep list is a plain list of what was reported
(`app/api/pilot/coach/athlete-sleep-trend/route.ts:19-23`), and the new fields
get the same plain lists or nothing.

Adjacent, not in this plan: the ADD LATER queue (OD-2026-10-17-026 ruling 3)
holds "5 bedtime/screen time" with "none built until ADD NOW is live". The
sleep-opportunity field below is the owner's own D-PK74-4 field, ruled later
(2026-11-02), and is not a bedtime or screen-time item. It stays in hours: a
bedtime or wake-time field would be ADD LATER item 5, so this plan does not
add one, and with hours it does not collide with that queue (App Overwatch, GO
comment on this PR).

## 2. Supplement entries

An entry is one product used over one date or a run of dates. It is logged with
the owner's training-nutrition fields that fit a single use (timing), and the
session-level fields sit on the intake log (section 3). INFERRED: how the owner's
log fields divide between a supplement entry and the day's intake notes is a
design reading of D-PK74-3; Overwatch to confirm at the GO.

### 2.1 Fields (`pilot.athlete_supplement_uses`, PROPOSED name)

| Field | Type | Required | Notes |
|---|---|---|---|
| `product` | text, 1-120 chars | yes | What the person wrote. An empty entry is not a record, so this is the one required field. |
| `batch_number` | text, 0-80 chars | no | Blank is legal and stored as blank. The owner text says retain it; the app asks for it and never blocks without it. |
| `started_on` | date | yes | Defaults to today at the gym (`gymDayIso`, as the check-in does, `athleteCheckIns.ts:179-183`). |
| `ended_on` | date, null | no | Null means still taking. A single day is `ended_on = started_on`. Must be on or after `started_on`. |
| `dose_text` | text, 0-120 chars | no | As entered, any words ("as on the label"). Never parsed, never numeric, never compared with the Long Road table. The box starts blank. The Long Road dose is shown beside it, with its source named, as information and an overridable default: it fills the box only when the person chooses it, and they may change or clear it (OD-2026-12-16-005 ruling 3b). |
| `timing` | one of `before`, `during`, `after`, `other`; null | no | The owner's pre / during / post. |
| `note` | text, 0-300 chars | no | Anything the person wants kept with it. |
| `supersedes_use_id` | text, null | system | A correction points at the entry it replaces (the body-mass pattern, section 2.2). |
| `long_road_pick` | text, 0-120 chars, null | no | PROPOSED. The Supplement name of the Long Road row the person picked (section 4.3); null for a typed product. Used only to show that row's dose and source beside the entry; never compared with `dose_text`. If the name is no longer in the Long Road table, nothing is shown. |
| `created_by_account_id`, `created_at` | | system | |

Tenancy and deletion follow the existing tables: `organization_id` plus
`athlete_id`, a composite foreign key to `pilot.athletes (organization_id,
athlete_id)` with `on delete cascade` (the form used at
`infra/azure/pilot_slice_postgres_athlete_check_ins_migration.sql:34` and the
self-report migration), so the retention purge removes them with the athlete.
OD-2026-10-06-023 ruling 5 says medical and body-mass records are deleted at the
final purge; supplement use is health data of the same class, so cascade with
the athlete is the consistent reading (INFERRED).

### 2.2 Who writes and who reads

The pattern is the body-mass one, because it is the nearest ruled case for a
health entry an athlete logs: OD-2026-10-04-006 (everyone may log; the
organization admin keeps access), OD-2026-10-04-029 (the athlete or their coach
may correct; the original stays on record) and OD-2026-10-12-016 (any coach of
the gym reads, adult or youth: "Any coach all coaches coach all athletes"). Those
rulings name body mass. They do not name supplements. For adults, the table
applies them to supplement entries and the day's food, fluid and tolerance notes
(INFERRED: this plan's reading). For athletes under 18, OD-2026-12-16-005
ruling 1 lets the youth log their own; who reads is App Overwatch's application
of the owner's "Yes" to Questions 1 and 2, the body-mass pattern.

| Role | Adult athlete's entries | Youth athlete's entries (under 18, or no date of birth: OD-2026-10-04-010) |
|---|---|---|
| Athlete | writes and reads own; corrects own | writes and reads own; corrects own (OD-2026-12-16-005 ruling 1) |
| Coach (any coach of the athlete's gym, `access.ts:398-402`, issue #1480) | reads; corrects (athlete or their coach, OD-2026-10-04-029); does not create | reads; corrects (ruling 1); does not create (the body-mass pattern) |
| Parent | no read (no parent surface for an adult's record; the body-mass parent route is youth-only: `app/api/pilot/parent/body-mass/route.ts:26-37`) | linked parent reads (ruling 1, as App Overwatch applied it); no write or correction (the body-mass pattern) |
| Organization admin (`organization_admin`, `admin`) | reads; does not correct (as body mass, `athleteBodyMass.ts:18-30` and `:418-422`) | reads (ruling 1, as App Overwatch applied it); does not correct (the body-mass pattern) |
| Platform owner | none. `assertActorCanAccessAthlete` refuses the platform owner outright (`src/server/pilot/access.ts:385-386`), and the tier is `athlete_record` (`privacyTiers.ts:95-102`; the `deidentified_platform` tier carries no athlete ids, `:64-72`). The plan adds no platform read, no aggregate, no export. | none |
| Board | none (no `board_aggregate` read is added) | none |

Corrections: a correction writes a new row that points at the one it replaces,
and every reader sees only entries nothing replaces; the original stays in the
table. No time window. The 8-day window on body-mass corrections
(`athleteBodyMass.ts:436`) was "a lane and Overwatch technical call" that Jason
"has not ruled on" (OD-2026-10-04-029), and a batch record is a record the Long
Road says to retain, so a typo in an old batch number must stay fixable. INFERRED;
Overwatch can overrule at the GO.

Audit: one `create` audit event per new entry, with the athlete and entry ids
only (the value stays out, as the minor-limits module does,
`athleteMinorLimits.ts` header), `shadow_mirror: false` (the check-in route
does the same for the same reason, `check-in/route.ts:222-230`: a child's health
data on the family feed is undecided). Cycle tracking writes no audit row
(`athleteCycle.ts:21-23`); supplements are not that private, so they keep the row
(INFERRED).

### 2.3 Youth entries

Question 1 is answered: "Yes" (OD-2026-12-16-005 ruling 1). An athlete under 18
logs their own supplements and their food, fluid and tolerance notes. Readers and
corrections are as section 2.2. PRs 6 to 10 no longer wait on Question 1.
DOB-unknown counts as a minor (OD-2026-10-04-010) everywhere in the code the plan adds, through `isMinor`
(`src/lib/minorAge`, re-exported at `wallDisplay.ts:5-7`).

## 3. The missing daily-log fields: where each goes

Placement follows the owner's Rounds (csv line 15): "before-session context note"
is the morning check-in; "after-session response note" is the after-training
step. The morning check-in's short form stays the five research items
(OD-2026-10-17-023 ruling 1; OD-2026-10-17-035: motivation moved behind "Add
more detail", `wellnessScales.ts:135` `MINIMAL_CHECK_IN_KEYS`). Everything new
goes behind "+ Add more detail" or in the optional after-training step, so a
bare "I'm here" check-in is unchanged.

| Field | Goes in | Type | Optional | Notes |
|---|---|---|---|---|
| Sleep opportunity | Morning check-in, extended section, beside "How many hours did you sleep?" (`AthleteCheckInPanel.tsx:745-752`) | `sleep_opportunity_hours numeric(3,1)`, 0-24, a quantity like `sleep_hours` | yes | Hours set aside for sleep (lights out to wake). Hours, to match `sleep_hours`; a bedtime or wake-time field is not part of this plan (see the "Adjacent" note in section 1). No anchors, no target, no default. Copy PROPOSED: "How many hours did you have set aside for sleep?" |
| Perceived fatigue | Morning check-in, extended section (it lands there automatically: `EXTENDED_SCALES` is "every scale not in `MINIMAL_CHECK_IN_KEYS`", `AthleteCheckInPanel.tsx:105-106`) | `fatigue integer`, 1-5, `higher_is_worse` | yes | A new `WellnessScale` entry. Anchors PROPOSED: "Not tired", "A little tired", "Tired", "Very tired", "Exhausted". Direction is recorded, never averaged against the higher-is-better scales (`wellnessScales.ts:19-23`). |
| Mood / context (the context half) | Morning check-in note, as today | existing `note` | yes | No new column and no copy change: the note keeps its current label. |
| Session quality | After-training step, beside effort, minutes, tag and enjoyment (`AthleteWorkspace.tsx:1583-1589`) | `session_quality integer`, 1-5, `higher_is_better` | yes | Anchors PROPOSED in the PR. How well the technique held up, in the athlete's judgement; the owner's "tied to skill quality". |
| First technical failure | After-training step | text, 0-300 chars | yes | The athlete's own words: what broke down first. |
| Next training adjustment | After-training step | text, 0-300 chars | yes | The athlete's own words. A staff view of the session already has its own coach note (`pilot.session_staff_notes`), so the coach's side needs no new field. |
| Pre / during / post intake, hydration note, tolerance | Food and supplements card (section 4), one row per athlete per gym day | five text fields, 0-200 chars each: `intake_before`, `intake_during`, `intake_after`, `hydration_note`, `tolerance_note` | yes | Words only. No calories, macros or meal plan (the owner's Stop_Rules, section 0). Table `pilot.athlete_intake_logs`, one current row per athlete per gym day, so food and fluids logged across the day do not need the morning check-in's write-once-per-day shape (`athleteCheckIns.ts:185-227`). A correction is a new row for the same athlete and gym day that points at the row it replaces (`supersedes_intake_id`, PROPOSED name); the original stays, a row has at most one successor, and the current row is the one nothing replaces. The athlete or any coach of the gym may correct any day, with no time window; the organization admin reads only (OD-2026-12-16-005 ruling 1: "The athlete or a coach may correct an entry, and the original is kept"). |
| Soreness, energy, mood | already stored | | | Not asked a second time after training. A second reading would be a second meaning stored under the same column name, the defect the measures migration header names (`pilot_slice_postgres_athlete_check_in_measures_migration.sql:28-33`). |
| Body-mass context | already stored | | | Read back beside the intake notes for the coach by date; no new column. |
| Note for the coach about body mass | Food and supplements card, on the day's intake log | `body_mass_coach_note` text, 0-300 chars (PROPOSED name and length), on `pilot.athlete_intake_logs` | yes | The athlete's words, shown to coaches as typed. No flag or alert. OD-2026-12-16-005 ruling 3a. Same readers and corrections as the other intake notes (App Overwatch's answer on #2828, comment 7794202166). |

After-training fields live in `pilot.athlete_session_logs` (PROPOSED), one row per
athlete per session, keyed to `pilot.sessions (organization_id, session_id)`
(primary key at `infra/azure/pilot_slice_postgres.sql:124`). The athlete may
complete or change their own row; it is theirs, like the session note (only the
writer edits: `privacyTiers.ts` session-note entry, OD-2026-10-06-025 ruling 4).
INFERRED.

## 4. Schema, routes, screens, views

### 4.1 Migrations (idempotent, infra/azure style)

Each is `add column if not exists` or `create table if not exists`,
catalog-guarded constraints, no drop, no alter of an existing value, no
`begin;`/`commit;`, with its own runner script, `pilot:apply-<slug>` in
`apps/web/package.json`, a slug line in `.github/workflows/apply-migrations.yml`
and a real-Postgres suite, the way `athlete-self-report-measures` is wired
(`package.json:663`, `apply-migrations.yml:242`). I apply none.

Exception, recorded after the fact (NUTRI-1 PR 3b, App Overwatch's answer on #2824):
migration 2 first shipped with the key `(organization_id, session_id)`. PR 3b revises
it in place to `(organization_id, session_id, athlete_id)`, one row per athlete per
session as section 3 says. On a database with the old key it drops that one key only
when the table is empty, and refuses (rolls back) if any row is stored.

1. `infra/azure/pilot_slice_postgres_athlete_recovery_checkin_measures_migration.sql`,
   slug `athlete-recovery-checkin-measures`: `pilot.athlete_check_ins` gains
   `sleep_opportunity_hours numeric(3,1) null` (check `between 0 and 24`) and
   `fatigue integer null` (check `between 1 and 5`), constraints added in a
   `do $$` block so a re-run on a database that already has the columns still
   gets the checks (the form in `pilot_slice_postgres_athlete_check_in_measures_migration.sql:93-115`).
2. `infra/azure/pilot_slice_postgres_athlete_session_logs_migration.sql`, slug
   `athlete-session-logs`: `pilot.athlete_session_logs`.
3. `infra/azure/pilot_slice_postgres_athlete_nutrition_logs_migration.sql`, slug
   `athlete-nutrition-logs`: `pilot.athlete_supplement_uses` and
   `pilot.athlete_intake_logs`, with the optional coach-note column (section 3).
   Question 1 is answered (OD-2026-12-16-005).

Each new table is also added to the registries a new athlete table must join:
the tier entry in `privacyTiers.ts` (`FIELD_TIERS`, tier `athlete_record`, as
`shadow_formula_observations.body_weight` is at `:485-503`), the
`PUBLIC_SURFACE_FORBIDDEN_TABLES` list (`:865`), `apiRouteInventory.json` for
each route, and `scripts/ci-classify-paths.mjs` `PG_SUITE_DEPENDENCIES` for any
new shared file a pg suite reaches (cloud-lane rule). Merge order is the kernel's:
a migration merges and is applied before the code that reads it
(`AGENT_KERNEL.md`, "Brief header", the MIGRATIONS paragraph), and releases stay
about five changes (OD-2026-12-14-013).

### 4.2 Routes (every one registered in `apiRouteInventory.json`)

| Route | Who | What |
|---|---|---|
| `POST /api/pilot/athlete/check-in` (existing) | athlete, self only | accepts `sleep_opportunity_hours` and `fatigue`. `fatigue` joins `WELLNESS_COLUMNS` (`athleteCheckIns.ts:71-81`) so the validation sweep (`route.ts:180-183`) and the schema-agreement test pick it up; `sleep_opportunity_hours` gets its own check beside `sleepHoursError` (`:107-118`). `recordCheckInBaselines` is not touched. |
| `GET`, `POST /api/pilot/athlete/session-log` (new) | athlete, own sessions only | read own logs; upsert own row for one of their own sessions. |
| `GET`, `POST /api/pilot/athlete/intake-log` (new) | athlete, self only | read own days, current rows and their corrections; save today's first row; correct any day's current row (a new row with `supersedes_intake_id`; the original stays). |
| `GET`, `POST /api/pilot/athlete/supplements` (new) | athlete, self only | list own current entries; add; correct (new row with `supersedes_use_id`). |
| `GET /api/pilot/coach/athlete-session-logs`, `.../athlete-intake-logs`, `.../athlete-supplements` (new) | `coach`, `organization_admin`, `admin` through `assertActorCanAccessAthlete` (the gate of the coach check-in route, `coach/athlete-check-in/route.ts:55-64`) | read only, newest first, nothing derived. |
| `POST /api/pilot/coach/athlete-supplements` (new, action `correct`) | `coach` only | corrects an entry; organization admin cannot (the body-mass split). |
| `POST /api/pilot/coach/athlete-intake-logs` (new, action `correct`) | `coach` only | corrects a day's current intake row with a new row; the original stays; never creates a first row; organization admin cannot. |
| `GET /api/pilot/nutrition-information` (new; PROPOSED path) | athlete, `coach`, `organization_admin`, `admin` of the caller's own organization | read only: the two Long Road rows below, one copy each, with the source. No athlete data in the request or the response; no write. |
| `GET /api/pilot/parent/athlete-supplements` (new) | `parent`, linked child, youth only | read only: supplement entries and the day's food, fluid and tolerance notes, with the coach note (OD-2026-12-16-005 ruling 1; the coach note per App Overwatch's answer on #2828, comment 7794202166). |
| Parent recovery read (new; path PROPOSED in PR 11) | `parent`, linked child, youth only | read only: sleep opportunity, fatigue and the after-training log. No older check-in answer (OD-2026-12-16-005 ruling 2). |

The Long Road information (OBSERVED at `216a2543`): the importer loads
`apps/web/seed-data/pathway-catalog/seed_pathway_stage_defaults.csv` into
`pilot.pathway_stage_defaults`. The rows `supplement_evidence_information` (kind
`information`) and `supplement_anti_doping_practice` (kind `default_rule`), source
`LR-160`, carry the same text at all 18 stages. The evidence text holds a table
with the columns Supplement, Evidence, Boxing relevance, Dosing and Practical
notes; some doses are per kilogram. No runtime code reads that table today (only
the importer and tests). PROPOSED: the information route reads these two keys
for the caller's organization and returns the table as rows of those five
columns, plus the anti-doping text and the source. It is its own module: it reads
no athlete record, no body mass, and calculates nothing.

BUILT (lane S1, App Overwatch's ruling of 2026-12-19): the route is `GET /api/pilot/nutrition-information` and reads the table from the TRAINING-TRACK row
(the track citing LR-160) through the same reader the dose check uses (`longRoadSupplementTable.ts`), NOT from the `supplement_evidence_information` text above.
Why: the table exists twice in the seed data (as pipe text in the stage defaults and as a structured table in the training track), two copies drift, and the dose check
compares against the track's copy: the screen must show the rows the check uses. The table is available only when the check's own reading is available, otherwise a
reason code and no table. The evidence NOTE (the paragraph before the pipe table) and the anti-doping text still come from the two stage-defaults rows, one copy each.
A test reads both seed files and fails if their tables ever differ row for row.

BUILT (lane S2c, App Overwatch's ruling of 2026-12-19): the same response also carries `nutrition_readings`, the nutrition track's own text (`trk_2df60b2c5aec82`) group by group, read from the same track row. The group that holds the table block (by structure, not by label) is left out: its introduction is the evidence note, its table is the table and its 2.7.1 part is the anti-doping text, each shown once from its own place ("Learn more", 4.3: readings, then table, then the anti-doping text once). Unavailable with a code (`no_current_track`, `ambiguous_track`, `unrecognised`), never a part of a track.

The coach check-in route needs no change: it returns the row as the reader
returns it (`coach/athlete-check-in/route.ts:46-50`), so the two new columns go
out with it once the shared `CHECK_IN_COLUMNS` string (`athleteCheckIns.ts:276-282`)
names them.

None of these takes `organization_id` or `athlete_id` from the athlete's
request (the athlete routes bind to the session's athlete id; the staff routes
take `athlete_id` and run the gate before any read).

### 4.3 Screens

- **Athlete check-in** (`components/AthleteCheckInPanel.tsx`): the sleep
  opportunity box under the sleep box, and fatigue as one more extended scale.
  Stored answers show them the same way as the rest (`StoredAnswers`, `:170-199`).
  Skipping reads "Not answered — you can skip this." as today. No new text.
- **After training** (`components/AthleteWorkspace.tsx`, the check-out block that
  already holds effort, minutes, tag and enjoyment): a quality tap and two short
  text boxes, all optional, after the existing questions.
- **Food and supplements** (new `components/AthleteNutritionLog.tsx`, PROPOSED
  name, mounted beside the check-in). OD-2026-12-16-005 rulings 3a and 3b, and
  the ruling's last line: the exact screen is set here, for two reviewers to read
  before PR 9 is built. Labels are PROPOSED. The card has three parts, in this
  order:
  - **Today's food and fluid log.** The five intake boxes in section 3's order,
    then the optional box "Note for the coach about body mass", then "Save". A
    blank box reads "Not reported" once saved. A saved day shows its text and
    "Fix"; earlier days open from a short list by date and can be fixed too. A
    fix saves a new row and keeps the original (section 3).
  - **Supplements.** The saved entries, newest first, each with "Fix"; with none,
    "No supplements logged". "Add" opens a form with, in order:
    1. "Choose from the Long Road list (optional)": the Supplement column of the
       Long Road table (section 4.2), only the rows with a dose: the last row,
       "Everything else ...", has "—" for its dose and a name longer than
       "Product" allows, so it is not offered (it still shows under "Learn
       more"). Choosing one fills "Product".
    2. "Product": required free text, 1-120 characters. Editing it after a pick
       clears the pick and the dose information shown beside "Dose", but never
       what the person typed in "Dose".
    3. "Dose": optional text, blank at the start. When a Long Road row is picked,
       its Dosing text shows beside the box under "Long Road dose (information).
       Source: LR-160", with "Use this dose". One tap copies the text into the
       box; the person may change or clear it. A per-kilogram dose is shown as
       written and never calculated from body mass. A typed product shows no
       dose and is never matched to a Long Road row, even if the words agree.
    4. "When": optional choice of before, during, after training, or other.
    5. "Batch number": optional, blank at the start.
    6. "Started on" (today at the gym by default) and "Ended on" (optional).
    7. "Note": optional.
    8. "Save" and "Cancel".
    A saved entry shows what was stored, "Not reported" for a blank optional
    field, and "Fix", which saves a new row and keeps the original (section 2.2).
    When the entry was picked from the Long Road list (`long_road_pick`, section
    2.1), that row's dose and source show beside the saved entry and on "Fix",
    as ruling 3b says ("Beside an entry it shows the Long Road dose").
  - **Learn more.** The nutrition track's readings (`trk_2df60b2c5aec82`), then
    the Long Road supplement table with all five columns and its source named,
    then the Long Road anti-doping text, shown once, with its source named. It is
    source text, not an assessment of the athlete or their entries.
  - **Youth line: pending content.** No youth-specific supplement line exists:
    the two Long Road rows carry one identical text at all 18 stages, Y1 to Y5
    included, and the nutrition track has no youth wording (OBSERVED at
    `216a2543`; App Overwatch's answer on #2828, comment 7794202166). Every athlete sees the same Long
    Road text and dose. A youth line is a separate content item; once written and
    approved, it is shown with the dose for an athlete under 18. A lead for that
    content (the review lane's, not ruled): the evidence registry claim A7-027,
    "Supplements - creatine in youth", rated INSUFFICIENT EVIDENCE
    (`seed-data/research-evidence/2026-08-07/evidence_registry_boxing_learning.csv:663`),
    and a SHADOW library passage on the supplement consensus not endorsing youth
    use (`seed-data/shadow-research/2026-08-07/seed_shadow_library_chunks.csv:5271`).
- None of these screens carries a warning, disclaimer, limit or colour for a
  value (the red mark is for a medical stop only, `CLOUD_LANE_RULES.md`).

### 4.4 What the coach sees

Inside the existing wellness panel (`components/CoachWorkspace.tsx:776-812` shape,
fetch at `:2970`, trend lists in `components/CoachAthleteRecords.tsx:83`):
sleep opportunity and fatigue beside the other measures, "Not reported" when
null (`:782-785`, `:921`); a short "After training" list of the athlete's words and
quality tap; a "Food and supplements" list of what was entered, with the entry
dates and a "Fix" action for a coach. All read-back of what the athlete said: no
band, average, "ready", comparison with a Long Road dose, count or alert, as
`CoachWorkspace.tsx:790-794` already requires of the check-in. The existing hold
warning behaviour is unchanged (OD-2026-10-06-024 ruling 1).
The organization admin reads the same lists through the same gate, without "Fix".
The day's food log also shows "Note for the coach about body mass" to coaches as
typed, beside the intake notes and body mass, with no flag or alert
(OD-2026-12-16-005 ruling 3a). It has the same readers and corrections as the
other intake notes (App Overwatch's answer on #2828, comment 7794202166).

### 4.5 What the parent sees

OD-2026-12-16-005 answered Questions 1 and 2. A linked parent of a youth reads,
read-only, in the Parent Hub next to the existing youth-only body-mass card
(the card renders at `components/ParentHub.tsx:1724-1734`, fetched at
`:1106-1122` from `/api/pilot/parent/body-mass`):

- the youth's supplement entries and food, fluid and tolerance notes, with the
  coach note (ruling 1; the coach note per App Overwatch's answer on #2828, comment 7794202166; PR 10);
- the youth's sleep opportunity, fatigue and after-training log (ruling 2;
  PR 11).

For these fields only, this changes the no-parent lines of three entries in
`src/server/pilot/privacyTiers.ts` at `216a2543`: `athlete_check_ins.sleep_opportunity_hours`
(`:534`), `athlete_check_ins.fatigue` (`:551-552`) and the session-log tier
(`:168-170`). The MVP-09 entry `shadow_formula_observations.check_in_answers`
(`:511`, "PARENTS READ NONE OF IT") does not change: it covers the older answers
and the baseline numbers built from them. The ruling cites that line as `:497`
at `a8d14e80`; ruling 2's "for these fields only" governs. PR 11 adds a test that
a parent gets no MVP-09 result. Parents still do not read energy, sleep hours or mood, or any other older
check-in answer. Neither card adds a parent write or correction. An adult
child's records give the parent nothing.

## 5. Split into build PRs

Each is about 400 changed lines or fewer outside tests (estimates are INFERRED
from the line counts of the analogues: the 6-column check-in measures migration is
173 lines and its runner 157; `athleteCycle.ts` 163; the cycle route 86). Every PR
touches a migration or a minor's data, so every PR runs on **Opus**, with two
adversarial fresh-context reviewers (`CLOUD_LANE_RULES.md`, Done). Each of my PRs
declares `MIGRATIONS:` and, for a migration, `pilot:apply-<slug>`. The migration
PRs go first in their pair so production has the columns before the code reads
them.

| PR | Contents | Est. lines (non-test) | Model | Tests it ships with | Waits on |
|---|---|---|---|---|---|
| 1 | Migration 1 + runner + `package.json` and workflow registration | ~250 | Opus | `athleteRecoveryCheckInMeasures.pg.test.ts` (real Postgres: out-of-range refused, null stays null, re-run converges, no destructive statement, existing rows unchanged); `pgTestCoverage.test.ts`; the `declaration` check | none |
| 2 | `fatigue` scale, `sleep_opportunity_hours`, validation, check-in route and panel, `CHECK_IN_COLUMNS`, coach panel display, `docs/design/CHECKIN_API_CONTRACT.md` note | ~190 | Opus | `wellnessScales` test (five anchors, `higher_is_worse`, not in `MINIMAL_CHECK_IN_KEYS`); `athleteCheckInMeasures.pg.test.ts` column/constraint agreement; route test (accepts, refuses bad values with the stated reason, baseline call still receives only the five items); `AthleteCheckInPanel` and `coachWellnessCheckIn.test.tsx` updates; the section 7 guard test | PR 1 applied |
| 3 | Migration 2 + runner + registrations + tier and forbidden-table entries | ~290 | Opus | `athleteSessionLogs.pg.test.ts` (scale, text lengths, one row per session, cascade with the athlete, session of another athlete refused by key); `privacyTiers.test.ts` | none |
| 4 | Server module, athlete and coach session-log routes, inventory entries | ~330 | Opus | module tests; role matrix per route (athlete, coach reaches the whole gym, org admin reads, parent 403, platform owner 403, board 403, other gym 403, deleted athlete); `apiRouteInventory.convention.test.ts` | PR 3 applied |
| 5 | After-training card and coach "After training" list | ~170 | Opus | component tests, including "Not reported", skipping, no derived text | PR 4 |
| 6 | Migration 3 + runner + registrations + tier entries, with the optional coach-note column, the intake correction column and `long_road_pick` | ~400 | Opus | `athleteNutritionLogs.pg.test.ts` (product required, batch blank legal, `ended_on >= started_on`, one successor per entry or intake row, a correction keeps the same athlete and gym day, one current intake row per day, lengths, cascade, coach note optional and stored as typed) | none |
| 7 | Server module and athlete routes: add, correct, read own; intake log with the coach note, first row and corrections | ~380 | Opus | module and route tests; supplement and intake corrections keep the original; any day, no time window; a stale correction is refused; youth path as OD-2026-12-16-005 ruling 1; coach note round trip; guard test that the log modules import or read no library or dose text | PR 6 applied |
| 8 | Coach and organization-admin read routes, coach correct (supplements and intake), coach panel list with the coach note | ~340 | Opus | role matrix; coach may correct any day, org admin may not, a coach never creates a first intake row; other gym 403; "Not reported"; coach note shown as typed; nothing derived | PR 7 |
| 9 | The Long Road information route and the athlete "Food and supplements" card exactly as section 4.3 | ~420 (INFERRED; split the route into its own PR first if it runs over) | Opus | route tests: own organization only, the roles in 4.2, the two LR-160 keys only, one copy each, source returned, no athlete data, no write; component tests: typed product shows no dose, list pick fills product and shows its dose with the source, "Use this dose" copies and the dose can be changed or cleared, per-kilogram text unchanged, nothing calculated, anti-doping text once, empty and saved states, intake fix, no youth line until its content is approved; the section 7 guards | PR 7 |
| 10 | Parent supplement and food-notes card and route, read only | ~180 | Opus | role matrix (linked parent, youth only; adult child gets null; unlinked parent 403); no parent write | PR 7 |
| 11 | Parent recovery card and route: sleep opportunity, fatigue, after-training log; `privacyTiers.ts` for these fields only | ~250 | Opus | role matrix as PR 10; energy, sleep hours and mood absent from the response; a parent gets no MVP-09 result; nothing derived; "Owner's staging check" steps | PRs 2 and 4 (both on main) |

Release grouping follows OD-2026-12-14-013: PRs 1-2, then 3-5, then 6-10, with
11 whenever it is ready (it waits only on PRs 2 and 4), go out as separate small releases, each migration applied to
production before the code that reads it, by App Overwatch.

Collisions: at origin/main `cd02e535` none of the nine open non-bot PRs lists
a file this plan names (checked the first 100 files of each against
`check-in`, `body-mass`, `wellness`, `AthleteWorkspace`, `privacyTiers`,
`package.json`, `apply-migrations`, `apiRouteInventory`). The three registration
files take one line each from every migration or route PR; each PR merges
origin/main in before READY-FOR-MERGE-CHECK and keeps both sides.

## 6. Questions for Jason (answered 2026-12-16, OD-2026-12-16-005)

Searched by subject and by other wordings before writing: in
`docs/current/OWNER_DECISIONS.md` and `docs/backbone/DECISION_REGISTER.json`,
"supplement", "anti-doping", "creatine", "caffeine", "energy drink", "nutrition",
"intake", "diet", "calorie", "recovery", "sleep", "fatigue", "check-in",
"wellness", "parent" next to check-in, "body mass", "weight", "minor", "youth",
"PHYS-07", "handoff". Answered and applied, so not asked: who may write and read
adult entries and who may correct (OD-2026-10-04-006, -029, OD-2026-10-12-016,
section 2.2); that the log carries no gate or threshold (D-PK74-3, D-PK74-4,
OD-2026-10-10-005); that a new check-in measure is optional and behind "Add more
detail" (OD-2026-10-17-023, -035); that the platform owner reads nothing
(`access.ts:385-386`); that records go with the athlete (OD-2026-10-06-023).
The nearest rulings on youth nutrition (`OWNER_DECISIONS.md:8113`, "youth content
and nutrition are all IN scope, as evidence-tiered information and overridable
defaults. Coaches, parents and leadership decide") say what the library may
contain, not who may log or read a youth's supplement entry. All three
questions below are answered; the answers are applied in sections 0 to 5.

---

**Q1, answered.** May an athlete under 18 log their own supplement use and food notes, and who reads those entries? Answer: "Yes" (OD-2026-12-16-005 ruling 1; option A, like body mass, was recommended). Who reads is App Overwatch's application of that "Yes" together with the Q2 "Yes": the body-mass pattern. Applied in sections 2.2, 2.3, 3, 4.2 and 4.5.

---

**Q2, answered.** Should a linked parent be able to see a youth's new recovery fields (sleep opportunity, fatigue, and the after-training log)? Answer: "Yes" (OD-2026-12-16-005 ruling 2: read-only, youth only, in the Parent Hub next to body mass; this went against the recommended A, at the cost of one more build PR, PR 11). Applied in sections 4.2, 4.5 and 5.

---

**Q3, answered.** What should "PHYS-07 handoff" mean inside the app's nutrition log? Answer: "However we need to do it to get nutritional education and eadvise into the app" (OD-2026-12-16-005 rulings 3a and 3b: the optional coach-note line, and nutrition education with the Long Road dose as information and an overridable default). Applied in sections 0, 1, 2.1, 3, 4.2, 4.3, 4.4, 5 and 7.

## 7. Guards that keep the log from judging

Each build PR ships the guard that applies, modelled on `cycleTrackingAthleteOnly.test.ts`
(a source scan that fails if other code names the tables or imports the module):

- No module under `src/server/pilot/formulas/`, the readiness, training-hold,
  SHADOW or board code imports the new session-log, intake or supplement modules,
  and none of them selects the new columns. So nothing new can reach the baseline,
  a hold, a limit or a coach prompt.
- No response from a new route has a band, score, average, count of entries, flag
  or "ready" key (asserted on the JSON keys).
- The supplement and intake modules import nothing from the shadow library or the
  Long Road text, so a dose is never compared with anything. The card's Long Road
  information (PR 9) reaches the screen by its own read-only route (section 4.2),
  not through those modules, and that route reads no athlete record.
- Every Long Road dose shown on a screen is labelled as information, with its
  source named, and is never compared with the dose entered: no "over", "under",
  colour, threshold, gate, readiness band or alert. The default stays
  overridable (OD-2026-12-16-005 ruling 3b).
- Role matrix tests per route (section 5).

Existing readers of the old columns are not touched: MVP-09 reads sleep, energy,
soreness, stress and mood (`check-in/route.ts:63-69`), and the "load up, wellness
down" prompt reads energy and soreness (OD-2026-10-04-015). This plan neither
extends nor removes either.

## 8. Not done here

- No code, migration or test (this PR).
- No weekly trend note (a derived note the owner's row mentions; D-PK74-4 says
  the numbers never become rules).
- No calorie, macro, meal-plan, weight-class or cutting field (the owner's
  Stop_Rules).
- Nothing for supplement scanning, outside product databases, anti-doping list
  checks or batch certification checks: the Long Road text names them as
  information (csv line 12, group 2.7), and a check would be a gate. The optional
  pick from the Long Road table (section 4.3) is in scope: it fills the Product
  box with the Long Road name, which the person may edit, and shows that row's
  dose; it never looks up or checks a product.
- No change to the library records or to `docs/current/ACTIVE_WORK.md`
  (Overwatch writes the row at merge).
