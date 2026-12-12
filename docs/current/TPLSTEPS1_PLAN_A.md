STATUS: WAITING-FOR-OVERWATCH

# TPLSTEPS-1 PR a plan: a coach builds a workout template's steps on screen (D7)

MIGRATIONS: NONE

D7 is an AI decision (two Claude reviewers, read-only, 2026-12-11), applied under Jason's words of that day ("i am going to let AI finsih an approve everything, ill review everything at the end of the build"). It is not Jason's own ruling. Checked against docs/current/OWNER_DECISIONS.md (OD-2026-11-19-005 / OW25-51 let coaches edit templates and their items; OD-2026-11-19-001 lanes): no ruling bars a coach adding, removing, reordering or re-picking steps. Creating a new template is not touched.

## Findings, confirmed at origin/main (f719317; 1e1478a9 is an ancestor and the files below have no diff since it)
- D7 (3A-F1, 22C-F9, 26B-F1 / Q-DC-2): CONFIRMED, OBSERVED.
  - Server already takes a coach's whole step list: app/api/pilot/workout-templates/route.ts:108-153 (PATCH gate `DRILL_AUTHOR_ROLES = coach, organization_admin, admin`, line 113 area), items parsed at src/server/pilot/workoutTemplateEdit.ts:177-228 (entry without item_id = new step, omitted old id = removed, array order = order; 1..60 steps, >=1 kept), drill rules at :330-372 (gym's own, not withdrawn, contact not above drill).
  - Screen cannot do it: app/coach/workout-templates/TemplateEditForm.tsx:95-103 sends only entries for existing item_ids, and :272-304 renders existing steps with no add, remove, move or drill control (ITEM_FIELDS has no drill_id).
  - Creating a template: no POST in route.ts. Unchanged.

## Fix
In TemplateEditForm.tsx only (same save route, same PATCH, same coach gate):
1. Add step: a button appends a blank step (block required, then a drill or words).
2. Remove step: per-step button; the last remaining step cannot be removed (server refuses empty anyway).
3. Reorder: per-step Move up / Move down buttons (no drag), 55px floor, focus stays on the moved step.
4. Pick a drill: a select per step listing the gym's active drills (read from GET /api/pilot/drill-library (`drills`; pilot.drill_library, the table the save checks; NOT /api/pilot/drills), same reader roles), "No library drill (words)" as the empty option; shown current drill kept if now withdrawn.
5. changedParts: send the whole ordered list when steps were added, removed, moved or re-picked; unchanged existing steps send item_id only; new steps send no item_id.
Server refusals are shown in the form's words as today. Every save is a new version as today; issued workouts are untouched (workoutTemplateEdit.ts:31-50). No new warning, no AI, no permission/role/gate/route/migration change.

## File allowlist (exact)
- apps/web/app/coach/workout-templates/TemplateEditForm.tsx
- apps/web/app/coach/workout-templates/TemplateEditForm.test.tsx (only if an existing case pins the old step list)
- apps/web/app/coach/workout-templates/TemplateEditSteps.test.tsx (new)
- apps/web/app/coach/workout-templates/page.test.tsx (only if a pinned text breaks)
- docs/current/TPLSTEPS1_PLAN_A.md (this plan)
No server module, route, inventory, package.json or migration file.

## Named test
`TemplateEditSteps.test.tsx`: add, remove, move and drill-pick each send the expected PATCH body, which is also run through parseWorkoutTemplateEdit; last step cannot be removed; untouched form sends nothing. Run: `npx vitest run app/coach/workout-templates/TemplateEditSteps.test.tsx`. Negative control: the same cases fail against origin/main's TemplateEditForm.tsx (no such controls).

## Size
About 250 changed lines outside tests; one PR. Open PRs checked 2026-12-12: none touch these files.

## Questions
None. (Checked, not answered in: OWNER_DECISIONS.md, CLOUD_LANE_RULES.md.)
