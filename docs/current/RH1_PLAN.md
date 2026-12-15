# RH-1 plan: the workout's steps start closed and open in place

Overwatch gave GO with changes on 2026-12-14 (a PR comment starting "OVERWATCH: GO, with the changes below"). Section 0 says what changed and how PR a builds it; where it differs from sections 1 to 7, section 0 wins. Sections 1 to 7 are the plan as first posted.

Brief: section "RH-1" of `docs/lane-briefs/WAVE7_2026-12-14.md` (branch `overwatch/lane-briefs`), read with "Every lane" (WAVE3), "Every lane, added" (WAVE5) and the house rules at the top of WAVE6. Source rule for the levels: the owner's words of 2026-12-14 quoted in that brief, which replace the three-level limit of OD-2026-09-19-001 with five fixed levels; the rest of that ruling holds.

Facts were read at origin/main `470ea38718d28b2b749c557be6fb8d8690f761d3`. Paths are under `apps/web`. Labels: OBSERVED (read in code or data, with file:line), INFERRED, UNVERIFIED.

## 0. Overwatch's GO, and how PR a builds it

**Q1, the readiness lines.** Neither A nor B. The server decides and sends two lists. A drill's own `warmup_decay` rule with stored scope `universal` (the re-warm line, 63 seed drills) goes to the top once, under "Before contact or maximal effort", whatever the number of steps that have it: no counting, no step numbers beside it. "Stop the set when the work stops sharpening position ..." (`drill_specific`, 5 drills) stays on its own closed card. Both stay in level 2 of their own drill. Built: `src/server/pilot/drillClosedCard.ts` puts the first into `top.before_contact` and the second into the card's `stop_rules`; each card says `readiness_at_top` when its line went up. The view keeps leaving the scope label out (R3).

**Q2.** A drill with no library instruction says: "There are no library instructions for this drill. Ask your coach how to run it." Never "No stop rules are recorded" there.

**Q3.** Lines not read: each card says "The stop rules for this drill, and whether it needs coach authorization, could not be read. Ask your coach how to run it."; the top says "The stop rules for every drill could not be read." An answer **without** the `closed_cards` key counts as not read, as null does.

**Changes, as built in PR a**
1. A drill with no rule of its own on the card says "No stop rules of its own. The ones at the top apply to it." when rules do stand at the top for it: its own re-warm line went up (`readiness_at_top`), or a gym rule covers its contact level. DrillDetail's "No stop rules are recorded for this drill." only when nothing at the top applies.
2. The gym's rules are their own list in the answer (`top.every_drill`), read in the same statement, so a Floor with only typed or gym-written work still shows them.
3. Level 2 does not wait for the drill read and does not fail with it: the row's own line and cues, the dose, the status and "Log completion" are drawn at once; only the library text says "Loading the drill…" or "The drill did not load ..." with "Try again". A read with no answer in 15 seconds counts as failed (`components/drills/useDrillLevelState.ts`).
4. "Log completion" is in level 2 of every card that has it today, typed steps included. A typed step always has "Do it".
5. Open levels are kept outside the Floor: `src/lib/openWorkCards.ts`, this tab's sessionStorage, ids and levels only, for one athlete; another athlete's read gets nothing; `clearRoleSession` forgets it (sign-out and a refused session). Tested the real way: the workspace is taken down, the row changes as a log changes it, the workspace is drawn again.
6. Whether level 3 has anything is known before any read: `level_three_text` per drill in the same statement (common errors, corrections, what to avoid, by `isNotWritten`, the open card's rule) plus the scale levels (`hasLevelThree`, `src/lib/drillLevels.ts`). When the lines were not read, "Fix it, scale it" is offered.
7. Contact on the closed card is the step's own, as the coach entered it. Where the drill's differs: "Drill's contact level: X". Where the chosen scale level's differs: "Contact at <level>: X".
8. "What it is for" in level 2 is the row's own line (`d.focus`) when it has one, the library's otherwise.
9. Named UI changes: the status word, frequency and due date leave the card face for level 2.
10. No step note for the athlete: the server sends none (STEPNOTE-1), and the card no longer draws one if it were sent.

PR b (coach page) takes 11 (name the opened older version and say issuing gives the newest when the gym can run it) and 12 (the typed text beside a drill, with the prescription).

**After review (two fresh reviewers).** The top's readiness lines carry their contact levels and whether they are the gym's (`from_gym`): a gym readiness line limited to some contact levels says so ("Only for: ..."), and only this drill's own line, or a gym rule that covers its contact level, makes a card say "The ones at the top apply to it". A drill read that answers with nothing to open says the Q2 sentence in level 2. When the closed lines were not read but the drill read answers, level 2 shows the sign-off and the stop rules from that read.

**Corrections to the plan below.** The pg suites do run in this container (embedded Postgres): `npm run -s test:migrations:drill-closed-card` ran here, so "CAN'T here" in section 7 is wrong; each suite was also seen failing against mutants. The controls are "Do it" and "Fix it, scale it" (labels "Do it: <step N, name>"), not "Open ..."/"Close ...". Files beyond section 6's list: `src/lib/drillLevels.ts`, `src/lib/openWorkCards.ts`, `components/drills/useDrillLevelState.ts`, `components/roleSession.ts` (one call), `package.json` (the suite's script), and their tests.

## 1. The brief's facts, checked at origin/main

| Brief says | Found | Label |
|---|---|---|
| Athlete Floor: `FloorWorkCard` from `:309`, every step spread out: notes, dose, "Show details", "Open drill" (leaves for Progress), "Log completion" | `components/AthleteWorkspace.tsx:309-416`. Notes `:334` (`IssuedWorkoutStepNotes`: scale, contact, note), dose `:335-360`, "Show details" `:362-394` (only the row's description and cues), "Open drill" `:396-404` and "Log completion" `:405-412` are both links to `/athlete/progression-intelligence` (`progressionLink`, `:298-300`). The status word is on the card face too (`:332`). | OBSERVED |
| Coach: the `ol` under "The blocks", no way to open a drill | `app/coach/workout-templates/page.tsx:1236-1314`. Each item shows step number, block plaque, name, prescription, scale, "Sheet says N min", contact, the older-version notice (`:1282-1286`), typed text, "Note for coaches", and "From the sheet" (`:1298-1311`). No drill opener. | OBSERVED |
| One drill in full: `DrillDetail.tsx`, one `DrillDetailView` (`drillDetailView.ts`) | `components/drills/DrillDetail.tsx` and `components/drills/drillDetailView.ts` (both under `components/drills/`, not `src/server`). The stop rules are split by `origin` and `kind` at `DrillDetail.tsx:100-102` (R3), the safety section is always open at `:174-201`. | OBSERVED |
| Readers: `readAssignmentInstruction` (athlete), `readReferenceInstruction` (coach) | `components/drills/drillInstructionRead.ts:52-129`. | OBSERVED |
| `chosenScale` as DRILLOPEN-1 built it | `DrillDetail.tsx:76, :87`, passed by the athlete Progress page and the coach pages. | OBSERVED |
| The gym's rule "Stop the drill for any injury." | The only row of `seed-data/drill-library/seed_universal_stop_rules.csv`, no contact-level narrowing. Read with every drill by `readUniversalStopRules` (`src/server/pilot/drillLibraryV3.ts:267-280`). | OBSERVED (seed data; production rows not read) |
| The re-warm line "Before contact or maximal effort" | That is DrillDetail's heading (`:195`) for rules of kind `warmup_decay`. The re-warm text itself is a **drill's own** rule (origin `drill`, legacy scope `universal`) stored on 63 drills in `seed_drill_stop_rules.csv`; a second `warmup_decay` text ("Stop the set when the work stops sharpening position ...") is on 5 drills, scope `drill_specific`. | OBSERVED (seed data) |
| 88 Phase 1 drills; 13 with common errors, 29 with corrections; 0 to 5 own rules, most 1 or 2 | Counted from the seed CSVs: the 40 current templates whose name starts "Phase 1" use 88 distinct drills (205 drill steps, 14 typed steps). Of those 88: common errors 13, corrections 29, what to avoid 29, "Move on when" 88, "If it breaks" 88. Own rules: 0 → 15 drills, 1 → 28, 2 → 29, 3 → 14, 4 → 1, 5 → 1. None needs coach authorization. | OBSERVED (seed CSVs, a Python count; production rows not read) |
| A real 12-step Phase 1 workout | Two exist in the seed: `wtp_363e43d4f3f870` and `wtp_13859f719dd656` (both strength sessions, 12 items). | OBSERVED (seed data) |
| Athlete reads `GET /api/pilot/progression/assignments`; coach reads `GET /api/pilot/workout-templates?template_id=` | `AthleteWorkspace.tsx:2061-2064`; `workout-templates/page.tsx:977`. | OBSERVED |
| The instruction rules: exact version, open work on a retired drill, withdrawn reference | `src/server/pilot/assignmentDrillInstruction.ts:149-217` (assignment → operational drill by id → its `reference_drill_id` → the athlete read; open work uses the open-work read; the athlete gets `unavailable` for every reason). Stop-rule text passes `toAthleteStopRule` / `toAthleteUniversalStopRule`, which strip claim tags (`drillLibraryV3.ts:1182-1199`). | OBSERVED |
| A guardian reads the same route | `app/api/pilot/progression/assignments/route.ts:76-89`: athlete and parent share the family branch (`toFamilyAssignments`, `toFamilyIssuedWorkouts`); `components/ParentAssignmentList.tsx` draws it. | OBSERVED |
| A free-text step: its text is its name, "Contact level: not set" | `IssuedWorkoutStepNotes.tsx` already does it (`free_text_step`, OD-2026-12-02-005 item 6). | OBSERVED |
| The full drill page keeps "Not written yet" | `listItemsOrNotWritten` in `DrillDetail.tsx:106-111`; this plan does not change those words. | OBSERVED |

Nothing in the brief was found already built. Open PRs checked for these files on 2026-12-14 (every open PR's file list through `gh api`): none touches them.

## 2. What is built

### The shared card: `components/drills/DrillLevels.tsx` (new, PR a)

- Props: the closed-card lines (below), the audience, the chosen scale level, a list of level definitions, and a `read` function for levels 2 and 3. The list of levels is data, so levels 4 and 5 are two more entries later. Nothing about 4 and 5 is drawn now.
- Its sections are DrillDetail's own parts, exported from `DrillDetail.tsx` and called, never copied: the stop-rule list, the heading, the scale-level expander and the list sections. DrillDetail's own output does not change by one word (its tests stay as they are).
- **Closed (level 1).** Step number, drill name, time or reps, contact level, "Coach authorization required" when it is, and the drill's own stop rules whole (origin `drill`, not `warmup_decay`), under DrillDetail's heading "Stop rules". A drill with none says DrillDetail's own "No stop rules are recorded for this drill." If the stop rules could not be read: "The stop rules for this drill could not be read." (new words; asked below as Q3).
- **Level 2**, opened from the name row (one button, `aria-expanded`, its label "Open <step N, name>" / "Close ..."): what it is for (one line), set-up and equipment, how it runs, how much (the coach's dose: reps, duration, frequency, due), coaching cues, what good looks like, "If it breaks", "Move on when", the scale level the coach chose, or where to start when none was chosen, and the step's note. Athlete: "Log completion" at the end of level 2, always in view while the card is open.
- **Level 3**, opened inside level 2 and also from the closed card: common errors, corrections, what to avoid, every other scale level. Then the link to the full drill page. With no level-3 content there is no level-3 button, and the link closes level 2 instead.
- **No empty heading on the card.** A section with nothing written is left out of the card. The full drill page keeps "Not written yet".
- Reading: levels 2 and 3 are read on the card's first opening, with the existing reader, and kept for the life of the page. While it loads the card says "Loading the drill…" inside the card (the Progress page's words). On a failure it says the Progress page's "The drill did not load. Nothing about your assignment changed — try again in a minute." with a "Try again" button; the closed lines stay. A failed read never shows as a drill with nothing written.
- Look: existing classes only (`btn btn--kiosk btn--ghost`, `t-label`, `t-body`, `mat-leather--raised`); 55 px targets and 19.1 px text on the Floor; focus stays on the pressed control; `aria-disabled` and a ref guard, never `disabled`, on a control that was just pressed; no animation, so nothing to turn off under reduced motion.

### The top of the workout (PR a and PR b)

- Shown once, in view, above the cards: the gym's rules for every drill (origin `universal`) under DrillDetail's heading "Stop rules for every drill", and the readiness lines (`warmup_decay`) under "Before contact or maximal effort". Each text once.
- A drill's own readiness rule is never put under "Stop rules for every drill" (R3). Which readiness lines go to the top is asked as Q1.
- A gym rule narrowed to some contact levels is shown at the top only when it applies to every drill step shown; otherwise on each card it applies to. (Today the seed's one gym rule has no narrowing.)
- Athlete Floor: one block above the whole Floor list, covering workouts and loose drills alike.

### Athlete Floor, PR a

- `FloorWorkCard` renders `DrillLevels`, for workout steps and for loose drills alike.
- Open state and the level-2/3 reads are held by the Floor (keyed by `assignment_id`), not by the card, so a card stays open and does not read again across a re-read, after a log, and when the athlete comes back to the page. Several can be open.
- Named UI changes (kernel list item 3): the status word, the scale line and the step note move from the card face into level 2. "Show details" / "Hide details" becomes the name-row control. "Open drill" stays as the link at the end of level 3 (or 2). "Log completion" moves into level 2. Nothing that can be read or done today goes away.
- A drill the athlete has no instruction for (`unavailable`): level 2 shows what "Show details" shows today (the row's own description and cues), the dose and "Log completion". The closed card's wording is asked as Q2.
- A free-text step: its text is its name, with time and "Contact level: not set"; no button unless it has a dose or a note to show.

### Coach's workout page, PR b

- The `ol` under "The blocks" renders `DrillLevels` per item, keyed by `item_id`. The block name moves from a plaque on each item to a heading where the block changes, as the Floor does (named UI change).
- Closed: the older-version notice stays in view. Level 2: prescription, scale, note for coaches, and DrillDetail's coach view of the item's own drill version (`readReferenceInstruction(item.drill_id)`, the read `/coach/drills` makes). Level 3: "From the sheet" and "Sheet says N min" join errors, corrections, what to avoid and other scale levels.
- AI-draft marks beside each field stay (OD-2026-11-19-012): DrillDetail's coach audience draws them; no "Looks right" press is passed. The template's own marks and presses (`TemplateFacts`, "The blocks") are unchanged.
- Editing, issuing and making a session plan: not touched. The list is hidden, not unmounted, while editing, as today.

## 3. Where the closed-card text comes from

One SQL statement per answer, never one per step. A shared server read, `src/server/pilot/drillClosedCard.ts` (new), returns for each drill: contact level, the sign-off flag, its own stop rules and the gym's rules that apply, as two JSON lists built with `json_agg` subqueries on `pilot.drill_stop_rules` (indexed by its unique `(organization_id, drill_id, ordinal)`) and `pilot.universal_stop_rules`.

- **Athlete (PR a).** `route.ts` athlete branch only (`principal.role === 'athlete'`) adds `closed_cards`, keyed by `assignment_id`, for the **open** items in the answer. The statement walks the same chain as `assignmentDrillInstruction.ts`: assignment's `drill_id` → `pilot.drills` by id (no active filter) → its `reference_drill_id` → `pilot.drill_library` with `active`, which is the open-work read's predicate (OD-2026-09-19-002). Every text passes `toAthleteStopRule` / `toAthleteUniversalStopRule`. A drill with nothing to open has no entry; the reason is never sent. Cost: one round trip; one row per open assignment; two indexed subqueries per row. Staff and guardians: no added query.
- **Guardian, unchanged by one field.** The parent branch is not touched and the new read is not called for it; a route test pins the parent answer to origin/main's keys and values.
- **Coach (PR b).** The coach branch of `GET /api/pilot/workout-templates?template_id=` (the one that already sends `field_drafts`, `readsFullWorkoutTemplates`) adds `closed_cards`, keyed by drill id, in the `Promise.all` already there: one statement over the template's drill ids, no active filter (as the coach detail read). Other readers get the projection as today.
- **A failed closed-card read never fails the page.** It is caught, as `field_drafts` is; the answer carries `closed_cards: null`, and each card says its stop rules could not be read.

## 4. Questions

QUESTION FOR App Overwatch: which readiness lines go to the top of the workout?
- **A (recommended):** a readiness line whose exact text is on two or more steps shown goes to the top once, under "Before contact or maximal effort"; a readiness line on one step only stays on that step's closed card, under the same heading. This keeps the drill-specific "Stop the set when the work stops sharpening position ..." with its drill.
- B: every readiness line goes to the top, each text once.
Checked, not answered in: OWNER_DECISIONS (R3, OD-2026-09-19-001), docs/research, the WAVE7 brief, this PR's comments.

QUESTION FOR App Overwatch: what does an athlete's closed card say for a drill with no library instruction to open?
- **A (recommended):** the words the Progress page already uses: "There are no library instructions to open for this drill. What your coach wrote for this work is above — ask your coach how to run it." No stop-rule line is invented; the gym's rules stay at the top. It gives no reason.
- B: nothing on the card about stop rules (the brief's "never nothing" reads against this).
Checked, not answered in: OWNER_DECISIONS, docs/research, the WAVE7 brief, `assignmentDrillInstruction.ts` header, this PR's comments.

QUESTION FOR App Overwatch: words when the stop rules could not be read?
- **A (recommended):** "The stop rules for this drill could not be read." on each card, and the top block says "The stop rules for every drill could not be read." Not a warning style, no new alert.
- B: other words you give.
Checked, not answered in: OWNER_DECISIONS, the WAVE7 brief ("If the stop rules could not be read, the closed card says that"), this PR's comments.

## 5. Every lane, added (WAVE5)

| Read | Takes off the screen while it runs or fails | Server work |
|---|---|---|
| Closed-card lines, inside the existing Floor / template read | Nothing new: it is part of the answer. On its own failure each card says its stop rules could not be read. | One statement per answer, as above. |
| Level 2/3, per card, first opening | Nothing: the closed lines stay; the card body says loading, then the drill or "did not load" with "Try again". | One existing GET per opened card, once per page life. |

Counts and badges: the Floor's "N steps to do" line and the empty-Floor line use the assignment list, whose failure path is unchanged (it shows the error and no cards, `AthleteWorkspace.tsx:2085-2092`). The closed-card read has no count or badge.

## 6. Split, files and size

**PR a: the shared card and the athlete Floor.** About 380 lines outside tests.
- `components/drills/DrillLevels.tsx` (new, about 170)
- `components/drills/DrillDetail.tsx` (export its parts, no output change, about 15)
- `components/AthleteWorkspace.tsx` (`FloorWorkCard`, the top block, the open-state and read cache, about 120)
- `app/api/pilot/progression/assignments/route.ts` (athlete branch, about 15)
- `src/server/pilot/drillClosedCard.ts` (new, about 60). Only open work is read, so the only predicate is the open-work read's `active`; `drillLibraryV3.ts` is not changed (its two stop-rule projections are imported).
- `scripts/ci-classify-paths.mjs` (register the new file under PG_SUITE_DEPENDENCIES)
- tests: `components/drills/DrillLevels.test.tsx`, an AthleteWorkspace Floor test, the route test, `src/server/pilot/drillClosedCard.pg.test.ts`

**PR b: the coach's workout page.** About 200 lines outside tests, after PR a merges, from a fresh origin/main, its own draft and plan.
- `app/coach/workout-templates/page.tsx` (about 150)
- `app/api/pilot/workout-templates/route.ts` (GET coach branch, about 15)
- `src/server/pilot/drillClosedCard.ts` (the coach variant, about 35)
- tests: the page test, the route test, the pg suite

No migration, no new table, no new route.

## 7. Tests (each seen failing against origin/main's source first)

Pass/fail test for PR a: `components/drills/DrillLevels.test.tsx`, with:
- closed by default, with the drill's own stop rules, contact and sign-off in view, and no level-2 text in the document;
- opening reads once; a second opening and a parent re-render read nothing;
- a failed read says so with "Try again", and the closed lines stay;
- an empty heading is gone and a full one is there; no level-3 button when level 3 is empty;
- the top block shows the gym's rule once for a 12-step workout, never under a drill's heading;
- in the Floor test: a card stays open across the list's re-read and after a log; "Log completion" is in level 2.
Plus: the parent's answer from the route is the same keys and values as origin/main's (negative control: the field added to the family branch turns it red); `drillClosedCard.pg.test.ts` against a real database: the exact version an assignment names, a retired drill with open work, a withdrawn reference gives no entry, another gym's drill never, claim tags stripped, and parity with `resolveAssignmentDrillInstruction` per assignment.

CAN'T here: this container has the `psql` client and no Postgres (AGENT_KERNEL, "Running the tests"), so the pg suite runs only in CI. To see it fail first, the plan is one commit on this branch that pushes the suite before the read exists (red in CI), then the read. Say if you want that done another way.

Pictures (closed, level 2, level 3 at 390 px and 820 x 1180, dark leather on the Floor, parchment where the coach page uses it) are taken with Playwright against the running page with the two reads answered from the seed rows of `wtp_363e43d4f3f870` (12 steps). A real-database render is not possible in this container: say so in each PR.

Reviewers: PR a two fresh-context reviewers (the screen and its failures; who can now read what). PR b one.

---

# PR b plan: the coach's workout page

Plan only for PR b. Nothing is built before a comment starting "OVERWATCH: GO". PR a merged as `706ca9b96c41953674f816a1c4b2459869f2df00`; this branch starts there. Facts read at that commit; paths under `apps/web`.

## b1. Facts, checked

| Fact | Found | Label |
|---|---|---|
| The list | `app/coach/workout-templates/page.tsx:1248-1314`: one `li` per item in `issueOrder`. Each shows the step, a block plaque, the name, `itemPrescription`, "Scale X", "Sheet says N min (information; not timed or issued)", the stored contact level, "Uses an older drill version." (`:1282-1286`), `itemText` (`:1288-1290`), "Note for coaches" (`:1291-1296`) and a "From the sheet" `details` (`:1298-1311`). No drill opener. | OBSERVED |
| Who sees it | The page gate is `RoleSessionGate allowedRoles={['coach', 'admin']}` (`:1487`). The route's full branch is `readsFullWorkoutTemplates` (coach, organization admin; `workoutTemplateProjection.ts:34-36`), where `field_drafts` and the issue lists are read in one `Promise.all` (`route.ts:101-116`). | OBSERVED |
| Which drill an item names | `item.drill_id` is a `pilot.drill_library` id: the version the item was written against (`workoutTemplates.ts:205-224`, join `pinned`). The heading shows the lineage head's name (`itemName`, `page.tsx:704-709`); `drill_name` is the pinned version's name. Issuing names the head (`namedByLineageHead`, `workoutTemplates.ts:356-358`), falling back to the version the gym runs when it cannot move (`:465-473`). | OBSERVED |
| The coach drill read | `readReferenceInstruction(drillId)` → `GET /api/pilot/drill-library?drill_id=` → for an author `getDrillWithDetail` (`drillLibraryV3.ts:~420-466`): the row by id with no `active` filter, its stop rules as stored (claim tags not stripped), the gym rules for its contact level, scale levels, cues, the draft marks. Used today by `/coach/cards` and the live session script. | OBSERVED |
| Draft marks | DrillDetail's parts take a `mark` (`DrillDetail.tsx:141-160, 290`); PR a exported those parts. | OBSERVED |
| Editing | The list is drawn only while the template is not being edited (`page.tsx` view block `editingId !== template_id`); opening another template clears `detail` (`:968`, `:1008`). So the list unmounts on edit and on every re-open. | OBSERVED |
| Seed counts | 911 template items in 159 templates; 670 name a drill, 241 are typed. 51 name a drill **and** carry typed text (`itemText`). 428 have sheet details. No lineage has a second version, so no seed step uses an older version. | OBSERVED (seed CSVs, Python count) |

## b2. What is built

- **Each item renders `DrillLevels`**, keyed by `item_id`. Open state is held by the page, keyed by `template_id` and `item_id`, so a card stays open across a re-open of the same template and after Cancel on an edit. It is not kept after the page is left: a coach does not leave this page to log.
- **Closed:**
  - the step number, the name and the prescription (`itemPrescription`);
  - the contact level as stored on the item; the drill's own level beside it when different, and the chosen scale level's, named (as PR a);
  - "Coach authorization required";
  - the drill's own stop rules, with their AI-draft marks;
  - "Uses an older drill version." stays in view.
  - A typed item (no drill): its text is its name, with "Contact level: not set" (brief item 9; a named UI change: today the stored level is shown).
- **The top of "The blocks", once:** the gym's rules and the readiness lines (Q1 of PR a), from the same lists.
- **Level 2 ("Do it"):**
  - the prescription with `itemText` beside it (change 12);
  - "Scale X", or where to start;
  - "Note for coaches";
  - DrillDetail's coach view of the item's own drill version, read with `readReferenceInstruction(item.drill_id)` on first opening, with its draft marks (no "Looks right" press here);
  - loading, failure, "Try again" and the 15-second deadline as on the Floor.
- **Older version (change 11):** when `uses_older_drill_version`, level 2 says which version is opened (`drill_name`) and that issuing gives the newest version when the gym can run it. Words asked as Q2.
- **Level 3 ("Fix it, scale it"):** common errors, corrections, what to avoid, the other scale levels, then "From the sheet" and "Sheet says N min". A typed item with sheet fields has level 3 for those alone.
- **Named UI changes:** the block plaque becomes a heading where the block changes, as on the Floor. "Scale X", "Note for coaches", `itemText`, "Sheet says" and "From the sheet" move off the card face into levels 2 and 3. Nothing is removed.
- **Not touched:** editing, issuing, the session plan, the template's own marks and presses, the list of templates.

## b3. Where the closed text comes from

- `drillClosedCard.ts` gains `readTemplateClosedCards(organizationId, drillIds)`: the same statement shape and the same shaping (the two lists, `readiness_at_top`, `level_three_text`), keyed by the item's `drill_id`, read from `pilot.drill_library` by id with **no `active` filter**, as the coach's drill read. One statement; the gym rules list in it.
- `GET /api/pilot/workout-templates?template_id=`, **full branch only**, adds `closed_cards` to its `Promise.all`. Other readers get the projection as today, and a route test pins their keys. A failed read answers `closed_cards: null`, and the cards say so, as on the Floor.
- Cost: one round trip per template open; one row per distinct drill (12 at most in the seed's Phase 1 workouts).

## b4. Questions

QUESTION FOR App Overwatch: claim tags (for example "[A2-070]") on the coach's closed card?
- **A (recommended):** as the coach's own drill read gives the text: not stripped. The closed card and level 2 then say the same words, as `/coach/drills` does today.
- B: stripped, as for the athlete.
Checked, not answered in: OWNER_DECISIONS (OD-2026-11-19-012 covers draft marks, not tags), the WAVE7 brief, this file's section 0.

QUESTION FOR App Overwatch: words for a step on an older drill version (change 11)?
- **A (recommended):** "This step opens <drill_name>, the version it was written against. Issuing gives the newest version when the gym can run it."
- B: other words you give.
Checked, not answered in: the GO on #2798 (gives the content, not the words), `workoutTemplates.ts` comments.

QUESTION FOR App Overwatch: the contact line of a typed item on this page?
- **A (recommended):** "Contact level: not set", as brief item 9 and OD-2026-12-02-005 item 6 say. Named UI change.
- B: the stored level, as today.
Checked, not answered in: the WAVE7 brief (item 9 is written for both pages), OD-2026-12-02-005.

## b5. Size, files, tests

About 250 lines outside tests:
- `app/coach/workout-templates/page.tsx`, about 160;
- `src/server/pilot/drillClosedCard.ts`, about 40, sharing the shaping with the athlete read;
- `app/api/pilot/workout-templates/route.ts`, about 10;
- `components/drills/DrillLevels.tsx`, about 30: marks passed through, a coach row.

Tests, each seen failing on origin/main first:
- the page: closed by default; the top block once; level 2 reads once; failure and "Try again"; level 3 with the sheet; the older-version words; a typed item; open state kept across a re-open and an edit's Cancel; editing and issuing unchanged;
- the route: `closed_cards` for coach and organization admin only, other readers' keys unchanged, a failure gives null;
- the pg suite: `readTemplateClosedCards` reads the item's own version, a withdrawn (inactive) drill still reads for the coach, another gym never, one statement.

Pictures: closed, level 2 and level 3 at 390 x 844 and 820 x 1180, of `wtp_363e43d4f3f870`. One fresh reviewer.
