# ICOMP-1 plan: intervention comparison (CAP-G-016)

Lane ICOMP-1, started by App Overwatch on 2026-12-08 under Jason's finish plan ("Q1 A, Q2 A") and OD-2026-12-03-011 ("i want to get everything started that missing"). Read on `origin/main` at `e120aa60a2435bf1865affb91a5c253d0294ef0b`. This file is the plan only. Nothing is built until a comment starting "OVERWATCH: GO".

Labels: OBSERVED (read in code, file:line at the SHA above), INFERRED, UNVERIFIED.

## 1. What already exists

### Storage (OBSERVED)

- `pilot.intervention_protocols` (`infra/azure/pilot_slice_postgres_intervention_protocols_migration.sql:29-68`). Every version of a protocol is its own row. Versions share `lineage_id`, count up in `version`, and name the row they replace in `supersedes_protocol_id`. The older row is stamped `superseded` and never edited.
- A revision copies `athlete_id` from the row it replaces (`apps/web/src/server/pilot/interventionProtocols.ts:200-206`). So every version in a lineage belongs to the same athlete, or to no athlete (an org-general protocol).
- `pilot.intervention_executions`. Each execution stores the `protocol_id` and `protocol_version` it was started under (`interventionExecutions.ts:263-276`). A correction keeps both (`interventionExecutions.ts:515-523`). So "the executions run under version N" is a plain filter on `protocol_id`.
- `pilot.intervention_outcome_reviews`. Holds the coach's recorded result for one execution: `performance_result`, `hypothesis_result`, `learning_signal` and notes. Read with `getActiveReview` (`interventionEvidence.ts:577`).

### Routes that read them (OBSERVED)

| Route | Roles | Athlete gate | What it returns |
|---|---|---|---|
| `GET /api/pilot/coach/intervention-protocols` (`route.ts:63-75`) | coach, organization_admin, admin | org-general rows to every admitted role; athlete rows only if `accessibleAthleteIds` admits the athlete | the current version of each lineage (active or retired). **Superseded versions are not returned** (`interventionProtocols.ts:144-151`) |
| `GET /api/pilot/coach/intervention-executions` (`route.ts:84-101`) | the same three | `athlete_id` param through `assertActorCanAccessAthlete`, otherwise filtered by `accessibleAthleteIds` | current executions |
| `GET /api/pilot/coach/intervention-review` (`route.ts:52-80`) | the same three | the same as executions | each current execution with its decision text, evidence links, active review and earlier verdicts |

Every write (POST and PATCH) on all three routes gates on the athlete stored on the target row. This lane adds no write.

### Every other reader of protocols, versions and executions (OBSERVED, `grep -rn` over `apps/web/{app,src,components,lib,scripts}` for the four table names and the three module imports)

- Client callers of the three GETs: `app/coach/intervention-protocols/page.tsx:87`, `app/coach/intervention-executions/page.tsx:133,163`, `app/coach/intervention-review/page.tsx:133`, `components/SessionScriptLiveDelivery.tsx:560,631` (OUTCOME-1's file: not edited).
- `src/server/pilot/auditEntityOwners.ts:85-94`: finds which athlete owns an execution, link or review, for the audit reader.
- `src/server/pilot/blockReview.ts:366,426`: counts executions inside a development block.
- `src/server/pilot/sessionScriptRuns.ts:181,222`: uses an execution's time as a session-run activity signal.
- `src/server/pilot/patterns/types.ts:492-536`: types only. The lesson evaluator `patterns/lessons.ts` is SKREG-1's file and has no non-test caller (CONFIRM-XW row CAP-I-010).
- The four migration runners under `apps/web/scripts/pilot-apply-intervention-*` and `pilot-apply-learning-loop-migration.mjs`, `pilot-apply-composite-set-null-scope-migration.mjs`.

None of these is changed.

### What is missing (OBSERVED)

- No route returns a superseded version. The protocols screen shows one row per lineage (`page.tsx:321-332`), and its own comment says superseded rows "only appear via lineage reads" (`interventionProtocols.ts:142-143`), but no such read exists.
- The review screen shows executions one at a time. Nothing puts two versions, or what was run under each, next to each other.

## 2. What is compared, and where it shows

On **Intervention Protocols** (`/coach/intervention-protocols`), a protocol that has more than one version gets a **Compare versions** button. It opens a panel under that protocol. The coach picks a version for each side. By default the left side is the previous version and the right side is the current one.

The panel has two parts.

**What changed.** For each field of a protocol, both versions' text side by side, with the word **changed** or **same** next to it (in words, not only colour). The fields are: title, target problem, hypothesis, intervention, task context, expected outcome, what would contradict it, alternative explanations, evaluation plan, and intended exposure dimension by dimension. It also shows each version's number, date and status.

**Run under each.** Under each side, the current executions started under that version. Each one shows only what the review screen already shows for it: athlete name, status, date, planned and actual exposure, adherence, and the coach-recorded result (performance result and notes, hypothesis result, learning signal and notes), or "Not yet reviewed by a human." Each one links to the review screen for evidence and history.

What the panel does **not** do:
- No counts, tallies, totals, percentages, sorting by result, scores, ranks, or "better" or "winner" wording. The coach judges.
- No AI, and no SHADOW call.
- No warnings, gates or blocks.
- No writes. No protocol, version or execution is changed.
- No coach note. I checked the intervention tables (protocols, executions, evidence links, outcome reviews). None holds a note about two versions. A note there would mean either a new table (a migration) or rewriting a protocol or execution, which the brief forbids. So this lane is read-only. A comparison note can be its own lane if wanted.
- Two different protocols (two lineages) side by side is out of scope. The brief defines the comparison as "two versions of one protocol".

## 3. What will be built (one PR, ICOMP-1a)

1. **Read every version of one lineage.** Add `listProtocolVersions(organizationId, lineageId)` to `interventionProtocols.ts`: the same FIELDS and FROM as `listProtocols`, `where p.organization_id = $1 and p.lineage_id = $2`, ordered by `version`.
2. **Serve it through the existing protocols GET.** Add an optional `?lineage_id=` to `GET /api/pilot/coach/intervention-protocols`.
   - It uses the same `requirePrincipal` and `requireRole(PROTOCOL_ROLES)` as today.
   - It applies the same filter as today: org-general rows are kept, athlete rows only if `accessibleAthleteIds` admits the athlete.
   - It is scoped to the caller's organization.
   - A lineage the caller cannot reach, or one in another organization, answers `{ items: [] }`, the same as the list does today. It never says that the lineage exists.
   - Without the param, the GET is byte-for-byte unchanged, so the three other callers are unaffected.
3. **Executions and results come from the review GET as it stands.** The panel calls `GET /api/pilot/coach/intervention-review` and keeps the items whose `execution.protocol_id` is one side's `protocol_id`. That route already admits only executions whose athlete the caller can reach. So the panel cannot show an execution the coach could not open on the review screen. No server change is made for this.
4. **The panel**, in a new `components/InterventionComparePanel.tsx`, and the button on `app/coach/intervention-protocols/page.tsx`.
   - It uses the design-system classes the review page already uses.
   - The page keeps its `RoleSessionGate allowedRoles={['coach','admin']}` unchanged.
   - Named UI change: one **Compare versions** button is added to each protocol row with `version > 1`. No control is moved, renamed or removed.

## 4. File allowlist

| File | Change | Lines (estimate) |
|---|---|---|
| `apps/web/src/server/pilot/interventionProtocols.ts` | add `listProtocolVersions` | +15 |
| `apps/web/app/api/pilot/coach/intervention-protocols/route.ts` | optional `lineage_id` on GET | +12 |
| `apps/web/app/coach/intervention-protocols/page.tsx` | Compare versions button, mount panel | +20 |
| `apps/web/components/InterventionComparePanel.tsx` | new panel | +230 |
| `apps/web/src/server/pilot/apiRouteInventory.json` | GET notes mention `lineage_id` (registration-file exception) | +1 / -1 |
| `docs/current/ICOMP1_PLAN.md` | this plan | (doc) |
| tests: `apps/web/app/api/pilot/coach/intervention-protocols/route.test.ts`, `apps/web/src/server/pilot/interventionEvidence.pg.test.ts`, new `apps/web/components/InterventionComparePanel.test.tsx` | see section 5 | +250 |

Size: about 280 changed lines outside tests and docs. That is under the 400-line cap, so the work is one PR.

## 5. The named test (pass or fail)

`npm run test:migrations:intervention-evidence`. One new test, **"the comparison reads only what each screen reads"**, is added inside its existing "through the routes" block. It runs against a real embedded PostgreSQL with the real access checks: the real `accessibleAthleteIds` and `assertActorCanAccessAthlete`, with only the session principal mocked, as that block already does.

The test seeds three lineages of two versions each: one for an athlete, one org-general, and one for an athlete whose record is deleted (`deleted_at` set). It also seeds runs and verdicts under them, including a run of the deleted athlete under the org-general lineage.

- **The athlete's coach** gets both versions of the athlete lineage, in order. The review GET, filtered to each version's `protocol_id`, gives exactly the runs and verdicts started under that version. For the org-general lineage the coach gets every version, but not the deleted athlete's run or its verdict. The deleted athlete's lineage reads as `[]`, just as the list leaves it out.
- **A same-gym coach with no assignment** reads exactly what the list and the review screen show them. **Correction to the plan as GO'd:** this coach is *admitted*, not refused. A coach's reach is the whole gym (OD-2026-10-11-007, "lets make it coaches to whole gym", issue #1480; `accessibleAthleteIds`, `access.ts:457-467`), and the existing "through the routes" tests already pin that. Within the admitted roles, the one case the filter drops is an athlete whose record is deleted, so that is the refusal case.
- **A coach in another gym** gets `[]` for all three lineages and none of the runs.
- **Nothing changes in the database:** a ledger of the four intervention tables, training attempts and audit events, taken before and after the reads, is identical.

Negative control: before marking ready, I will remove the `accessibleAthleteIds` filter from the `lineage_id` branch (`npm run mutation:prove` or a hand mutation in a throwaway worktree) and watch this test fail.

Supporting tests (not the named one):
- route unit cases for the `lineage_id` branch in `route.test.ts`;
- a panel test that shows the panel renders the changed or same words and only executions whose `protocol_id` matches each side, and that no count or ranking words appear (`better`, `winner`, `best`, `score`, `%`).

## 6. Routes, roles, migrations

- **New route:** none. The existing `GET /api/pilot/coach/intervention-protocols` gains an optional `lineage_id` query parameter. It keeps the same roles (coach, organization_admin, admin) and the same gate (`requirePrincipal` + `requireRole` + `accessibleAthleteIds` filter).
- **Role, permission or gate change:** none. `PROTOCOL_ROLES` and every `RoleSessionGate` are untouched.
- **New reader of athlete records:** none. The lineage read goes to the same roles in the same organization, through the same per-row `accessibleAthleteIds` filter as the list. Every version of a lineage has the same athlete, because a revision copies `athlete_id` and nothing updates it. So a lineage is admitted or refused as a whole, by the list's own rule. What is **new on screen** (reviewer finding, build review) is the *content* of older, superseded versions: all their fields, and their author's account id in the JSON. Before this, only the title of a version that had been run reached a screen (`interventionExecutions.ts:97,112-113`). Showing what changed between versions is the feature, and it goes to no caller who could not already read the protocol.
- **Migration:** NONE.

## 7. Collisions

Checked with `gh api` on 2026-12-08. The open PRs are #2479 (PMD-1), #2408 and #2364. None touches a file in the allowlist.

OUTCOME-1's named files (`SessionScriptLiveDelivery`, `sessionStaffNotes`, `sessionObjectiveLinks`, session-scripts runs route, `app/coach/development-blocks`) and SKREG-1's (`skill ratings`, assessments reads, `patterns/lessons.ts`) are not in the allowlist.

`apiRouteInventory.json` is a registration file. I will merge `origin/main` in before READY-FOR-MERGE-CHECK.

## 8. Rulings checked

- OD-2026-12-03-011: every missing item gets a lane.
- The "Lessons seen" ruling ("A: Staff only (Rec.)", OWNER_DECISIONS.md:9088): this panel is staff-only, on a staff page.
- OD-2026-10-02-004: the UI is not tied down. The added button is named in section 3.

No ruling found that blocks a read-only side-by-side. I searched OWNER_DECISIONS.md for side by side, compare, ranking, winner and intervention.

## 9. Questions

None. Checked, not answered in: OWNER_DECISIONS.md, `docs/content-review/w4-sizing/W4_SIZING.md` (no CAP-G-016 section), `docs/research/` (not needed: no new vocabulary), the brief, and CLOUD_LANE_RULES.md.
