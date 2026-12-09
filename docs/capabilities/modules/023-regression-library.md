# Module 023 — Regression Library

| Field | Value |
|-------|-------|
| Status | **MAPPED** |
| Status note | Since 2026-12-09 (lane REGLAD-1, CAP-D-011): coaches and organization admins open what the drill library records about easier options for one drill: its own Easier (A) level (the one easier step a drill's own content records), the current drills of its primary skill at an earlier difficulty band (named as that, never as easier versions; the band order is the schema's vocabulary order), and its skill family's registry prerequisites by name. Lane EASYLINK-1 (Jason's ruling A on #2527): a coach or organization admin records or removes a link "drill Y is an easier option for drill X" between two current drills of the gym's own library, with an optional note (`pilot.drill_easier_links`; removal kept, not deleted); the entry lists the links recorded on that drill, alphabetical, one step, each opening its own entry, and keeps the "No drill ... recorded" line when there are none. A link never edits either drill. Not built (later steps): links to hand-written `pilot.drills`, the link from an athlete's limiter, injury or failure to a chosen regression, secondary skills. trainingHolds.ts 'Regress' is a hold scope and stays one. |
| Code | `apps/web/src/server/pilot/regressionLibrary.ts`, `apps/web/app/api/pilot/coach/regression-library/route.ts`, `apps/web/app/coach/regression-library/page.tsx`, `apps/web/src/server/pilot/drillEasierLinks.ts`, `apps/web/app/api/pilot/coach/regression-library/easier-links/route.ts`, `infra/azure/pilot_slice_postgres_drill_easier_links_migration.sql` |
| Tests | `apps/web/app/api/pilot/coach/regression-library/route.test.ts`, `apps/web/src/server/pilot/regressionLibrary.pg.test.ts`, `apps/web/app/coach/regression-library/page.test.tsx`, `apps/web/app/api/pilot/coach/regression-library/easier-links/route.test.ts`, `apps/web/src/server/pilot/drillEasierLinks.test.ts`, `apps/web/src/server/pilot/drillEasierLinks.pg.test.ts` |
| Active | false |
| ManualVerification | PENDING_SIGN_OFF |
| Promotion required | true |
| Category | Physical Training System (`physicalTrainingSystem`) |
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
| 2026-12-09 | Claude (lane REGLAD-1) | Status DRAFT -> **MAPPED**: read-only view of what the drill library records about easier options for one drill (Overwatch GO on PR #2527). The rest is named in the Status note as later steps. |
| 2026-12-09 | Claude (lane EASYLINK-1) | Status unchanged (**MAPPED**). Coach-recorded easier links added (table in #2529; writes, read and page in PR EASYLINK-1b); Status note, Code and Tests rows updated. |
