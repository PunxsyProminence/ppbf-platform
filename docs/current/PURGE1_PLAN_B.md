# PURGE-1 PR b plan: a purged person's name leaves the other sparring free text

This is lane PURGE-1, PR b. Overwatch defined it in the GO comment on #2668 (2026-12-12): "`sparring_exposure.coach_note`,
`stop_reason` and `device_note`, and `sparring_incidents.coach_note`, `follow_up_note` and
`void_reason`. It is the same rule (OD-2026-10-06-027 "Gym-wide") and the same script [...] First check
OWNER_DECISIONS for any rule that keeps incident records unchanged; if one exists, write CONFLICT for
those columns only. Replace only the name; the rest of each record stays."

This is a read-only plan; nothing is built before "OVERWATCH: GO". It was checked at origin/main
`b8e1fa29f13679100126a0d2cc8876431a908564`, which is PR a (#2668) merged.
Labels: OBSERVED means read in code (file:line); INFERRED means reasoned from the code but not read directly.

## What is there now (OBSERVED)

- **The purge** (`apps/web/scripts/pilot-cleanup-deleted-data.mjs`, `scrubGymNotes`). Since PR a it scrubs
  `sparring_exposure.void_reason` and the partner note. It never touches the six columns below.
- **`pilot.sparring_exposure`** (`infra/azure/pilot_slice_postgres_sparring_exposure_and_load_migration.sql:75-85`):
  - `coach_note` is text, not null, default ''.
  - `stop_reason` is text and may be null. The stop check at `:98` requires it whenever `stopped_early` is set.
  - `device_note` is text and may be null.
  - No database length check on any of the three. The route caps `coach_note` at 2000 and `stop_reason` at 500
    (`app/api/pilot/coach/sparring-exposure/route.ts:125-126`); no route writes `device_note`.
- **The segment guard after PR a**
  (`infra/azure/pilot_slice_postgres_sparring_exposure_void_reason_scrub_migration.sql`):
  - A live segment takes any change.
  - A voided segment takes only the exact scrub of `void_reason`. A scrub of these three columns on a voided
    segment is refused today.
- **`pilot.sparring_incidents`** (`infra/azure/pilot_slice_postgres_sparring_incidents_migration.sql`).
  `coach_note` and `follow_up_note` are each at most 2000 characters (`:118`, `:126`). `void_reason` is 1 to 500
  after trimming (`:177-183`). The guard `pilot.sparring_incidents_guard()` (`:198-319`):
  - `coach_note` is one of the fixed facts (`:223-229`, `SPARRING_INCIDENT_FIXED_FIELDS`).
  - `follow_up_note` is set once (`:265-273`, `SPARRING_INCIDENT_SET_ONCE`).
  - A voided record takes nothing more (`:230-243`, `SPARRING_INCIDENT_VOIDED`).
  - Every update also sets `updated_at` (`:311`).
  - So every scrub of these three columns is refused today.

## Is there an owner rule that keeps incident records unchanged? No, so no CONFLICT

I searched `docs/current/OWNER_DECISIONS.md` for incident, immutable, append-only, "as written" and
never edited.
- **Approved schema P20** (Jason, 2026-10-25, D-X01; `docs/backbone/SCHEMA_PROPOSAL.md:271-284`). It lists the
  fields and "Never holds a save". It says nothing about edits.
- **OD-2026-12-02-005** is App Overwatch's own calls, and it says nothing about edits.
- **"Original reasons are kept"** (OWNER_DECISIONS.md:7382; D-X02, P21) is about the override pick-list, not
  incidents.
- **Where "facts fixed once written" comes from:** the build plan PR #2309 (OVERWATCH GO 2026-12-02,
  "P22's guard pattern"; migration header `:40-48`). That is a technical design, not Jason's words.

So the scrub may change these columns. The guard keeps every other rule.

## The fix (one PR)

The same purge, the same pattern (`namePattern(names, true)`), the same `~* $2` match in the purged
person's gym only, and the same `'[name]'` / `'gi'` replacement. Each field uses the rule the purge already
applies to a column of its kind:

| Column | Expression (old value -> new) | Existing rule it copies |
|---|---|---|
| `sparring_exposure.coach_note`, `stop_reason`, `device_note` | `regexp_replace(col, $2, '[name]', 'gi')` | `scrubGymNotes`' `scrub()` for columns with no length check (chat messages, feedback) |
| `sparring_incidents.coach_note`, `follow_up_note` | `left(regexp_replace(col, $2, '[name]', 'gi'), 2000)` | the behaviour-note rule (capped at the column's 2000) |
| `sparring_incidents.void_reason` | `btrim(left(regexp_replace(col, $2, '[name]', 'gi'), 500), E' \t\r\n')` | PR a's segment void reason (the pain-note rule) |

1. **The purge** (`scrubGymNotes`): two updates, each inside the existing `withNameScrubPattern`.
   - The first touches the segment's three columns. It changes a column only where that column matches, so
     the rest of the row stays.
   - The second touches the incident's three columns, the same way.
   - Two new counts go in the log and the `data_purged` row, rows changed per table, with no name:
     `sparring_segment_notes` and `sparring_incident_notes`. Several fields per table share one count, as
     `shadow_research_rows` does. PR a's `sparring_void_reasons` count stays as it is.
2. **One migration**, `sparring-free-text-name-scrub`. It does two things:
   - **Segment guard:** replaces `pilot.sparring_exposure_void_guard()` with PR a's guard. The one admission
     on a voided segment now covers `void_reason`, `coach_note`, `stop_reason` and `device_note`. While the
     purge's pattern is set, each may stay as it was or become EXACTLY its expression above, and every other
     column must be unchanged.
   - **Incident guard:** replaces `pilot.sparring_incidents_guard()` with today's guard plus one admission,
     taken before every other check. While the pattern is set, `coach_note`, `follow_up_note` and
     `void_reason` may each stay or become exactly their expressions, and every other column, `updated_at`
     included, must be unchanged.
     - The admission returns the row without bumping `updated_at`, so the scrub moves nothing but the names.
     - Every other path is today's guard word for word: fixed facts, set-once follow-ups, voided records, the
       void, the date checks, and never deleted.
   - **Runner** `pilot-apply-sparring-free-text-name-scrub-migration.mjs`. It pins
     `set local search_path to pg_catalog` before its readiness read. Readiness checks both triggers exactly
     and that both function bodies hold their refusal markers and `pilot.name_scrub_pattern`.
   - **Order check** in the runner's own test: this migration runs after `sparring-incidents` and
     `sparring-exposure-void-reason-scrub`. Nothing goes in `migrationDispatchCoverage.test.ts` (PR a lesson).
   - **Registration:** `apps/web/package.json` and `.github/workflows/apply-migrations.yml`, the shared
     add-a-line files.
3. **The purge refusal from PR a, widened.** The purge refuses before deleting anything when either guard
   lacks the new admission. It uses the same refusal, `SPARRING_VOID_REASON_SCRUB_NOT_READY`, renamed
   `SPARRING_NAME_SCRUB_NOT_READY` with the same shape. A purge never fails halfway (GO check 1 on #2668).

**What does not change:**
- who may purge and when;
- who reads segments and incidents (the coach and the gym admin);
- who may record, follow up or void an incident;
- a void is still set once and never undone;
- an incident is never deleted;
- the audit row's existing keys (two count keys are added);
- no new warning, no UI change, no AI.

Another gym's rows are never matched, and a live person's name stays.

## File allowlist

- `apps/web/scripts/pilot-cleanup-deleted-data.mjs`
- `infra/azure/pilot_slice_postgres_sparring_free_text_name_scrub_migration.sql` (new)
- `apps/web/scripts/pilot-apply-sparring-free-text-name-scrub-migration.mjs` (new) and its unit test
- `apps/web/src/server/pilot/gymNameScrubPurge.pg.test.ts` (extended)
- `apps/web/src/server/pilot/sparringFreeTextNameScrub.pg.test.ts` (new): each guard admits exactly the
  scrub and still refuses everything else
- shared registration lines: `apps/web/package.json`, `.github/workflows/apply-migrations.yml`
- this plan file

## Named test

`npm run test:migrations:gym-name-scrub-purge`, on embedded Postgres only. After the purge:
- no segment note, stop reason or device note names the purged child or guardian, on live and voided segments alike;
- no incident coach note, follow-up note or void reason names them;
- every other column is unchanged, `updated_at` and recorders included;
- the live athlete's name stays, and the other gym's rows are untouched;
- the dry run changes nothing;
- the `data_purged` row carries the two counts and no name;
- the purge refuses before deleting anything when the new migration is not applied.

Negative control: the same tests against origin/main's source fail.

## Size

About 360 changed lines outside tests:
- migration SQL about 190 (most of it the incident guard restated whole, as `create or replace` needs);
- runner about 130;
- purge about 40;
- registrations about 5.

## Open PRs sharing a file

Re-checked 2026-12-12 15:45Z: #2597 and #2676 hold `apply-migrations.yml` and `package.json` (shared
add-a-line files only). No open PR touches the purge script or the sparring migrations. Per Overwatch's
order, this PR merges main in once, only when its turn comes.

## Questions

QUESTION FOR App Overwatch (Q1): does the scrub of an incident leave `updated_at` as it was?
- A (recommended): yes. The scrub changes nothing but the names, so the record does not read as edited.
- B: no. Let the guard bump `updated_at` as it does on every other update.

In plain words: should the incident record look untouched apart from the names?

QUESTION FOR App Overwatch (Q2): reviewer 1 on #2668 found more free text the purge does not scrub.
`normalizeDimensions` (`app/api/pilot/shadow/formulas/observations/route.ts:75-100`) accepts any string key, up
to 300 characters, on any observation kind. Does that join this PR?
- A (recommended): no. It needs its own finding and brief, because it is any key on any kind, not a named
  column.
- B: yes. Scrub every string value in `dimensions` of every observation kind.

Checked, not answered in: OWNER_DECISIONS.md (OD-2026-10-06-027, OD-2026-12-02-005, D-X01, D-X02),
`docs/backbone/SCHEMA_PROPOSAL.md` P20/P22, CLOUD_LANE_RULES.md, #2668's OVERWATCH comments.

## Out of scope, reported

`sparring_exposure.partner_athlete_id` keeps a purged partner's id on another member's segment. It is an id,
not free text, and nothing in the purge clears it (OBSERVED: no foreign key,
`..._sparring_exposure_and_load_migration.sql:63`). Reported for Overwatch; not touched.
