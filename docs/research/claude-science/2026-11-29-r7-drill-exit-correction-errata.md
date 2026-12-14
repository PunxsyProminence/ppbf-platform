STATUS: NOT APP SOURCE — research for Jason's review
TOPIC: Errata for 2026-11-28-drill-exit-conditions-and-correction-paths.md (R7): the reviewer digest's nine flags, checked, and what has been decided since
DATE: 2026-11-29
ASKED BY: Jason (OW37-01 "A", 2026-11-29, thread PPBF Overwatch 37: errata for the five findings files behind the R7, PL2 and R8 lanes)

## 1. Answer

- Read the R7 file with this list. Its unlabelled counts are right: re-run here on the seed CSV at main `d5991766`, they match.
- Of the digest's nine flags, three are fair, five are partly fair and one is mostly wrong. Corrections below add labels and transfer notes; no number changes.
- One wording fix matters for the R7 lane: "160" counts contact or youth drills with no exit condition, inside a group of 166.
- All five R7 questions are settled since (OD-2026-11-29-002), so no correction changes a ruling.

## 2. Recommendation

- **A (Recommended): keep the R7 file as written and read it with this errata.** Its hash (sha256 `d4100cd3659a4fa5…`) matches the one the reviewer digest checked, and lane briefs may cite it by that hash.
- B: replace it with a corrected copy. That breaks the hashed record the digest and the lane briefs rely on.

## 3. Findings

### 3.1 The digest's flags (`_digest/2026-11-29.md` lines 6-22), each checked against the file (sha256 `d4100cd3659a4fa5…`, unchanged)

| # | Flag | Verdict | Correction |
|---|---|---|---|
| 1 | Q4 (line 44): "6 of the 17 exit conditions already written" use "exit" as an escape; no source or label | Fair | Re-run at main `d5991766`: 17 drills have an exit condition and 6 of them contain "exit" (`drl_3b1ec1fb7207bc`, `drl_81950b7109357f`, `drl_cff7d38654e1ca`, `drl_d19b5fad4e54b0`, `drl_dcc881eb38f12e`, `drl_e90c6f58aa44eb`). Count OBSERVED; that all six mean leaving an exchange (e.g. "athlete exits before posture fails") is INFERRED from their wording. |
| 2 | Section 1 Answer bullets (lines 10-14) carry no label | Fair | Line 10: OBSERVED (3.1). Lines 11-12: INFERRED (from 3.3-3.5 and the 3.7 template). Line 13: a recommendation (option A), not a finding. Line 14: OBSERVED (3.3 searches) and INFERRED. |
| 3 | Q2 and option C counts (166, 160, 22 drills) have no source or label, and the two contact/youth figures do not match | Partly fair: unlabelled, but both figures are right; they measure different things | Re-run at main `d5991766`, OBSERVED: 166 = drills at conditioned, controlled or open sparring (92) or linked to a youth stage Y1-Y5 or youth class material (95), less 21 in both. Of the 166, 160 have no exit condition, 159 no correction path, 161 lack at least one. 22 = warm-up 11 + cool-down 8 + mobility 3 (3.1 table). Read option C (line 22) as "the 160 contact or youth drills with no exit condition". |
| 4 | "Fill them with AI drafts built from each drill's own text…" (line 13) is phrased as an instruction | Fair | Read as "Proposed (option A): …". Settled since: R7 Q1 A (3.2). |
| 5 | "The 19 owner-written values stay as written" and "never unlocks more contact" read as fixed rules | Partly fair: line 144 marks the first INFERRED; line 11 states the second as fact | Read both as proposed draft rules (3.7 template) for the lane's reviewers and coaches to keep or change. INFERRED. |
| 6 | "Suggested fill order… a scope call for Overwatch" (line 25) reads as a settled plan | Mostly wrong: the line says "Suggested" and ends INFERRED | None. The order is App Overwatch's, in the lane brief. |
| 7 | Section 1 "held on two separate days" and the field structure are not marked as non-boxing evidence | Partly fair: line 14 says the evidence comes mostly from other sports or lab tasks and no boxing study tests either field; line 119 says "two" is a convention. Line 11 itself has no tag | Read line 11 with: transferred from lab and other-sport studies, plus England Boxing coach education (boxing-specific, expert guidance); "two" is a convention, not a finding (3.3). |
| 8 | Youth "start easier, hold a higher success rate" rests on non-boxing child studies | Partly fair: line 138 tags each source (taekwondo ages 10-15, partly transferable; dart-throwing RCT, children 9-10, not boxing) and marks the conclusion INFERRED, but the conclusion carries no transfer tag | Read line 138's conclusion as transferred; no boxing youth study was found (3.3, A1-069). The digest's "ADHD-inclusive" detail is not in the R7 file and was not traced here. |
| 9 | Conditioning load rules come from ACSM adult and general youth statements | Partly fair: line 140 tags the sources (adults; not boxing; AAP, ASCA and BWL REPORTED) but not the conclusion | Read line 140's conclusion as transferred from adult resistance-training and general youth guidance; not boxing. |

### 3.2 Decided since the file (OBSERVED in the sources named)

- R7 Q1 A and Q2 A applied on Jason's OW36-02 words; Q4 A in his words ("Move on when" / "If it breaks", stored names unchanged); Q3 A and Q5 A adopted by App Overwatch as the lane's calls (`TO_BACKBONE.md`:248-251, 2026-11-29T06:20Z).
- Recorded as OD-2026-11-29-002, "The 14 research questions from R7, PL2, R8 and PL1 are settled…" (index line at main `d5991766`; row status RECONSTRUCTED).
- The R7 lane has not started; App Overwatch's summary lists it as ready, brief not written (`OVERWATCH-HANDOFF-LIVE.md`, UPDATE 2026-11-30T02:48Z). REPORTED.

## 4. What it could change in the app

Nothing directly; this corrects a research record. Proposal for the R7 lane brief (App Overwatch's): if it sizes the contact and youth group, use 166 drills, of which 160 have no exit condition and 159 no correction path.

## 5. Gaps

- Only the digest's nine flags were checked; the rest of the R7 file was not re-reviewed.
- Repo line numbers in the R7 file are at `9b447f44` and were not re-checked at `d5991766`. The seed CSV is the same file in the research mirror (commit `7d9b6ce4`; its checkout has CRLF line endings, raw git blob `64f8db8d`, and `7a818c9d` once normalised to LF) and at main `d5991766` (blob `7a818c9d`); the R7 file's own count at `9b447f44` was not re-run at that SHA.
- The digest's "ADHD-inclusive" note was not traced to a source.

## 6. Sources

- `findings/2026-11-28-drill-exit-conditions-and-correction-paths.md` (sha256 `d4100cd3659a4fa5…`), lines 10-14, 22, 25, 34, 44, 119, 138, 140, 144
- `apps/web/seed-data/drill-library/seed_drill_library.csv` at main `d5991766` (blob `7a818c9d`; columns `exit_condition`, `correction_path`, `contact_level`, `stage_keys`, `content_class`, `category`)
- `findings/_digest/2026-11-29.md` (reviewer digest, job A)
- `C:\Users\jason\Documents\PPBF-overwatch\research\claude-research-project\INSTRUCTIONS.md` (OUTPUT)
- `C:\Users\jason\Documents\PPBF-overwatch\backbone-crossover\TO_BACKBONE.md` (App Overwatch's replies; line numbers in its version of 2026-11-30T02:27Z)
- `docs/current/OWNER_DECISIONS.md` at main `d5991766` (blob `14353833`, read through the GitHub API): index line OD-2026-11-29-002
- `C:\Users\jason\Documents\PPBF-overwatch\OVERWATCH-HANDOFF-LIVE.md`, UPDATE 2026-11-30T02:48Z
