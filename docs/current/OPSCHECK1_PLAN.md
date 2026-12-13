# OPSCHECK-1 plan: two scripts that must not miss anything

Lane brief: WAVE2 2026-12-12, section OPSCHECK-1 (App Overwatch). Read at
origin/main `6cd0b926`. Both findings are App Overwatch's own; the rulings in
the brief are App Overwatch's technical rulings, not Jason's. Labels: OBSERVED
(read in code, file:line), INFERRED, UNVERIFIED. Plan only: nothing is built
before "OVERWATCH: GO". No run against any real database; every database run
below is the local embedded test Postgres (`scripts/test-embedded-pg-server.mjs`).

## Finding A: the pre-deploy schema check cannot see some migrations

CONFIRMED (OBSERVED), `apps/web/scripts/pilot-verify-schema.mjs`:

- `statementsIn` (:73-82) splits each file on every `;` (:79), including the
  `;` inside a `do $$ ... $$` body or a function body. A statement inside a DO
  block is only seen when a split happens to leave it at the start of a piece.
- `expectedObjectsFrom` (:84) expects five kinds only: tables, views, columns
  (`add column`), indexes and constraint NAMES. Nothing for functions or
  their bodies, triggers, comments, a constraint's definition, a column's
  nullability or default, a constraint's validated state, or an object a
  migration drops. The file says so itself (:29-35, "WHAT IT CANNOT SEE").

### Corrected count (OBSERVED at build, 2026-12-13)

The count below is static (the SQL walk only) and found 25. Review of PR a1
found it undercounts: a key the walk loses can still be in the database, made
inline by a CREATE TABLE elsewhere. Leaving each migration out of a real build
on the test Postgres and running origin/main's verifier: **38 of 257 passed**.
The 13 the static count missed: `session_expiry`, `first_login_pin`,
`audit_event_vocabulary`, `board_role`, `coach_coverage`,
`research_requirement_subject`, `one_percent_nomination_athlete_cascade`,
`parent_password`, `progression_gap_recovery`, `microsoft_identity_binding`,
`attendance_reconciled_cancelled`, `medical_restriction_issuer`,
`composite_set_null_scope`. After a1: 15 of the 38 fail when left out
(`dead_schema_removal` on an environment that still has its tables); 23 are in
`NOT_CHECKED` with their reason and printed in every report; the pg suite's
leave-one-out case proves that split exactly.

### Own count (OBSERVED, run 2026-12-12 at `6cd0b926`) (superseded by the corrected count above)

Method, rerunnable: walk the 257 files in apply order (`migrationApplyOrder()`),
take `expectedObjectsFrom(all)`, and for each file M take
`expectedObjectsFrom(all minus M)`. If nothing in the first set is missing
from the second, a database that lacks M has every object the check asks for,
so the check passes it. Runners apply a file inside one transaction
(OBSERVED for `pilot-apply-scheduler-class-coaching-request-migration.mjs:59-73`;
INFERRED for the rest, verified per runner at build), so one checked object
unique to M is enough to catch M's absence.

Result: 257 files, 1240 expected objects, **25 migrations the check cannot
see**:

| # | Migration (`pilot_slice_postgres_<name>_migration.sql`) | What it does that is not checked | Fix in |
|---|---|---|---|
| 1 | `scheduler_tables` | Every object it makes is also in the base schema | a1: proven no-op on base (see below) |
| 2 | `parent_hub_placement` | Redefines `pilot_announcements_placement_check` under the same name, in a DO block | a2: constraint definition |
| 3 | `compliance_rule_seeds` | Seed rows in `pilot.compliance_rules` only | a2: Question 1 |
| 4 | `shadow_formula_foundation` | All 21 objects also in base; `alter column ... set not null / drop default` | a1 no-op proof; a2 column shape |
| 5 | `attendance_parent_method` | Redefines `pilot_scheduler_attendance_method_check`; redefined again by #19 | a2: constraint definition (may prove superseded) |
| 6 | `safety_gate_matrix` | Tables/indexes also in base; seed rows in `pilot.safety_gates` | a2: Question 1 |
| 7 | `safety_escalations` | Table/indexes in base; widens `safety_escalations_source_type_check` in a DO block | a2: constraint definition |
| 8 | `training_holds` | Every object also in base | a1: proven no-op on base |
| 9 | `dead_schema_removal` | Drops three tables | a1: dropped objects must be absent |
| 10 | `drill_owner_authored_label` | Rebuilds `pilot_drill_library_field_provenance_check` by `execute` from an array | a2: named look-for marker |
| 11 | `drill_long_road_label` | Same constraint, same way | a2: named look-for marker |
| 12 | `clearance_type_seeds` | Seed rows in `pilot.clearance_types` only | a2: Question 1 |
| 13 | `attendance_precedence` | Comments only (two tables, one view) | a1: comments |
| 14 | `drill_library_check_drop` | Drops `pilot_drill_library_discipline_check` | a1: dropped objects must be absent |
| 15 | `waiver_parent_fk` | Redefines `pilot_waivers_parent_fk` (`on delete set null (parent_id)`) in a DO block; comment | a1 comment; a2 constraint definition |
| 16 | `discipline_fk_validation` | `validate constraint` on three FKs, in DO blocks | a2: validated state |
| 17 | `calibration_events_freeze_old_parent` | Function body and trigger | a1: function bodies, triggers |
| 18 | `intake_case_primary_athlete` | Backfill `update pilot.intake_cases` only | a2: Question 1 |
| 19 | `attendance_walk_in_method` | Redefines `pilot_scheduler_attendance_method_check` | a2: constraint definition |
| 20 | `org_quotes_d19` | One gym's quote rows (update + insert) only | a2: Question 1 |
| 21 | `contact_clearance_lesson` | Updates one `pilot.safety_gates` text, in a DO block | a2: Question 1 |
| 22 | `workout_template_not_set` | Redefines two checks, drops not-null and defaults, comments by `execute format` | a2: constraint definition, column shape, marker |
| 23 | `sparring_exposure_void_reason_scrub` | Function body and trigger | a1: function bodies, triggers |
| 24 | `scheduler_class_coaching_request` | Adds column `coaching_request_id` and a unique index INSIDE a DO block; comment by `execute format` | a1: DO bodies; a2 marker for the comment |
| 25 | `sparring_free_text_name_scrub` | Two function bodies and triggers | a1: function bodies, triggers |

Wider, by grep (OBSERVED counts, not the property): 145 of 257 files hold a DO
block, 51 create or replace a function, 51 create a trigger, 46 drop a
constraint. Most also add a checked object, so their absence is caught today;
after the fix their DO-block objects, functions and triggers are checked too.

Rows 1, 4, 8 (and the table parts of 6, 7): INFERRED no-ops on a database built
from the current base schema, because the base creates the same objects
(`pilot_slice_postgres.sql`). A database missing those objects already fails
the check (the base's objects are expected). PR a1 proves this on the test
Postgres by comparing the catalog of "all" and "all minus M"; any difference
found becomes a check, not an exemption.

## Fix A, split for size (about 400 changed lines outside tests per PR)

Ruling followed: make the check see them, or make each such migration name
what to look for. No existing check is weakened: the five current kinds, the
apply order, the refusals and the measured floors in
`schemaVerification.pg.test.ts` stay as they are. Read-only stays read-only:
catalog reads only (`pg_proc`, `pg_trigger`, `pg_description`,
`pg_constraint`, `pg_attribute`), no DDL, no row printed. Output stays object
names only.

### PR a1: the reader sees inside DO blocks and function bodies

- Statement reader that respects dollar quotes (`$$`, `$tag$`) and `'...'`
  strings; the bodies of `do` blocks are read with the same rules as top-level
  statements (catches #24's column and index).
- Functions: `create [or replace] function pilot.<name>` -> the last body in
  apply order is expected; compared to `pg_proc.prosrc` with whitespace
  normalised (#17, #23, #25, and every later changed body).
- Triggers: `create trigger <name> ... on pilot.<table>` expected in
  `pg_trigger` (non-internal).
- Dropped objects: a table, view, index, constraint, trigger, function or
  column dropped and not re-created later in apply order is expected ABSENT
  (#9, #14). New `present` list in the failure output, names only.
- Comments: `comment on table|view|column|constraint ... is '<text>'` (static
  text) -> the last text is expected (#13, #15).
- Size: about 250-330 lines in `pilot-verify-schema.mjs`.

### PR a2: definitions, column shape, look-for markers

- Constraint definitions: for a constraint whose definition is written in the
  file, the last definition's fingerprint (its quoted literals and numbers; for
  a foreign key the referenced table, columns and `on delete` action) must
  match `pg_get_constraintdef` (#2, #5, #7, #15, #19, #22). Validated on the
  test Postgres against every constraint before it is turned on; a fingerprint
  that cannot be matched there is not shipped silently, it is reported in the
  PR.
- Column shape: `alter column ... set/drop not null`, `set/drop default` ->
  `pg_attribute.attnotnull` / `atthasdef` (#4, #22).
- Validated state: `validate constraint X` -> `convalidated` (#16).
- Look-for markers for SQL built at run time (`execute`/`execute format`):
  `apps/web/scripts/schema-verify-markers.json`, keyed by migration name, fixed
  read-only kinds only (constraint definition contains a literal, column
  comment equals text) -- never free SQL (#10, #11, #22, #24's comment).
- Data-only migrations: per Question 1.
- Size: about 200-300 lines, plus the JSON.

### Named test and negative control

- Static, no database: `apps/web/scripts/pilot-verify-schema-coverage.test.ts`
  (new). For every file in apply order, `expected(all) \ expected(all minus M)`
  is not empty, or M is on the script's named list (no-op on base; data-only
  per Question 1), each with its reason. A new migration the check cannot see
  turns this red. After a1 the remaining list is written out in the test and
  shrinks; after a2 it holds only the reviewed no-op and data entries.
- Real Postgres, the pass/fail test:
  `cd apps/web && npx jest src/server/pilot/schemaVerification.pg.test.ts`.
  New cases: for each of the 25 above, a database built with every migration
  except that one -> the check fails and names what is missing or present (or,
  for a proven no-op, the catalog equals the full build); one case per new kind
  (DO-block column, function body, trigger, dropped table back, comment,
  constraint definition, not-null, validated, marker). The existing case
  "passes against a database with every migration applied" stays and must
  stay green.
- Negative control: the new cases run against origin/main's
  `pilot-verify-schema.mjs` must fail (the current check passes the 25
  "all minus M" databases). Recorded in each PR.

### File allowlist

- a1: `apps/web/scripts/pilot-verify-schema.mjs`,
  `apps/web/src/server/pilot/schemaVerification.pg.test.ts`,
  `apps/web/scripts/pilot-verify-schema-coverage.test.ts` (new).
- a2: the same three, `apps/web/scripts/schema-verify-markers.json` (new),
  and `scripts/ci-classify-paths.mjs` (register the JSON in
  PG_SUITE_DEPENDENCIES, if the classifier requires it).
- No migration file is edited. MIGRATIONS: NONE for both.

## Finding B: the purge's gym-wide name rule ignores capitals

CONFIRMED (OBSERVED), `apps/web/scripts/pilot-cleanup-deleted-data.mjs`:

- `namePattern` (:358-380) builds one `\m(...)\M` pattern from every name
  part; gym-wide (:347-357, `gymWide`) only drops parts under three letters and
  particles.
- Callers apply it with flag `'gi'` / `~*`, case-insensitive:
  `scrubGymNotes` (:1162, pattern at :1170, statements :1172-1300, called at
  :2029 and :2277) and the gym-wide chat-audit pass (:1385-1396). So removing
  a person named Will blanks "will" in every other note in the gym.

### CONFLICT with OD-2026-10-06-027 (stops PR b)

Jason's Q13 answer, OD-2026-10-06-027 ruling 1: "Gym-wide (Recommended)". The
question's own text named this case: "gym-wide removes their name everywhere,
but a common name like 'Will' would also blank that word in other kids' notes",
and the picked option reads "Their name is removed from every kept AI note in
the gym; occasional over-blanking of common words." The brief's rule keeps
lower-case "will" in other people's notes, so a note that typed the person's
name in lower case ("tell will to wrap up") keeps the name. That narrows what
Jason chose, on the exact example his question named. Per CLOUD_LANE_RULES
("Do not reverse a ruling ... put CONFLICT in the PR and stop that part") PR b
is not built until Overwatch answers; if it needs Jason, Overwatch asks.

### What the brief's rule would do, case by case (for the decision, not built)

Gym-wide pass only; the person's own notes and the notes about them keep
matching in any case. "Word-name" = a single first name that is an everyday
English word (needs a source: Question 2).

| Case (person "Will Pike" purged) | Today | Under the rule |
|---|---|---|
| "ask Will about pads" (capital, mid-sentence) | replaced | replaced |
| "he will hold pads" (lower case) | replaced | kept |
| "Will you hold pads?" (capital, sentence start) | replaced | cannot tell: Question 3 |
| "WILL" in all capitals | replaced | cannot tell: Question 3 |
| "Will Pike" / "will pike" (full name) | replaced | replaced, any case |
| "Pike" alone (surname) | replaced | replaced (the rule covers first names only) |
| "Jaxon" / "jaxon" (first name, not a word) | replaced | replaced, any case |
| "Will's gloves" (capital, mid-sentence) | replaced | replaced |
| Sentence start = start of text, a new line, or after `.` `!` `?` (allowing a quote or bracket) | n/a | used to decide "cannot tell" |
| Rows the rule cannot tell | n/a | reported: table and row id only, never the text |

Build outline if cleared: Postgres ARE embedded options apply to the whole
pattern, so the gym-wide pass becomes two passes per statement: the full names
and non-word parts case-insensitive (as today, first, longest first), then the
word-names case-sensitive with a sentence-start lookbehind. A third read lists
"cannot tell" rows (id, table). Named test:
`cd apps/web && npx jest src/server/pilot/gymNameScrubPurge.pg.test.ts`, one
case per row of the table; negative control: the lower-case and sentence-start
cases fail against origin/main. Allowlist: `pilot-cleanup-deleted-data.mjs`,
`gymNameScrubPurge.pg.test.ts`, the word list file if Question 2 picks one.
Size about 150-250 lines.

## Questions

QUESTION FOR App Overwatch 1: data-only migrations (#3, #6 rows, #12, #18, #20, #21) in a schema check?
- A) (Recommended) Named, not probed: the script carries each by name with its
  one-line reason ("seed rows, written per gym by app code" / "backfill of
  member rows"), and the coverage test fails any NEW migration that is neither
  seen nor named. Why: these rows are also written by app code
  (`src/server/pilot/complianceRuleSeeds.ts`, `clearanceTypeSeeds.ts`,
  `safetyGateSeeds.ts`, `orgQuotes.ts`), and a gym can deactivate its quotes,
  so a row probe can fail a correct deploy; #18 backfills member rows that
  later writes may legitimately leave null.
- B) Row probes for reference rows (`safety_gates`, `compliance_rules`,
  `clearance_types` by key, existence only, nothing printed), named for #18 and
  #20.
- Checked, not answered in: OWNER_DECISIONS.md, the WAVE2 brief, CLOUD_LANE_RULES.md, `pilot-verify-schema.mjs` docblock.

QUESTION FOR App Overwatch 2 (only if PR b is cleared): what source defines "everyday English word"?
- A) (Recommended) A fixed list in the script, reviewed in the PR, seeded with
  the brief's five (Will, Grace, Hope, Mark, May) plus any Overwatch names; a
  name not on it keeps today's any-case match, so the list can only reduce
  over-blanking, never removal.
- B) A published English word list committed as data (with its licence).
- Checked, not answered in: OWNER_DECISIONS.md (OD-2026-10-06-027 says "common words", no list), the brief, `docs/research/`, the repo (no word list).

QUESTION FOR App Overwatch 3 (only if PR b is cleared): a word-name with a capital at a sentence start, or in all capitals?
- A) (Recommended) Replaced AND the row reported (table, id): "removing the person's name still comes first".
- B) Kept and the row reported, so a person decides.
- Checked, not answered in: the brief ("where the rule cannot tell, report the row"), OWNER_DECISIONS.md.

## Held files

No open PR touches any file in either allowlist (86 files across all open PRs
checked 2026-12-12). None of the brief's held files is touched.
