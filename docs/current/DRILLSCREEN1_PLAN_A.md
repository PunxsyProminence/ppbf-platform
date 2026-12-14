# DRILLSCREEN-1 PR a plan: edit, propose and retire controls for a gym-written drill (26A-F3)

Read-only plan. Line numbers at origin/main cc8384a (not c732825e); apps/web paths. Labels: OBSERVED = read in code.

## Findings at origin/main
- 26A-F3 CONFIRMED (OBSERVED). A gym-written drill card (reference_drill_id null) in `app/coach/drills/page.tsx` (`drills.map`, ~:1627-1669) has only "Versions and proposals". No edit, propose or retire control exists. `DrillLineageReview.tsx` has Adopt, Decline and Reinstate only (no propose form; grep "propose" finds the review path only).
  - Server: `app/api/pilot/drills/route.ts` PATCH (:242, roles `DRILL_AUTHOR_ROLES` = coach, organization_admin, admin) takes name, category, focus, cues, difficulty, active (:302-343). `proposals/route.ts` POST (:296, roles `DRILL_PROPOSER_ROLES` = same three) takes based_on_drill_id, rationale, proposed_change (name, category, focus, cues, difficulty), observation_note_ids.
  - Page gate is `['coach','admin']` (client spelling of the same three); `canEdit` (page :514) is already admin or coach.
- 26A-F4 CONFIRMED (OBSERVED). `drillLibraryEdit.ts:474-479` throws "this drill has no level X" for a level the drill lacks; `parseDrillLibraryEdit` (:~230) accepts only A/B/C keys; `DrillEditForm.tsx:130-136` builds `scale_levels` only from the drill's existing levels. The server does NOT accept a new level; a server change on the edit path is needed (PR b). Table `pilot.drill_scale_levels` (v3 migration :142-160): demand_description not null; B alone may be is_starting_point; unique (org, drill, level). No migration needed.

## Split
- PR a (this plan, F3). Build after GO.
- PR b (F4), opened after a merges, with its own plan and GO.

## PR a fix
On each card where `reference_drill_id` is null, for admin/coach (same as the routes), add three controls in `page.tsx`:
1. Edit: inline form (name, category, focus, difficulty, cues) -> PATCH /api/pilot/drills with only changed fields; server words shown on refusal; list re-read on save.
2. Propose a change: form (the same fields plus a required rationale) -> POST /api/pilot/drills/proposals with only changed fields; on success the waiting list is re-read.
3. Retire: PATCH `{drill_id, active:false}`, with the same consequence line the reference Retire uses ("stops new assignments; open assigned work keeps its instructions", OD-2026-09-19-002). No Restore is added (the list omits retired drills; D3 back door stays refused; reinstate is unchanged).
Controls disabled while any action is in flight (`leavingLocked`/busy pattern). No new warnings. A reference-promoted drill keeps its current controls (edited through the drill library). No route, role, gate, reader, consent or audit change; the routes are called as they are.

## Rulings kept
D1-D3 (OD-2026-10-08-008) untouched: no reinstate or version logic changes. OD-2026-11-28-011 note 48: no AI-drafted drill is blocked from edit. No AI.

## Allowlist
`app/coach/drills/page.tsx`, `app/coach/drills/page.test.tsx`; `DrillLineageReview.tsx` only if the propose form is better placed there (then its test). Routes not touched.

## Named test
`npx vitest run app/coach/drills/page.test.tsx -t "gym-written drill controls"` (apps/web). Cases: controls show on a gym-written drill and not on a promoted one; Edit sends only changed fields; Propose sends rationale and changes; Retire sends active:false; refusal text shown. Negative control: the same cases are run against origin/main's page source and must fail (no controls).

## Size
About 250 changed lines outside tests, under 400.

## Open lanes check
DRILLSCREEN-1 is the only lane holding the coach/drills page. DRILLCUE-1 holds DrillDetail.tsx and drillVersioning.ts: not touched.

## Questions
None for PR a. For PR b (asked then): the authoring_state of a coach-added level. Recommended: 'authored' (a coach wrote it); alternative: 'scaffold_needs_coach_review'. Checked, not answered in: OWNER_DECISIONS.md (drill rows), the drill edit header.
