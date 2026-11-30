STATUS: NOT APP SOURCE — research for Jason's review
TOPIC: Errata for 2026-11-28-private-research-excerpt-path.md (R8): the reviewer digest's six flags, checked, and what has been decided since
DATE: 2026-11-29
ASKED BY: Jason (OW37-01 "A", 2026-11-29, thread PPBF Overwatch 37: errata for the five findings files behind the R7, PL2 and R8 lanes)

## 1. Answer

- Read the excerpt-path file with this list. Of the digest's six flags, two are fair, two are partly fair, one is wrong and one is mostly wrong.
- Each unlabelled figure in the Answer and plain-English lines is labelled in the file's own section 3; this list points to where.
- One count has moved since: the 13 NC/ND passages became 14 in R8P's recount.
- The four decisions and the one-time setup are done since (OD-2026-11-29-002), so no correction changes a ruling.

## 2. Recommendation

- **A (Recommended): keep the excerpt-path file as written and read it with this errata.** Its hash (sha256 `f50cc434239f7b26…`) matches the one the reviewer digest checked, and lane briefs may cite it by that hash.
- B: replace it with a corrected copy. That breaks the hashed record the digest and the lane briefs rely on.

## 3. Findings

### 3.1 The digest's flags (`_digest/2026-11-29.md` lines 57-70), each checked against the file (sha256 `f50cc434239f7b26…`, unchanged)

| # | Flag | Verdict | Correction |
|---|---|---|---|
| 1 | Section 1 and Q1 headline figures ("8 setup commands", "about 40%") carry no inline source or label | Partly fair: unlabelled at lines 12-13 and 31; the body carries them | "8": the setup steps at line 27 (one container, two reader grants, one contributor grant, four GitHub variables) sum to 8 (INFERRED); source `LICENSED_EXCERPTS_LOADER_RUNBOOK.md:15-74` (line 80, OBSERVED). "about 40%": 114 of 287 passages (line 153; counts OBSERVED, display effect INFERRED). |
| 2 | Q3 plain English (line 47): "US federal documents generally have no copyright" has no label | Fair at line 47 | Read as REPORTED, with its limit: 17 U.S.C. 105 covers works prepared by federal staff as part of official duties, and third-party material inside keeps its copyright (3e item 4, line 162, REPORTED). |
| 3 | Q2 (line 39): "Only 13 of the 287 Backbone quotes are affected" has no label | Fair at line 39 | Read as OBSERVED (line 153: "13 NC/ND"). Superseded count: R8P found 14 NC/ND and 0 federal-dependent passages (R8P file line 213: "114 / 13 / 1 / 159 becomes 114 / 14 / 0 / 159"). |
| 4 | "A (recommended)" options and "Recommended" tags in Q1-Q4 | Wrong: the research instructions require options with the recommended one first and marked (`INSTRUCTIONS.md`, OUTPUT and "Any question for Jason") | None. |
| 5 | "Not asked, because already ruled (apply as ruled)" (line 58) reads as settled | Mostly wrong: each item in lines 59-66 names the ruling it applies (2A, 4A, OD-2026-10-05-010, OD-2026-10-03-002, OD-2026-10-05-009, OD-2026-10-07-001, OD-2026-10-02-013 answer 3) | Read the heading as "not asked: earlier rulings read as covering these" (INFERRED). |
| 6 | "The build-list row that says 'Not built' is out of date" (line 10) | Partly fair: unlabelled at line 10; sections 3a ("OBSERVED unless marked") and 3b (lines 109-110, `ACTIVE_WORK.md:156` and `:268`) carry the evidence | Read line 10 as OBSERVED at the file's SHA, with 3a and 3b as its source. |

### 3.2 Decided or done since the file (OBSERVED in the sources named)

- R8 Q1 A ("run all of it now"): Jason ran the runbook commands; App Overwatch verified the container, three container-scoped role grants and four GitHub variables (`TO_BACKBONE.md`:249, :254). REPORTED (App Overwatch's check).
- R8 Q2 A, Q3 A and the Q4 classes decided by App Overwatch under OD-2026-10-10-007 ruling 3 (legal); the production apply run's go stays Jason's (:250).
- Recorded as OD-2026-11-29-002, "…and the excerpt loader's one-time Azure setup is run" (index line at main `d5991766`).

## 4. What it could change in the app

Nothing; this corrects a research record.

## 5. Gaps

- Only the digest's six flags were checked; the rest of the file was not re-reviewed.
- The runbook and `ACTIVE_WORK.md` lines were not re-read at main `d5991766`.

## 6. Sources

- `findings/2026-11-28-private-research-excerpt-path.md` (sha256 `f50cc434239f7b26…`), lines 10, 12-13, 27, 31, 39, 47, 58-66, 80, 109-110, 153, 162
- `findings/2026-11-29-r8p-rights-list-and-crosswalk.md` (sha256 `0ec61a98b5b46cdd…`), line 213
- `findings/_digest/2026-11-29.md` (reviewer digest, job A)
- `C:\Users\jason\Documents\PPBF-overwatch\research\claude-research-project\INSTRUCTIONS.md` (OUTPUT)
- `C:\Users\jason\Documents\PPBF-overwatch\backbone-crossover\TO_BACKBONE.md` (App Overwatch's replies; line numbers in its version of 2026-11-30T02:27Z)
- `docs/current/OWNER_DECISIONS.md` at main `d5991766` (blob `14353833`, read through the GitHub API): index line OD-2026-11-29-002
