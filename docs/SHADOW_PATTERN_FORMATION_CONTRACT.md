# SHADOW pattern formation contract

Status: **implementation-ready contract, unratified policy.** The algorithm is
implemented and tested at `apps/web/src/server/pilot/patterns/`. The
thresholds it applies are **not** ratified and are not shipped as defaults.

This document covers one algorithmic problem:

```
OBSERVATION
  -> PATTERN CANDIDATE
  -> PATTERN
  -> INTERVENTION
  -> HUMAN-REVIEWED OUTCOME
  -> VALIDATED ATHLETE LESSON
```

The goal is for SHADOW to learn from repeated coaching evidence without
letting one rep, one clip, one model output, or one thumbs-up become athlete
truth.

## 1. Semantic boundary

`pilot.shadow_decisions` is the **human-authorized organizational decision
lifecycle** (`shadowDecisions.ts`: recommendation -> decision -> outcome, each
transition carrying a `decided_by_account_id`).

PPBF's in-ring tactical vocabulary — score / reposition / reset / deny — is a
**different concept**. It shares no type with `shadow_decisions` and none with
this module. Nothing in `patterns/` models a tactical call.

## 2. What this module is, and is not

Pure deterministic TypeScript. No DDL, no queries, no HTTP routes, no
authorization changes, no schema migration. Wiring it to real data is a later,
separately-reviewed slice.

It is the **behavioural** sibling of `apps/web/src/server/pilot/formulas/`,
which owns the **numeric** ladder (`NumericObservation -> FormulaResult`). The
two share `ObservationSource` / `SourceQuality` / `ObservationSourceType` so
that "who saw this, and how well" means exactly one thing across SHADOW. They
deliberately do not share an observation type: a formula observation carries a
number and a unit; a behavioural observation carries a named behaviour and the
context it happened in.

Where it maps onto existing primitives rather than duplicating them:

| New concept | Existing primitive it maps onto |
|---|---|
| `ObservationSource`, `SourceQuality` | `formulas/types.ts` — reused verbatim, re-exported |
| `contextId` / session keying | `sessionScriptRuns.ts`, `formulas` `contextId` |
| `taskContextKey` | session script block / drill identity |
| `InterventionMatchState` | `shadow_decision_outcomes.match_state` (`match`/`partial`/`miss`/`confounded`) — reused verbatim |
| `PatternIntervention.decisionId` | `pilot.shadow_decisions.decision_id` |
| abstention-with-reason-code | `formulas` `ValidationReasonCode` / `unavailableReason` idiom |
| injected, version-stamped policy | `formulas/baseline.ts` `BaselinePolicy` |
| lesson -> methodology promotion | `shadowLibrary` human review queue (**not** automated here) |

## 3. The three properties that shape the design

**Abstention is a success.** `INSUFFICIENT_EVIDENCE`, `CONTINUE_OBSERVING`,
`SINGLE_CONTEXT_ONLY`, `ATTRIBUTION_UNRESOLVED`, `CONTESTED` and `RETIRED` are
correct outputs, not failures to compute. Sixteen of the seventeen scenarios in
the adversarial suite are expected to abstain.

**Evidence is a vector, not a score.** `PatternEvidenceSummary` reports counts
and sets — occurrences, distinct sessions, distinct task contexts, distinct
observers, distinct source types, constraint span, fatigue span, video
corroboration, human vs AI interpretation, counterexamples, span in days. There
is deliberately **no** scalar confidence or pattern score, because blending
those dimensions would require weights nobody has measured. A test asserts the
result object has no `score` or `confidence` property.

**The bar is injected, not invented.** `PatternFormationPolicy` is a required
input carrying `policyVersion`, `ratifiedByAccountId` and `ratifiedAt`. The
module ships **no default policy** — a test asserts no export matches
`/DEFAULT|STANDARD|RECOMMENDED/`. Every threshold is therefore attributable to
a named person, and a change of bar is a versioned event rather than a diff to
a constant. The full bar is stamped into each evaluation's `parameters`, so a
stored result records what it was judged against.

### The one place numbers are hard-coded, and why

`assertPatternFormationPolicy` refuses `minimumOccurrences`,
`minimumDistinctSessions` or `minimumDistinctTaskContexts` below **2**, and
`resolveState` hard-blocks a single occurrence regardless of policy.

These are not calibrated numbers. They are the arithmetic reading of
methodology already stated in prose: *"one dramatic event is not a pattern"*
and *"patterns should appear across more than one context before being locked
into an athlete overlay."* Both sentences mean "more than one", and "more than
one" is 2. A policy may set any bar at or above these floors; it may not set
one below, because that would let a single rep, a single day, or a single drill
become an athlete overlay.

**Nothing here claims 2 is the right bar.** It is the lowest bar that is not
self-evidently wrong. Choosing the real one is owner authority (§7).

**Owner sign-off still required on the floors themselves.** Under the Phase A
review bar ("no unapproved thresholds; any proposed value ships as a named,
versioned policy entry awaiting signature, not as live behavior"), these three
`2`s are the one place this module ships a number as live behavior. They only
ever make the system *more* conservative — they constrain which policies may be
ratified and can never promote anything — but they are still a number nobody
signed. Jason should either bless them explicitly or strike them, in which case
the floor becomes whatever the ratified policy says. Recorded as **§7.7**.

### Determinism: `asOf` is required, deliberately breaking idiom

`evaluatePatternCandidate` and `evaluateValidatedAthleteLesson` both **require**
a caller-supplied `asOf` and throw without one. This diverges from
`formulas/engine.ts`, whose `computedAt` defaults to `new Date()`.

The divergence is intentional. Recency is load-bearing here —
`NO_RECENT_EVIDENCE` is what retires a pattern about a child — so a verdict
stamped with a clock the caller never chose is one nobody can reproduce, and
re-running the same evidence tomorrow could silently retire a pattern that was
live today. Same inputs, same output, no exceptions. There is no clock, no
randomness and no I/O anywhere in this module's logic paths.

## 4. Epistemic states and precedence

| State | Meaning | Abstains |
|---|---|---|
| `INSUFFICIENT_EVIDENCE` | Nothing usable, or a single occurrence | yes |
| `CONTESTED` | Observers/video disagree, or counterexamples rival occurrences | yes |
| `ATTRIBUTION_UNRESOLVED` | May not be the athlete's failure | yes |
| `SINGLE_CONTEXT_ONLY` | Recurs, never outside one drill | yes |
| `RETIRED` | Was established; recent evidence no longer supports it | yes |
| `CONTINUE_OBSERVING` | Real signal, ratified bar not yet met | yes |
| `ESTABLISHED_IN_CONTEXT` | Meets the bar — emits a **proposal**, still human-gated | no |

Precedence, and why:

1. Did we see anything usable? → `INSUFFICIENT_EVIDENCE`
2. Do the sources agree it happened? → `CONTESTED`
3. Whose failure was it? → `ATTRIBUTION_UNRESOLVED`
4. Seen outside one drill? → `SINGLE_CONTEXT_ONLY`
5. Is a previously-held pattern still current? → `RETIRED`
6. Is the ratified bar met? → `CONTINUE_OBSERVING`
7. Otherwise → `ESTABLISHED_IN_CONTEXT`

"Did it happen" precedes "whose fault was it", because attributing an event two
observers cannot agree occurred is a category error. Context breadth precedes
staleness so a one-drill artefact is named as an artefact rather than as a
pattern that faded.

`humanReviewRequired` is the literal `true` on every evaluation; no code path
sets it false. `ESTABLISHED_IN_CONTEXT` yields a `PatternPromotionProposal`
whose `requiresHumanAuthorization` is the literal `true`.

## 5. Evidence dimensions actually implemented

Repeated occurrence · distinct sessions · distinct task contexts ·
controlled vs live constraint span · fatigue context span · observer diversity ·
source-type diversity · video corroboration (`computer_vision`) ·
human vs AI interpretation origin · counterexamples (count, ratio, recency,
breadth) · attribution target and ordinal certainty · recency against a
staleness horizon · observation span · transfer · retention.

Two decisions worth naming:

- **Counterexamples never widen diversity.** A counterexample in a third drill
  is evidence *against*; counting it toward `distinctTaskContexts` would make
  disagreement look like breadth.
- **Absence is not improvement.** Post-intervention improvement must be an
  actively recorded counterexample. Nobody may have been looking, the athlete
  may have been absent, and the drill may never have created the opportunity.
  Silence is not evidence of change.

Attribution certainty is **ordinal** (`stated` / `probable` / `uncertain`), not
a float. A coach can honestly say "I'm fairly sure the cue caused this" and
cannot honestly say "0.72"; storing an invented float would let downstream
arithmetic average and threshold a number nobody measured.

## 6. Existing-algorithm audit

Recorded, **not retuned**. Nothing in this branch changes any value below.

| # | Rule (current behaviour) | Location | Supporting evidence | Class | Data needed to improve |
|---|---|---|---|---|---|
| 1 | Quick/Heavy split at complexity `< 0.4` / `>= 0.6`; the 0.4–0.6 band defaults to Quick and flags override | `shadowClassifier.ts:13-14,194-208` | None found. Exported constants, unit tests pin the arithmetic, no calibration data | **heuristic** | Labelled corpus of requests with human "should this have been Heavy Bag" judgements; measure misroute rate at candidate cut points |
| 2 | Word-count buckets add 0.05 / 0.1 / 0.15 / 0.2 at <20 / <50 / <100 / else | `shadowClassifier.ts:47-53` | None found | **heuristic** | Correlation of message length with human-rated complexity |
| 3 | Each complexity keyword adds 0.05, capped at 0.3 (9 patterns) | `shadowClassifier.ts:56-69` | None found | **heuristic** | Per-keyword lift against human complexity ratings |
| 4 | High-risk topic match adds **0.6** — alone enough to force Heavy Bag (not for an athlete or a parent: OD-2026-11-21-004, Q-CHAT-1) | `shadowClassifier.ts:34-42,72-74` | Comment states intent ("elevated to Heavy Bag baseline"); the value is chosen to exceed the 0.6 gate | **policy** (safety escalation) | None — this is a deliberate fail-safe, not a measurement. Worth re-expressing as an explicit boolean escalation rather than a magic number that happens to clear a threshold |
| 5 | Role baseline adjustment: coach +0.15, admin/org_admin +0.1, platform_owner/staff +0.05, parent/board 0, athlete/volunteer −0.05 | `shadowClassifier.ts:79-92` | None found | **heuristic** | Per-role distribution of human-rated complexity |
| 6 | Classification `confidence` = `max(1 − complexity, 0.8)` for Quick, `min(complexity, 1.0)` for Heavy, `0.5` at the boundary | `shadowClassifier.ts:196-206` | None found. This number is *reported to users* | **heuristic** | Calibration study: does reported confidence predict misroute rate? Until then it is a restatement of `complexity`, not a confidence |
| 7 | Outcome→effectiveness map: thumbs_up 1.0, followed_advice 0.9, asked_followup 0.7, session_ended 0.5, ignored_advice 0.3, thumbs_down 0.1, escalated 0.0 | `shadowLearningLoop.ts:578-589` | None found. No test asserts any value in this map | **heuristic** | See **D6** — five of the seven values cannot originate from a current feedback submission; a stored one could still be scored. Whether those five scores ever ran in production is UNVERIFIED |
| 8 | Library proposal: effectiveness `>= 0.75` → promote, `< 0.4` → demote, else retain | `shadowLearningLoop.ts:388-393` | None found. **The code disagrees with the spec**: `SHADOW_ML_ARCHITECTURE_SPEC.md:455-458` specifies promote at `> 80` (0.80), demote at `< 30` (0.30), plus a 30–50 "add context markers" band the code has no equivalent for | **heuristic, spec-divergent** | Reconcile code and spec first — one of them is wrong and nobody has said which. Then measure human agree/override rate on proposals. See **D6**: a new rating cannot reach the `retain` band; a stored older signal could. Whether it ever ran is UNVERIFIED |
| 9 | Profile fact confidences: `engaged_topic_*` 0.8 (followed_advice) / 0.6, `prefers_deep_analysis` 0.75, `asks_follow_up_questions` 0.7 | `shadowLearningLoop.ts:345-374` | None found | **heuristic** | Written as truth into `remembered_facts` and never decayed (**D2**). From a new rating the `engaged_topic_*` ternary yields 0.6 and `asks_follow_up_questions` does not fire; a stored older signal could take either branch. Past production behavior is UNVERIFIED (**D6**) |
| 10 | Profile keeps the top **20** facts by confidence, pruning the rest | `shadowUserProfile.ts:93-96` | None found | **heuristic** | Prompt-budget measurement; also: pruning by confidence silently deletes low-confidence *disconfirming* facts |
| 11 | Effectiveness category→score: improved 1, neutral 0.5, degraded 0, unknown **null** | `shadowMetrics.ts:42-47` | `unknown → null` is correct and deliberate (no fake zero) | **heuristic** (the 0.5) / **sound** (the null) | Same as #7 |
| 12 | Evidence tier: `VERIFIED EVIDENCE` + `authority_tier <= 2` + boxing-specific → PROVEN; `<= 3` → EMERGING; contested/hypothesis/interpretation → EXPERIMENTAL | `shadowEvidenceTier.ts:64-104` | **Yes** — `EVIDENCE_TIER_SPEC.md`, and the comment records verification against the real 1,193-chunk corpus producing the spec's section 4 distribution (122/821/195/55 since 2026-09-29, graded on each claim's source-row tier as runtime is; it read 115/796/227/55 graded on the chunk-metadata copy before) | **policy, corpus-verified** | Best-evidenced rule in the SHADOW surface. Leave alone |
| 13 | Multi-citation responses graded by the citation with the best grade of its own (`selectStrongestEvidence`; `EVIDENCE_CLASS_RANK` then authority tier break ties), the other grades shown as "Also cites" (`alsoCitedTiers`) | `shadowEvidenceTier.ts`, `selectStrongestEvidence` / `alsoCitedTiers` | Comment explicitly flags this as a **design decision** the spec left open; best grade per audit item 11 (Jason's ruling A, 2026-10-17). It used to pick by class rank alone, which could name a citation grading below another one | **policy (declared)** | Whether "best citation carries the tier" matches reviewer judgement on mixed-quality responses |
| 14 | Evidence bundle caps: 4 items, 900 chars/excerpt, 3,200 chars/bundle | `shadowEvidence.ts:8-10` | None found | **heuristic** (prompt budget) | Retrieval recall vs token cost |
| 15 | Provisional recommendations expire after **72h** | `shadowRecommendations.ts:22` | None found; the lazy-expiry-on-read design is well reasoned | **policy** | Observed coach response latency |
| 16 | Personal baseline: window 8–12, `minimumHistory` **4** (literal type), `adequateHistory` 8–window | `formulas/baseline.ts:13-19,78-119` | Spec-derived; **injected and version-stamped**, validated not hard-coded | **policy, injected** | The model the new `patterns/` policy follows |
| 17 | Smallest worthwhile change: `0.2 × between-athlete SD`, `0.3 × within-athlete CV` | `formulas/primitives.ts:132-158` | Standard sports-science constants (Hopkins) | **empirically calibrated (external literature)** | Cite the source in-code; otherwise leave alone |
| 18 | Formula confidence: `invalid/insufficient/unsupported → INSUFFICIENT`; worst source quality `low` → LOW; `moderate`/fallback/warning → MODERATE; else HIGH | `formulas/engine.ts:73-92` | Rule is structural (derived from validation state and source quality), not a magic number | **sound** | — |

### Algorithmic debt discovered

**D1 — The knowledge ladder is currently a string match.**
`getShadowKnowledgeProjection` (`shadowReadModels.ts:473-514`) assigns
`'Observation' | 'Pattern' | 'Finding' | 'Validated Lesson'` by
substring-matching audit **event names** (`includes('PATTERN')`,
`includes('FINDING')`), and labels anything whose review state is
`approved`/`promoted` a **"Validated Lesson"**. No evidence, no counterexample
check, no attribution, no transfer or retention is consulted. This is the exact
surface the new module exists to give a real basis, and the highest-value place
to wire it in next.
*Status 2026-10-18 (lane L49): the labels are gone, half CLOSED. Every
projected event is now an Observation (the 'Validated Lesson' label had already
gone); the Pattern and Finding streams stay empty until the evaluator feeds
them (N1's other half, not built).*

**D2 — Profile facts never decay and never supersede.** `upsertRememberedFact`
writes a confidence and an `updatedAt` and nothing ever revisits either.
"Athlete overlays change as evidence changes" is not currently implemented for
`remembered_facts`.

**D3 — Reported `confidence` is a restatement of `complexity`.** Audit item #6:
users see a number that measures nothing independent.

**D4 — `asked_followup` counts as a positive learning signal** (#7). A
follow-up question is at least as plausibly a sign the first answer was
inadequate.

**D6 — A new rating cannot reach most of the learning loop, and that changes
what the reachable part means.** The only originator of a new outcome signal is
`app/api/pilot/shadow/feedback/route.ts:152`:

```ts
const outcomeSignal = body.helpful ? 'thumbs_up' : 'thumbs_down';
```

The client sends a boolean; the server derives exactly two of the seven
`OutcomeSignal` values. No current code originates `followed_advice`,
`asked_followup`, `session_ended`, `ignored_advice` or `escalated_to_human`.
Approval replay is the one path that can still process an inactive value: the
review PATCH (`feedback/route.ts:338-349`, whose query in
`shadowFeedback.ts:359-362` accepts all seven) passes an eligible row's stored
signal back into the learning loop, where it can be scored and stored again. An
ordinary POST submit or retry cannot: it overwrites a pending, editable rating's
stored signal with the new thumbs signal before scoring
(`shadowFeedback.ts:155-160`), and a resolved rating skips POST learning
(`feedback/route.ts:181-183`). Whether any stored row holds an inactive value is
UNVERIFIED.

Consequences for new ratings, none of them visible from reading
`shadowLearningLoop.ts` alone:

- A new rating scores only **1.0 or 0.1**.
- A new rating cannot land in the `retain` band (`0.4 <= score < 0.75`). When a library proposal is generated (it needs metrics recorded and the `auto_library_updates` unlock), a new thumbs rating can produce only `promote` or `demote`.
- `outcomeToCategory` does not yield `neutral` for a new rating, so `positiveOutcomeRate` (`shadowMetrics.ts:145`) from new ratings is a binary thumbs split, not a three-way effectiveness measure.
- The `engaged_topic_*` confidence ternary yields **0.6**; a new rating does not take the 0.8 branch.
- A new rating does not fire `asks_follow_up_questions`.

Whether the other branches ever ran in production is UNVERIFIED. The audited
thresholds in rows 7–9 are uncalibrated, and new ratings do not exercise most
of them. Calibrating them is meaningless until the feedback surface emits more
than a boolean.

*Status 2026-12-22 (SHADOW D10 A, build item 22): `followed_advice`,
`ignored_advice`, `asked_followup`, `session_ended` and `escalated_to_human` are
documented as INACTIVE: no current code originates them
(`ACTIVE_OUTCOME_SIGNALS` in `shadowLearningLoop.ts` lists the two it does).
Nothing is removed and no score or stored row changes.*

*History: before commit `6cc61a590` (2026-07-24) the feedback route accepted a
client-supplied, unvalidated `outcome_signal` and passed it to the learning
loop. It did not write the value to
`shadow_feedback.outcome_signal`. That loop could write any value to
`shadow_learning_events.outcome_signal`. Only negative signals (`thumbs_down`,
`escalated_to_human`, plus `ignored_advice` and `session_ended` when aggressive
mode was unlocked) could also reach Library review flags and research
requirements; `followed_advice` and `asked_followup` could reach only
`shadow_learning_events` as raw values. Whether any such row exists, or that
code ran in production, is UNVERIFIED.*

*Later removal (not done): a read-only production row count first, then a
separate reviewed change. The count covers `shadow_feedback.outcome_signal`,
`shadow_learning_events.outcome_signal`, `outcome_signal` and
`latest_outcome_signal` on `shadow_library_review_flags`, and on
`shadow_research_requirements` `metadata.outcome`, `research_requirement` and
`evidence_label`. A matching research row is not proof of feedback: the
research-requirements route and `shadowResearch.ts` accept caller-supplied
`metadata.outcome`, and creation accepts caller-supplied text. Later upserts can
overwrite a flag's signal columns, so a zero there proves nothing.
`shadow_recommendation_effectiveness` (scores and categories) and
`shadow_user_profiles` (remembered facts such as `asks_follow_up_questions`,
and their weights) can hold derived traces; removal does not modify them
automatically. A thumbs-up is never read as advice followed or advice that
worked.*

**D7 — Three inconsistent definitions of "a positive outcome"** inside one
file: `shadowLearningLoop.ts:172` (`thumbs_up`, `followed_advice`,
`asked_followup`), `:592` (`asked_followup` is **neutral**, not improved), and
`:303` (`thumbs_up` only). The same signal is positive for fact extraction and
neutral for metrics.

**D8 — `learning-${Date.now()}` defeats idempotency.**
`shadowLearningLoop.ts:474` falls back to a timestamped source-entity id when
`messageId` is blank. `createShadowResearchRequirement` is unique on
`(org, event, entity_type, entity_id)`, so every retry mints a new requirement
row instead of colliding with the existing one.

**D9 — `human_review_required` is written two different ways for the same
approval.** `shadowLearningLoop.ts:157` parameterizes it
(`verificationState !== 'human_reviewed'`, so `false` once approved), while
`:543` writes the literal `true` into `shadow_learning_events` in the same
call. No test asserts the column. One of the two is wrong.

**D10 — CLOSED: the medical gate was armed by the client.** Decided and fixed in
`ed3637e2` (merged by #362, 2026-08-15): the flag is gone from both route contracts,
and `assertMedicalStatusAllowsRecommendation` now runs on every recommendation and
decision write (`shadowRecommendations.ts:101`, `shadowDecisions.ts:48`). The finding
as filed follows.

`assertMedicalStatusAllowsRecommendation` is the fail-closed guard that blocks
medically sensitive recommendations and decisions unless the athlete has an
explicit `cleared` status. It runs only when the caller sets
`isMedicallySensitive: true`, and that flag is taken **verbatim from the HTTP
request body** with a type check and nothing else:

- `app/api/pilot/shadow/decisions/route.ts:57,73`
- `app/api/pilot/shadow/recommendations/route.ts:73,90`

Nothing on the server infers sensitivity from `decisionText` or
`expectedOutcome`. A client that omits the flag skips the gate entirely, even
for a decision whose text is about return-to-play or sparring clearance.
`shadowRecommendations.test.ts:173-187` pins the not-flagged path as
*intentional*, so this is a deliberate design whose consequence may not have
been intended.

Worth noting: the repo already contains the detector this would need —
`HIGH_RISK_MESSAGE_PATTERNS` (`shadowClassifier.ts:34-42`) matches concussion,
medical clearance, return-to-play, surgery, prescription, weight cut, and
mental-health vocabulary. It is simply not wired to this gate.

**Not changed in this branch.** Medical/safeguarding policy is explicitly out
of scope for this sprint. Flagging for owner decision (§7.6).

**D11 — The classifier's stated rationale does not describe its rule.**
`shadowClassifier.ts:48` says *"Quick queries are typically < 100 chars,
complex ones > 300"*, but line 47 counts **words**
(`message.split(/\s+/).length`), and the buckets are 20/50/100 words. Anyone
tuning the buckets against the comment would be tuning against a unit that
isn't there.

**D12 — Topic detection is first-match-wins and the order is load-bearing.**
`shadowClassifier.ts:104-119` tests `recovery` (`/recover|rest|sleep|.../`)
*before* `medical`, so "concussion recovery protocols" classifies as
`recovery`, not `medical`. `shadowClassifier.test.ts:27` accommodates this by
accepting any of `['medical','recovery','safety']` rather than asserting one.
The ordering has no stated justification.

**D13 — Effectiveness is stored 0–1 and specified 0–100.** The DB column is
`numeric(4,3)`; `SHADOW_ML_ARCHITECTURE_SPEC.md:467,1545` defines
`effectiveness_score` as 0–100 with a `> 75` target at :1510;
`app/api/pilot/shadow/metrics/route.ts:147-150` multiplies by 100 at the API
boundary to reconcile them. Two scales, one name.

**D14 — `MANUAL_OVERRIDE_ROLES` is duplicated as an inline literal.**
`shadowRoleSets.ts:64-69` defines the canonical set, and its own header warns
that copy-pasted role lists are how `platform_owner` previously got locked out
of routes. `shadowClassifier.ts:155` and `:207` each inline the disjunction
instead of importing it.

**D5 — Two unrelated meanings of "evidence" in one namespace.**
`shadowEvidence.ts` is Library/RAG citation evidence; the new module is
coaching-observation evidence. They are genuinely different things. The new
module is namespaced under `patterns/` to keep them apart, but the collision is
a live source of confusion when reading the tree.

## 7. What needs Jason/owner authority

1. **Ratify a `PatternFormationPolicy`.** Nothing can promote until one exists.
   The floors of 2 are a lower bound, not a recommendation.
2. **Ratify an `AthleteLessonPolicy`** — transfer contexts, retention window,
   retention observation count.
3. **Decide whether `requireVideoCorroboration` is on for any behaviour class.**
4. **Decide who may ratify.** The type requires an account id; the
   authorization rule for *which* accounts is not modelled here.
5. **Decide the athlete-overlay write path.** This module proposes; nothing
   currently consumes the proposal, deliberately.
7. **Bless or strike the three `2` floors** in `assertPatternFormationPolicy`
   (§3). They are the only number this module ships as live behavior.
6. **D10 — CLOSED by `ed3637e2` (#362).** The guard now runs on every recommendation and
   decision write, and the flag is gone (see D10 in §6). As filed: *decide whether the medical gate should stay
   client-armed.* Not a
   pattern-formation question, but it surfaced during this audit and is the
   highest-severity item found. The options are: keep the current explicit-flag
   design; add server-side inference using the existing
   `HIGH_RISK_MESSAGE_PATTERNS`; or require the flag to be present rather than
   optional. This is a safeguarding decision and was deliberately left
   untouched.

## 8. Deterministic vs LLM-proposable

**Must stay deterministic:** admission and scope checks; every count in the
evidence vector; observer-disagreement and video-contradiction detection;
counterexample ratios; all policy comparisons; state resolution; transfer and
retention; every `humanReviewRequired` / `requiresHumanAuthorization` /
`generalizableToMethodology` value.

**An LLM may propose, for human confirmation:** candidate `behaviourKey`
phrasings (behaviour, not personality); a draft `attribution.target` and
`note`; clustering of raw coach notes into candidate behaviours; natural-language
summaries of an evaluation. Every one of these enters as
`interpretation: 'ai_proposed'`, and under `requireHumanObservation` a candidate
evidenced only by AI-proposed observations can never leave abstention.

**Never LLM:** the promotion decision, the outcome match state, the lesson
validation, and any generalization to methodology.

## 9. Evaluation harness

`apps/web/src/server/pilot/patterns/**/*.test.ts` — 180 tests in 13 suites at
`bbf299fe` (2026-09-28), including the `patterns/inference/` layer this document
does not describe; all passing, no database required. (66 tests in 4 suites when
this was written.)

Adversarial scenarios covered: one bad rep · one spectacular success ·
counterexamples only · repeated in exactly one drill · genuinely repeated
across contexts · fatigue-only breakdown · behaviour disappears when the task is
simplified · coach cue drift · partner role failure · evenly split attribution ·
two coaches disagree · video disagrees with the coach · older pattern no longer
appears · counterevidence after formation · AI-only evidence · single observer ·
controlled-only exposure · intervention that improves the drill but does not
transfer · intervention that transfers and retains · unauthorized intervention ·
unreviewed outcome · confounded outcome · missed outcome · post-intervention
regression · retention not yet testable vs tested and absent.

## 10. What remains unvalidated

- No policy is ratified, so nothing has been run against real athlete data.
- Nothing persists. There is no reader, no writer, and no route.
- `behaviourKey` has no controlled vocabulary; "behaviour not personality" is
  stated in the contract and enforced by review, not by the type system.
- The staleness horizon and retention window are shapes, not measured values.
- Observer-disagreement detection assumes two observers logging the same
  `sessionId` + `taskContextKey`. Whether coaches will actually log that way is
  unknown and is the main real-world risk to the `CONTESTED` path.

## 11. Recommended next algorithm sprint

In priority order. Each is independently shippable.

**N1 — Give D1 a real basis (highest value).** Replace the event-name substring
match in `getShadowKnowledgeProjection` with the epistemic state from
`evaluatePatternCandidate`. This is the change that makes the whole ladder
mean something in the UI. It needs a persistence slice first (N2), or an
interim read-through that computes on the fly for a small candidate set.

**N2 — Persistence, read-only first.** A `behaviour_observations` table and a
candidate-evaluation snapshot table, following
`shadow_formula_baseline_snapshots`' immutable-snapshot-keyed-by-calculation-key
pattern (`formulas/baseline.ts`). Write observations before anything reads
them; do not build the writer and the reader in one PR.

**N3 — Capture path.** Observations have to come from somewhere. The natural
source is the existing session-script run surface plus `data_collection_requests`
(`assessmentProtocols.ts`), which already models "go and capture this". The
open design question is how a coach records `taskConstraint`, `fatigueContext`
and `attribution` without adding four fields to every tap.

**N4 — Fix the feedback surface, then calibrate (D6).** Emitting more than a
boolean is a precondition for any calibration of rows 7–9. Until then, do not
tune those numbers — there is nothing to tune against.

**N5 — Athlete overlay supersession (D2).** `remembered_facts` needs decay or
supersession before "overlays change as evidence changes" is true anywhere in
the system. The `RETIRED` state in this module is the behavioural half of that
idea; the profile half does not exist yet.

**N6 — Behaviour vocabulary.** `behaviourKey` is currently free text. A
controlled vocabulary, ideally derived from the drill library's existing
taxonomy, would let counterexamples and occurrences reliably meet on the same
key — which is what the whole counter-evidence path depends on.

Explicitly **not** recommended next: tuning any existing threshold in §6.
Nothing in the audit produced the data required to move one honestly.

## 12. Audit coverage limit

The §6 audit is **partial and honest about it**. Twelve SHADOW areas were
mapped; seven completed. Five did not run to completion (session limit), so
these areas are **not** covered by §6 and may hold further heuristics:

- `shadowProfiling` / `shadowUserProfile` fact-confidence constants
- `shadowLibrary` promote/demote pipeline thresholds
- `assessmentProtocols` / `sessionScripts` / `sessionScriptRuns` (the observation substrate)
- `shadowFeedback` / `shadowNearMisses` / `shadowFilmStudy` (observation sources)
- `pilot.shadow_*` schema and the guardrails/authority documents

Everything asserted in §6 and D1–D14 was verified first-hand against current
source before being written down. Nothing was accepted on an agent's report
alone. The gap above is a coverage gap, not an accuracy claim — re-running the
audit over those five areas is cheap and is the honest completion of §6.

### 12.1 Five-area threshold audit (2026-12-20)

This section fills part of the gap above for the five areas listed there. It is
a report only: nothing was retuned, and no number below is a recommendation.
Every constant and location was read at main `76556ff` on 2026-12-20. The
design and classes come from the SHADOW algorithm lane's reviewed audit
(Item 4, reviewed by ChatGPT in 13 objections on 2026-12-19), corrected where
the code differs.

Classes: **RP** ratified policy; **UH** uncalibrated decision heuristic;
**BF** benchmark-fitted heuristic; **EV** empirically validated threshold;
**OL** operational resource limit; **DC** derived implementation constraint.
No audited constant is established as EV.

| Area | Constant (location) | Class | Safety | Note or data needed |
|---|---|---|---|---|
| 1 | `FACT_INCLUSION_WEIGHT` 0.6, `FACT_TIER_WEIGHT` 0.7 (`shadowProfiling.ts:14, 26`); completeness +0.5 / +0.5 (`:135-136`); `shadowUserProfile.ts:10` says "A HAND-PICKED HEURISTIC WEIGHT. NOT A PROBABILITY, NOT A CONFIDENCE." | UH | yes | no automatic time decay and no evidence-driven supersession of facts, minors' included (open design D2); a person can already correct, replace or forget a fact (`shadowUserProfile.ts:141-175, 209-235`); audit downstream consumers |
| 2 | `SEMANTIC_SCORE_FLOOR` 0.15 (`shadowLibrary.ts:39`) | UH | moderate | needs a human-labelled relevance set |
| 2 | `SEMANTIC_RELEVANCE_BAR` 0.3 (`:50`) | UH | yes | decides what answers can cite |
| 2 | `SEMANTIC_HIGH_CONFIDENCE` 0.5; `KEYWORD_RELEVANCE_BAR` 0.6; `KEYWORD_HIGH_CONFIDENCE` 0.8 (`:51-53`) | UH | moderate | display labels already say "close/partial match" |
| 2 | `SEMANTIC_CANDIDATE_BATCH_SIZE` 500 (`:57`) | OL | low | |
| 2 | `SEMANTIC_MAX_CHUNKS_PER_SOURCE` 1 (`:67`) | BF | yes | chosen from a cached benchmark with an AI-judged key (GPU-RETRIEVAL-BENCHMARK-2026-10-18, `:59-66`); the comment records that it decides whether a concussion removal-from-play passage reaches the delivered results |
| 2 | `SCORE_GAP_TOP_K` 10; `SEMANTIC_GAP_BAR` 0.049 for `text-embedding-3-small` (`:1721, 1731-1732`) | BF | yes | fitted in study SHADOW-NO-ANSWER-2026-10-22 on synthetic questions with an AI-judged key (`:1723`); not validated on real searches |
| 2 | Non-owned excerpt budget: 20 chunks / 30,000 characters per source (`:1302-1303`) | RP (rights, OD-2026-10-05-024 item 7) | low | |
| 2 | Evidence bundle: 4 items and 900 characters each (`shadowEvidence.ts:15-16`) | OL | moderate | design and resource limits |
| 2 | Evidence bundle total 3,600 characters (`shadowEvidence.ts:21`) | DC | moderate | derived: the bundle must hold every item's full excerpt (pinned by `shadowEvidence.test.ts`) |
| 2 | Learning-loop literals 0.8 / 0.6 / 0.75 / 0.7 (`shadowLearningLoop.ts:785, 794, 803`); the file says at `:762` "THESE NUMBERS ARE NOT CONFIDENCES" | UH | moderate | must not promote knowledge or validate lessons; library changes already go to human review |
| 2 | Effectiveness bands: promote at 0.75 or more, below 0.4 (`:836-838`) | UH | moderate | same |
| 2 | Outcome-signal scores: thumbs_up 1.0, followed_advice 0.9, asked_followup 0.7, session_ended 0.5, ignored_advice 0.3, thumbs_down 0.1, escalated_to_human 0.0, default 0.5 (`:1031-1040`) | UH | moderate | new submissions send only thumbs_up or thumbs_down (`app/api/pilot/shadow/feedback/route.ts:152`), so new feedback produces only 1.0 and 0.1. Stored feedback is read with all seven signals (`shadowFeedback.ts:359-362`), so the other scores can be reached from rows stored another way; whether any exist is UNVERIFIED. Repo reachability check done 2026-12-22 (D10 A): no current code originates the other five, which are INACTIVE (see D6). Remove nothing until a read-only production row count, and then only in a separate reviewed PR |
| 3 | `SESSION_RUN_IDLE_LIMIT_SECONDS` 3 h (`sessionScriptRuns.ts:178`) | OL | moderate | settling an idle run also closes its open sampled observation windows (`:171-177`), so it bounds what evidence is collected, not only resources |
| 3 | `SWEEP_FAILURE_LOG_INTERVAL_MS` 60 s (`sessionScriptRuns.ts:344`) | OL | low | no other top-level numeric constants in `assessmentProtocols.ts` or `sessionScripts.ts`; inline literals not audited |
| 4 | Film study live sampling: frame interval 2 s; at most 90 frames per job (`shadowFilmStudy.ts:28-29`) | OL / UH | yes | footage left out of the sample stays missing evidence, never evidence that something did not happen |
| 4 | Film study alternative strategies: thumbnail window 60 frames; 3 x 3 tiles; scene threshold 30% (`:141-144`) | UH (diagnostic only) | low | they power only the diagnostic until the owner picks a strategy on #103 (`:127-131`); they do not control live sampling |
| 4 | The feedback route emits only thumbs_up or thumbs_down (`feedback/route.ts:152`) | structural gap | low | D10 A (2026-12-22): the other five signals are documented as inactive; removal waits for a read-only production row count and a separate reviewed PR |
| 4 | Near misses (`shadowNearMisses.ts`) | none at top level | | no top-level numeric constants; inline literals not audited |
| 5 | Human-review allowance: `safety_review` 3 per hour and `safety_review_critical` 3 per hour per account (`shadowRateLimit.ts:119-138`, values at `:136-137`; OD-2026-09-30-005, OD-2026-10-01-006; deliberately not tunable by environment) | RP | yes | when exhausted, the review row is not written and only a server log line records it (`shadowJobProcessor.ts:369-382`). Ruled to change by overflow B, recorded as OD-2026-12-20-002 in #2916 (not yet merged) |
| 5 | `BOARD_MINIMUM_COHORT_SIZE` 5 (`boardSummary.ts:5`; `ORGANIZATION_ROLE_MODEL.md:109-113`) | RP | yes | audit overlapping filters, repeated queries and report differencing, with no change to the minimum |
| 5 | The minor rule (owner ruling) | RP | yes | |
| 5 | Knowledge projection default limit 100 events (`shadowReadModels.ts:1159`) | OL (display only) | low | the tier engine does not read this stream |

**Still owed** (the reviewed audit's objections 10 and 11): inline comparisons;
SQL defaults, constraints and functions; numbers inside prompts; environment and
config defaults; job timeouts, retries and caches; confidence rounding;
pagination and truncation; missing-data defaults; seeded policy and fallbacks;
test fixtures. For every number, also record its downstream consumers, its
missing-data behaviour, its provenance, its ratification status, and whether
crossing it changes what is shown or triggers an action.

**Calibration plans, which change no number without ratification:** for the
relevance bars, de-identified pilot searches with independent human judgments
(relevant, irrelevant, ambiguous, unanswerable, youth/adult and contradiction
cases), replayed offline with false accepts and false rejects measured
separately; for the review allowance, demand, queue depth, wait time,
suppressed rows, reviewer availability and peaks, replayed offline. Results go
to the owner.
