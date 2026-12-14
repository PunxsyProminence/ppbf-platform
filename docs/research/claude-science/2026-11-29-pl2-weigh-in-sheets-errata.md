STATUS: NOT APP SOURCE — research for Jason's review
TOPIC: Errata for 2026-11-28-pl2-youth-5-day-6-day-weigh-in-sheets-load-plan.md (PL2): the reviewer digest's seven flags, checked, and what has been decided since
DATE: 2026-11-29
ASKED BY: Jason (OW37-01 "A", 2026-11-29, thread PPBF Overwatch 37: errata for the five findings files behind the R7, PL2 and R8 lanes)

## 1. Answer

- Read the PL2 file with this list. Of the digest's seven flags, two are fair, three are partly fair, one is wrong and one is mostly wrong.
- The corrections add labels and soften two lines that read as decisions. One claim ("no build lane has been shown to read OpsHub") has no support in the file and is now UNVERIFIED.
- Every PL2 question is settled since (J1 A, J2 B, J3 A, J4 A, O1-O3 A), so no correction changes a ruling.

## 2. Recommendation

- **A (Recommended): keep the PL2 file as written and read it with this errata.** Its hash (sha256 `6d19108a6c90887e…`) matches the one the reviewer digest checked, and lane briefs may cite it by that hash.
- B: replace it with a corrected copy. That breaks the hashed record the digest and the lane briefs rely on.

## 3. Findings

### 3.1 The digest's flags (`_digest/2026-11-29.md` lines 41-55), each checked against the file (sha256 `6d19108a6c90887e…`, unchanged)

| # | Flag | Verdict | Correction |
|---|---|---|---|
| 1 | Section 1 (line 12): "No workout templates are needed, so nothing needs an AI draft" has no label | Partly fair: unlabelled there; section 3.5 (line 112) says the same with INFERRED | Read line 12's second sentence as INFERRED, and true only under J1 A. |
| 2 | J2 (line 32): "No build lane has been shown to read OpsHub" has no source or label | Fair: the file's body does not support it, and the "approval card" part has no source in the file | Read as UNVERIFIED. The file's own gap (line 165) says the 5-days sheet text rests on the 2026-11-16 read (connector text `42d43c288b1f4ab2`). Overtaken by J2 B (3.2). |
| 3 | Section 2 "Official:" statements carry no per-claim label | Partly fair: they cite file and line (for example `OWNER_DECISIONS.md:5963`, `OPEN_QUESTIONS.md:2382`) but carry no label | Read their facts with section 3's labels where they repeat a finding (for example 3.2 line 85, 3.6 line 122, both OBSERVED). This errata did not map every Official sentence to a finding; read any without one as REPORTED. |
| 4 | "Best fit: add them, word for word, … as sheets 3 and 4" (line 12) reads as a decision | Fair | Read as "Proposed (J1 A): …". Settled since: J1 A (3.2). |
| 5 | "No workout templates are needed…" reads as a decision | As 1 | As 1. |
| 6 | "(Recommended)" tags on J1-J4 and O1-O3 | Wrong: the research instructions require options with the recommended one first and marked (`INSTRUCTIONS.md`, OUTPUT and "Any question for Jason") | None. |
| 7 | The proposed in-app ACSM line rests on an all-weight-category-sports consensus and could read as boxing evidence | Mostly wrong: line 122 says "The evidence is transferred: all weight-category sports, partly boxing", and the example draft line (41) carries "(all weight-category sports, partly boxing)" | None to the file. Proposal for the lane (INFERRED): keep those transfer words in the in-app line. |

### 3.2 Decided since the file (OBSERVED in the sources named)

- J1 A (DOC-154 sheets 3 and 4 verbatim) and J2 B (one Microsoft 365 read Jason approves; App Overwatch observed admin@'s Microsoft 365 connector) applied on Jason's OW36-02 words (`TO_BACKBONE.md`:248). J4 A in his words (:249).
- J3 A decided by App Overwatch under OD-2026-10-10-007 ruling 3 (legal): one short PPBF-worded line, AI-drafted, labelled; no ACSM text in the repo (:250).
- O1 A (new DOC-154 track version), O2 A (follow the ruling text, 10 notes), O3 A (repo-side load, frozen exporter untouched), adopted by App Overwatch (:251).
- Recorded as OD-2026-11-29-002 (index line at main `d5991766`). The PL2 lane has not started (App Overwatch, `OVERWATCH-HANDOFF-LIVE.md` UPDATE 2026-11-30T02:48Z). REPORTED.

## 4. What it could change in the app

Nothing; this corrects a research record.

## 5. Gaps

- Only the digest's seven flags were checked; the rest of the file was not re-reviewed.
- The Official forms were not mapped sentence by sentence (flag 3).
- The 5-days sheet was not re-read (SharePoint OpsHub is outside these folders), and repo line numbers at the file's SHA were not re-checked.

## 6. Sources

- `findings/2026-11-28-pl2-youth-5-day-6-day-weigh-in-sheets-load-plan.md` (sha256 `6d19108a6c90887e…`), lines 12, 24, 32, 41, 85, 112, 122, 165
- `findings/_digest/2026-11-29.md` (reviewer digest, job A)
- `C:\Users\jason\Documents\PPBF-overwatch\research\claude-research-project\INSTRUCTIONS.md` (OUTPUT)
- `C:\Users\jason\Documents\PPBF-overwatch\backbone-crossover\TO_BACKBONE.md` (App Overwatch's replies; line numbers in its version of 2026-11-30T02:27Z)
- `docs/current/OWNER_DECISIONS.md` at main `d5991766` (blob `14353833`, read through the GitHub API): index line OD-2026-11-29-002
- `C:\Users\jason\Documents\PPBF-overwatch\OVERWATCH-HANDOFF-LIVE.md`, UPDATE 2026-11-30T02:48Z
