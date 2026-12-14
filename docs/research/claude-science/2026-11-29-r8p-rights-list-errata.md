STATUS: NOT APP SOURCE — research for Jason's review
TOPIC: Errata for 2026-11-29-r8p-rights-list-and-crosswalk.md (R8P): the reviewer digest's six flags, checked, and what has been decided since
DATE: 2026-11-29
ASKED BY: Jason (OW37-01 "A", 2026-11-29, thread PPBF Overwatch 37: errata for the five findings files behind the R7, PL2 and R8 lanes)

## 1. Answer

- Read the R8P file with this list. Of the digest's six flags, three are fair, two are partly fair and one is mostly wrong.
- The fixes are labels on three claims and "would" wording in section 4. One claim is a legal reading: that CDC's notice covers the non-federal people it credits. It is now marked INFERRED.
- Two of the file's outcomes have moved since: 86 sources to register, not 87, and the CDC 1998 MMWR report is `open_licence`, no longer `unknown`.
- App Overwatch has decided all three R8P questions and the verification's question (3.2).

## 2. Recommendation

- **A (Recommended): keep the R8P file as written and read it with this errata.** Its hash (sha256 `0ec61a98b5b46cdd…`) matches the one the reviewer digest checked, and lane briefs may cite it by that hash.
- B: replace it with a corrected copy. That breaks the hashed record the digest and the lane briefs rely on.

## 3. Findings

### 3.1 The digest's flags (`_digest/2026-11-29.md` lines 87-100), each checked against the file (sha256 `0ec61a98b5b46cdd…`, unchanged)

| # | Flag | Verdict | Correction |
|---|---|---|---|
| 1 | Q-R8P-2 plain English (line 65): CDC's 1998 reprint notice "covers the non-federal people credited" is a legal claim with no label | Fair | Read as INFERRED: a reading of the notice's wording, not a legal opinion. App Overwatch has since decided Q-R8P-2 A on it (3.2). |
| 2 | Q-R8P-1 plain English (line 50): "a wrong guess would let the app keep a whole paper" has no label | Fair | Read as INFERRED from the storage effect the file gives for `open_licence` sources (section 4, line 229). |
| 3 | Section 4 (line 230): "A curator still picks 20 of ACSM 2021's 24 passages" has no label | Fair | 24 passages: OBSERVED (line 33, 3d). The 20-passage cap: OD-2026-10-07-001 (excerpt-path file line 64). That a curator picks: a proposal. Adopted since in Q-R8PV-1 A (3.2). |
| 4 | "Whole-text storage opens up for 268 sources" (line 229) reads as an outcome | Partly fair: section 4 is headed "proposals, not specs", but the sentence reads as settled | Read "would open up, if the apply run goes as classed". The same line's "registration would add 87 sources" is now 86 (3.2). |
| 5 | "114 Backbone passages become readable in SHADOW and 173 show by title" (line 230) | Partly fair, as 4 | Read "would". After App Overwatch's rulings, counted by Library source: 285 passages, 115 readable, 170 by title (r8p-verification 3d table B, line 114). |
| 6 | Section 1 (lines 27-31): "all 980 non-PPBF seed sources are classed" and "stay `unknown`" read as settled outcomes | Mostly wrong: they describe this file's table 1, a research classification (OBSERVED), not app data | Read "classed in table 1" and "classed `unknown` in table 1". Overtaken for one row: the CDC 1998 MMWR report is `open_licence` under Q-R8P-2 A (3.2). |

### 3.2 Decided since the file (OBSERVED in `TO_BACKBONE.md`; decisions REPORTED as App Overwatch's)

- Q-R8P-1 A, Q-R8P-2 A (`open_licence` only where the public-domain statement is printed in the document itself, the CDC 1998 MMWR), Q-R8P-3 A, and the three readings in R8P section 2 confirmed (`TO_BACKBONE.md`:262-265, 2026-11-29T08:19Z; App Overwatch under OD-2026-10-10-007 ruling 3).
- Q-R8PV-1 A: the R8 build lane counts, registers and loads by Library source; ACSM 2021 registered once (86 sources to register, not 87); the curator picks 20 of ACSM's 24 distinct passages; the dry run is checked against r8p-verification 3d table B (:270).
- Not yet in OWNER_DECISIONS.md: App Overwatch lists the Q-R8P and Q-R8PV decisions among its owed records (`OVERWATCH-HANDOFF-LIVE.md`, UPDATE 2026-11-30T02:48Z). REPORTED.

## 4. What it could change in the app

Nothing; this corrects a research record. The R8 build lane takes its counts from r8p-verification 3d table B under Q-R8PV-1 A, not from this file's section 4.

## 5. Gaps

- Only the digest's six flags were checked; the four CSVs and the rest of the file were not re-reviewed.
- The CDC 1998 notice was not re-read here; flag 1 is labelled from the file's own wording.

## 6. Sources

- `findings/2026-11-29-r8p-rights-list-and-crosswalk.md` (sha256 `0ec61a98b5b46cdd…`), lines 27-33, 50, 65, 213, 229-230
- `findings/2026-11-29-r8p-verification.md` (sha256 `b39979937612f45c…`), line 114
- `findings/2026-11-28-private-research-excerpt-path.md`, line 64
- `findings/_digest/2026-11-29.md` (reviewer digest, job A)
- `C:\Users\jason\Documents\PPBF-overwatch\research\claude-research-project\INSTRUCTIONS.md` (OUTPUT)
- `C:\Users\jason\Documents\PPBF-overwatch\backbone-crossover\TO_BACKBONE.md` (App Overwatch's replies; line numbers in its version of 2026-11-30T02:27Z)
- `docs/current/OWNER_DECISIONS.md` at main `d5991766` (blob `14353833`, read through the GitHub API): index line OD-2026-11-29-002
- `C:\Users\jason\Documents\PPBF-overwatch\OVERWATCH-HANDOFF-LIVE.md`, UPDATE 2026-11-30T02:48Z
