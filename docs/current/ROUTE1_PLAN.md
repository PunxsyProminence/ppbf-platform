# ROUTE-1 plan: adaptive route changes (CAP-C-006), proposed from evidence, applied by a coach's tap

Lane ROUTE-1, started by App Overwatch 2026-12-07 under Jason's finish plan ("Q1 A, Q2 A") and OD-2026-12-03-011 ("i want to get everything started that missing"). Overwatch gave "OVERWATCH: GO" on #2484 (2026-12-07 08:09Z) for this plan as written, and answered Q1 with A (section 8). Built in the same PR.

Base: `origin/main` at `389c20c8` (after #2482). Paths are under `apps/web/` unless shown. Labels: OBSERVED = read in the file at that line; INFERRED = my reading; UNVERIFIED = not checked.

## 1. What exists today (re-checked on `389c20c8`)

- **The route is the development block.** A block is title, training emphasis, `starts_on`, `ends_on`, status (`draft | active | completed | cancelled`) and an optional competition or league-event target (OBSERVED `src/server/pilot/athleteDevelopmentBlocks.ts:55-77`). Objectives are child rows, one Full Spectrum domain each, in the coach's words (OBSERVED `src/server/pilot/athleteDevelopmentBlockObjectives.ts:53-64,105-115`).
- **The edit path.** `PATCH /api/pilot/coach/development-blocks` (roles `coach, organization_admin, admin`, `app/api/pilot/coach/development-blocks/route.ts:69`; reads the stored block, then `assertActorCanAccessAthlete` on the stored athlete, `route.ts` PATCH). `POST /api/pilot/coach/development-block-objectives` (same three roles, `app/api/pilot/coach/development-block-objectives/route.ts:77`; access through the parent block). The page `app/coach/development-blocks/page.tsx` calls both (OBSERVED `page.tsx:824-825` POST objective, `page.tsx:1076-1077` and `:1115-1116` PATCH block); page gate `allowedRoles={['coach', 'admin']}` (`page.tsx:1146`).
- **The resolved target carries its date and status** (`name, date, status: planned | completed | cancelled`, OBSERVED `src/server/pilot/athleteDevelopmentBlockTargets.ts:43-51`; statuses `externalCompetition.ts:36`, `wrestlingLeague.ts:36`). The blocks GET already returns it on every block (`route.ts` GET, `withTargets`).
- **Evidence already on the coach's board.** Deterministic gap suggestions (`src/server/pilot/progressionSuggestions.ts:120-336`, Rules 1-7) that a coach confirms into an ordinary open gap (`pilot.progression_gaps`, open = `identified | assigned | in_progress`, `progressionSuggestions.ts:494`). Staff read gaps through `GET /api/pilot/progression/gaps?athlete_id=` (roles incl. coach/admin/organization_admin, `assertActorCanAccessAthlete`, detection fields never leave the server: OBSERVED `app/api/pilot/progression/gaps/route.ts:17,26,31,41`). The coach board already calls exactly that URL (`app/coach/progression-intelligence/page.tsx:557`).
- **Missing (CONFIRM-XW row CAP-C-006):** nothing proposes a change to the block itself; suggestions create gaps, not route changes.

## 2. Evidence and rules that produce a proposal (deterministic, no AI)

Computed in the coach's browser from data the page already reads, never stored, in the style of `progressionSuggestions.ts` ("SUGGESTIONS ARE COMPUTED, NEVER STORED", `:33-38`). Only a block with status `active` gets proposals.

| Rule | Fires when (checkable by hand) | Proposed change | Evidence shown beside it | Applied by |
|---|---|---|---|---|
| RC-1 `extend_to_target` | the block names a target whose status is `planned`, and the target's date is after `ends_on` | `ends_on` := target date | target name, kind, date, status; current `ends_on` | existing `PATCH .../development-blocks` `{ block_id, ends_on }` |
| RC-2 `shorten_to_target` | target `planned`, and `starts_on` <= target date < `ends_on` | `ends_on` := target date | same | same PATCH |
| RC-3 `add_objective_for_gap` | an open gap whose `created_at` gym day is on or after the block's `starts_on`, and the block has no objective written on or after that gap was recorded (Q1 = A) | add one objective: text pre-filled with the gap's stored text (blank for gap types `endurance` and `recovery`, see below), domain chosen by the coach (Q1 = A), status `draft` | gap type, severity, the gap's text, the day it was recorded | existing `POST .../development-block-objectives` `{ block_id, domain, objective, status: 'draft' }` |

Sources each rule rests on:
- RC-1/RC-2 use the target only as a name and a date, the scope module 036's Open Question 2 answer (a) gives a target: "as a target date only (name and date, nothing else)" (`docs/capabilities/proposals/engine-unlock/036-periodization-block-planning-engine.md:461-462`). A `cancelled` or `completed` target never fires a rule, so a cancelled target is "never silently treated as still live" (same file, section (a)). Section (a) allows "a plain count/date comparison against real recorded rows"; RC-1/RC-2 are exactly that.
- RC-3 reads only gaps a coach already confirmed (a suggestion reaches nobody until confirmed, OWNER_DECISIONS "deterministic gap suggestions: the coach confirms or dismisses; nothing reaches an athlete unconfirmed"). It pre-fills the gap's own text, which athletes and parents can already read on the gap. Two exceptions: gap types `endurance` and `recovery` are where Rules 6 and 7 land (`progressionSuggestions.ts:317,419`) and their stored coach text carries the load ratio, which under-18s and their parents must not read (OD-2026-11-17-004, "No ratio for under-18s; plain numbers"). The gaps GET strips `detected_from` for staff (`gaps/route.ts:31,41`), so the page cannot tell a Rule 6/7 gap from another gap of those two types; for both types the text starts blank and the coach writes it. The objective is written `draft`, which athletes and parents do not see (OD-2026-10-09-004) until the coach makes it active.

**Not proposed, and why.**
- **Swap or rewrite the training emphasis or title:** the emphasis is "the coach's own words ... never parsed into a periodization taxonomy, never autocompleted" (`athleteDevelopmentBlocks.ts:11-18`); OD-2026-10-04-014 lifted that only for templates a coach chooses. Module 036 section (a): "no auto-generated block structure". No source gives the app text to propose.
- **Change status (complete, cancel, activate) because a date passed:** "no status that advances itself because a date passed" (`development-blocks/route.ts:56`), and track blocks have their own completion flow (OWNER_DECISIONS, TRK-6b choices). Left out.
- **Clear a cancelled target:** module 036 keeps a block pointed at a cancelled event on purpose ("the coach WAS preparing for it", `036...md:451-453`). Left out.
- **Anything from load, readiness or wellness numbers directly** (e.g. "lighter block"): module 036 section (a) refuses derived training-science numbers on a block. Those signals reach the route only through RC-3, as a gap the coach already confirmed.

## 3. What I will build (one PR, after GO)

1. **`src/lib/routeChangeProposals.ts` (new, pure, no I/O).** `deriveRouteChangeProposals(blocks, objectivesByBlock, openGaps, todayIso)` returns `{ block_id, rule, change, evidence }[]`. Exported thresholds: none (every rule is a date comparison). Client-safe so the page can import it.
2. **`app/coach/development-blocks/page.tsx`.** On the selected athlete's block list, a "Proposed route changes" panel above each active block's card, each proposal with its evidence beside it and two buttons:
   - **Apply** (RC-1/RC-2: one tap sends the existing PATCH; RC-3: a domain select, required, and the editable text, then Add sends the existing POST). After a success the page re-reads the blocks or that block's objectives, so the rule no longer holds and the proposal goes away.
   - **Dismiss** hides it for this visit only, in memory, as the coach board does (`progression-intelligence/page.tsx:372`). Nothing stored.
   - Reads added: when an athlete's blocks load and at least one is `active`, one `GET /api/pilot/progression/gaps?athlete_id=` and one existing objectives read per active block. A failed read shows "Proposals unavailable" and proposes nothing from it (no empty list that reads as "nothing to change").
   - Floor minimums kept (55px tap, 19.1px text, design-system classes). No `--locked` use. No new warning, gate or block.
3. **Tests:** `src/lib/routeChangeProposals.test.ts` (new) and new cases in `app/coach/development-blocks/page.test.tsx`.

**Who can read and write what (unchanged).** No new route, no role or gate change, no migration. The page keeps `allowedRoles={['coach', 'admin']}`; every write goes through the existing PATCH/POST with their role lists and `assertActorCanAccessAthlete` on the stored block's athlete. The one new call is to an existing endpoint the coach board already makes, for the same roles, gated per athlete by the same `assertActorCanAccessAthlete`; staff already read the same stored gap text there. No athlete or parent surface changes: proposals exist only in the coach's browser.

## 4. File allowlist

- `apps/web/src/lib/routeChangeProposals.ts` (new)
- `apps/web/src/lib/routeChangeProposals.test.ts` (new)
- `apps/web/app/coach/development-blocks/page.tsx`
- `apps/web/app/coach/development-blocks/page.test.tsx`
- `docs/current/ROUTE1_PLAN.md` (this file)

Open PRs' files read over REST 2026-12-07 (#2479 PMD-1, #2480 DOC-1, #2483 HOME-1b): none of these five files is among them.

## 5. The named pass/fail test

`apps/web/src/lib/routeChangeProposals.test.ts`, run as `cd apps/web && npx jest src/lib/routeChangeProposals.test.ts`. Pass = every case green, including: each rule fires on its boundary and is silent one day either side; a `cancelled`/`completed` target fires nothing; a non-active block gets nothing; RC-3 is silent for a gap recorded before `starts_on` and once a later objective exists; RC-3 text is blank for `endurance`/`recovery`. Page tests: Apply sends exactly the existing PATCH/POST body and nothing else (no `athlete_id`, no `organization_id`), Dismiss writes nothing, a failed gaps read proposes nothing. Mutation proof with `npm run mutation:prove` on the rule comparisons and the endurance/recovery blanking.

## 6. Size

Planned at about 320. As built, after review fixes: 410 changed lines outside tests and this doc (140 in the new module, 270 in `page.tsx`), against the brief's "about 400". One PR.

## 7. Migration, routes, roles

`MIGRATIONS: NONE`. No new route. No role, gate or permission line changes.

## 8. Question (answered: A)

**QUESTION FOR App Overwatch: For RC-3 ("add an objective for this gap"), how is the objective's domain picked, and when does the proposal go quiet?**

- **A (Recommended):** The coach picks the domain in the proposal (required; the same ten-domain list the objective form uses). No gap-type-to-domain table is invented. RC-3 goes quiet for a gap once any objective on that block was written on or after the gap was recorded (the coach has updated the route since that evidence arrived).
- **B:** A fixed table pre-selects the domain (technique and skill to technical, tactical to tactical_film_study, strength to physical, endurance to conditioning, mental to mental, recovery to recovery_load), changeable before Add; RC-3 is quiet while the block has a draft or active objective in that domain. The table is mine and has no source.
- **C:** Leave RC-3 out; build RC-1 and RC-2 only (extend or shorten to the competition target).

Plain English: when a confirmed gap appears during a block, the app offers to add it to the block as an objective. Either the coach picks the category (A), the app guesses it from a table I would write (B), or we skip this proposal (C).

**Answer (OVERWATCH, #2484):** "**A.** The coach picks the domain in the proposal (required, the same ten-domain list as the objective form). RC-3 goes quiet for a gap once any objective on that block was written on or after the gap was recorded. No gap-to-domain table: it would have no source, and the coach decides."

Checked, not answered in: `docs/current/OWNER_DECISIONS.md` (searched: adaptive, route change, development block, suggestion, deterministic, objective, suggested plan), `docs/research/` and `docs/content-review/w4-sizing/` (searched: adaptive routing, route change, CAP-C-006, Full Spectrum domain, gap type to domain), the lane brief, this PR's comments (none yet).
