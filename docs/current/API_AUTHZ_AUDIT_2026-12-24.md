# API authorization and data-boundary audit, 2026-12-24

STATE: IN PROGRESS. The route table and the findings are added to this file as the read completes. Until this line is removed, nothing here is a result.

## Scope

- Subject: every exported HTTP handler under `apps/web/app/api/**` on main at `efe4f1f4706e310810afb0f3a551118a24cc282f`: 436 `route.ts` files, 691 handlers (counted from `apps/web/src/server/pilot/apiRouteInventory.json`, which matched the 436 `route.ts` files on disk one for one).
- Read-only: no product code, permission line or shared helper is changed by this audit. New files only.
- Instrument: code reading with every claim tied to a file and line, plus jest route tests for each CRITICAL or HIGH finding. Nothing was run against staging, production or any database.
