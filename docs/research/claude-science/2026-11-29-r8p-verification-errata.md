STATUS: NOT APP SOURCE — research for Jason's review
TOPIC: Errata for 2026-11-29-r8p-verification.md: the reviewer digest's six flags, checked, and what has been decided since
DATE: 2026-11-29
ASKED BY: Jason (OW37-01 "A", 2026-11-29, thread PPBF Overwatch 37: errata for the five findings files behind the R7, PL2 and R8 lanes)

## 1. Answer

- Read the verification file with this list. Of the digest's six flags, two are fair, three are partly fair and one is wrong.
- The fixes are labels on two lines and "would" wording in sections 1 and 4. No count changes.
- App Overwatch has adopted the file's option A (Q-R8PV-1 A), so its 3d table B is now the dry run's check.

## 2. Recommendation

- **A (Recommended): keep the verification file as written and read it with this errata.** Its hash (sha256 `b39979937612f45c…`) matches the one the reviewer digest checked, and lane briefs may cite it by that hash.
- B: replace it with a corrected copy. That breaks the hashed record the digest and the lane briefs rely on.

## 3. Findings

### 3.1 The digest's flags (`_digest/2026-11-29.md` lines 102-115), each checked against the file (sha256 `b39979937612f45c…`, unchanged)

| # | Flag | Verdict | Correction |
|---|---|---|---|
| 1 | Section 4: "keeps the excerpt counts on /evidence honest" (line 139) and "170 show by title" (line 140) carry no source or label | Partly fair | "170" = 285 − 115 from 3d table B (line 114), OBSERVED there. "keeps … honest" is INFERRED. |
| 2 | Section 1 answers and "Nothing here touches Jason's hard floor … not something users would see" (line 25) carry no label | Fair for line 25; partly fair for section 1, whose answers repeat 3a-3d (labelled there) | Read line 25 as INFERRED. Read section 1 with the labels of 3a-3d. |
| 3 | Section 2 option B outcomes ("registered twice", "two files", lines 39-40) are conditional, with no label | Fair | Read as INFERRED from the loader behaviour in 3c (OBSERVED at mirror `9b447f44`). |
| 4 | "A (Recommended)" for Q-R8PV-1 | Wrong: the research instructions require options with the recommended one first and marked (`INSTRUCTIONS.md`, OUTPUT and "Any question for Jason") | None. |
| 5 | "the build lane's dry run should expect 242 / 75 / 663" (line 21) reads as settled | Partly fair | Read "would expect, if App Overwatch's rulings hold". Adopted since: Q-R8PV-1 A makes 3d table B the dry run's check (3.2). |
| 6 | Section 4: "one Library source for ACSM 2021, not two" and "285 Backbone passages load" (lines 139-140) read as settled app changes | Partly fair: section 4 is headed "proposals, not specs" | Read "would". Adopted since in Q-R8PV-1 A (3.2). |

### 3.2 Decided since the file (OBSERVED in `TO_BACKBONE.md`; decision REPORTED as App Overwatch's)

- Q-R8PV-1 A (App Overwatch's call, technical): count, register and load by Library source; ACSM 2021 registered once (86, not 87); each exact duplicate passage loaded once per source; the curator picks 20 of ACSM's 24 distinct passages; the dry run is checked against 3d table B (242 / 75 / 663 seed sources, 115 readable passages); R8P's original files stay as they are and the R8 brief cites both (`TO_BACKBONE.md`:270, 2026-11-29T09:18Z).
- Not yet in OWNER_DECISIONS.md (App Overwatch's owed records, `OVERWATCH-HANDOFF-LIVE.md` UPDATE 2026-11-30T02:48Z). REPORTED.

## 4. What it could change in the app

Nothing; this corrects a research record.

## 5. Gaps

- Only the digest's six flags were checked; the counts were not re-run here.
- The loader code in 3c was not re-read at main `d5991766`.

## 6. Sources

- `findings/2026-11-29-r8p-verification.md` (sha256 `b39979937612f45c…`), lines 21, 25, 39-40, 114, 139-140
- `findings/_digest/2026-11-29.md` (reviewer digest, job A)
- `C:\Users\jason\Documents\PPBF-overwatch\research\claude-research-project\INSTRUCTIONS.md` (OUTPUT)
- `C:\Users\jason\Documents\PPBF-overwatch\backbone-crossover\TO_BACKBONE.md` (App Overwatch's replies; line numbers in its version of 2026-11-30T02:27Z)
- `docs/current/OWNER_DECISIONS.md` at main `d5991766` (blob `14353833`, read through the GitHub API): index line OD-2026-11-29-002
- `C:\Users\jason\Documents\PPBF-overwatch\OVERWATCH-HANDOFF-LIVE.md`, UPDATE 2026-11-30T02:48Z
