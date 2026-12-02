# BB-1 plan: Backbone P3 (placement on the spine, lane column) and P10 (no allowance for Y1-Y5, FT1, RC1)

Status: PLAN ONLY, waiting for "OVERWATCH: GO". Read on main at `d553dd23a6e37620da94db5ea5c30a0252b31926`.
Labels: OBSERVED (read in code or docs, file:line), INFERRED (my reading), UNVERIFIED (not checked).

## 1. What the design asks (re-read on current main)

- **P3** (`docs/backbone/SCHEMA_PROPOSAL.md:89-96`), OBSERVED:
  - drop the four-value check on `pilot.athlete_pathway_stages.stage_key` and add a foreign key to `pathway_stages`;
  - add `lane` (`standard`, `non_contact`), default `standard`, set by a coach. The non-contact lane keeps contact at `none` or `light_technical` at any stage;
  - map the existing rows by D2: foundation to T1, intermediate to T2, advanced to AM1, elite to AM2 ("All current data is hypothetical");
  - optionally add an `end_reason` value `stage_changed`.
- **D2 / D3 as Jason ruled them** (`docs/current/OWNER_DECISIONS.md:5893-5895`, Jason 2026-10-24), OBSERVED: "D2: Foundation to T1, Intermediate to T2, Advanced to AM1, Elite to AM2." and "D3: no minor allowance for Y1-Y5, FT1 and RC1; placing an under-18 in any other stage asks the coach for a short reason, then saves."
- **P10** (`SCHEMA_PROPOSAL.md:176-179`), OBSERVED: no allowance for youth stages (Y1-Y5), FT1 and RC1. For other stages a coach note records the reason, "using the same note as D5". The allowance table stays for history.
- **`track`**: `DATA_MODEL.md:219` says "Placement: `athlete_pathway_stages` widened (P3) with `lane` and `track`". `SCHEMA_PROPOSAL.md:200` (inside P12) says the same and glosses it as "RC1 = Recreation/contact, FT1 = Recreation/fitness". OBSERVED.
- **What narrowed or replaced it since**, OBSERVED:
  - D5, which P10's "same note as D5" points to, was "Superseded 2026-10-24 by Gate overrides" (`OWNER_DECISIONS.md:5899-5902`). D3's own words ("asks the coach for a short reason, then saves") still stand.
  - Recreation lane ruling (`OWNER_DECISIONS.md:5943-5949`): "one Recreation lane with two tracks, RC1 CONSTANS (contact) and FT1 EUEXIA (fitness). Members switch freely with no gate".
  - Stage names ruling (`OWNER_DECISIONS.md:5930-5934`): the PPBF names are shown, "Stage codes (Y1, T1, AM1 ...) stay as IDs; English descriptors stay alongside."
  - No SP-* item changes P3 or P10. SP-3, SP-4 and SP-5 replace parts of P12 and P14, not these two (`DATA_MODEL.md:220-235`).
  - P4 (goals catalog) is not in this lane. OD-2026-11-30-003, as Overwatch read it, says "then P3 and P10 placement; the rest are FUTURE until a coach asks" (`OWNER_DECISIONS.md:861`).

## 2. What exists today (main `d553dd23`)

| Piece | Where | State |
|---|---|---|
| Placement table | `infra/azure/pilot_slice_postgres_athlete_pathway_migration.sql:41-93` | `stage_key` CHECK in the four adult keys (:45-47); `end_reason` in replaced or allowance_withdrawn (:57-59); append-only chain; one current row per athlete (:96-98) |
| Goal confirmations | same file :103-146 | CHECK pins the 14 (stage, goal) pairs to the four adult keys (:123-137) |
| Minor allowance | same file :153-183 | reason required; one live allowance per athlete |
| Stage catalog (P1) | `infra/azure/pilot_slice_postgres_pathway_catalog_migration.sql:52-85` | `pilot.pathway_stages`, PK (organization_id, stage_key); comment :10-12 says P3, P10 and P11 are "later lanes". It already uses the pattern this lane needs: a foreign key added NOT VALID, then validated once every row names a catalog stage (:214-251, on `content_stage_links`) |
| Seeded stages | `apps/web/seed-data/pathway-catalog/seed_pathway_stages.csv` | 18 rows: Y1-Y5 youth, T1-T2 trunk, AM1-AM3 amateur, PR1-PR5 pro, RC1 and FT1 recreational, EX1 exit |
| Catalog loaded where | `docs/current/ACTIVE_WORK.md:166` | "no screen shows the catalog yet; loading it to staging and production is Overwatch's, after merge". Whether it is loaded now: UNVERIFIED (see Q5) |
| `lane`/`track` vocabulary already in the repo | `infra/azure/pilot_slice_postgres_training_tracks_migration.sql:65-66, :82-83` | `lane in ('standard','non_contact')`, `track is null or track in ('contact','fitness')` |
| Server module | `apps/web/src/server/pilot/adultPathway.ts` | stage checked against the four keys (:305-307); eligibility = adult, or minor with a live allowance (:140-150, :223-234); grant and withdraw allowance (:401-467; withdrawing ends a minor's placement, OD-2026-10-04-018); a placed athlete who stops being eligible is flagged and frozen (header :55-60, OD-2026-10-04-027) |
| Stage vocabulary | `apps/web/src/shared/adultPathwayStages.ts:36-97` | the four adult stages and their 14 goals; "ADULTS ONLY" rule (:12-14) |
| Route | `apps/web/app/api/pilot/coach/adult-pathway/route.ts` | actions place, confirm, withdraw (goal), grant_allowance, withdraw_allowance (:43-50, :143-165); `requireRole(principal, [...PATHWAY_WRITE_ROLES])` (:84, :120) |
| Screen | `apps/web/components/AdultPathwayPanel.tsx` (allowance section :227-266, stage select :271-281, goals :284-310); `apps/web/app/coach/adult-pathway/page.tsx` (heading "Adult Pathway" :75, scope and caveat lines :77-78, "The stages" list :106-121) | four stages only |
| Privacy registry | `apps/web/src/server/pilot/privacyTiers.ts:683-697, :775-776` | allowance reason and placement `coach_note` classified staff-only; both tables on the public-surface deny list |
| Other readers of the placement table | grep of `athlete_pathway_stages` over `apps/web`, `infra`, `scripts` | only the files above. Nothing else reads a placement. |

## 3. Decisions taken in the plan (open to Overwatch's correction)

1. **No `stage_changed` end reason.** A stage move and a lane change are both "replaced". The chain already names the new row, so a second value would add nothing.
2. **The D2 map rewrites `stage_key` on every placement row, current and superseded**, as P3 says. Goal confirmations keep their old keys. Their CHECK still pins the 14 pairs, and P4 is FUTURE. INFERRED.
3. **The route path and API stay** (`/coach/adult-pathway`, `/api/pilot/coach/adult-pathway`). There is no permission, role, gate or inventory change. The visible heading becomes "Pathway", since D1 ends "adults only". The "written for adults" scope line and the time-range caveat leave the page, because they described the four adult stages. "The stages" list shows the catalog stages by segment, PPBF name and English name. Durations stay in the catalog until a screen can show their labels.
4. **`lane` means only what it says in this lane.** It is stored and shown. Nothing reads it to restrict contact, so there is no new gate (Jason's L1 rule; the app's notes never block, `OWNER_DECISIONS.md:5950-5953`). Existing rows get `standard`, as P3 says. Before P3 the non-contact lane did not exist, so no placement had one. INFERRED.
5. **Under-18 means what it does today**: age on the gym day from `pilot.athletes.dob` (`adultPathway.ts:140-150`), with an unknown date of birth counted as a minor (OD-2026-10-04-010).

## 4. PR split (each its own draft PR, in order, built only after GO)

The split is in three because of a hard sequencing fact. `apps/web/scripts/lib/full-schema.mjs:1-40` builds every pg suite's database from the whole `all` list. The moment the foreign key and the D2 map land, today's code (which writes `foundation`) and its suite `adultPathway.pg.test.ts` break. So the migration that relaxes the schema goes first, the code that writes spine keys second, and the migration that maps and keys the rows third. Each PR is safe on main by itself.

**BB-1a: migration A, relax and add `lane`** (MIGRATIONS: `athlete-placement-lane`)
- New `infra/azure/pilot_slice_postgres_athlete_placement_lane_migration.sql`. It checks that the tables exist, drops `pilot_athlete_pathway_stages_stage_check`, and adds `lane text not null default 'standard'` with a check in `standard` or `non_contact`. Idempotent; no data change. The old code keeps working.
- New runner `apps/web/scripts/pilot-apply-athlete-placement-lane-migration.mjs`, following the pattern of `pilot-apply-athlete-pathway-migration.mjs`. It asserts the check is gone, the column exists with its default and check, and the row count is unchanged.
- Registration (exception files): `apps/web/package.json` (`pilot:apply-…`, `test:migrations:…`) and `.github/workflows/apply-migrations.yml` (choice list, the `all` loop, the `case` list). `scripts/ci-classify-paths.mjs` only if the suite needs a new dependency entry.
- Test: new `apps/web/src/server/pilot/athletePlacementLaneMigration.pg.test.ts`, covering apply from nothing, re-apply as a no-op, a spine key accepted, a bad lane refused, and existing rows getting `standard`.
- Size, INFERRED: about 200 lines outside tests.

**BB-1b: code: placement on the catalog stages, the lane, and the P10 reason** (MIGRATIONS: NONE)
- `adultPathway.ts`:
  - A stage must be an active `pathway_stages` row of this organization. It is read inside the write transaction, not the four keys.
  - Placing takes `lane` (default `standard`). The same stage with a different lane is a new placement, stamped "replaced".
  - P10: an under-18 athlete (or one with no date of birth) on Y1-Y5, FT1 or RC1 needs nothing. On any other stage the coach note is required as the reason (Q2).
  - The allowance write paths go (Q3). Goal ticks lose the allowance gate.
  - Goals are shown and ticked through the D2 map: T1 shows foundation's goals, T2 intermediate's, AM1 advanced's, AM2 elite's. Other stages show none (Q4).
  - Reads map any old key through D2, so the code works before migration B.
- `adultPathwayStages.ts`: keeps the goals and adds the D2 map and the seven no-reason keys (D3's own list). Its "ADULTS ONLY" rule text goes (D1).
- New read of the organization's stages (a small function in `adultPathway.ts`, or `pathwayStages.ts` if it grows).
- `route.ts`: `lane` on `place`; `grant_allowance` and `withdraw_allowance` removed (Q3); GET adds the stage list. No permission line changes.
- `AdultPathwayPanel.tsx`:
  - a stage picker from the catalog, grouped by segment, as "PPBF name, English name";
  - a lane choice (Standard, Non-contact);
  - the note becomes "Reason (needed for under 18 on this stage)" only when D3 asks for it;
  - the allowance section is removed;
  - when no stages are loaded, one plain line says so.
- `page.tsx`: the item 3 changes above.
- `privacyTiers.ts:693-697`: the `coach_note` note is corrected ("Optional free text" becomes "free text; the reason D3 asks for"). This is a collision-check file (BB-2 may add physicals entries there).
- Tests: `adultPathway.test.ts`, `adultPathway.pg.test.ts` (seeds catalog stages), `route.test.ts`, `AdultPathwayPanel.test.tsx`, `page.test.tsx`, `adultPathwayStages.test.ts`, `privacyTiers.test.ts` (if its pinned text changes).
- Size, INFERRED: about 400 lines outside tests. If it goes over, it splits into server and route first (the server then also accepts old keys mapped through D2, so today's screen keeps working), then the screen.

**BB-1c: migration B, D2 map and foreign key** (MIGRATIONS: `athlete-placement-spine`)
- New `infra/azure/pilot_slice_postgres_athlete_placement_spine_migration.sql`:
  - update `athlete_pathway_stages.stage_key` by D2 (old keys only, so it is idempotent);
  - add the foreign key (organization_id, stage_key) to `pathway_stages` NOT VALID, then validate it in the same run once every row names a catalog stage (the `pathway_catalog_migration.sql:221-251` pattern).
  - The goal-confirmation table is untouched.
- Runner, registration and pg test as in BB-1a. The test covers: the map is right for current and history rows; re-running is a no-op; with no catalog, the key stays NOT VALID and a new bad key is refused; with the catalog loaded, it validates.
- BB-1b's legacy read map stays as a harmless fallback, or goes here (Overwatch's call).
- Size, INFERRED: about 180 lines outside tests.

**Release order (Overwatch's call).** Migration A at any time. BB-1b deployed. Migration B after that deploy. Applying B before the BB-1b deploy would make the running code's `foundation` writes fail until it deploys.

## 5. Allowlist per PR

- BB-1a: the new SQL file, its runner, its pg test; `apps/web/package.json`, `.github/workflows/apply-migrations.yml` (registration lines only); `scripts/ci-classify-paths.mjs` if needed.
- BB-1b: `apps/web/src/server/pilot/adultPathway.ts`, `adultPathway.test.ts`, `adultPathway.pg.test.ts`; `apps/web/src/shared/adultPathwayStages.ts`, `adultPathwayStages.test.ts`; `apps/web/app/api/pilot/coach/adult-pathway/route.ts`, `route.test.ts`; `apps/web/components/AdultPathwayPanel.tsx`, `AdultPathwayPanel.test.tsx`; `apps/web/app/coach/adult-pathway/page.tsx`, `page.test.tsx`; `apps/web/src/server/pilot/privacyTiers.ts`, `privacyTiers.test.ts`; a new `apps/web/src/server/pilot/pathwayStages.ts` (plus its test) only if the stage read is split out; `scripts/ci-classify-paths.mjs` if a new shared file is reached by pg suites.
- BB-1c: the new SQL file, its runner, its pg test; the registration lines; `adultPathway.ts` only if the legacy map is removed.

## 6. Files other open PRs hold (checked 2026-12-02)

- Open PRs on GitHub: one, #2150 (`infra/modules/container-app.bicep`). No overlap.
- Running lanes without a PR yet (briefs read): BB-2 (P8, P12, P14, P20) will add migrations, so registration lines (the exception files) and possibly `privacyTiers.ts` and its test. SPAR-FIX holds the sparring form and formulas files, with no overlap. I re-check every open PR's files before each push and post any overlap here instead of pushing.

## 7. Questions (posted as separate comments)

- Q1 `track`: (A, recommended) no `track` column, because the RC1 or FT1 stage key is the track; (B) a column the code fills from the stage; (C) an independent coach-set column.
- Q2 the D3 reason: (A, recommended) the placement's `coach_note`, required in that case; (B) a new column.
- Q3 what goes with the allowance: (A, recommended) the grant and withdraw actions and the allowance section go; the table stays as history; OD-2026-10-04-018 and -027 lapse with it; existing placements stay as they are. (B) keep the allowance as an alternative to the reason. (C) keep a freeze, re-keyed to a missing reason.
- Q4 goals until P4: (A, recommended) the D2 map shows the four old goal sets under T1, T2, AM1 and AM2, and other stages show no goal list; (B) build P4 now.
- Q5 a fact only Overwatch can check: is the pathway catalog loaded for the gym's organization on staging and production? If it is not, the stage list is empty after the BB-1b release, and migration B's key stays NOT VALID until it is.
