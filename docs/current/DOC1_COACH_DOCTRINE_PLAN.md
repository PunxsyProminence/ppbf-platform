# DOC-1 plan: coach doctrine (CAP-O-002), written by the gym's staff, read by its coaches

Lane DOC-1, started by App Overwatch 2026-12-07 under Jason's finish plan ("Q1 A, Q2 A") and OD-2026-12-03-011. Plan only; nothing is built before "OVERWATCH: GO".

Base: `origin/main` at `b9c5e66` (after #2473). Paths are under `apps/web/` unless shown. Labels: OBSERVED = read in the file at that line; INFERRED = my reading.

## 1. What "coach doctrine" means here, and where that comes from

- **CAP-O-002** (`PRODUCT_CAPABILITIES.json:7818-7830`) is a name and a domain only: "Coach doctrine within the owner-approved Coach operating system domain", with "Responsible human retains final real-world authority" and "Role/relationship authorization and organization isolation apply". Its cited owner-decision file (`PPBF_OWNER_DECISION_COACH_OS_INTERVENTIONS_CLASS_PROGRAM_OPERATIONS_2026-08-22.md`) is not in the repository (a search of the repository's file names found no match; OneDrive not checked: a cloud lane cannot read it). OBSERVED.
- **Module 110 "Coaching Doctrine Engine"** (`docs/capabilities/modules/110-coaching-doctrine-engine.md:1-21`) is a scaffold stub: no intent written (:15-16), "Code: none" (:7), boundaries only (:19-21). OBSERVED.
- **Other readings of "doctrine" found** (grep for `doctrine` over `docs/` and `apps/`):
  - The archived build plan says module 110 is "SHADOW doctrine filtering" (`docs/archive/2026-10-16/CAPABILITY_BUILD_PLAN_2026-08-03.md:218`). Archive is history, not authority (`AGENT_KERNEL.md:683`), and SHADOW reading doctrine is out of this lane's scope. This build makes the record such a later step could read; it does not build that step.
  - `docs/SHADOW_AUTHORITY_MODEL.md:3` calls itself "Canonical doctrine": that is the platform's own SHADOW rules, not anything a gym writes. `AGENT_KERNEL.md:336` "Authority doctrine" is how AI work treats a coach's authority. Neither is gym content.
  - SHADOW's hard-coded prompt (`src/server/pilot/shadowChat.ts:1624-1664`, per CONFIRM-XW #2477 row CAP-O-002) is not coach-authored.
  - The intervention-protocols route calls protocols with no athlete "gym doctrine" (`app/api/pilot/coach/intervention-protocols/route.ts:28-29`); those are hypothesis-and-plan records, not principles.
  - The SHADOW library accepts a gym `internal_policy` source titled "Gym doctrine" in a test (`src/server/pilot/platformShelfWrites.pg.test.ts:449`); that shelf feeds SHADOW after review, so using it would make SHADOW read doctrine (out of scope).
- **The reading I build to (INFERRED, no document defines it):** the gym's own written coaching principles and rules: short entries, each with a title, the text, an optional area, who wrote it and when, kept for one organization, written by its coaches and admins and read by its coaches on a coach screen. That matches CAP-O-002's domain and the brief. Entries are information: they block, gate or warn nothing, and a coach still decides on the floor (`AGENT_KERNEL.md:341-351`).

## 2. Why a new table (reuse checked first)

- **Cue library:** read-only; "cue authoring stays inside drill records" (`app/api/pilot/coach/cue-library/route.ts:19-20`). No store of its own. Does not fit.
- **Behaviour standards** (`pilot.behavior_standards`, `infra/azure/pilot_slice_postgres_behavior_standards_migration.sql:30-49`): every row must name one of ten recognition kinds (`recognition_kind` NOT NULL with a CHECK, :35, :42-48) because a standard is met by an athlete. A doctrine entry is not met by anyone. Does not fit without changing what that table means.
- **Intervention protocols:** required hypothesis, target problem, expected outcome (`route.ts:45-55`). Does not fit.
- **SHADOW library shelf:** feeds SHADOW (above). Out of scope.

So: **one new table, `pilot.coach_doctrine_entries`, by one new migration** (section 5). Its access pattern copies behaviour standards and the drill-author routes.

## 3. What I will build

### A. Storage (PR DOC-1a)

`pilot.coach_doctrine_entries`:

| column | type | rule |
|---|---|---|
| `organization_id` | text not null | references `pilot.organizations` on delete cascade |
| `entry_id` | text not null | random UUID; primary key `(organization_id, entry_id)` |
| `title` | text not null | trimmed length 1-200 |
| `body` | text not null | trimmed length 1-8000 |
| `area` | text null | `boxing`, `conditioning`, `safety`, `conduct`, or none (Q2) |
| `active` | boolean not null default true | false = retired |
| `created_by_account_id`, `created_by_role` | text not null | references `pilot.accounts`; the role the writer held |
| `created_at` | timestamptz not null default now() | |
| `updated_by_account_id`, `updated_by_role`, `updated_at` | null until the first edit or retire | |

Plus one index `(organization_id, active)`. Idempotent (`create ... if not exists`), no drops, no change to any existing table.

`src/server/pilot/coachDoctrine.ts`: `listDoctrine(orgId, includeRetired)`, `createDoctrineEntry`, `editDoctrineEntry`, `retireDoctrineEntry`. Every query is keyed on `organization_id = $1` from the caller's principal; edit and retire update `where organization_id = $1 and entry_id = $2 and active`, so another gym's id or a retired entry changes no row and returns null. Author names come from the existing `getStaffAuthorName(orgId, accountId, role)` (`src/server/pilot/achievements.ts:352-359`), which names a coach as coaches are named elsewhere and an admin without the "Coach" title, falls back to "Gym office", and only resolves members of that organization (`achievements.ts:361-372`). No email is ever returned.

Retire, not delete: nothing is hard-deleted. Edits change the entry in place and record who and when; earlier wording is not kept (smallest version; a version history like intervention protocols' is a later step if wanted).

### B. Route and screen (PR DOC-1b)

**New route `/api/pilot/coach/doctrine`** (`app/api/pilot/coach/doctrine/route.ts`):

| method | does | roles |
|---|---|---|
| GET | the gym's active entries; `?include_retired=true` adds retired ones | READERS (Q1; recommended `coach`, `organization_admin`, `admin`) |
| POST | add an entry `{title, body, area?}` | WRITERS: `coach`, `organization_admin`, `admin` |
| PATCH | `{entry_id, action: 'edit', title, body, area?}` or `{entry_id, action: 'retire'}` | WRITERS |

- `requirePrincipal`, then `requireRole` **before any body or query parsing** (the ordering rule in `src/server/pilot/coachingContentAccess.ts:67-76`).
- The organization is always `principal.organizationId`; no request field names an organization. Another gym's `entry_id`, or a retired one on edit, answers `hiddenNotFound()` (404), as behaviour standards do (`app/api/pilot/coach/behavior-standards/route.ts:105-106`).
- Each write writes one audit event (`writePilotAuditEvent`, event types `create` / `update`, entity type `coach_doctrine_entry`, details `{action, area}`, never the text).
- `organization_admin` and legacy `admin` are one role to `requireRole` (`src/server/pilot/access.test.ts:72-78`; `ORGANIZATION_ROLE_MODEL.md:9`).

**Writers, and the source for them.** The brief: organization_admin, "and coach, if an existing ruling or role pattern says coaches author content like the cue library". Cues are authored inside drill records, and drill authoring is `DRILL_AUTHOR_ROLES = ['coach', 'organization_admin', 'admin']` (`app/api/pilot/drills/route.ts:38`, `drill-library/route.ts:175`, `workout-templates/route.ts:126`); the org-wide "gym doctrine" protocols are written by the same three (`intervention-protocols/route.ts:31`). So coaches write. The pattern I am not copying: behaviour standards keep posting admin-only because a standard "declares what this gym expects of everyone" (`behavior-standards/route.ts:23-24,41`). If Overwatch reads doctrine that way, the GO can say "writers admin-only" and the only change is the WRITERS constant. No board, athlete, parent, volunteer, staff or platform_owner writes.

**New page `/coach/doctrine`**, title "Coach doctrine" (`app/coach/doctrine/page.tsx`, `layout.tsx`):
- `RoleSessionGate allowedRoles={['coach', 'admin']}`, as the cue library and standards pages (`app/coach/cue-library/page.tsx:75`, `behavior-standards/page.tsx:220`).
- `KioskSurface` layout (55px controls, 19.1px type floor), as both neighbours (`app/coach/behavior-standards/layout.tsx`).
- Lists entries grouped by area ("No area" last), each with title, text, "Written by <name>, <date>" and, once edited, "Last changed by <name>, <date>". Add, Edit and Retire (Retire asks once to confirm). "Show retired entries" toggle.
- "Safety" is a plain text label: no red, no `--locked` (OD-2026-09-29-001). No warnings or disclaimers.
- Door: Building map entry in the drill cabinet next to the Cue Library (`components/buildingMap.ts:536`, roles `['coach', 'admin']`), the Plan group of the coach job bar (`components/jobBars.ts:121`), and `components/roomPlaces.ts:104`.

### Not built (scope)

SHADOW reading doctrine; any athlete or parent view; any athlete data (the table has no athlete column); version history; ordering controls; module 110's doc rows (held by #2476, which edits that file) and CAP-O-002's state in `PRODUCT_CAPABILITIES.json` (left to Overwatch after merge).

## 4. Split, allowlist and size

About 700 non-test lines in all, so two build PRs, in order. DOC-1b needs DOC-1a merged and its migration applied before it deploys.

**DOC-1a, storage** (this PR after the GO; about 320 non-test lines):
- `infra/azure/pilot_slice_postgres_coach_doctrine_entries_migration.sql` (new, ~70)
- `apps/web/scripts/pilot-apply-coach-doctrine-entries-migration.mjs` (new runner, ~130, shaped as `pilot-apply-behavior-standards-migration.mjs` with the write-target guard of `pilot-apply-labelling-mode-sessions-migration.mjs`)
- `apps/web/scripts/pilot-apply-coach-doctrine-entries-migration.test.ts` (new, test)
- `apps/web/src/server/pilot/coachDoctrine.ts` (new, ~110)
- `apps/web/src/server/pilot/coachDoctrine.pg.test.ts` (new, test; added to the `test:migrations` chain)
- registration lines: `apps/web/package.json`, `.github/workflows/apply-migrations.yml`, `apps/web/src/server/pilot/migrationDispatchCoverage.test.ts`
- `scripts/ci-classify-paths.mjs` only if CI needs it (`src/server/pilot/` already routes to the pg suites, `scripts/ci-classify-paths.mjs:146-149`)
- this plan file

**DOC-1b, route and page** (its own draft PR, `STACKED ON` DOC-1a; about 385 non-test lines):
- `apps/web/app/api/pilot/coach/doctrine/route.ts` (new, ~120) and `route.test.ts` (new, test)
- `apps/web/app/coach/doctrine/page.tsx` (new, ~220), `layout.tsx` (new, 10), `page.test.tsx` (new, test)
- registration lines: `apps/web/src/server/pilot/apiRouteInventory.json`, `apps/web/components/buildingMap.ts`, `components/jobBars.ts`, `components/roomPlaces.ts`
- list lines in tests that enumerate coach pages, if they require one: `apps/web/src/design/kioskTapFloor.test.tsx`, `apps/web/components/backLinksNeverBounce.test.ts`, `apps/web/components/buildingMapCoverage.test.ts`

If any other file turns out to need a line, I post it here and wait.

**Collisions** (open PRs' file lists read over REST, 2026-12-07): #2478 adds to `apiRouteInventory.json` (a registration file: I add my entry and keep both sides). #2476 edits `docs/capabilities/modules/110-coaching-doctrine-engine.md`, which I do not touch. #2479, #2477, #2408, #2364 touch only their own docs. No other overlap.

## 5. Migration, routes, roles, gates

- **Migration:** `coach-doctrine-entries` (runner `pilot:apply-coach-doctrine-entries`), one new table, no change to an existing one. I never apply it.
- **New route:** `/api/pilot/coach/doctrine` GET / POST / PATCH, roles as above.
- **New page gate:** `/coach/doctrine`, `RoleSessionGate ['coach', 'admin']`.
- No existing role, gate or permission line changes.

## 6. Tests (the named pass/fail tests)

- **DOC-1b: `apps/web/app/api/pilot/coach/doctrine/route.test.ts`**, run here with jest. It passes only if:
  - every role outside READERS gets 403 on GET, and every role outside WRITERS gets 403 on POST and PATCH, with the data layer never called (a role matrix over all nine roles);
  - every read and write passes `principal.organizationId` to the data layer, and an `organization_id` in the body or query is ignored;
  - another gym's `entry_id` answers 404 the same way as a missing one;
  - each write writes one audit event with no text in it.
- **DOC-1a: `apps/web/src/server/pilot/coachDoctrine.pg.test.ts`** against a real Postgres: two gyms; gym B's list never shows gym A's entries; edit and retire under gym B's id change no gym A row; empty and over-long title or text and an unknown area are refused by the table; the migration runs twice without change.
- Each guard is broken once and watched to fail (`npm run mutation:prove` or by hand) before I say it bites.

## 7. Before building: CAN / CAN'T / NOT SURE

- CAN write the SQL, runner, module, route, page and tests: the patterns are in the files cited above.
- NOT SURE: `npm ci` in this container (no `node_modules` now). Smallest test: run it first after the GO.
- NOT SURE: running `.pg.test.ts` here. No Postgres server binary on PATH (only `psql`), and `AGENT_KERNEL.md:623-628` records a cloud session cannot. Smallest test: run the new pg suite once after `npm ci`. If it cannot, CI's `test:migrations` shards are the run, and I say so.
- CAN schedule my own 30-minute checks in this session.
- CAN'T and won't: merge, deploy, apply migrations, touch any database.

## 8. Review

Each build PR gets two fresh-context reviewer subagents given the brief and the diff: one checks who can read and write what, across organizations; one checks the migration and data layer. Findings are fixed or answered in the PR.

## 9. Questions

### QUESTION FOR App Overwatch: Who may read the doctrine through the API?

Official: GET `/api/pilot/coach/doctrine` admits which roles? Options, recommended first:
- **A (Rec.): staff only, `coach`, `organization_admin`, `admin`.** Same as behaviour standards' readers (`behavior-standards/route.ts:40,54`) and intervention protocols, whose org-wide rows are called "gym doctrine" (`intervention-protocols/route.ts:28-31`). Fits the brief ("readable by its coaches"; athlete and parent views out of scope).
- **B: `COACHING_CONTENT_READER_ROLES`** (eight roles, athletes and parents included, board excluded; `src/server/pilot/coachingContentAccess.ts:93-102`), if OD-2026-08-28-005 ("the drill and cue read policy governs the content CLASS") is read to cover doctrine. No page would show it to them in this lane; the API would.

Plain: should only coaches and admins be able to read the gym's doctrine, or everyone who can read the drill library? A keeps it to coaches and admins.

Checked, not answered in: `docs/current/OWNER_DECISIONS.md` (OD-2026-08-28-005 names drills, cues, session scripts and workout templates, `:20491-20515`; no entry names doctrine; grep `doctrine`), `docs/research/` (no `doctrine` hit), `docs/content-review/w4-sizing/W4_SIZING.md` (no hit), the brief, this PR's comments (none yet).

### QUESTION FOR App Overwatch: Is "area" a fixed list or free text?

Official: `area` is (A, Rec.) one of `boxing`, `conditioning`, `safety`, `conduct`, or none, held by a CHECK, so a new area is a small later migration; or (B) free text up to 40 characters.

Plain: should coaches pick the area from the four the brief names, or type their own? A keeps the list tidy; B is more flexible.

Checked, not answered in: the brief names the four "such as" (not a closed list); `OWNER_DECISIONS.md`, `docs/research/`, `W4_SIZING.md`: no hit for doctrine areas.
