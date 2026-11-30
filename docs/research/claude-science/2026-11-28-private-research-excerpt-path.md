STATUS: NOT APP SOURCE — research for Jason's review
TOPIC: Item 6, the private research-excerpt path: what is built, what is missing, in what order, and what Jason must decide
DATE: 2026-11-28
ASKED BY: Jason (prompt written by Backbone Overwatch 35); research lane R8

Checks first. Mirror: main `9b447f44` (2026-11-28 17:24 -05:00); `a54dcfe7` is an ancestor, so the mirror is not stale (git merge-base, OBSERVED). Registry (1,193 claims): no claim on copyright, licences or excerpts (9 keyword hits, all false positives; OBSERVED), so there is nothing to build on there. REDUNDANCY: the seed sources were already classified by code once (`docs/research/library-rights-proposal-2026-10-05/`, #1250). This file builds on it; section 3d says what is new. CONFLICT: none found with OD-2026-10-02-013 2A/4A, OD-2026-10-03-002 sections 2-3 or Q-208. DRIFT: none; sections 4 and 4b stay proposals. Repo citations are `file:line` at `9b447f44` unless marked.

## 1. Answer

- Most of the private excerpt path is already built and merged: a rights marker on sources, excerpt locators, a 20-passage cap, and a workflow that loads excerpt files from a private Azure container. The build-list row that says "Not built" is out of date.
- It has never been used. The one-time Azure setup was not run, the loader has 0 runs, and the proposed rights classes were never applied.
- To finish it: 4 decisions by Jason, 8 setup commands, a rights apply run, a converter that turns the frozen Backbone's 287 distinct quotes into loader files, then a staged load and review.
- Under today's display rule, about 40% of those quotes would be readable by coaches. The rest would help SHADOW answer but show as a title only.

## 2. Recommendation (Jason decides)

| Option | What happens | Cost (INFERRED unless marked) | What you get |
|---|---|---|---|
| **A (recommended)** | Finish the built path, rights first: your 4 decisions, then setup, rights apply run, register missing sources, converter, staging load, production load, review on /evidence | You: 4 answers, 8 one-time commands, your go on the rights apply run, 2 approval clicks for the production load (dry run and apply; runbook lines 65-67), review of 287 passages. Lanes: one small (rights apply), one medium (crosswalk, source registration, converter). Azure: "cents a month" (REPORTED, runbook line 150) | The Backbone quotes in the app; full text allowed for open sources; 114+ passages readable under SHADOW's sources |
| B | Rights only: your decisions Q2-Q4 and the rights apply run; quotes later | One small lane | Correct rights on 243 to 316 sources, depending on Q2 and Q3 (full text and passage display unlocked for them); the Backbone quotes stay out |
| C | Hand-load a few sources on /evidence; no Azure | Curator types or pastes passages one by one; for the 8 catalog sources that is 79 passages | No new infrastructure; the 208 record passages stay out |
| D | Park with a re-open condition | None now | Nothing changes |

### 2b. What Jason must decide (each checked against earlier answers, OD-2026-11-28-007)

QUESTION FOR Jason: Q1, the loader's one-time Azure setup
Official form: Run the one-time setup in `docs/LICENSED_EXCERPTS_LOADER_RUNBOOK.md` "One-time setup" (#1257): create private container `ppbf-licensed-excerpts` in the existing storage account; give the staging and production deploy identities "Storage Blob Data Reader" on that container; give admin@ "Storage Blob Data Contributor" on it; set 4 GitHub environment variables.
- A (Recommended): yes, run all of it now.
- B: yes, but give the production identity read access only on the day of the first production load.
- C: not now (no quotes load by workflow).
Plain English: this makes the locked folder the loader reads from. It costs cents a month and needs no new account. You type 8 commands once.
Checked, not answered in: `OWNER_DECISIONS.md` (searched by subject: container name, "Azure folder", "Blob Data Reader"); `OWNER-QUESTIONS-LIVE.md`; `OVERWATCH-HANDOFF-LIVE.md` line 429 ("Asked, not yet answered", in an October 2026 section).

QUESTION FOR Jason: Q2, non-commercial and no-derivatives licences
Official form: How should sources under CC BY-NC, CC BY-NC-SA or CC BY-NC-ND (73 seed sources, from Europe PMC and Crossref) be marked?
- A (Recommended): `licensed_excerpt_only`: the licence is known, only excerpts are kept, passages show as titles, and the 20-passage cap applies.
- B: `open_licence` while the app is not sold or charged for; re-check before any paid use.
- C: `unknown`.
Plain English: these papers are free to reuse, but not for money-making. A is the safe choice: we keep short quotes only. B lets the app keep and show the whole paper, but that has to be undone if the app ever charges other gyms. Only 13 of the 287 Backbone quotes are affected.
Checked, not answered in: `OWNER_DECISIONS.md` (subject search: NC/ND, non-commercial, by-nc, NoDerivatives); `OVERWATCH-HANDOFF-LIVE.md` line 433 (listed as owed); #1250 `SUMMARY.md` lines 107-113 (left to the approver).

QUESTION FOR Jason: Q3, US federal government works
Official form: Should US federal government works (17 U.S.C. 105) be marked `open_licence`?
- A (Recommended): yes, one source at a time, after checking that a federal employee wrote it as part of their job and the passage is not someone else's material inside it.
- B: yes, all 12 that #1250 proposed.
- C: no; leave them `unknown`.
Plain English: US federal documents generally have no copyright, but only the parts federal staff wrote.
Checked, not answered in: `OWNER_DECISIONS.md` (subject search: "17 USC 105", "federal works"); #1250 `SUMMARY.md` lines 8-10 (Overwatch allowed the proposal only) and 82-105.

QUESTION FOR Jason: Q4, applying the rights classes, and copies
Official form: Apply rights classes to the platform shelf from #1250 plus this file's Crossref additions (231 CC BY; NC/ND and federal as Q2 and Q3 decide), with each production copy of a source taking its original's class?
- A (Recommended): yes; dry run first, then apply on your word.
- B: apply only the CC BY rows now.
- C: not now.
Plain English: this is the step that actually labels the sources. Until it runs, every outside paper counts as "unknown", so no passage from it can be shown.
Checked, not answered in: `OWNER_DECISIONS.md` (subject search: "#1250", "rights proposal", "copies mapping"); `OVERWATCH-HANDOFF-LIVE.md` line 433 ("NC/ND rights + copies mapping before any rights apply run").

Not asked, because already ruled (apply as ruled):
- Storage: private, in the database (2A).
- Curator-chosen excerpts with any locator (4A; OD-2026-10-05-010).
- Loaded by the screen and by an operator workflow (OD-2026-10-03-002 section 2).
- Private location: Azure blob (OD-2026-10-05-009).
- The four rights values (section 3).
- Cap of 20 passages / 30,000 characters (OD-2026-10-07-001; A-Q12 kept it). So a curator picks 20 of ACSM 2021's 24 passages.
- Research goes on the platform shelf (OD-2026-10-02-013 answer 3).
- Approval as today (answer 5).

For App Overwatch, not for Jason unless disputed: A-Q11 ("within the rights rule") is built as owned or open only (`shadowEvidence.ts:32-43`). The question as first drafted read "licensed excerpts only up to what the rights rule allows" (`lane-inbox/AUDIT-2026-10-07-shadow-library.md` line 75). If App Overwatch reads the ruling as built, nothing goes to Jason.

## 3. Findings

### 3a. What is built (OBSERVED unless marked)

1. Rights marker: `rights_status` on Library sources, with values `ppbf_owned` / `open_licence` / `licensed_excerpt_only` / `unknown` and default `unknown`. Database triggers allow full text only under the first two. Source: `infra/azure/pilot_slice_postgres_source_rights_migration.sql:65-76`; `apps/web/src/server/pilot/shadowLibraryRights.ts:5-14`; #1238 (`4f7b079c`). Applied in production with release 10 on 2026-10-05: REPORTED (`OVERWATCH-HANDOFF-LIVE.md` line 685).
2. Excerpt locator: any page, section or timestamp. Source: #1243 (`938ad49f`); OD-2026-10-05-010 (`OWNER_DECISIONS.md:10050-10062`).
3. Loader: `.github/workflows/load-licensed-excerpts.yml` and `licensedExcerptLoader.ts` (#1257, `c9da2e57`).
   - Dispatch only, dry run by default. An apply needs "LOAD EXCERPTS" and a plan fingerprint tied to the target database.
   - One JSON file per document. Each excerpt needs a citation, a locator of 200 characters or fewer, and text of 20,000 characters or fewer.
   - It writes through the screen's own functions, so the rights rule applies. An edited file shows as a conflict, never as a quiet second copy.
   - Source: `docs/LICENSED_EXCERPTS_LOADER_RUNBOOK.md:15-74`.
4. Cap: a source that is not owned or open-licence may hold at most 20 excerpts and 30,000 characters (`apps/web/src/server/pilot/shadowLibrary.ts:1302-1303`). Decided in OD-2026-10-07-001 (`OWNER_DECISIONS.md:9255-9268`) and kept by A-Q12 (`:8915`, `:8924`). The loader stops an over-budget source before writing (#1287 commit message).
5. Display: SHADOW shows a cited passage only when both the cited source and its document's source are `ppbf_owned` or `open_licence`; otherwise it shows the title only. Source: `shadowEvidence.ts:32-43`; `shadowConversations.ts:602-612`; `apps/web/app/shadow/page.tsx:2053-2060`; A-Q11 (`OWNER_DECISIONS.md:8914`, `:8923`).
6. Platform-shelf screens: /evidence and /research send `shelf=platform` for the platform owner (`apps/web/app/evidence/page.tsx:105`; `apps/web/app/research/page.tsx:232-233`). Their build-list row was removed as shipped in #1232 (`0923e003`).
7. Rights proposal: 256 `open_licence` (191 CC BY, 53 NC/ND, 12 federal), 724 `unknown`, 0 `licensed_excerpt_only`, "applied nowhere". Source: `docs/research/library-rights-proposal-2026-10-05/SUMMARY.md:3-5, 26-34`; #1250 (`84d85187`).
8. A read-only rights audit script exists: `apps/web/scripts/pilot-check-library-rights.mjs` (#1612).

### 3b. Gap list (what is not done)

1. **Setup never run; loader never run.**
   - The runbook says "nothing here has been run" (`LICENSED_EXCERPTS_LOADER_RUNBOOK.md:76`, 2026-10-05).
   - The GitHub Actions API shows 0 runs of `load-licensed-excerpts.yml` (read 2026-11-28, OBSERVED).
   - Whether the container exists in Azure: UNVERIFIED (not queried).
2. **No screen sets the rights marker.** The API accepts it (`apps/web/app/api/pilot/shadow/library/sources/route.ts:199-200, 328-346`), but no page sends it (git grep: 0 hits outside API routes and tests, OBSERVED). This is audit F-162 (`audit/FINDINGS-REGISTER.md` line 251, 2026-10-19, REPORTED). So every outside source stays `unknown` unless an operator run sets it (INFERRED from the column default).
3. **The rights proposal is unapproved and incomplete.**
   - The NC/ND and federal rows are left to the approver, and the copies mapping is open (`SUMMARY.md:82-113, 178-181`; handoff line 433).
   - The 149 rows it skipped were skipped on a misreading (3d).
4. **No crosswalk from Backbone citations to Library sources.**
   - 0 of the 2,225 quote-bearing evidence entries name a Library source id. Catalog entries cite 8 `EXT-` keys; record entries cite 223 Backbone search keys (OBSERVED, frozen Backbone).
   - 89 of the 173 cited papers match a usable seed source by DOI or PMID; 84 do not.
   - 3 of the 8 catalog sources (ACSM 2021, the USA Boxing 2026 rule book, 58 Pa. Code ch. 21) have no matching seed source (identifier and title search, OBSERVED).
5. **No converter.** The exporters drop quotes by design (`apps/web/scripts/backbone-export-pathway-catalog.mjs:49-54`; `backbone-export-drill-library.mjs:39-40`; `backbone-export-ft1-track.mjs:38-39`). Only the loader, its tests and the runbook use the loader's file format `ppbf-licensed-excerpts/1` (git grep, OBSERVED).
6. **One source over the cap.**
   - ACSM 2021 has 24 distinct passages (2,789 characters), 4 more than the cap allows.
   - ISSN 2025 has 37, but it is CC BY (3d), so the cap stops applying once it is marked `open_licence`.
7. **Visibility.** Under 3a item 5, 159 of the 287 passages (55%) would show as titles only (3d).
8. **No link to drill or catalog screens.** Exported evidence entries keep "source key, location, claim, basis, labels" (`backbone-export-pathway-catalog.mjs:53-54`), but no field joins them to a Library source (OBSERVED). So a loaded quote reaches SHADOW, not the drill or catalog screen.
9. **Rule-book quotes would be graded like research.** Library sources carry no `evidence_category` (git grep, OBSERVED). `docs/backbone/EVIDENCE_VOCABULARY.md:141-152` records adding it as accepted (D-SP10), because a tier-1 rule-book claim grades PROVEN in SHADOW. This affects the USA Boxing (7) and PA Code (3) passages.
10. **Stale documents.**
    - `docs/current/ACTIVE_WORK.md:156` says "Not built", and its "(the row below)" points to a row that #1232 removed.
    - `:268` says the in-app platform screen is "Not built", but it is built (3a item 6).
    - The PARKED row `:321` "waits on the rights migration", which merged in #1238.
    - BACKBONE_REMAINING item 8 repeats `:156`.
11. **Loader blind spots the runbook names:** an interrupted apply leaves a part-loaded document that can still be approved; no embeddings at write time (backfill later); never run against real Azure (`LICENSED_EXCERPTS_LOADER_RUNBOOK.md:152-177`, REPORTED).

### 3c. The Backbone quotes, measured

OBSERVED: counted by script in this session from the frozen Backbone `data/` (616 files) and `design_catalogs.json`. Quote text was neither read into this file nor copied.
- There are 857 `quote` keys in records and 1,368 `quotes` keys in the catalogs: 2,225 in all, matching `docs/backbone/HANDOFF_NOTE.md:15`.
- They hold 3,388 passage instances, but only 287 distinct passages when grouped by paper or catalog source (285 distinct texts).
  - Catalog: 79 passages on 8 sources.
  - Records: 208 passages on 173 papers.
- Length: median 141 characters, longest 345, 37 over 200 characters. All are far under the loader's 20,000-character limit.
- Only ISSN 2025 (37) and ACSM 2021 (24) exceed 20 passages per source. None exceeds 30,000 characters per source (largest 4,420).
- Owner passages are Jason's own material and travel by Q-208 (`docs/backbone/DECISION_REGISTER.json:6737-6739`). Two exporters carry them; the drill-library and FT1 exporters drop them too. Not research quotes, so out of scope; noted only.

### 3d. Classifying the 1,001 sources by code (new beyond #1250)

- **Method.** PMIDs were mapped to DOIs through NCBI E-utilities, then each DOI's licence list was read from Crossref.
  - "Open" means a Creative Commons or public-domain licence on the version of record (or unspecified version) that started by 2026-11-28.
  - Journal-level policy is never used (the same rule as `SUMMARY.md:74-75`).
  - Europe PMC and Unpaywall were blocked in this session, so #1250's cached Europe PMC results were reused. Per-source results: `r8_licence_lookups_2026-11-28.csv` (session artifact).
- **Result for the 980 non-PPBF seed sources (OBSERVED counts):**

| Class | #1250 (Europe PMC) | With Crossref added |
|---|---:|---:|
| CC BY | 191 | 231 |
| CC BY-NC / NC-SA / NC-ND | 53 | 73 |
| US federal (proposed) | 12 | 12 |
| unknown | 724 | 664 |

- **The two services agree but miss different papers.** On the 89 cited papers that match a seed source, they agreed on 79 with no licence-type disagreement. Crossref alone marked 4 open and Europe PMC alone 6 (OBSERVED). Use both.
- **New: "MISRESOLVED" means the old verified title was wrong, not the identifier.**
  - The repair README defines it as a `verified_title` that is "provably another paper's title" (`apps/web/seed-data/shadow-research/2026-08-07/repairs/README.md:56`).
  - For the ISSN row, the follow-up log shows the bad title came from reading the DOI's digits as a PMID (`repairs/2026-09-29_followup_log.csv` line 153).
  - #1250 read MISRESOLVED as "points at a different work" (`SUMMARY.md:51`) and skipped all 149 such rows.
  - Crossref today returns the seed's own title for 147 of the 149 (similarity at least 0.8; OBSERVED). Of those, 49 carry a CC licence on the version of record (31 CC BY).
  - Conflict between sources: the seed flag says MISRESOLVED, Crossref says the identifier is right. My reading: the flag is about the title only (INFERRED).
- **Catalog sources (OBSERVED):**
  - CC BY on the version of record: ISSN 2025 (DOI 10.1080/15502783.2025.2467909, CC BY 4.0), Lakicevic 2022, Zhong 2024.
  - No licence metadata: ACSM 2021, Reale 2017.
  - No DOI: the USA Boxing 2026 rule book, 58 Pa. Code ch. 21, and CDC 1998 (MMWR, PMID 9480411). Whether federal staff wrote the CDC report: UNVERIFIED.
- **Record papers:** 69 of 173 carry a CC licence by either service; 56 of them are CC BY (OBSERVED).
- **Who could read the 287 passages if classified as above:** 114 CC BY (40%); 13 NC/ND (depends on Q2); 1 federal (Q3); 159 not open (55%). Counts OBSERVED; the display effect INFERRED from 3a item 5.

### 3e. Outside rules that bear on it

These are primary legal texts and publisher policies, not sport science, and none is boxing-specific.
1. **CC NonCommercial** means "not primarily intended for or directed towards commercial advantage or monetary compensation" (creativecommons.org/licenses/by-nc/4.0/legalcode.en). REPORTED.
   - Whether the platform shelf, which every gym reads, stays non-commercial if the app ever charges is the open point (INFERRED). The app already has a revenue console (`ACTIVE_WORK.md:142`, REPORTED).
2. **CC NoDerivatives.** CC's FAQ says an unaltered excerpt used to illustrate an idea generally creates no adaptation (creativecommons.org/faq). REPORTED. So ND mostly matters for changed text, not for verbatim excerpts (INFERRED).
3. **Precedent for classifying by code.** PMC sorts its open-access subset by machine-readable licence into commercial-use (CC0, BY, BY-SA, BY-ND), non-commercial (the BY-NC licences) and other (pmc.ncbi.nlm.nih.gov/tools/textmining/). REPORTED.
4. **US federal works.** 17 U.S.C. 105: no copyright in works of the US Government, meaning works prepared by a federal officer or employee as part of official duties (copyright.gov/title17; govinfo). REPORTED. Third-party material inside a federal work keeps its copyright (usnwc.libguides.com/copyright/governmentworks). REPORTED.
5. **Fair use** (17 U.S.C. 107) weighs four factors, including nonprofit educational purpose and the amount used. Courts weigh them case by case; there is no fixed word count (copyright.gov/fair-use). REPORTED.
6. **Publisher benchmarks** (these are not permissions for PPBF).
   - The STM Permissions Guidelines let signatory publishers reuse single extracts under 400 words (800 words total) in another signatory's article or book (publishingsupport.iopscience.iop.org/stm-permissions-guidelines/). REPORTED.
   - Elsevier's text-mining terms allow output snippets of up to 200 characters with a DOI link (elsevier.com TDM FAQ; dev.elsevier.com/tdm_service.html). REPORTED.
   - Against these: every Backbone passage is under 400 words, and 37 of 287 exceed 200 characters (OBSERVED).
7. **How other tools store an excerpt.**
   - The W3C Web Annotation model stores a quote as exact text with optional prefix and suffix against a source (`TextQuoteSelector`; w3.org/TR/annotation-model/). REPORTED. PPBF's loader stores text, a free locator and a citation (runbook lines 21-41): comparable, but without prefix or suffix (INFERRED).
   - Crossref licence entries name the version they cover (vor, am, tdm) and a start date (github.com/CrossRef/rest-api-doc api_format.md). Crossref notes that licences often cover only the text-mining version (crossref.org licence-information page). REPORTED. That is why only version-of-record licences counted here.

### 3f. Risks (INFERRED unless marked)

- Treating MISRESOLVED as a wrong identifier hides about 49 open-licence sources (3d).
- Licence metadata is partial. A paper with none may still be open (`SUMMARY.md:173-175` says the same for Europe PMC).
- Production copies carry other ids (`SUMMARY.md:178-181`). The platform shelf holds 981 live and 213 retired sources (`ACTIVE_WORK.md:150`, REPORTED), not exactly the 1,001 seed rows. The crosswalk must target live ids.
- Rule-book quotes would be graded like research until `evidence_category` exists (3b item 9).
- A part-loaded document can be approved with the excerpts it has (runbook lines 170-174, REPORTED).

**Risk note:** once the production deploy identity can read the excerpt container, any job on `main` can read it without an approval click (runbook lines 166-169). So keep only curated excerpt files there, never whole PDFs.

## 4. What it could change in the app (proposals, not specs)

- **Content:** the 287 Backbone passages go onto the platform-shelf Library as excerpts with citation and locator. SHADOW can draw on all of them; 114 or more become readable under SHADOW's sources.
- **Data:** 243 to 316 sources get rights classes (depending on Q2 and Q3), which unlocks full text for open ones (the app keeps whole text only for owned or open material, 4A).
- **Screen (proposal):** a rights picker for the platform owner on /research, which closes F-162. The handoff lists a "/research rights picker screen lane" as a follow-up (`OVERWATCH-HANDOFF-LIVE.md` line 683). Binding rules that apply: `unknown` must never look complete or like "open"; the marker carries a word and a glyph, not colour only (pack file 02).
- **Screen (FUTURE):** show a loaded excerpt under the matching citation on drill and catalog screens. This needs a link that does not exist (3b item 8).
- **Docs:** refresh `ACTIVE_WORK.md:156, 268, 321` and BACKBONE_REMAINING item 8.

### 4b. What App Overwatch would need for a lane brief (proposal, not spec)

1. **Order:**
   - Jason's Q1-Q4.
   - Setup (Jason runs the runbook), proven by a staging dry run of one test file.
   - Rights apply run: dry run first, before and after counts from `pilot-check-library-rights.mjs`.
   - Register the missing sources (about 84 papers plus 3 catalog sources) on the platform shelf.
   - Converter, then staging dry run and apply, production dry run and apply (Jason's clicks), the embeddings backfill, and review on /evidence.
2. **Inputs:** the frozen Backbone (hash-checked against `FREEZE_MANIFEST.json`, as the exporters do); the #1250 CSV plus `r8_licence_lookups_2026-11-28.csv`; live platform-shelf source ids.
3. **Crosswalk rule:** match by DOI or PMID first and treat MISRESOLVED as title-only (3d). Map the rest by hand, then show the list to a reviewer.
4. **Boundaries:**
   - No quote text in the repository, PR, log or issue (2A). Converter output goes to a local folder outside the repo, then to the container.
   - Tests use invented fixtures.
   - No rights value is set except as Jason's Q2-Q4 decide.
   - ACSM 2021 gets 20 passages chosen by a curator.
   - Rule-book passages wait until `evidence_category` exists, or go in with that named as a known limit (Overwatch decides).
5. **Acceptance checks:**
   - The converter's counts reproduce 3c (2,225 keys; 287 passages; 8 plus 173 sources).
   - The dry-run plan shows every file `new`, none `invalid` or `conflict`, and no source over budget.
   - The repo diff holds zero quote text.
   - After the load, each passage appears on /evidence with its citation and locator.
6. **Size (INFERRED):**
   - The rights apply run is small (the PATCH exists).
   - The converter plus crosswalk is medium, comparable to one exporter (407-635 lines each, OBSERVED).
   - Source registration is mostly reviewer time.

## 5. Gaps

- **Not checked:**
  - Production database state: rights counts, live source ids, and whether the source-rights migration ran (REPORTED only).
  - The Azure container and the GitHub environment variables (not queried; 0 workflow runs points to "not set up").
- **Blocked here:**
  - Europe PMC (www.ebi.ac.uk) and Unpaywall (api.unpaywall.org) were blocked. The 149 MISRESOLVED rows have no Europe PMC lookup, and repository (green) copies were not checked. Allowing those domains would likely move more sources out of `unknown`.
- **Not done:**
  - Federal authorship of the 12 proposed works and the CDC report: not verified.
  - The NC and fair-use readings are legal readings, not checked with a lawyer.
  - Other evidence apps were looked at only through PMC's licence groups and the W3C annotation model; no commercial evidence app's storage was examined.
  - Archive PDFs were not opened (by instruction), and quote texts were not read.
- **Process:**
  - INSTRUCTIONS.md asks for an "ACK PROCEDURE 2026-11-24" line in TO_APP_OVERWATCH.md, but this brief allows one write only, so it was not written.

## 6. Sources

Repo (mirror `9b447f44`):
- `docs/current/ACTIVE_WORK.md:142, 150, 156, 166, 268, 283-284, 321`
- `docs/current/OWNER_DECISIONS.md:688-696` (OD-2026-11-28-007), `:8914-8924` (OD-2026-10-08-005 A-Q11, A-Q12), `:9255-9268` (OD-2026-10-07-001), `:9819, 9832-9835` (OD-2026-10-05-024 item 7), `:10050-10078` (OD-2026-10-05-010, -009), `:12167-12190` (OD-2026-10-03-002 sections 2-3), `:12632-12643` (OD-2026-10-02-015 D2, D5), `:12725-12740` (OD-2026-10-02-013)
- `docs/backbone/HANDOFF_NOTE.md:14-15`; `docs/backbone/EVIDENCE_VOCABULARY.md:141-152`; `docs/backbone/DECISION_REGISTER.json:6737-6739`
- `docs/LICENSED_EXCERPTS_LOADER_RUNBOOK.md:15-177`; `.github/workflows/load-licensed-excerpts.yml`
- `infra/azure/pilot_slice_postgres_source_rights_migration.sql:65-76`
- `apps/web/src/server/pilot/shadowLibraryRights.ts:5-14`; `shadowLibrary.ts:1302-1305`; `shadowEvidence.ts:32-43`; `shadowConversations.ts:602-612`
- `apps/web/app/shadow/page.tsx:2053-2060`; `apps/web/app/evidence/page.tsx:105`; `apps/web/app/research/page.tsx:232-233`; `apps/web/app/api/pilot/shadow/library/sources/route.ts:199-200, 328-346`
- `apps/web/scripts/backbone-export-pathway-catalog.mjs:49-54`; `backbone-export-drill-library.mjs:39-40`; `backbone-export-ft1-track.mjs:38-39, 53`; `backbone-export-amateur-pro.mjs:17`
- `docs/research/library-rights-proposal-2026-10-05/SUMMARY.md:3-183` and `proposal.csv`
- `apps/web/seed-data/shadow-research/2026-08-07/seed_shadow_library_sources.csv`; `repairs/README.md:56`; `repairs/2026-09-29_followup_log.csv:153`
- Commits: #1232 `0923e003`, #1238 `4f7b079c`, #1243 `938ad49f`, #1250 `84d85187`, #1257 `c9da2e57`, #1258 `ab64c68e`, #1269 `68db5870`, #1287 `774fd65a`, #1612 `de1d13b7`

Drives:
- `Documents\PPBF-overwatch\OVERWATCH-HANDOFF-LIVE.md` lines 256, 429, 433, 683, 685
- `Documents\PPBF-overwatch\audit\FINDINGS-REGISTER.md` line 251
- `Documents\PPBF-overwatch\lane-inbox\AUDIT-2026-10-07-shadow-library.md` line 75
- `Documents\PPBF-overwatch\OWNER-QUESTIONS-LIVE.md`
- OneDrive `PPBF-AI-Lanes\Research\Backbone\`: `working\overwatch\BACKBONE_REMAINING_2026-11-28.md` (item 8); `working\overwatch\TO_APP_OVERWATCH.md` line 247; frozen `data\` and `working\design-2026-10-25\design_catalogs.json` (counts only); `data\spine\spine.json` (titles and identifiers of the 8 `EXT-` sources)

Live services (read 2026-11-28):
- GitHub Actions API, workflow runs of `load-licensed-excerpts.yml` (0)
- Crossref REST API `api.crossref.org/works/{doi}` (565 + 149 DOIs)
- NCBI E-utilities esummary (PMID to DOI)

Outside:
- https://creativecommons.org/licenses/by-nc/4.0/legalcode.en
- https://creativecommons.org/faq/
- https://pmc.ncbi.nlm.nih.gov/tools/textmining/
- https://www.copyright.gov/title17/title17.pdf (section 105; definition in section 101)
- https://www.govinfo.gov/content/pkg/USCODE-2010-title17/pdf/USCODE-2010-title17-chap1-sec105.pdf
- https://usnwc.libguides.com/copyright/governmentworks
- https://www.copyright.gov/fair-use/
- https://publishingsupport.iopscience.iop.org/stm-permissions-guidelines/
- https://www.elsevier.com/about/policies-and-standards/text-and-data-mining/faq
- https://dev.elsevier.com/tdm_service.html
- https://www.w3.org/TR/annotation-model/
- https://github.com/CrossRef/rest-api-doc/blob/master/api_format.md
- https://www.crossref.org/documentation/schema-library/markup-guide-metadata-segments/license-information/

Supporting tables (Claude Science session artifacts; no quote text): `r8_licence_lookups_2026-11-28.csv`, `r8_backbone_quote_sizing_2026-11-28.csv`.
