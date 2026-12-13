# STEPWORDS-1 plan: a template's step words reach the plan and the workout (3A-F4, 3A-F5, 3A-F6)

Lane STEPWORDS-1, wave 3 (App Overwatch, 2026-12-13). Built after "OVERWATCH: GO for the one PR" (#2723, comment 7680813384): Q1 = A (60 characters at a word boundary), Q2 = A (leave it), 3A-F5 agreed as ruled. Read at origin/main `721ae84`. Paths are under `apps/web` unless they start with `docs/` or `infra/`. Labels: OBSERVED (read in code, file:line), INFERRED.

## Every field a template step has, and where it goes today (OBSERVED)

The step is a row of `pilot.workout_template_items` (`src/server/pilot/workoutTemplates.ts:93-116`).

| Field | Plan made from the template (`sessionScriptAuthoring.ts:166-198`) | Issued snapshot (`workoutTemplates.ts:1154-1172` -> `workoutIssues.ts:137-153`) | Athlete's assignment (`workoutTemplates.ts:1125-1137` -> `coachCards.ts:135`) | Coach's card (`app/api/pilot/coach/cards/route.ts:235-249`, `workoutIssues.ts:283`) |
|---|---|---|---|---|
| `drill_id` (and the linked version's `drill_name`) | `drill_id`; the name is the block title (`:184`, `:189`) | `assignment_id` of the card the step became | the drill; its name and description are snapshotted from the drill (`coachCards.ts:165`; OD-2026-09-18-001 item 3) | the card |
| `free_text_drill` ("typed text") on a **drill** step (a dosage or set, shown under the drill's name on the template screen, `app/coach/workout-templates/page.tsx:722-725, :1245-1247`) | **dropped**: the title takes `drill_name` first (`:184`) | not kept (no column, `infra/azure/pilot_slice_postgres_workout_issues_migration.sql:82-97`) | not kept: OD-2026-09-18-001 item 3, "Do not add a replacement free-text notes/instructions field" | not shown |
| `free_text_drill` on a **text-only** step | becomes the block title, **cut to 200** (`:184`, `:189`, `cutToLength` `:84-87`) | step not issued: refused (`workoutTemplates.ts:474-475, :662-669`; OD-2026-09-18-001; "Coach-run day", OD-2026-11-15-001) | none | none |
| `coach_note` ("Note for coaches") | `what_to_say` (`:190`), coach-only (TV allowlist `gymTvs.ts:518-527`; family projection `sessionScriptProjection.ts:64`) | kept (`workoutTemplates.ts:1167`) | **not sent** to athletes or parents (`workoutIssues.ts:330`, #2706) | kept (`workoutIssues.ts:283`) |
| `block` (section) | in `what_to_explain`, "From the template: Warm-up" (`:178`, `:191`) | kept | none | kept |
| `duration_minutes`, `rep_count` (dose) | minutes (`:174-175`); reps in `what_to_explain` (`:178`) | none (on the assignment) | `durationMinutes`, `repCount` (`workoutTemplates.ts:1133-1134`) | on the card |
| `contact_level` | block `contact_level` (`:195`) | kept | none | kept |
| `scale_level` | block `scale_level` (`:194`) | kept | none | kept |
| `details` (source-sheet fields) | only `within_item_id`, for order and timing (`issueParents`) | only for order (`issueOrder`) | none | none |

`details` is "SHOWN AS INFORMATION ONLY" (OD-2026-11-17-002, `workoutTemplates.ts:107-114`); this lane does not carry it anywhere new.

## 3A-F4: CONFIRMED (OBSERVED)

At `sessionScriptAuthoring.ts:184` (the brief's `:78-87, :184-189`; `:78-87` is now `MAX_TEXT_LENGTH` and `cutToLength` at `:76-87`):
`const label = (step.drill_name ?? step.free_text_drill ?? '').trim() || ...` then `block_label: cutToLength(label)`.
- A drill step's typed text is dropped: `drill_name` wins and `free_text_drill` goes nowhere.
- A text-only step's words become the title, cut to 200 UTF-16 units. A text-only template is a "Coach-run day: ... coaches run it from the plan" (OD-2026-11-15-001), so the cut words are lost on the one screen that runs it.

**Fix** (`blocksFromTemplateSteps` only):
- The step's typed text, trimmed, is carried whole into the block's own text, `what_to_explain`, after the template's facts: `From the template: Warm-up, 3 reps. <typed text>`; with no facts, `From the template: <typed text>`; with neither, the template's name as today. It stays under "From the template" (`sessionScriptWords.ts:explainLine`), which says whose words they are. `what_to_explain` has no length limit (`text null`, session scripts migration `:80`).
- The title stays short: a drill step keeps its drill's name (unchanged). A text-only step's title is the typed text's first line, cut at a word boundary to `SHORT_TITLE_LENGTH` = 60 characters with "…" when it is not the whole text (`shortTitle`; Overwatch Q1 = A), or `Step N` if empty, as today.
- Who reads it does not change: `what_to_explain` is coach-only (TV allowlist `gymTvs.ts:518-527` leaves it out; families get no `what_to_*` or `block_label`, OD-2026-10-11-008, `sessionScriptProjection.ts:64`). A shorter title sends fewer typed words to the gym TV, never more.
- Plans already made are not rewritten (an edit never changes a stored plan; this changes only new plans from a template).

## 3A-F5: RULED for athletes and parents; coach side already holds (OBSERVED). No code change.

`workoutTemplates.ts` copies one written field into the issued workout: `coach_note` (`:1167`). That is the "Note for coaches" (label, `page.tsx:1252`). #2706 (STEPNOTE-1, `docs/current/STEPNOTE1_PLAN.md`) settled that it is not sent to athletes or parents (`workoutIssues.ts:330`). So the finding is ruled for them, and nothing is sent.
- Issued record keeps it: written at `workoutIssues.ts:137-153`; pinned by `src/server/pilot/workoutIssues.pg.test.ts:489-504`.
- Coach's card keeps it: the cards route reads `listIssuedWorkoutsForAssignments` (`route.ts:235-249`), which returns `coach_note: row.coach_note` (`workoutIssues.ts:283`).
- The only other written field, `free_text_drill`, is not issued: a text-only step is refused (OD-2026-09-18-001), and on a drill step there is no column for it on the issued record, and OD-2026-09-18-001 item 3 forbids a replacement instructions field on the assignment. Carrying it to the issued record would need a migration, which this brief rules out. Reported, not built (Overwatch Q2 = A: leave it).

## 3A-F6: CONFIRMED (OBSERVED)

The detail read returns items `order by i.ordinal asc` (`workoutTemplates.ts:224`), and the template screen draws `detail.items.map(...)` in that order (`page.tsx:1211`). Issuing (`workoutTemplates.ts:1117`) and plan-making (`sessionScriptAuthoring.ts:170`) use `issueOrder`, which moves a nested step (`details.within_item_id`) straight after its parent. Example on main: Conditioning session A (D-PK73-3), pinned in `sessionScriptAuthoring.test.ts:168`.

**Fix:**
- `issueOrder` and `issueParents` move word for word to a new pure file `src/lib/templateIssueOrder.ts` (the page is a client component, `page.tsx:1`, and `workoutTemplates.ts` imports `pg` and `./db`, so the page cannot import it from there). `workoutTemplates.ts` re-exports both, so every importer (`sessionScriptAuthoring.ts:15`) and test is unchanged.
- The step list on the template page draws `issueOrder(detail.items)`, and each card shows the template's own step number ("Step 3", existing `t-label` class), the number a refused step and the edit form already use, so a moved step is still findable by its number (reviewer A, finding 1).
- Not changed: the edit form (`TemplateEditForm`, `itemNames` at `page.tsx:1164`) keeps ordinal order, because ordinals are what it edits. A refused step is named by its ordinal ("step 5", `page.tsx:178`), as today, and now matches the number on its card.

## File allowlist (exact)

- `apps/web/src/server/pilot/sessionScriptAuthoring.ts` (`blocksFromTemplateSteps` and its comment)
- `apps/web/src/server/pilot/sessionScriptAuthoring.test.ts`
- `apps/web/src/lib/templateIssueOrder.ts` (new; moved code)
- `apps/web/src/lib/templateIssueOrder.test.ts` (new)
- `apps/web/src/server/pilot/workoutTemplates.ts` (the two functions replaced by a re-export)
- `apps/web/app/coach/workout-templates/page.tsx` (the step list's order and one import)
- `apps/web/app/coach/workout-templates/page.test.tsx`
- `apps/web/src/server/pilot/sessionScriptAuthoring.pg.test.ts` (Overwatch's two checks; two fixture expectations now carry the typed step's words)
- `scripts/ci-classify-paths.mjs` (one PG_SUITE_DEPENDENCIES line: `src/lib/templateIssueOrder.ts` is reached by pg suites through `workoutTemplates.ts`, per CLOUD_LANE_RULES)
- `docs/current/STEPWORDS1_PLAN.md` (this plan)

## Overwatch's checks (comment 7680813384), as recorded

- **The block's own text on save and on later edits.** `what_to_explain` is `text null` with no length check (session scripts migration `:80`); `cleanText`'s 200 limit is applied to names and block titles only (`sessionScriptAuthoring.ts` `cleanText` calls), never to `what_to_explain`, which an edit copies as stored (in place: untouched; new version and copy: copied column for column). Pinned in `sessionScriptAuthoring.pg.test.ts`, "a step's typed words in the plan (STEPWORDS-1, 3A-F4)": a typed step over 4 x `MAX_NOTE_TEXT` (past the editor's 1000 and the import's no limit) saves whole; an in-place retitle and retime, a copy of the block, and a new-version edit after a delivered run are each not refused and keep the words whole.
- **TV and family views.** Same describe: the gym TV read (`readGymTvSession`, a paired TV showing the run) carries the short title, as it carries any title, and none of the block text; a parent and an athlete (`projectSessionScriptDetailForReader`) get neither title nor text. Each asserts the words are in the stored rows first, so the absence is the projection's doing, and fails if they reach the payload.

## Named test

`apps/web/src/server/pilot/sessionScriptAuthoring.test.ts`, new cases:
1. "a drill step's typed text is carried whole into the block's own text";
2. "a text-only step's words are carried whole and its title is short" (a 300-character step).

Plus `page.test.tsx` "the template page lists a nested step where it will be issued". Run: `cd apps/web && npx jest src/server/pilot/sessionScriptAuthoring.test.ts app/coach/workout-templates/page.test.tsx`. Negative control: the same cases against origin/main's `sessionScriptAuthoring.ts` and `page.tsx` fail (text dropped or cut; nested step listed last).

## Size

About 40-60 changed lines outside tests in `sessionScriptAuthoring.ts` and `page.tsx`, plus about 60 moved lines (`templateIssueOrder.ts` in, the same out of `workoutTemplates.ts`). Tests about 120. One PR.

## Collisions

Open PRs checked 2026-12-13 (#2717, #2716, #2557-2553, #2479, #2408, #2364): none touches a file above. None of the other wave-3 lanes' named files is here.

## Rulings checked

OD-2026-09-18-001 (assignments from drills only; no replacement instructions field), OD-2026-10-11-008 ("strip them": families get no `free_text_drill` or `block_label`), OD-2026-11-15-001 (Coach-run day is run from the plan), OD-2026-11-17-002 (`details` information only), #2706 / STEPNOTE-1 (step notes not sent to families). None blocks this work; no CONFLICT.

No migration, no role, gate, reader, consent or audit change, no new message, no AI.
