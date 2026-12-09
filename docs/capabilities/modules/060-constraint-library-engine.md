# Module 060 — Constraint Library Engine

| Field | Value |
|-------|-------|
| Status | **MAPPED** |
| Status note | Since 2026-12-09 (lane CONSTR-1, CAP-F-007): coaches and organization admins browse and search, read-only, every constraint written into the current drill library's scale levels (`constraint_applied`), identical texts grouped by trimmed, case-folded wording, each with the drill levels that use it and a link to the drill. Not built (later steps): constraints as records of their own, categories or kinds, links to skills or athletes' work, writing or reusing a constraint into a drill from the library, filters beyond text search, and the constraints ruling Q-79 put into a drill's Setup field. |
| Code | `apps/web/src/server/pilot/constraintLibrary.ts`, `apps/web/app/api/pilot/coach/constraint-library/route.ts`, `apps/web/app/coach/constraint-library/page.tsx` |
| Tests | `apps/web/app/api/pilot/coach/constraint-library/route.test.ts`, `apps/web/src/server/pilot/constraintLibrary.pg.test.ts`, `apps/web/app/coach/constraint-library/page.test.tsx` |
| Active | false |
| ManualVerification | PENDING_SIGN_OFF |
| Promotion required | true |
| Category | Learning / Skill Acquisition (`learningSkillAcquisition`) |
| Source | `2.0.0-draft-merged` |
| Parent original-25 | _unmapped_ |

## Intent
_One paragraph: what this module owns and what it must never do._

## Boundaries
- Does **not** auto-approve progression, medical, or board decisions.
- Does **not** expose athlete-level data to board / public aggregates without suppression rules.
- Does **not** invent metrics that are not stored by the platform.

## Dependencies
- Upstream: 
- Downstream: 
- Related original-25 capability: 

## Acceptance criteria
- [ ] Data model / tables named
- [ ] API surface listed (or explicitly none)
- [ ] Roles that may read / write
- [ ] Safety / refusal cases
- [ ] Audit events
- [ ] UI surface or "API-only"

## Implementation notes
_Scaffold only. Do not mark active until promotion review._

## Audit log
| Date | Actor | Note |
|------|-------|------|
| 2026-08-03 | scaffold-script | Stub created from PPBF_CAPABILITIES.json |
| 2026-10-16 | Claude (lane L32) | Status set to **DRAFT** under the 2026-10-16 status vocabulary (DONE / MAPPED / CLAIMED-NO-CODE / DRAFT; Overwatch GO). Was "DRAFT". Code and Tests rows added; the capability status check in CI reads them. ManualVerification unchanged. |
| 2026-12-09 | Claude (lane CONSTR-1) | Status DRAFT -> **MAPPED**: read-only browse and search of the constraints already written on drill scale levels (Overwatch GO on PR #2521). The rest of the engine is named in the Status note as later steps. |
