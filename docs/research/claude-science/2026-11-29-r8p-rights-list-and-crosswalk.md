STATUS: NOT APP SOURCE — research for Jason's review
TOPIC: R8P: rights list, federal checks and Backbone-passage crosswalk for the private excerpt path (the inputs R8 section 4b names)
DATE: 2026-11-29
ASKED BY: Jason, 2026-11-29 (OW36-03 "A"; prompt written by Backbone Overwatch 36); research lane R8P

Checks first.
- R8 finding `2026-11-28-private-research-excerpt-path.md`: sha256[:16] `f50cc434239f7b26`, matches the brief (OBSERVED).
- Mirror: HEAD `9b447f44` (2026-11-28 17:24 -05:00), so the "9b447f44 or later" condition holds (OBSERVED).
  - Local `git diff a54dcfe7..9b447f44`: 11 files changed, none in scope (OBSERVED).
  - GitHub compare `a54dcfe7...c545216d` (read-only API call, 2026-11-29): 12 commits and 50 files. None is under `apps/web/seed-data/`, the rights proposal, the loader, its runbook or workflow, the Backbone exporters, or the rights and evidence code. `9b447f44` is inside the range (OBSERVED). The mirror is behind main, but on no file this lane uses.
- Frozen Backbone (OBSERVED):
  - `FREEZE_MANIFEST.json` hashes to `38b52df4c2d8d7a1`, as `FROZEN.md` states.
  - All 1,056 frozen files match the manifest.
  - Both aggregates reproduce: `bd4b1dcb3794fd9c` (frozen files) and `960a44a3f3f0f71a` (`data/`, 616 files).
- R8's `r8_licence_lookups_2026-11-28.csv` could not be opened, so it was rebuilt live. It is not in this project: artifact search by name and by filename returned 0 hits, and the drives hold no `r8_*.csv`. Two checks stand in for the 20-row spot check (OBSERVED):
  - All 244 Europe PMC licence types in #1250's cache reproduce live (0 differ).
  - 20 randomly drawn Crossref rows, re-fetched, return identical licence lists.
- Network:
  - Europe PMC (`www.ebi.ac.uk`) and Unpaywall (`api.unpaywall.org`) were requested once each and granted.
  - Also requested and granted for the federal checks: `www.govinfo.gov`, `www.congress.gov`, `www.irs.gov`, `www.epa.gov`, `www.cdc.gov`, `stacks.cdc.gov`.
- REDUNDANCY: this builds on #1250 and on R8 3c-3d. The registry holds no licence claims (R8, checks).
- CONFLICT with App Overwatch's rules: none found (3e).
- DRIFT: none. The CSVs are data inputs, not specs.

## 1. Answer

- **Rights list:** all 980 non-PPBF seed sources are classed.
  - 241 `open_licence`: 232 are CC BY on the version of record, and 9 are federal works.
  - 65 `licensed_excerpt_only`: the NC licences.
  - 674 `unknown`.
- **Federal works:** 9 of the 13 candidates pass the one-at-a-time check. The FTC rule, the CDC child-abuse guide, Grants.gov and the CDC 1998 MMWR report stay `unknown`.
- **Crosswalk:** all 287 Backbone passages are mapped by file, JSON pointer and hash, never text. 154 map to 94 seed sources; 133 map to 87 sources still to register (84 papers and 3 catalog sources).
- **Visibility and cap:** under SHADOW's display rule, 114 passages (40%) could be shown. Only ACSM 2021 stays over the 20-passage cap (24 passages).
- **Against R8:** the structural counts reproduce exactly. Every class difference traces to three causes: live Europe PMC, licences on an unspecified version set aside, and the federal checks (3d).

## 2. Recommendation (App Overwatch decides, under OD-2026-10-10-007 ruling 3; nothing for Jason)

Nothing here touches Jason's hard floor, so no question goes to him. The three cases below fall outside the rules App Overwatch set (TO_BACKBONE.md, 2026-11-29T06:20Z, line 250), so they are listed with class `unknown` until it decides.

QUESTION FOR App Overwatch: Q-R8P-1, licences on an unspecified version
Official form: 13 sources carry a CC licence on a version no service states. Either Crossref gives `content-version` "unspecified", or Europe PMC has a copy but no service gives its version. They are:
- 3 under CC BY: `src_a99df18a8f086694`, `src_5b874db9868eb945` and `src_71efc90a9c8269e4`.
- 10 under an NC licence: 9 seed rows (`src_358e44c99587fa1e`, `src_0fe72ce5a81ccf1f`, `src_e72e716be98b6afb`, `src_455000ca3921371e`, `src_6e984a5737ab32fe`, `src_007baaeadb5ffd1e`, `src_1fa1d35c45bc8348`, `src_722eb6c15b6e815b`, `src_4a2609efd33f400f`) and one source to register (`doi:10.1080/02640414.2020.1794763`).

They carry 2 Backbone passages, both under NC. How should they be classed?
- A (Recommended): NC licences on an unspecified version become `licensed_excerpt_only`. CC BY on an unspecified version stays `unknown` until a version-of-record licence is seen.
- B: treat an unspecified version as the version of record (R8's reading). That gives 3 `open_licence` and 10 `licensed_excerpt_only`.
- C: all 13 stay `unknown`.

Plain English: the services name the licence but not which copy it covers. For the NC papers, option A changes nothing the app does: `licensed_excerpt_only` and `unknown` both keep excerpts only and show titles only (INFERRED from `shadowEvidence.ts:32-43` and `shadowLibrary.ts:1302-1303`). It just records that the licence is known. For the CC BY papers, a wrong guess would let the app keep a whole paper, so A waits.

Checked, not answered in: TO_BACKBONE.md lines 246-254; `OWNER_DECISIONS.md` (searched "unspecified", "content-version": 0 hits); #1250 `SUMMARY.md`; R8 section 2b.

QUESTION FOR App Overwatch: Q-R8P-2, public-domain statements
Official form: 3 sources carry a public-domain statement, which no rule covers.
- `src_5c6fe7cddf1e00f7` (CDC 1998 MMWR report, 1 passage): the 1998 issue says all MMWR material is public domain.
- `src_69a96e127eb58eb0` (Saul and Audage 2007): the CDC Stacks catalogue rights field says Public Domain.
- `src_2f96ce721fb7ca13` (no passages): Unpaywall labels the PMC copy public domain.

How should they be classed?
- A (Recommended): `open_licence` only where the statement is printed in the document itself. That is the MMWR report, so its 1 passage becomes readable; the other two stay `unknown`.
- B: `open_licence` for all three.
- C: all three stay `unknown`.

Plain English: CDC printed, in the 1998 issue, that MMWR content may be reprinted without permission. That covers the non-federal people credited in the report too. The other two labels come from a catalogue field, not from the document.

Checked, not answered in: as for Q-R8P-1; `OWNER_DECISIONS.md` "public domain": 0 hits.

QUESTION FOR App Overwatch: Q-R8P-3, one licence conflict
Official form: the services disagree on `src_7a6aabe26bab77e9` (DOI 10.1136/bjsports-2024-108233; no Backbone passage).
- Crossref gives CC BY on an unspecified version.
- Europe PMC gives CC BY-NC, and Unpaywall says the PMC copy is the version of record.
- #1250 recorded CC BY-NC.

How should it be classed?
- A (Recommended): `licensed_excerpt_only`, following the licence stated for the version of record.
- B: `unknown` until someone checks the publisher's page by hand.
- C: `open_licence`.

Plain English: the service tied to the published copy says non-commercial, so A keeps excerpts only.

Readings I applied, for App Overwatch to confirm or correct. These are not questions; the CSV columns allow any of them to be re-derived.
1. The NC rule applies to licences on the version of record, as the CC BY rule does. NC on an unspecified version goes to Q-R8P-1.
2. A licence counts only from per-article evidence (3a).
3. For federal works no Backbone passage cites, the "not someone else's material" test was applied to the whole document.

## 3. Findings

### 3a. Table 1, the rights list (`2026-11-29-r8p-rights-list-and-crosswalk-1-rights-list.csv`)

The table has one row per non-PPBF seed source. It has 980 rows and 980 distinct ids, equal to the seed's non-`internal_policy` set. None of the 21 PPBF rows appears, and there are no duplicates (OBSERVED). Columns follow the brief, plus the licence type, an evidence reference (PMCID or PMC URL), the verification status, and the class R8's method gives (`r8_method_class`).

Method (OBSERVED; all lookups read 2026-11-29):
- **Lookups.**
  - Seed PMIDs were mapped to DOIs with NCBI E-utilities `esummary`: 591 PMIDs, 577 of them with a DOI.
  - All 916 DOIs were looked up in Crossref `/works` and in Unpaywall `/v2`; every lookup returned 200.
  - Europe PMC REST search ran 990 queries with 0 errors, using #1250's query form and keeping a record only if its PMID or DOI equals the row's (`SUMMARY.md:63-68`).
- **Version.**
  - Crossref: the `content-version` field.
  - Europe PMC: its author-manuscript flags. Otherwise the version comes from Unpaywall's PMC copy, when that copy is the published version under the same licence. Failing both, the version is "unspecified".
- **Not used (this keeps journal-level policy out).**
  - Crossref `tdm` and `stm-asf` entries, and licences that start after 2026-11-29.
  - Unpaywall publisher-hosted licences. Unpaywall's own published example shows such a licence taken from the journal's DOAJ entry. The field that used to say where a licence came from is now deprecated (github.com/ourresearch/unpaywall-website `api_responses.md`; blog.openalex.org; REPORTED).
  - Licence labels on non-PMC repository copies. A repository sets these, not the publisher; they are kept in `notes`.
- **Title guard.** Each service's title must match the seed title at 0.8 or above (#1250 `SUMMARY.md:69`), or contain it. In 4 rows a service gave a short or translated title. None of the 4 hid a licence that would count.

| Class | Rule applied | Sources |
|---|---|---:|
| `open_licence` | CC BY on the version of record | 232 |
| `open_licence` | US federal work, checked one at a time (3b) | 9 |
| `licensed_excerpt_only` | NC variant on the version of record (38 BY-NC-ND, 26 BY-NC, 1 BY-NC-SA) | 65 |
| `unknown` | no machine-readable licence | 536 |
| `unknown` | no identifier (web page or none) | 120 |
| `unknown` | not covered: licence on an unspecified version (Q-R8P-1) | 12 |
| `unknown` | federal check not confirmed (3b) | 4 |
| `unknown` | not covered: public domain (Q-R8P-2) | 1 |
| `unknown` | service conflict (Q-R8P-3) | 1 |

- **Where the 297 CC classes come from** (OBSERVED; the 9 federal rows aside): Crossref, Europe PMC and the PMC copy together, 189; Europe PMC and the PMC copy, 67; Crossref alone, 41. As R8 found, the services miss different papers.
- **MISRESOLVED (149 rows).** These were matched by identifier, per the rule. The evidence supports reading the flag as title-only (OBSERVED):
  - All 64 PMID-keyed MISRESOLVED rows resolve in PubMed to the seed's own title, and none to the flagged title.
  - 148 of 149 Crossref titles reach 0.8 (R8 found 147).
  - Result: 34 `open_licence`, 17 `licensed_excerpt_only`, 98 `unknown`.
  - ISSN 2025 is MISRESOLVED row `src_43614d5c172b8c97`, with CC BY 4.0 on the version of record.
- **The same pattern in two RESOLVED rows.** #1250 held back `src_c9a9a3616bd67d7b` and `src_71efc90a9c8269e4` on its title guard. Both DOIs return the seed's own title; it is their `verified_title` that is wrong (similarity 0.69 and 0.19). OBSERVED.

### 3b. Table 2, federal works, one at a time (`...-2-federal-works.csv`)

The rule: a federal employee wrote it as part of their job, and it contains no one else's material (17 U.S.C. 105; TO_BACKBONE.md line 250). Each document was fetched from its official host and scanned in code for authorship lines and third-party markers: copyright marks, "with permission", "courtesy of", and quotations attributed to commenters or witnesses. Only the CDC 1998 report has a Backbone passage. For the rest, the test was applied to the whole document.

| # | Seed id | Source | Federal authorship | Third-party material | Result | Label |
|---|---|---|---|---|---|---|
| 1 | `src_5368f76a1b074385` | H.R. 4624 and H. Rept. 119-524 | House bill; House Committee on Education and Workforce report, Part 1, with minority views by Members | 0 marks in the bill or the report (118,494 characters); the quotation marks near "hearing" are hearing titles; testimony appears only in committee summary | `open_licence` | INFERRED (scan, not a line-by-line read) |
| 2 | `src_5c72453649903e30` | FTC COPPA final rule, 90 FR 16918 | FTC agency rule | 75 quotations attributed to public commenters | `unknown` | OBSERVED |
| 3 | `src_69a96e127eb58eb0` | Saul and Audage 2007 (CDC) | First author in CDC's Division of Violence Prevention; second author listed as a consultant and former ASPH/CDC fellow, not shown as federal | Co-written by a non-federal author; Stacks rights field says Public Domain (Q-R8P-2) | `unknown` | OBSERVED |
| 4 | `src_e062c08adf629d4f` | EPA, registered disinfectants page | Agency page; no outside author named | 0 marks | `open_licence` | INFERRED |
| 5-8 | `src_1e550b41df726ca8`, `src_d08e36dc63809274`, `src_58a09996b0f71556`, `src_bc35ce21183720a0` | 4 IRS pages | IRS pages. The IRS.gov reuse notice says staff-made content carries no copyright but flags possible copyrighted items. IRM 1.17.8 says the IRS does not knowingly include copyrighted material without permission | 0 marks on each page | `open_licence` | INFERRED |
| 9 | `src_8751bfe19038989d` | CRS report R48873 | Author line: Legislative Attorney, CRS; the disclaimer calls CRS reports US Government works | The disclaimer warns of possible third-party items; this report has 0 figures, and its 5 source lines cite only the Internal Revenue Code and Treasury Regulations | `open_licence` | OBSERVED / INFERRED |
| 10-11 | `src_f2401c769df479a6`, `src_0a83f2fe49f82422` | 2 CFR 200.414 and 200.501 | OMB Guidance, 2 CFR chapter II | 0 incorporation by reference, 0 marks (govinfo pages; the per-section PDFs start mid-page) | `open_licence` | INFERRED |
| 12 | `src_16c15db206aa5c67` | Grants.gov search API | A live service; not a fixed document | Cannot be checked one source at a time | `unknown` | INFERRED |
| 13 | `src_5c6fe7cddf1e00f7` | CDC 1998 MMWR report (PMID 9480411) | Credited reporters include university and state health staff alongside CDC and other federal offices; CDC wrote the Editorial Note | The one passage (hash `fa6413881e9fd866`, location "abstract") matches text in the jointly credited lead section, not the CDC note; the issue carries a public-domain statement (Q-R8P-2) | `unknown` | OBSERVED |

The JAMA reprint of the CDC report is a separate seed row (`src_55c7d2ce4895507d`, PMID 9515985). It was classed by the ordinary rules: no licence, so `unknown`.

### 3c. Table 3, the crosswalk (`...-3-passage-crosswalk.csv`), and table 4, sources to register (`...-4-sources-to-register.csv`)

- **Passages:** 287 (OBSERVED).
  - Catalog: 79 passages on 8 `EXT-` sources.
  - Records: 208 passages on 173 papers. The paper key is the DOI, else the PMID, else the Backbone source id.
  - The key splits no paper: no PMID-only group shares a DOI group. Two groups have no identifier: `BC-IB-2024` and `BC-CI-2018`.
- **How a passage is identified.**
  - The frozen file path of its first occurrence.
  - Its RFC 6901 JSON pointer in that file.
  - The number of instances and of files it appears in.
  - The sha256 of the passage string's UTF-8 bytes, exactly as stored, first 16 hex characters.
  - There are 285 distinct hashes, because 2 texts each appear under two sources. So a passage is identified by its source key plus its hash.
- **Matching** by DOI or PMID against the seed's own DOIs and PMIDs, the DOIs PubMed gives for PMID rows, and the PMIDs Europe PMC gives for DOI rows (OBSERVED):
  - Catalog: 5 of 8 match. ISSN 2025 → `src_43614d5c172b8c97`; Lakicevic 2022 → `src_a7952f0b2e21305e`; Zhong 2024 → `src_e6a82be5c8bf96db`; Reale 2017 → `src_61f0818992d2404c`; CDC 1998 → `src_5c6fe7cddf1e00f7`.
  - Papers: 89 of 173 match (88 by DOI and PMID, 1 by DOI only), and none matches two seed rows.
- **To register: 87 sources** (84 papers; ACSM 2021; the USA Boxing 2026 rule book; 58 Pa. Code ch. 21). Each was classed by the same rules:
  - 27 `open_licence` and 8 `licensed_excerpt_only`.
  - 52 `unknown`:
    - 47 have no licence found, ACSM 2021 among them.
    - 4 have no identifier: the USA Boxing rule book, the PA Code (state law; 17 U.S.C. 105 covers federal works only, `SUMMARY.md:76-78`), and two Boxing Canada documents whose citations say the publisher holds copyright.
    - 1 has an NC licence on an unspecified version (Q-R8P-1).

### 3d. Expected counts for the build lane's dry run (OBSERVED counts; display effect INFERRED from `shadowEvidence.ts:32-43`)

| Sources | `open_licence` | `licensed_excerpt_only` | `unknown` | Total |
|---|---:|---:|---:|---:|
| Seed sources (rights apply run) | 241 | 65 | 674 | 980 |
| Sources to register | 27 | 8 | 52 | 87 |
| All | 268 | 73 | 726 | 1,067 |

The 21 PPBF sources are already `ppbf_owned` and are not counted. Production copies take their original's class; the build lane maps them.

| Passages | `open_licence` | `licensed_excerpt_only` | `unknown` | Total |
|---|---:|---:|---:|---:|
| On seed sources | 79 | 4 | 71 | 154 |
| On sources to register | 35 | 10 | 88 | 133 |
| All | 114 | 14 | 159 | 287 |

- **Visibility.** SHADOW could show 114 passages (39.7%), and the other 173 would be titles only. This assumes each passage's document source carries the same class as the source it cites (INFERRED).
- **Cap after classification** (20 passages or 30,000 characters per source that is not owned or open, `shadowLibrary.ts:1302-1303`). Only ACSM 2021 is over: it is `unknown`, with 24 passages and 2,789 characters, so 4 too many.
  - No source exceeds 30,000 characters. The largest is ISSN 2025, at 4,420 characters and 37 passages; it is `open_licence`, so the cap does not apply.
  - No answer to Q-R8P-1 to Q-R8P-3 changes this.

### 3e. Every difference from R8, explained (OBSERVED unless marked)

- **Structural counts reproduce exactly:**
  - 857 `quote` keys plus 1,368 `quotes` keys = 2,225 keys, holding 3,388 instances.
  - 287 passages: 79 on 8 sources, and 208 on 173 papers.
  - 285 distinct texts.
  - 89 papers matched and 84 missing; 3 catalog sources missing.

| Seed-source classes | CC BY | NC | Federal | Unknown |
|---|---:|---:|---:|---:|
| R8 3d, as reported | 231 | 73 | 12 | 664 |
| R8's method on today's data | 231 | 74 | 12 | 663 |
| This file | 232 | 65 | 9 open | 674 (4 of them federal) |

- **R8 as reported → R8's method today: +1 NC, -1 unknown.** The extra row is in the MISRESOLVED NC group: 19 today against R8's 18 (R8's 49 CC rows minus its 31 CC BY). The CC BY group reproduces at 31. R8 says 2 MISRESOLVED rows failed its title check; today 148 of 149 pass. Which row it is: UNVERIFIED, because R8's per-row file is unavailable.
- **R8's method today → this file, row by row** (column `r8_method_class` in table 1):
  - 2 CC BY → `unknown`: CC BY on an unspecified version only (Q-R8P-1).
  - 9 NC → `unknown`: NC on an unspecified version only (Q-R8P-1).
  - 1 NC → `unknown`: the conflict `src_7a6aabe26bab77e9` (Q-R8P-3).
  - 3 federal → `unknown`: FTC, Saul and Audage, Grants.gov (3b).
  - 4 `unknown` → 3 CC BY and 1 NC: the MISRESOLVED rows `src_399bd94d6a04393a`, `src_6493f6921e01f80c`, `src_cb338b10f9a37352` (CC BY) and `src_2fb16fa7565af411` (NC). Live Europe PMC found them; R8 had no Europe PMC data for MISRESOLVED rows.
  - Still `unknown`, now with a reason:
    - CDC 1998, which was not among #1250's 12, now carries a federal check (3b).
    - `src_71efc90a9c8269e4` moves to Q-R8P-1.
    - `src_2f96ce721fb7ca13` moves to Q-R8P-2.
- **Passages:** R8's 114 / 13 / 1 / 159 becomes 114 / 14 / 0 / 159 here.
  - +3 NC, -3 unknown: `doi:10.1136/bjsports-2017-098799`, a source to register with 3 passages, is CC BY-NC through Europe PMC, and its PMC copy is the version of record. R8 had no Europe PMC data for papers outside the seed.
  - -2 NC, +2 unknown: `src_007baaeadb5ffd1e` and `doi:10.1080/02640414.2020.1794763`, 1 passage each, carry NC on an unspecified version only.
  - -1 federal, +1 unknown: CDC 1998.
  - Record papers with a CC licence: R8 had 69, 56 of them CC BY. R8's method today gives 70, the BJSM 2017 paper being the extra one. In this file, 56 are CC BY and 12 NC, with 2 NC papers set aside as unspecified.

### 3f. How zero passage text was checked (OBSERVED)

Every one of the 285 distinct passage texts was tested against each of the five files, this one included, in two ways.
- **Exact test.** Each passage was searched as a substring: 0 hits.
- **Window test.** Each 40-character window of a passage (lowercased, letters and digits only) was looked up among the same windows of each file. The four CSVs gave 5 hits, from 4 distinct passages: 2 in table 1 (`9a4b2ba457743c18`, `812bc41dac28b310`) and 3 in table 4 (`8c406a79906a9055`, `edf3c59f592a452d`, `812bc41dac28b310`). Each was located by row and column. Every overlap, 40 to 51 characters, lies in a paper-title column, where a passage repeats words of a cited paper's title. In three cases the overlap runs 1 or 2 characters past the end of the title cell into the next field: table 1 `812bc41dac28b310` (40 against 38), table 4 `edf3c59f592a452d` (40 against 39) and table 4 `812bc41dac28b310` (43 against 42). Titles are allowed under 2A. Tables 2 and 3, and this file, gave 0 hits.

Rights notices were paraphrased, not quoted.

## 4. What it could change in the app (proposals, not specs)

- **Data.** The rights apply run would give 241 seed sources `open_licence` and 65 `licensed_excerpt_only`, and registration would add 87 sources with their classes. Whole-text storage opens up for 268 sources.
- **Content.** 114 Backbone passages become readable in SHADOW and 173 show by title. A curator still picks 20 of ACSM 2021's 24 passages.
- **Screen (proposal, building on R8 section 4).** A rights picker could show "needs decision" for the Q-R8P cases rather than letting them pass as `unknown`, with a word and a glyph, never colour alone (pack file 02). FUTURE until the picker exists.

## 5. Gaps

- **The one-row NC difference from R8 is not identified,** because R8's lookup file is unavailable.
- **"No licence found" is not "closed".** 536 seed rows had no machine-readable licence, and publisher pages were not read by hand. A further 29 rows have CC labels only from evidence set aside (7 Unpaywall publisher-hosted, 24 repository copies), as do 2 sources to register. These are listed in `notes`.
- **The federal checks are code scans of fetched text,** not a line-by-line legal review. The Federal Register and eCFR were read through govinfo copies; Grants.gov was not fetched. The NC, federal and public-domain readings are legal readings and have not been checked with a lawyer.
- **Production was not checked:** live source ids, copies, and current rights values. The build lane maps them.
- **Process:** INSTRUCTIONS.md asks for an "ACK PROCEDURE 2026-11-24" line in TO_APP_OVERWATCH.md. This brief allows writes to the findings folder only, so the line was not written.

## 6. Sources

Repo (mirror `9b447f44`):
- `apps/web/seed-data/shadow-research/2026-08-07/seed_shadow_library_sources.csv`
- `repairs/README.md:56`, `repairs/2026-09-29_followup_log.csv:153`
- `docs/research/library-rights-proposal-2026-10-05/SUMMARY.md:30, 51, 63-77, 82-105, 178`, plus `proposal.csv` and `lookups.json`
- `apps/web/src/server/pilot/shadowEvidence.ts:32-43`, `shadowLibrary.ts:1302-1303`, `shadowLibraryRights.ts:10-12`
- GitHub compare `a54dcfe7...c545216d` (API, read 2026-11-29)

Drives:
- `Documents\PPBF-overwatch\research\claude-research-project\findings\2026-11-28-private-research-excerpt-path.md`, sections 3c, 3d and 4b
- `INSTRUCTIONS.md`; knowledge pack `00-README.md` and `02-DESIGN-WHAT-BINDS.md`
- `Documents\PPBF-overwatch\backbone-crossover\TO_BACKBONE.md:246-254`
- OneDrive `PPBF-AI-Lanes\Research\Backbone\` (frozen, hash-checked; counts and hashes only): `FREEZE_MANIFEST.json`, `FROZEN.md`, `data\` (616 files), `data\spine\spine.json` (the `external_sources` titles and identifiers), `working\design-2026-10-25\design_catalogs.json`

Live services (read 2026-11-29): Crossref REST `/works` (916 DOIs); NCBI E-utilities `esummary` (591 PMIDs); Europe PMC REST search (990 queries); Unpaywall `/v2` (916 DOIs).

Federal documents (fetched 2026-11-29):
- https://www.congress.gov/119/bills/hr4624/BILLS-119hr4624rh.htm
- https://www.govinfo.gov/content/pkg/CRPT-119hrpt524/pdf/CRPT-119hrpt524-pt1.pdf
- https://www.govinfo.gov/content/pkg/FR-2025-04-22/pdf/2025-05904.pdf
- https://stacks.cdc.gov/view/cdc/7538 and https://stacks.cdc.gov/view/cdc/7538/cdc_7538_DS1.pdf
- https://www.epa.gov/pesticide-registration/selected-epa-registered-disinfectants
- the four IRS URLs in table 2
- https://www.congress.gov/crs_external_products/R/PDF/R48873/R48873.1.pdf
- https://www.govinfo.gov/link/cfr/2/200?sectionnum=414&year=mostrecent&link-type=pdf
- https://www.govinfo.gov/content/pkg/CFR-2025-title2-vol1/pdf/CFR-2025-title2-vol1-sec200-501.pdf
- https://www.cdc.gov/mmwr/preview/mmwrhtml/00051388.htm and https://www.cdc.gov/mmwr/PDF/wk/mm4706.pdf

Outside:
- https://www.irs.gov/about-irs/use-of-content-from-irsgov
- https://www.irs.gov/irm/part1/irm_01-017-008
- https://law.justia.com/codes/us/2021/title-17/chapter-1/sec-105/ (17 U.S.C. 105 and its House Report note; REPORTED)
- https://github.com/ourresearch/unpaywall-website/blob/master/api_responses.md
- https://blog.openalex.org/major-update-to-unpaywall-database/

Supporting tables (this folder; identifiers, titles, licence fields, hashes and counts only):
- `2026-11-29-r8p-rights-list-and-crosswalk-1-rights-list.csv` (980 rows)
- `2026-11-29-r8p-rights-list-and-crosswalk-2-federal-works.csv` (13 rows)
- `2026-11-29-r8p-rights-list-and-crosswalk-3-passage-crosswalk.csv` (287 rows)
- `2026-11-29-r8p-rights-list-and-crosswalk-4-sources-to-register.csv` (87 rows)
