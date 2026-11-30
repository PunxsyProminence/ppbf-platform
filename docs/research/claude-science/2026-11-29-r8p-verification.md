STATUS: NOT APP SOURCE — research for Jason's review
TOPIC: R8P check: independent verification of the R8P rights list, federal checks and crosswalk, and the counts after App Overwatch's Q-R8P rulings
DATE: 2026-11-29
ASKED BY: Jason, 2026-11-29 (R8P prompt written by Backbone Overwatch 36); research lane R8P, second session (Jason chose "independently verify" because the R8P files already existed)

Checks first.
- Why a check and not a rebuild: the R8P finding (`2026-11-29-r8p-rights-list-and-crosswalk.md`, sha256[:16] `0ec61a98b5b46cdd`) and its four CSVs were already in the findings folder, saved 02:54-02:57 US Eastern. App Overwatch received them and ruled Q-R8P-1 to Q-R8P-3 (`TO_BACKBONE.md:259-266`, 08:19Z). The brief allows no replaces, so a rebuild would have created a second input. Jason chose a verification in chat (OBSERVED).
- Files checked (sha256[:16], OBSERVED): table 1 `6a739108f8ef50f4`, table 2 `fe65f915473050ba`, table 3 `8dea50b3515515b1`, table 4 `db9877b40470a057`. All use LF line endings.
- R8 finding: sha256[:16] `f50cc434239f7b26`, matches the brief (OBSERVED).
- Mirror: HEAD `9b447f44` (2026-11-28 17:24 -05:00), clean; `a54dcfe7` is an ancestor (OBSERVED).
  - GitHub compare `a54dcfe7...c545216d`: 12 commits, 50 files, none under the seed data, rights proposal, loader, runbook or rights code (OBSERVED).
  - Main has since moved to `7d9b6ce4` (07:19Z). Compare `c545216d...7d9b6ce4`: 2 commits, 7 files, none in scope (OBSERVED).
- Frozen Backbone: `FREEZE_MANIFEST.json` is `38b52df4c2d8d7a1`, as `FROZEN.md` states. All 1,056 frozen files match it, and both aggregates reproduce: `bd4b1dcb3794fd9c` (frozen) and `960a44a3f3f0f71a` (`data/`, 616 files). OBSERVED.
- REDUNDANCY: this repeats R8P's checks on purpose, using different code. CONFLICT with App Overwatch's rules: none found. DRIFT: none; section 2 offers options, not a spec.

## 1. Answer

- The R8P files hold up. Every count, class, identifier match and passage hash I re-derived agrees with them. 68 live lookups agree too, and they contain no passage text.
- One real error: table 4 lists the ACSM 2021 consensus statement twice, once as a catalog source and once as a paper, with the same DOI and PMID. So 86 sources need registering, not 87.
- The same "one work under two Backbone keys" pattern touches 3 Library sources. Counted per Library source, there are 285 distinct passages, not 287, and 2 identical passages would load twice.
- After App Overwatch's rulings, the build lane's dry run should expect 242 / 75 / 663 seed sources and 115 readable passages (3d).

## 2. Recommendation (App Overwatch decides; nothing for Jason)

Nothing here touches Jason's hard floor. The table 4 error is a count in a research input, not something users would see.

QUESTION FOR App Overwatch: Q-R8PV-1, one work under two Backbone keys
Official form: The R8P crosswalk keys passages by Backbone source (catalog `EXT-` key, or the paper's DOI, PMID or source id). Three works appear under both a catalog key and a paper key (3b):
- ACSM 2021: both keys missing from the seed; table 4 has 2 rows.
- ISSN 2025 and Reale 2017: both keys map to the same seed source.

How should the R8 build lane count and load them?
- A (Recommended): count, register and load by Library source. That means:
  - register ACSM 2021 once (86 sources to register);
  - load each exact duplicate passage once per source (hashes `dca818b5b8afaece` for ACSM, `e60828347ba3e682` for Reale);
  - the curator picks 20 of ACSM's 24 distinct passages;
  - expected counts as in 3d, table B.
- B: use R8P's tables as they are, relying on the dry run to show the problem. If it doesn't, the outcome depends on how ACSM is registered:
  - registered twice: two Library sources for one work;
  - registered once and written as two files: 20 + 1 excerpts on one source, which the loader marks invalid and blocks the plan (3c);
  - either way, Reale's duplicate passage would be stored twice.
- C: ask a research lane for corrected tables 3 and 4 under new file names, leaving R8P's files untouched.

Plain English: one paper turned up under two labels in the Backbone, so the list counts it twice. A means "count it once". B leaves it to the trial run to notice. C means a corrected list first.

Checked, not answered in: `TO_BACKBONE.md:246-267`; the R8P finding (sections 2, 3c, 3d); R8 sections 3b and 4b (`2026-11-28-private-research-excerpt-path.md`, lines 99, 196 and 207 count by Backbone key as well).

## 3. Findings

### 3a. What was re-checked and agrees (OBSERVED unless marked)

| Check | Result |
|---|---|
| Table 1 rows | 980 rows, 980 distinct ids, equal to the seed's non-`internal_policy` set; 0 PPBF rows |
| Table 1 against the seed | identifier kind, DOI/PMID, `verification_status` and MISRESOLVED flag agree on 980 of 980. Titles agree on 979; the 1 difference (`src_4137704c34e62594`) is a line break inside the seed title, collapsed |
| Class against rule | each `rule_applied` maps to one class; totals 241 / 65 / 674; R8's method today 231 / 74 / 12 / 663 (R8P finding, sections 3a and 3e) |
| Licence services | 189 / 67 / 41 for the 297 CC classes; MISRESOLVED rows 34 / 17 / 98; Q-R8P-1 list equals the 12 seed rows classed "unspecified" |
| Quote keys | 857 `quote` + 1,368 `quotes` = 2,225 keys; 3,388 instances; 287 passages (79 on 8 catalog sources, 208 on 173 papers); 285 distinct texts |
| Table 3 against the Backbone | the same 287 (kind, source key, hash) set; instance and file counts equal on all 287; every pointer resolves to a string of the stated hash and length (catalog rows directly, record rows with `/quote` appended, 3e) |
| Identifier matching | 5 of 8 catalog sources and 89 of 173 papers match exactly one seed row by the seed's own DOI or PMID; the other 87 keys have no DOI or PMID candidate in table 1 |
| Title cross-check (new) | the 87 to-register titles compared with all 1,001 seed titles: 2 reach 0.80, and both are different works (different DOI, PMID and subject): `doi:10.1136/bjsports-2017-098799` against `src_412dee7701bc32ab`, and `doi:10.1136/bjsports-2023-106851` against `src_9d6a18e4f6cd3ad8` |
| Classes across tables | table 3's class equals table 1's or table 4's on 287 of 287; passages 114 / 14 / 159; 114 marked showable |
| Live Crossref (24 rows; stratified sample of CC BY, NC, no-licence and MISRESOLVED rows) | 24 of 24 agree on licence type, URL and start date, or on no version-of-record CC licence |
| Live Europe PMC (same 24) | 24 of 24 agree on class. One row, `src_4b89ee26ac5c58ad`, lists only Crossref, but Europe PMC returns CC BY on a record with no PMC copy, so no version is stated. That matches R8P's method (finding, section 3a), not an error |
| Live NCBI (20 PMID rows) | PMID to DOI equal on 20 of 20; PubMed title equals the seed title (similarity 1.0) on all 20, the 1 MISRESOLVED row included |
| Table 2 | 13 rows, all in table 1, result equals class on 13 of 13 (9 `open_licence`, 4 `unknown`) |
| CDC 1998 MMWR, live | the passage (`fa6413881e9fd866`) sits in the report body, before "Reported by" (3 university or state affiliation markers there) and before the Editorial Note. The issue PDF prints a public-domain statement on page 24 of 24 (cdc.gov/mmwr/PDF/wk/mm4706.pdf). This agrees with R8P table 2 row 13 and with Q-R8P-2 A |

### 3b. One work under two Backbone keys (OBSERVED)

| Work | Catalog key | Paper key | Library source | Passages (rows) | Distinct on the source | Characters (distinct) |
|---|---|---|---|---:|---:|---:|
| ACSM 2021 (DOI 10.1249/jsr.0000000000000831, PMID 33790193) | `EXT-ACSM-2021` (24) | `doi:10.1249/jsr.0000000000000831` (1, backbone id `T6-S07`) | none yet; table 4 file lines 2 and 5 | 25 | 24 | 2,789 |
| ISSN 2025 (DOI 10.1080/15502783.2025.2467909) | `EXT-ISSN-2025` (37) | `doi:10.1080/15502783.2025.2467909` (1) | `src_43614d5c172b8c97` | 38 | 38 | 4,613 |
| Reale 2017 (DOI 10.1123/ijspp.2016-0311) | `EXT-REALE-2017` (2) | `doi:10.1123/ijspp.2016-0311` (1) | `src_61f0818992d2404c` | 3 | 2 | 402 |

- The ACSM paper passage (68 characters) is the same text as one of the 24 catalog passages. The Reale paper passage is the same text as one of the 2 catalog passages. These are exactly the "2 texts under two sources" that R8P gave as the reason for 285 distinct hashes (R8P finding, line 156). R8 said the same (line 119). Both are one work, not two sources.
- R8P's statements this changes (INFERRED from the rows above):
  - "To register: 87 sources" (line 160) should be 86: 83 papers, plus ACSM 2021 as one source, the USA Boxing 2026 rule book and 58 Pa. Code ch. 21. R8's "about 84 papers plus 3 catalog sources" (line 196) counts ACSM twice in the same way.
  - "The largest is ISSN 2025, at 4,420 characters and 37 passages" (line 185) counts the catalog key only. On its Library source it is 38 and 4,613. ISSN 2025 is `open_licence`, so the cap does not apply.
  - ACSM's cap figures (24 passages, 2,789 characters, line 33) stand when the duplicate is counted once. Written twice, they would be 25 and 2,857.
- No other work splits this way. Table 4 has no other repeated DOI or PMID, and no other seed source receives passages from two keys.

### 3c. What the loader does with this (OBSERVED, mirror `9b447f44`)

- One file is one document, and a file whose whole content repeats another file's is refused (`apps/web/src/server/pilot/licensedExcerptLoader.ts:12-27, 348-354`).
- Excerpt validation checks locator, length and fields. It has no check for an excerpt whose text repeats another excerpt (`:150-180`). So a repeated passage in a second file for the same source would be stored twice (INFERRED).
- The budget adds everything a run would write to a source, across files, and marks every file of an over-budget source `invalid` (`:440-477`). Any invalid file blocks the plan (`:479`). Non-owned, non-open sources may hold 20 excerpts and 30,000 characters (`shadowLibrary.ts:1302-1303`). The per-file limit is 500 excerpts (`licensedExcerptLoader.ts:62`).
- SHADOW shows a passage only when both the cited source and the document's source are `ppbf_owned` or `open_licence` (`shadowEvidence.ts:32-43`).

### 3d. Expected counts for the dry run after App Overwatch's rulings (OBSERVED counts; display effect INFERRED from `shadowEvidence.ts:32-43`)

Rulings applied (`TO_BACKBONE.md:262-264`):
- Q-R8P-1 A: the 9 NC seed rows and 1 NC source to register on an unspecified version become `licensed_excerpt_only`; the 3 CC BY ones stay `unknown`.
- Q-R8P-2 A: `src_5c6fe7cddf1e00f7` (CDC 1998) becomes `open_licence`.
- Q-R8P-3 A: `src_7a6aabe26bab77e9` becomes `licensed_excerpt_only`.

Sources:

| | `open_licence` | `licensed_excerpt_only` | `unknown` | Total |
|---|---:|---:|---:|---:|
| Seed sources (R8P, before rulings) | 241 | 65 | 674 | 980 |
| Seed sources (after rulings) | 242 | 75 | 663 | 980 |
| To register, as table 4 lists them | 27 | 9 | 51 | 87 |
| To register, ACSM once (option A) | 27 | 9 | 50 | 86 |
| All, option A | 269 | 84 | 713 | 1,066 |

Passages:

| | `open_licence` | `licensed_excerpt_only` | `unknown` | Total | SHADOW could show |
|---|---:|---:|---:|---:|---:|
| A. By Backbone key, before rulings (R8P) | 114 | 14 | 159 | 287 | 114 |
| A. By Backbone key, after rulings | 115 | 16 | 156 | 287 | 115 |
| B. By Library source, duplicates once, after rulings (option A) | 115 | 16 | 154 | 285 | 115 (40.4%) |

- The rulings move 3 passages: P025 (CDC 1998) to `open_licence`; P133 (`doi:10.1080/02640414.2020.1794763`) and P273 (`doi:10.4103/jisppd.jisppd_55_25`) to `licensed_excerpt_only`.
- Cap after rulings: only ACSM 2021 is over (`unknown`, 24 distinct passages, 2,789 characters). No source exceeds 30,000 characters.
- The visibility column assumes each passage's document source has the class of the source it cites (R8P's assumption, INFERRED).

### 3e. Notes for the build lane (not errors; OBSERVED)

- **Pointers.** In table 3, catalog pointers address the passage string itself. Record pointers address the evidence entry, so `/quote` must be appended. R8P's description ("RFC 6901 JSON pointer", line 153) does not say this.
- **"First occurrence"** (line 152) is the smallest (file, pointer) pair compared as text, so `/12` sorts before `/3`. For 10 of 208 record passages this is not the first in document order. Any occurrence identifies the passage, so nothing breaks.
- **Q-R8P-1 wording.** It describes "a version no service states" (line 41). 2 of its 12 seed rows (`src_1fa1d35c45bc8348`, `src_4a2609efd33f400f`) have one service stating "accepted manuscript". Both are NC, and ruling A classes them `licensed_excerpt_only` either way.

### 3f. Zero passage text (OBSERVED)

All 285 distinct passage texts were tested against R8P's five files and against this file.
- Exact test, with spacing normalised: 0 hits.
- Word-run test, a different method from R8P's 40-character windows:
  - 8-word runs: 0 hits in any file.
  - 5-word runs: 11 cells share a run with 8 passages, all in title columns (7 in table 1 `title_seed`, 4 in table 4 `title`), at most 3 runs per cell. Titles are allowed under 2A.
  - This file: 0 hits.
- 3 passages are under 8 words; only the exact test covers them.
- No passage text was printed in this session's logs or chat.

## 4. What it could change in the app (proposals, not specs)

- **Data:** one Library source for ACSM 2021, not two, and one copy of each repeated passage on a source. That keeps the excerpt counts on /evidence honest, and stops a duplicate from using up part of ACSM's 20-passage budget.
- **Content:** 285 Backbone passages load. 115 are readable in SHADOW after the rulings; 170 show by title.

## 5. Gaps

- **Not rebuilt.** The 980 licence lookups were sampled, not redone: 24 rows in Crossref and Europe PMC, and 20 PMIDs in NCBI. Unpaywall was not re-queried, and the Unpaywall-based version calls were not re-checked.
- **Federal rows.** Only the CDC 1998 report was re-checked live; the other 12 federal rows were checked against table 1 only.
- **Not checked:** the R8 per-row lookup file (not searched again); production source ids and current rights values; Grants.gov.
- **Not legal review.** The licence and federal readings are not checked with a lawyer.
- **Process:** INSTRUCTIONS.md asks for an "ACK PROCEDURE 2026-11-24" line in TO_APP_OVERWATCH.md. This brief allows writes to the findings folder only, so the line was not written.

## 6. Sources

Repo (mirror `9b447f44`):
- `apps/web/seed-data/shadow-research/2026-08-07/seed_shadow_library_sources.csv`
- `apps/web/src/server/pilot/licensedExcerptLoader.ts:12-27, 62, 150-180, 348-354, 440-479`
- `apps/web/src/server/pilot/shadowLibrary.ts:1302-1303`; `apps/web/src/server/pilot/shadowEvidence.ts:32-43`
- GitHub compare `a54dcfe7...c545216d` and `c545216d...7d9b6ce4` (API, read 2026-11-29)

Drives:
- Findings folder: `2026-11-29-r8p-rights-list-and-crosswalk.md` (lines 33, 41, 119, 152-160, 173, 185 and sections 2-3) and its four CSVs (hashes above); `2026-11-28-private-research-excerpt-path.md` (lines 99, 119, 196, 207)
- `Documents\PPBF-overwatch\backbone-crossover\TO_BACKBONE.md:246-267`
- `INSTRUCTIONS.md`; knowledge pack `00-README.md` and `02-DESIGN-WHAT-BINDS.md`
- OneDrive `PPBF-AI-Lanes\Research\Backbone\` (frozen, hash-checked; hashes and counts only): `FREEZE_MANIFEST.json`, `FROZEN.md`, `data\` (616 files), `working\design-2026-10-25\design_catalogs.json`

Live services (read 2026-11-29):
- Crossref REST `api.crossref.org/works/{doi}` (24 DOIs)
- Europe PMC REST search, `www.ebi.ac.uk/europepmc/webservices/rest/search` (24 queries)
- NCBI E-utilities `esummary` (20 PMIDs)
- https://www.cdc.gov/mmwr/preview/mmwrhtml/00051388.htm and https://www.cdc.gov/mmwr/PDF/wk/mm4706.pdf
