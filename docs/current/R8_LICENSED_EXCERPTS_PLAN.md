# R8: licensed excerpts — rights apply, source registration, excerpt converter (plan only)

STATUS: WAITING-FOR-OVERWATCH

Plan only, no code. Main read at `a23f21e` (2026-11-30). Labels: OBSERVED (read in code or a file, with file:line), INFERRED, UNVERIFIED. Nothing here is built until "OVERWATCH: GO".

Rulings this plan builds to (settled, not re-asked): OD-2026-11-29-002 (Q1 setup done; Q2 NC → `licensed_excerpt_only`; Q3 federal one at a time; Q4 CC BY on the version of record → `open_licence`, MISRESOLVED = wrong title only, each production copy takes its original's class, dry run first, production apply on Jason's go); OD-2026-11-29-004 (Q-R8P-1 A, Q-R8P-2 A, Q-R8P-3 A, Q-R8PV-1 A: count, register and load by Library source; "The R8 build lane takes R8P's four CSVs as input and applies them", `OWNER_DECISIONS.md:835`); OD-2026-10-02-013 answer 2A (no licensed text in the repository, a PR, a log or a test fixture); OD-2026-10-07-001 (20 excerpts / 30,000 characters per source that is not owned or open).

## 0. Inputs, re-checked

All hashes below are sha256, first 16 hex characters, computed in this session with `sha256sum` (OBSERVED). They match the hashes the research files cite.

| Input | sha256[:16] | Read with |
|---|---|---|
| `docs/research/claude-science/2026-11-28-private-research-excerpt-path.md` | `f50cc434239f7b26` | its errata `2026-11-29-private-excerpt-path-errata.md` |
| `…/2026-11-29-r8p-rights-list-and-crosswalk.md` | `0ec61a98b5b46cdd` | its errata `2026-11-29-r8p-rights-list-errata.md` |
| `…-1-rights-list.csv` (table 1, 980 rows) | `6a739108f8ef50f4` | |
| `…-2-federal-works.csv` (table 2, 13 rows) | `fe65f915473050ba` | |
| `…-3-passage-crosswalk.csv` (table 3, 287 rows) | `8dea50b3515515b1` | |
| `…-4-sources-to-register.csv` (table 4, 87 rows) | `db9877b40470a057` | |
| `…/2026-11-29-r8p-verification.md` | `b39979937612f45c` | its errata `2026-11-29-r8p-verification-errata.md` |

Counts re-derived in this session by a Python read of the CSVs (OBSERVED):

- Table 1 after the rulings (Q-R8P-1 A: the 9 NC rows on an unspecified version → `licensed_excerpt_only`, the 3 CC BY ones stay `unknown`; Q-R8P-2 A: `src_5c6fe7cddf1e00f7` → `open_licence`; Q-R8P-3 A: `src_7a6aabe26bab77e9` → `licensed_excerpt_only`): **242 `open_licence` / 75 `licensed_excerpt_only` / 663 `unknown`**, 980 rows. Matches r8p-verification 3d.
- Table 4: 87 rows, with ACSM 2021 twice (`EXT-ACSM-2021` catalog and `doi:10.1249/jsr.0000000000000831` record, same DOI and PMID). Registered once: **86 sources**: 27 `open_licence` / 9 `licensed_excerpt_only` (8 version-of-record NC plus `doi:10.1080/02640414.2020.1794763` under Q-R8P-1 A) / 50 `unknown`.
- Table 3 grouped by Library source (seed id, or the registered source, with ACSM's two keys as one): **285 distinct passages on 178 Library sources** (92 seed sources, 86 to register). Over 20 passages: ISSN 2025 `src_43614d5c172b8c97` (38, `open_licence`, no cap) and ACSM 2021 (24, `unknown`, capped). Matches r8p-verification 3b and 3d table B.

## 1. What exists (OBSERVED)

- Rights marker `rights_status` (`ppbf_owned | open_licence | licensed_excerpt_only | unknown`): `apps/web/src/server/pilot/shadowLibraryRights.ts:9-14`. The screen's rights PATCH is `updateShadowLibrarySourceRights` (`shadowLibrary.ts:858-916`): reviewer tier only (`requireEvidenceReviewer`, `:384-388`: `organization_admin`, `admin`, `platform_owner`), locks the row, refuses a lowering that would leave a source over the excerpt budget, emits `SHADOW_LIBRARY_SOURCE_RIGHTS_SET` with `rights_status_before` / `rights_status`.
- Source registration: `createShadowLibrarySource` (`shadowLibrary.ts:709-826`) mints `source_<uuid>` (`:734`), checks DOI/PMID collisions on the shelf (`findShadowLibrarySourceByPublication`, `:693`; `publicationIdentifiers`, `shadowPublicationKey.ts:162`), defaults `authority_tier` to 3 (`:781`), emits `SHADOW_LIBRARY_SOURCE_CREATED`.
- Platform-shelf ids are the seed ids: `pilot-rescope-library-baseline.mjs` moved the corpus to `__platform__` keeping every id (header, lines 13-31); `SCOPE_EXPECTED_COUNTS.platform_baseline.sources = 981` (`import-shadow-research.mjs:196-199`). The only "copy" the importer makes is the internal-policy programme source, `copied_from_source_id` (`import-shadow-research.mjs:258-296`), which is `ppbf_owned` and not in table 1. ACTIVE_WORK records "981 live plus 213 retired under `__platform__`" (run 36806467005, `ACTIVE_WORK.md:150`, REPORTED).
- Loader: `licensedExcerptLoader.ts` (one file = one document; `source_id` must exist in the target organization, `:355-366`; budget check across files, `:440-477`; any invalid or conflict file blocks, `:479`); workflow `load-licensed-excerpts.yml`, 0 runs (OD-2026-11-29-002, "The loader has not run").
- Model workflow: `cleanup-audit-test-records.yml` (target retyped, guard step with no interpolation into `run:`, dry run default, apply needs phrase + `sha256:` fingerprint, production environment, Azure runner `launch` job) and its script (`pilot-cleanup-audit-test-records.mjs`: one transaction, lock planned rows, recompute fingerprint, refuse on difference, write, check, commit; no free text in logs).
- Runner allowlist: every job that reads `azure-postgres-connection-string` and builds no image must be a line of `infra/gh-runner/allowed-jobs.txt`, and every line must be such a job (`apps/web/src/server/pilot/ghRunnerImage.test.ts:194-248`). So the new workflow's job needs one line there (Q-R8-1).
- Exporter pattern for reading the frozen Backbone hashed: `loadManifest` / `readDir` in `apps/web/scripts/backbone-export-ft1-track.mjs:234-255`. Fixture `apps/web/scripts/__fixtures__/backbone-mini/` holds 2 files (`data/spine/spine.json`, `working/design-2026-10-25/design_catalogs.json`, with invented `quotes`), read by `backbone-export-pathway-catalog.test.ts:18`. It has no `FREEZE_MANIFEST.json` and no record with a `quote` key.

## 2. Design (applies to every PR)

- **One workflow** (allowlist): `.github/workflows/apply-library-rights.yml`, with `operation: rights | register` (register added in R8-2). Inputs: `target` (staging/production), `confirm_target`, `operation`, `mode` (dry-run default / apply), `actor_account_id`, `confirm_apply` (phrase, apply only), `expected_fingerprint` (apply only). Organization fixed to `__platform__` in the script, not an input. Guard step as the model (env only, control characters refused, phrase and `^sha256:[0-9a-f]{64}$` checked). `environment: ${{ inputs.target }}`, so a production run (dry run too) waits for the approval click. Resource-group guard, OIDC login, connection string from the Container App secret, `db-preflight`, Azure `launch` job, all as the model.
- **Phrases:** `APPLY LIBRARY RIGHTS` (operation rights), `REGISTER LIBRARY SOURCES` (operation register).
- **Inputs read from the repo, pinned:** the scripts read tables 1 and 4 from `docs/research/claude-science/` (OD-2026-11-29-004: the lane "takes R8P's four CSVs as input") and refuse unless each file's sha256[:16] equals the pin above. No derived 980-row copy is committed. The three rulings are applied in code, by seed id or by `rule_applied` text, and the ruled counts (242 / 75 / 663; 27 / 9 / 50) are asserted before any database read.
- **One transaction per apply**, as the model: lock every planned row, re-plan, recompute the fingerprint, refuse on any difference before the first write, write, re-count, commit. Each change emits the same event the screen emits (`SHADOW_LIBRARY_SOURCE_RIGHTS_SET` / `SHADOW_LIBRARY_SOURCE_CREATED`, via `emitShadowEvent(input, client)`), with the actor checked by `assertImportActor` (platform owner for `__platform__`) and refused up front if its role is not a reviewer role.
- **Fingerprint** over target host/database, organization, actor, operation, the pinned input hash, and each row's id, current value and planned value. The plan prints ids, classes, statuses and counts only. Titles are not printed (the 86 titles are already public in table 4, but nothing needs them in a log).
- **Rights apply plan, per table 1 row** (source looked up on `__platform__` by exact id, any status):
  - `set`: current `unknown`, target `open_licence` or `licensed_excerpt_only`.
  - `complete`: current equals target.
  - `stays-unknown`: target `unknown`, current `unknown`. Nothing written.
  - `conflict`: current is another non-`unknown` value (a person's earlier call). Blocks the apply (Q-R8-3).
  - `missing`: id not on `__platform__`. Listed and counted; does not block (staging may lack rows production has).
  - Copies: rows on `__platform__` whose `metadata.copied_from_source_id` names a table 1 id take its class (Q4); rows in other organizations with that key are counted only (Q-R8-2). Expected 0 (INFERRED from `import-shadow-research.mjs:258-296`).
  - Summary line, checked against the expected counts: `set open 242 / set excerpt-only 75 / stays unknown 663` when every row is found and `unknown` today.
  - Only `unknown` → `open_licence` / `licensed_excerpt_only` writes happen, so no write lowers a source holding full text (the database's lowering refusal and the budget check in `updateShadowLibrarySourceRights` cannot fire on these). The apply re-checks this in the locked transaction and refuses otherwise.
- **Registration ids are deterministic:** `src_r8_` + sha256(`r8-registration:` + table 4 `source_key`)[:16] (ACSM by its `EXT-ACSM-2021` key). Why: the converter runs offline on Jason's PC and must write each file's `source_id`, and one container serves staging and production (runbook, "Same container for both targets"), so the id must be the same on both. The screen's `source_<uuid>` would differ per target. `src_r8_` cannot collide with a seed id (`src_` + 16 hex) or the 21 exact ids the source-rights migration raises to `ppbf_owned`.
- **Registration plan, per source:** `new`; `complete` (the id exists with the same fields); `conflict` (the id exists with other fields, or another source on the shelf already holds its DOI/PMID, checked with `publicationIdentifiers` and `findShadowLibrarySourceByPublication` under the same advisory locks the screen takes). Any conflict blocks. Fields: `title` (table 4), `url` (`https://doi.org/<doi>`, else `https://pubmed.ncbi.nlm.nih.gov/<pmid>/`, else none), `metadata` `{identifier_kind, identifier, registered_by: "r8_registration", backbone_source_key}` (no reserved provenance key), `rights_status` from table 4 after Q-R8P-1 A, `status` active, review states left to their column defaults (pending review, as a screen registration). `source_type` and `authority_tier`: Q-R8-4.
- **Converter output never enters the repo:** it refuses an `--out` inside the git work tree and a non-empty `--out`. It prints counts, ids, hashes and lengths, never text.

## 3. PR split

Sizes are INFERRED estimates of changed lines outside tests. Each PR adds its own section to `docs/LICENSED_EXCERPTS_LOADER_RUNBOOK.md`.

| PR | Files | Tests | Size |
|---|---|---|---|
| **R8-1a** rights apply, module and script | new `apps/web/src/server/pilot/libraryRightsApply.ts` (read and pin table 1, apply rulings, plan, fingerprint, locked apply); new `apps/web/scripts/pilot-apply-library-rights.ts` (thin shell, target guard via `lib/postgres-write-target.mjs`); `apps/web/package.json` (one `pilot:apply-library-rights` script line, and the pg test in the `test:migrations` chain); `scripts/ci-classify-paths.mjs` (PG_SUITE_DEPENDENCIES line, if CI needs it for the new pg suite) | new `libraryRightsApply.test.ts` (rulings → 242/75/663 on the real table 1; pin refusal on a one-byte change; fingerprint changes with each field; refusals: phrase, fingerprint, non-reviewer actor) and `libraryRightsApply.pg.test.ts` (real Postgres: dry run writes nothing; apply sets and emits one event per change; rerun reads all `complete`; `conflict` blocks; `missing` listed; copy follows its original; fingerprint mismatch refuses before any write) | ~300 |
| **R8-1b** rights workflow | new `.github/workflows/apply-library-rights.yml` (operation `rights` only); `infra/gh-runner/allowed-jobs.txt` (one line, Q-R8-1) and its README count; runbook section "Rights apply run" | the existing contract suites must pass on it (`ghRunnerImage.test.ts`, `workflowResourceGroupContract.test.ts`, the "every run step is parseable shell" guard); new `applyLibraryRightsWorkflow.test.ts` (no `${{ inputs.* }}` inside `run:`; apply needs phrase and fingerprint; production uses the production environment) | ~330 (YAML is mostly comments, as the model's 376 lines) |
| **R8-2** register the 86 | new `apps/web/src/server/pilot/libraryR8Registration.ts`; `pilot-apply-library-rights.ts` gains `--operation register`; workflow gains `operation: register`; runbook section "Register the 86 sources" | new `libraryR8Registration.test.ts` (86 from table 4, ACSM once, ids deterministic, 27/9/50) and `libraryR8Registration.pg.test.ts` (new, complete on rerun, DOI collision → conflict, events, no reserved keys) | ~280 |
| **R8-3** converter | new `apps/web/scripts/r8-convert-backbone-excerpts.ts` (`npm run r8:convert-excerpts -- <backbone> --out <dir> [--picks <json>]`); new fixture files under `apps/web/scripts/__fixtures__/backbone-mini/` (a `FREEZE_MANIFEST.json`, one or two `data/` record files with invented `quote` strings, a mini crosswalk CSV); `apps/web/package.json` (one script line); runbook section "Convert the Backbone quotes" | new `r8ConvertBackboneExcerpts.test.ts` on the fixture: manifest pin and per-file hash refusals; every crosswalk row's pointer resolves to a string of the stated hash and length (else stop, naming the passage id); duplicates under one Library source written once; picks applied; output passes the loader's own `parseExcerptFile` and `buildLoadPlan` budget rule; output inside the repo refused; the logged output holds no fixture passage text (a test greps captured stdout for every fixture string) | ~350 |

The existing fixture files are not edited (the pathway test reads them). No migration is expected in any PR; if one turns out to be needed, the lane stops and asks.

### What the converter does (R8-3)

1. Check `FREEZE_MANIFEST.json` hashes to `38b52df4c2d8d7a1` (the frozen Backbone, R8P "Checks first"), and hash each file it opens against the manifest (`loadManifest` / `readDir` pattern).
2. Read table 3 (pinned `8dea50b3515515b1`). For each row, open `first_file`, resolve `first_json_pointer` (record rows: append `/quote`, r8p-verification 3e), and require the string's sha256[:16] and length to equal the row's. Any mismatch stops the run.
3. Map each row to its Library source: the row's `seed_source_id`, else the `src_r8_` id of its table 4 key (ACSM's record key → `EXT-ACSM-2021`). Drop exact duplicates per Library source (the two Q-R8PV-1 hashes). Expect 285 passages on 178 sources; a different count stops.
4. Locator per passage: Q-R8-6. Citation: the source's title plus its DOI or PMID (from table 1 or 4), within the loader's 1,000 characters. `document_name`: the title plus " (Backbone excerpts)", cut to 300.
5. Sources held to the budget with more than 20 passages (ACSM only): keep exactly the hashes in `--picks` (Q-R8-5); without picks, stop naming the source and its count.
6. Write one `ppbf-licensed-excerpts/1` file per Library source, named `<source_id>.json`, sorted keys and ordinals, LF, so a rerun is byte-identical. Validate each with the loader's `parseExcerptFile`.
7. Print: files, excerpts, excerpts by class, the per-source budget check, and per file its name, excerpt count, total characters and content hash. Expected after ACSM picks: **178 files, 281 excerpts** (115 `open_licence` / 16 `licensed_excerpt_only` / 150 `unknown`; INFERRED from table B minus ACSM's 4).

## 4. Production steps App Overwatch runs

Nothing here is dispatched by this lane. "Jason's go" means his word for that production apply.

**After R8-1b merges** (and the runner image carries the new allowed-jobs line, Q-R8-1):
1. `apply-library-rights`, staging, operation `rights`, dry run. Check: no `conflict`; the summary against 242 / 75 / 663 (staging rows `missing` or already set are listed); copy counts. Copy the fingerprint.
2. Staging apply with `APPLY LIBRARY RIGHTS` and the fingerprint; then a dry run that reads every row `complete` or `stays-unknown`.
3. Production dry run (approval click). Compare with staging. **Jason's go.** Production apply; confirming dry run. Optional before/after: `pilot-check-library-rights.mjs` counts (R8 4b item 1).

**After R8-2 merges:**
4. Staging `register` dry run: 86 `new`, 27 / 9 / 50, no conflict. Apply; confirming dry run all `complete`.
5. Production `register` dry run; **Jason's go** (the plan asks the same go as the rights apply: it writes production data); apply; confirming dry run.

**After R8-3 merges** (on Jason's PC):
6. `npm run r8:convert-excerpts -- <frozen Backbone folder> --out <folder outside the repo> --picks <ACSM picks file>`. Check 178 files, 281 excerpts, no budget breach.
7. Upload the folder's files to container `ppbf-licensed-excerpts` (runbook "Running it", step 1).
8. `load-licensed-excerpts`, staging, `__platform__`, dry run: 178 files `new`, `chunks_to_write: 281`, `blocked: false`. Apply; confirming dry run all `complete`.
9. Production dry run (approval click); **Jason's go**; apply; confirming dry run.
10. `pilot:backfill-chunk-embeddings` (runbook, "Embeddings"), then review on /evidence.

Order: rights (1-3) before registration (4-5) before any load (8-9); a load needs every `source_id` to exist (`licensedExcerptLoader.ts:355-366`), and the budget the loader checks depends on each source's rights.

## 5. Collisions

Open PRs at 2026-11-30 (GitHub API, `state=open`): one, #2150 (infra research bridge liveness probe). None of this plan's files are in it (INFERRED from its title; its file list will be checked before each build PR is pushed, as the rules file requires). Registration-file exception: `apps/web/package.json`.

## 6. Questions

QUESTION FOR App Overwatch: Q-R8-1, one line in the runner allowlist
Official form: The new workflow's job reads the database connection string, so `ghRunnerImage.test.ts:245-248` requires a line `apply-library-rights.yml:apply` in `infra/gh-runner/allowed-jobs.txt`, which is outside this lane's allowlist; the runner image must be rebuilt (`build-runner-image.yml`) before the job can run on the Azure runner.
- A (Recommended): R8-1b adds the line and the README count; App Overwatch rebuilds and rolls the runner image before the first dispatch with `PPBF_AZURE_DB_RUNNER` true.
- B: R8-1b adds the line; no Azure `launch` job in the workflow (GitHub's runner only, like `load-licensed-excerpts.yml:90`).
- C: App Overwatch adds the line in its own PR first.
Plain English: every database job has to be on the runner's list, and the list is baked into the runner image.
Checked, not answered in: the brief (allowlist); `CLOUD_LANE_RULES.md`; `OWNER_DECISIONS.md` (searched "allowed-jobs": 0 hits).

QUESTION FOR App Overwatch: Q-R8-2, which copies take their original's class
Official form: Q4 says each production copy of a source takes its original's class. The brief scopes the run to the platform shelf. Copies are identified by `metadata.copied_from_source_id` (the importer's provenance key, refused on the curator routes, `shadowLibraryRights.ts:27-41`).
- A (Recommended): copies on `__platform__` take the class; copies in a gym's organization are counted in the dry run, not changed.
- B: copies in any organization take the class.
- C: copies are counted only, nowhere changed.
Plain English: the importer only ever copied PPBF's own programme source, so we expect none; this says what to do if the dry run finds one.
Checked, not answered in: OD-2026-11-29-002 (Q4 text); OD-2026-11-29-004; #1250 `SUMMARY.md` "Seed ids vs. live ids"; the brief.

QUESTION FOR App Overwatch: Q-R8-3, a source already marked something else
Official form: If a table 1 source's current `rights_status` is neither `unknown` nor its R8P class (someone set it on the screen or by API), what does the rights apply do?
- A (Recommended): it is a `conflict` and blocks the apply; the dry run names it, and a person resolves it on the screen first.
- B: skip it, list it, apply the rest.
- C: overwrite it with the R8P class.
Plain English: never silently undo a person's earlier choice.
Checked, not answered in: OD-2026-11-29-002; OD-2026-11-29-004; `OWNER_DECISIONS.md` (searched "rights_status" with "overwrite"); the brief.

QUESTION FOR App Overwatch: Q-R8-4, type and authority tier of the 86 registered sources
Official form: Table 4 gives title, DOI/PMID and class, but no `source_type` or `authority_tier`. The tier grades claims in SHADOW (`EVIDENCE_TIER_SPEC.md` sections 2-3: tier 1 consensus statements and rule books, 2 systematic reviews, 3 primary research; PROVEN needs boxing-specific tier 1-2).
- A (Recommended): catalog sources by section 3 where the kind is stated: ACSM 2021 consensus statement `clinical_guideline` tier 1; USA Boxing 2026 rule book `governing_body` tier 1; 58 Pa. Code ch. 21 `governing_body` tier 1. The 83 papers: `peer_reviewed` at the screen's default tier 3 (`shadowLibrary.ts:781`), and the two Boxing Canada documents `governing_body` tier 3, each with `metadata.tier_basis: "registration default"` so a curator can adjust on /research.
- B: a research lane assigns type and tier per source first (by section 3); R8-2 waits for that file.
- C: all 86 at the screen defaults (`peer_reviewed`, tier 3), including the catalog sources.
Plain English: a new source needs a "how authoritative" number; A sets the three obvious ones and leaves the papers at the default a curator gets on the screen.
Checked, not answered in: `OWNER_DECISIONS.md` (searched "authority_tier", "tier" with "register"); R8 4b; R8P 3c; r8p-verification; the brief.

QUESTION FOR App Overwatch: Q-R8-5, who picks ACSM's 20, and how it reaches the converter
Official form: Q-R8PV-1 A: "the curator picks 20 of ACSM's 24 distinct passages". The converter cannot choose. It takes a picks file of passage hashes (no text) and refuses ACSM without one.
- A (Recommended): Jason picks (he is the one person with the text and the authority); App Overwatch writes his choice as a picks file of 20 hashes on Jason's PC, outside the repo, and passes it with `--picks`.
- B: App Overwatch picks, by a rule it states (for example the 20 most-cited passages by instance count in table 3).
- C: the picks file is committed in the repo (hashes only) in R8-3.
Plain English: four ACSM quotes must be left out; someone who can read them chooses which.
Checked, not answered in: OD-2026-11-29-004 (names "the curator", not who); R8 4b item 4; the brief.

QUESTION FOR App Overwatch: Q-R8-6, where each passage's locator comes from
Official form: The loader needs a non-blank locator of at most 200 characters per excerpt (`licensedExcerptLoader.ts:166-172`). Table 3 does not carry one. The real Backbone files are on Jason's PC only, and `entities.schema.json` documents `support_location` on `evidence_item` (lines 781-787) but not the record evidence entries that hold `quote`, so I cannot see which key holds the location there.
- A (Recommended): App Overwatch reads the key names only (no values) of (a) a catalog evidence entry and a `beside` entry that hold `quotes` and (b) a record evidence entry that holds `quote`, and tells me the location key of each; a passage whose entry has none, or a blank one, is held out of the output and listed by passage id and hash.
- B: as A, but a passage with no location gets the locator "location not recorded in the Backbone".
- C: the converter tries `location`, then `support_location`, and holds out the rest.
Plain English: every loaded quote must say where in the source it is; I need the field name, and I should not guess it.
Checked, not answered in: `docs/backbone/` (DATA_MODEL, SCHEMA_PROPOSAL, entities.schema.json, HANDOFF_NOTE); R8 3a; R8P 3c; r8p-verification 3e; the brief.

QUESTION FOR App Overwatch: Q-R8-7, rule-book passages
Official form: R8 4b item 4: "Rule-book passages wait until `evidence_category` exists, or go in with that named as a known limit (Overwatch decides)". 10 passages: USA Boxing 2026 rule book (7) and 58 Pa. Code ch. 21 (3); both `unknown`, so title only in SHADOW.
- A (Recommended): load them, with the limit named in the runbook (graded like research until `evidence_category` exists on Library sources).
- B: hold them out of the converter's output until `evidence_category` exists (278 excerpts on 176 files instead of 281 on 178).
Plain English: rule-book quotes would be graded as if they were research; A loads them and says so, B waits.
Checked, not answered in: `docs/backbone/EVIDENCE_VOCABULARY.md:141-152`; OD-2026-11-29-002; OD-2026-11-29-004; the brief.

## 7. Information (no question)

- The excerpt loader's workflow runs on `ubuntu-latest` with `db-preflight` (`load-licensed-excerpts.yml:90, 202`), not the Azure runner, as most database workflows here do (19 of the 21 that read the connection string have no `azure-runner-launch`; grep, OBSERVED). If the preflight is refused, that is the place to look. Not changed by this lane (outside the allowlist).
- Two loader limits stay as the runbook names them: a part-loaded document can be approved, and loaded chunks have no embedding until the backfill.
- Retired (`archived`) platform rows whose id is in table 1 take their class like live ones; the dry run counts them by status.

## 8. Done when

R8-1a, R8-1b, R8-2 and R8-3 merged; the runbook says how App Overwatch runs the rights dry run and apply, the registration, the converter and the load; "scope complete" posted on the plan PR.
