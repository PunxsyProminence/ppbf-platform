STATUS: (the live STATUS line is line 1 of the PR body)

Overwatch: GO on PR a, Q1 A with conditions (#2545, 2026-12-10 20:41Z). Q2 (contract bump, `shadowJobQueue.ts`) posted 20:52Z, open.

# SHADOW-1, PR a plan: Heavy Bag background history, Quick answer honoured, labelling mode ends on a lost audit row

```text
SESSION: SHADOW-1 PR a (claude/modest-galileo-eymjwx)
MIGRATIONS: NONE
STACKED ON: NONE
CONTESTED: NONE (open PRs #2544, #2543, #2542, #2541, #2479, #2408, #2364 checked with gh api on 2026-12-10: none changes or names a file below)
SCOPE: App Overwatch lane brief SHADOW-1 of 2026-12-10, PR a (17E-F2, 17E-F6, 17H-X1), from the outside review's training-with-SHADOW round (REVIEW-3P, 2026-12-10)
```

Base: origin/main `458a0286`. All paths are under `apps/web/`. OBSERVED = read in code at `458a0286`, file:line; not run unless a test is named.

Rulings checked (`docs/current/OWNER_DECISIONS.md` on `458a0286`, searched "Heavy Bag", "quick answer", "Quick Round", "labelling mode", "logout", "decision outcome", "17E", "17H", "14A-F5"):
- **Q-CHAT-1** (OWNER_DECISIONS.md:3880, *"quick round with the option to go heavy"*). This plan honours an explicit Quick choice; it does not change what athletes and parents are offered (their routing is not this lane's).
- **Stored job payloads, 2026-09-26** (OWNER_DECISIONS.md:18637-18660): the background path stores the assembled context in `pilot.shadow_jobs` and the worker answers from it. 17E-F2 adds the user's own earlier turns to that row; see Q1.
- **OD-2026-10-03-001 H5/H8 and PUNCH-1 4b** (OWNER_DECISIONS.md:760, 14268-14298): ending labelling mode signs the tablet out. Kept; this plan makes the sign-out happen when the audit write fails.
- No ruling found that a failed audit write may withhold a sign-out, or that a background Heavy Bag answer should ignore the conversation.

## Findings, confirmed at origin/main 458a0286

**17E-F2, background Heavy Bag loses the conversation. CONFIRMED.**
- OBSERVED: the chat route loads the last 10 turns (`app/api/pilot/shadow/chat/route.ts:1353-1362`) and passes them to `executeHeavyBagAsync` on the background branch (`route.ts:1381`, `:1414`).
- OBSERVED: `executeHeavyBagAsync` does not put them in the job (`src/server/pilot/shadowHeavyBag.ts:171-195`: message, context, evidence snapshot; no history).
- OBSERVED: the worker sends the system prompt and the new question only (`src/server/pilot/shadowJobProcessor.ts:512`, messages at `:528-531`; called from `executeHeavyBagJob` at `:884`).
- OBSERVED, the inline paths send history: Quick Round `route.ts:278` and synchronous Heavy Bag `shadowHeavyBag.ts:118`, both through `budgetConversationHistory` (newest whole turns, at most 10 messages and 24,000 characters, `src/server/pilot/shadowConversationHistory.ts:6-7`).

**17E-F6, "Quick answer" can still run as a deep session. CONFIRMED (client only).**
- OBSERVED: the Quick / Full choice is shown only to roles allowed Heavy Bag (`app/shadow/page.tsx:2110`; `src/server/pilot/shadowChatCapabilities.ts:84-86`: coach, admin, organization admin, platform owner).
- OBSERVED: Quick sends no tier (`src/client/shadowSessions.ts:114`, `tier: input.heavyBagMode ? 'heavy_bag' : undefined`), so the classifier runs organically and moves a complex question up to Heavy Bag (`src/server/pilot/shadowClassifier.ts:225`).
- OBSERVED, the server already honours an explicit Quick: the route passes the tier for the same four roles (`route.ts:699-700`, `MANUAL_OVERRIDE_ROLES`), and the classifier returns Quick Round for it with no role gate (`shadowClassifier.ts:201-210`; pinned by `shadowClassifier.test.ts:103-112`, a complex question with `quick_round` stays Quick).

**17H-X1, ending labelling mode with a lost audit row leaves the tablet holding a revoked token. CONFIRMED.**
- OBSERVED: DELETE revokes every row of the mode (`app/api/pilot/teach-shadow/labelling-mode/route.ts:150`), then calls `writePilotAuditEvent` directly (`:152-160`). If it throws, the catch returns the error (`:166-168`) before the cookie clear (`:164`).
- OBSERVED, the safe wrapper: this route's own `auditLogin` (`:46-56`, "a lost audit row must not withhold the cookie"; used by POST `:64` and PUT `:126`; pinned for POST by `route.test.ts:158`). It logs only an event name and the SQLSTATE.
- OBSERVED, a premise in the brief that does not hold at `458a0286`: the sign-out routes do **not** use a safe helper. `app/api/pilot/auth/logout/route.ts:38` and `logout-all/route.ts:63` call `writePilotAuditEvent` directly, after revoking (`logout/route.ts:33-36`, which also ends labelling mode). The same defect exists there. Those files are outside this allowlist, so they are reported here for Overwatch (INFORMATION) and not changed. No exported safe-audit helper exists (`src/server/pilot/audit.ts` exports `writePilotAuditEvent` only); the wrappers are per-route.

## The fix, per finding

**17E-F2** (Q1 option A):
1. `src/server/pilot/shadowHeavyBag.ts`, `executeHeavyBagAsync`: for a conversation-bound Heavy Bag job (`sessionType === 'heavy_bag'` and a `conversationId`), the payload also carries `conversationHistory: budgetConversationHistory(input.conversationHistory ?? [])`: the same turns, under the same budget, that the inline path sends. Scout report and board summary jobs carry none (unchanged).
2. `src/server/pilot/shadowJobProcessor.ts`: a strict parse of `payload.conversationHistory`. Absent: no history (a job queued before this ships answers as today). Present: an array of at most 10 entries, each `{ role: 'user' | 'assistant', content: string }`, at most 24,000 characters in all; anything else fails the job with the existing `SHADOW_JOB_CONTEXT_INVALID` and no provider call. `callAI` takes the history as an optional argument and sends it between the system prompt and the question, in order, as the inline path does. Only `executeHeavyBagJob` passes it; other job types are unchanged.
- What does not change: the system prompt (recomposed from the re-validated role, `:865-882`), the evidence boundary and validation of the answer, the actor re-check (`:193-198`), where the answer is written. The history is the enqueuing user's own conversation, read under `assertConversationAccess` at ask time (`route.ts:1354`); no new reader.
- Stored data (Q1 A, ruled): the job row gains up to 24,000 characters of the asker's own earlier turns, as `input_payload.conversationHistory`. Where they live and die is the next section.

### Where the turns live and die (Overwatch GO condition 2)

Every place below acts on the whole `input_payload` (or the whole row), the same field the context (`authorizedContext`) is stored in, so the turns go with the context at each, with no code change. Read at `458a0286`, OBSERVED:

| When | Where (`src/server/pilot/` unless named) | What happens to the context, and so to the turns |
|---|---|---|
| Job completes | `shadowJobQueue.ts:738-747` (`completeJob`) | `input_payload = '{}'` at completion |
| Terminal failure (non-retryable, or retries spent) | `shadowJobQueue.ts:776-792` (`failJob`) | `input_payload = '{}'` |
| Lease expired, retries spent | `shadowJobQueue.ts:651-657` (`claimNextJob`, stale_running) | `input_payload = '{}'` |
| Pending past its expiry | `shadowJobQueue.ts:633-636` (`claimNextJob`, expired_pending) | `input_payload = '{}'` |
| Cancelled by the asker or an admin | `shadowJobQueue.ts:830-844` (`cancelJobForActor`) | `input_payload = '{}'` |
| 30 days after any terminal state | `shadowJobQueue.ts:589-599` (`purgeTerminalShadowJobs`) | row deleted |
| Conversation de-identified | `shadowConversationDeidentify.ts:286-293` | every job of that conversation and account deleted |
| Member deleted | `apps/web/scripts/pilot-cleanup-deleted-data.mjs:894-898` (`clearMemberChat`) | same delete, same keys |
| Status poll | `shadowJobQueue.ts:478-492` (`toStatusResult`) | never returns `input_payload`, so the turns are never sent back to any client |
| Context rules changed | `SHADOW_CONTEXT_CONTRACT_VERSION` (Q2) | a job stamped older is refused; one stamped newer waits for a current worker, so no old worker answers a job without its turns |

A retryable failure keeps the payload for the retry (`failJob`, as for the context), which is what lets the retry answer with the turns.

**17E-F6**:
1. `src/client/shadowSessions.ts`: `ShadowChatRequestInput` gains `tierChoiceShown?: boolean`. `buildShadowChatRequest` sends `tier: 'heavy_bag'` for Full, `'quick_round'` for Quick **when the choice was shown**, and no tier otherwise.
2. `app/shadow/page.tsx`: `fetchShadowAI` passes `tierChoiceShown: allowedSessionTypes.includes('heavy_bag')` (the same test that shows the buttons, `:2110`).
- Athletes and parents see no choice, so their requests are byte-for-byte as today; the server would drop their tier anyway (`route.ts:700`). No server change, no role change.

**17H-X1**:
1. `app/api/pilot/teach-shadow/labelling-mode/route.ts`: DELETE writes its `logout` row through the route's own wrapper (renamed `auditLogin` to `auditSessionEvent`, comment updated to name start, switch and end). Same event type, actor, organization, entity and `details`; written only when rows were revoked, as today. On a failure: one log line with the SQLSTATE only, then 200 and the cookie cleared.

## File allowlist, PR a (all under `apps/web/`)

Source:
- `src/server/pilot/shadowHeavyBag.ts`
- `src/server/pilot/shadowJobProcessor.ts`
- `src/client/shadowSessions.ts`
- `app/shadow/page.tsx`
- `app/api/pilot/teach-shadow/labelling-mode/route.ts`

Tests:
- `src/server/pilot/shadowHeavyBag.test.ts` (new)
- `src/server/pilot/shadowJobProcessor.test.ts`
- `src/client/shadowSessions.test.ts`
- `app/api/pilot/teach-shadow/labelling-mode/route.test.ts`
- `app/shadow/page.test.tsx` (no existing assertion pinned the body; four new page-level cases)
- `app/api/pilot/shadow/chat/route.test.ts` (added after the GO, for its condition 3: where the turns come from; the brief names `chat/route.ts`, so its test file is in the brief's allowlist)
- Pending Q2: `src/server/pilot/shadowJobQueue.ts` (contract version 52 to 53 and one fingerprint), needed by any edit to `shadowHeavyBag.ts`

Read, not changed: `app/api/pilot/shadow/chat/route.ts` (source), `src/server/pilot/shadowClassifier.ts` (the brief names them; neither needs a change).

Plus this plan file, `docs/current/SHADOW1_PLAN_A.md` (removed before READY if Overwatch prefers).

## Named test (pass/fail) and negative control

```bash
cd apps/web && npx jest src/server/pilot/shadowHeavyBag.test.ts src/server/pilot/shadowJobProcessor.test.ts src/client/shadowSessions.test.ts app/api/pilot/teach-shadow/labelling-mode/route.test.ts app/shadow/page.test.tsx app/api/pilot/shadow/chat/route.test.ts src/server/pilot/shadowContextContract.test.ts
```

New cases:
- shadowHeavyBag: a bound Heavy Bag job's payload carries the budgeted history; a scout report's carries none.
- shadowJobProcessor: the provider receives system, then the history in order, then the question; no history field sends system and question only; a malformed history (a `system` role, 11 entries, over 24,000 characters, a non-string) fails `SHADOW_JOB_CONTEXT_INVALID` with no provider call.
- shadowSessions: Quick with the choice shown sends `quick_round`; Full sends `heavy_bag`; no choice shown sends no tier.
- labelling-mode DELETE: a rejected audit write still revokes, answers 200 and clears the cookie, and logs the SQLSTATE only (the lost-audit test the brief asks for).

Negative control: the new cases run against origin/main's source files (tests from the branch, source from `458a0286`) and are recorded failing, case by case, in this PR.

Baseline at `458a0286`: `shadowJobProcessor`, `shadowSessions`, `labelling-mode/route` and `shadowClassifier` test files, 4 suites, 185 tests passed (run 2026-12-10 in this container).

Also before READY: `npm run typecheck`, `npm run lint` on the changed files, CI. The full `npm test` is not run here (OOM in this sandbox, AGENT_KERNEL.md).

## Size

About 70 changed lines outside tests (shadowHeavyBag ~6, shadowJobProcessor ~40, shadowSessions ~8, page ~4, labelling route ~10). Tests about 200.

## Review

Two fresh-context reviewer subagents on the diff before READY: one checks each fix against its finding and edge cases; one checks that no role, gate, reader, consent rule or audit row changed meaning, across roles and organizations.

## Later PRs (each its own draft PR, plan and GO, after the previous merges)

Preliminary reads at `458a0286`, to be re-confirmed in each plan:
- **PR b (17F-F6, 17G-F10).** `listReviewedFilmStudyMaterial` already reads accepted rows only, for one athlete (`shadowFilmStudyProposals.ts:445`, `:519-535`); the athlete page's "What SHADOW noticed" reads `/api/pilot/shadow/observation-projection` (`athlete/video-analysis/page.tsx:120-125`), which does not include them (`shadowReadModels.ts:1316-1341`). For 17G-F10, the own-uploads filter (`teach-shadow/released/route.ts:57-61`) has a comment saying it also keeps a coach's archive queue to footage the coach may archive; PR b's plan will say how the cutter list widens without widening archive.
- **PR c (17F-F5).** Decision outcomes are written (`shadowDecisionOutcomes.ts:84-97`) and read per decision (`:119-127`); the learning loop and the Scout metrics read `pilot.shadow_recommendation_effectiveness` (`shadowLearningLoop.ts:326-341`, `shadowMetrics.ts:155-170`), keyed by feedback and message ids. Whether a decision outcome fits that table without a migration is the first thing PR c's plan answers; if a migration is needed it is named there and waits for GO.

## Questions

QUESTION FOR App Overwatch: Q1. For 17E-F2, may the background Heavy Bag job row carry the user's earlier turns?
- **A (recommended): carry them in the job.** The job stores the same budgeted turns the inline path sends, taken at ask time. Smallest change, exactly the inline history. The row already holds the question and up to 12,000 characters of context, and the turns go with it (30 days after the job ends, at once on a terminal failure, with the conversation on de-identification).
- B: re-read them in the worker. The job stores only the id of the queued question; the worker re-reads the conversation as the re-checked user and sends the turns before that question. Nothing new stored, but a new read in the worker and a route change (about 30 more lines, and `chat/route.ts` joins the allowlist).
- Plain English: either way SHADOW's background answer sees the earlier conversation. A keeps a copy of those messages with the queued job until it is cleaned up; B looks them up again when the job runs.

Checked, not answered in: `docs/current/OWNER_DECISIONS.md` ("Stored job payloads" 18637-18660, DRET-Q1 3880 table, "Heavy Bag", "shadow_jobs"), `docs/research/` (grep "shadow_jobs", "conversationHistory": no match), this brief, `docs/content-review/w4-sizing/W4_SIZING.md` (grep "17E", "SHADOW-1": no match), this PR's comments (none yet).

A GO without an answer to Q1 is read as A.

## As built (after the GO)

Q1 A and Q2 A ruled by App Overwatch on #2545. Commits `84f4b9c` (17E-F6, 17H-X1, 17E-F2 worker), `0537b53` (route tests, GO condition 3), `36ea697` (17E-F2 enqueue, contract 52 to 53), `b7420e9` (reviewer nit: the log line names the action), `5faf4f2` (reviewer finding: the stored turns always fit in the job row).

- **17E-F2**: as planned, plus the byte fit. `MAX_JOB_PAYLOAD_BYTES` (`shadowJobQueue.ts:418`) counts UTF-8 bytes, while the inline budget counts characters. When the inline turns would overflow the row beside the question and context (a three-byte script near every limit), the job keeps the newest whole turns that fit, down to none, rather than failing after the question is stored. Every Latin-script case measured fits whole. `shadowJobQueue.ts`: version 53, one dated comment line, one fingerprint, nothing else (Q2 A).
- **17E-F6**: as planned. **Behaviour change, named:** Quick is the default selection, so coach / admin / organization admin / platform owner no longer move up to Heavy Bag automatically on a complex question; they get it by picking Full session. Athletes and parents: unchanged (no choice shown, no tier sent). Matches Q-CHAT-1, *"quick round with the option to go heavy"*.
- **17H-X1**: as planned. A failed audit write on start, switch or end now logs the action word with the SQLSTATE (never an account).

**Deploy note:** v52 jobs still queued when this deploys are refused as STALE by the new worker (the contract mechanism). The production deploy already refuses to run while any job waits (`apps/web/scripts/pilot-check-shadow-job-queue.mjs`); drain staging the same way.

**Not fixed here, INFORMATION for App Overwatch (outside the allowlist):**
- `app/api/pilot/auth/logout/route.ts:38` and `logout-all/route.ts:63` call `writePilotAuditEvent` after revoking, without a safe wrapper; a lost row withholds the cookie clear (the 17H-X1 class; `logout` also ends labelling mode).
- `apps/web/scripts/pilot-cleanup-deleted-data.mjs:383-386` deletes `shadow_jobs` only by owning account, so another account's queued job about a deleted athlete stays until it ends or expires (pre-existing; this PR adds that account's own turns to such a row; no new reader).

## Evidence

Named test, at the PR head:

```bash
cd apps/web && npx jest src/server/pilot/shadowHeavyBag.test.ts src/server/pilot/shadowJobProcessor.test.ts src/client/shadowSessions.test.ts app/api/pilot/teach-shadow/labelling-mode/route.test.ts app/shadow/page.test.tsx app/api/pilot/shadow/chat/route.test.ts src/server/pilot/shadowContextContract.test.ts
```

Result at `5faf4f2`: 7 suites, 533 tests passed (this container, 2026-12-10). `npm run typecheck` clean; `eslint` on the changed files clean. Full `npm test` not run here (OOM in this sandbox); CI's `unit` runs it.

Negative control (tests from the branch, source from origin/main `458a0286` unless named):
- 12 cases fail: page "Quick answer sends quick_round" (2), shadowSessions `tierChoiceShown` true sends quick_round (1), worker sends stored turns in order (1), malformed or over-budget turns refused (6), exactly-the-budget accepted (1), labelling-mode DELETE lost audit row (1).
- 3 enqueue cases fail against main's `shadowHeavyBag.ts` (turns stored with their conversation, budgeted as inline, empty list when none).
- 2 byte-fit cases fail against `36ea697`'s `shadowHeavyBag.ts` (newest whole turns that fit; none rather than lost).
- Passing on main as they should (positive controls): Full session sends heavy_bag; an athlete sends no tier; a job with no turns is answered as before; the answer is appended only to the job's own conversation; scout report, board summary and unbound jobs store no turns; the route-test provenance cases (they pin GO condition 3, not the fix).

## Reviews (two fresh-context reviewer subagents, at `36ea697`)

Findings and dispositions: #2545 comment 7601138215. Reviewer 1 (fix against finding, edge cases): one should-fix (the byte cap), fixed in `5faf4f2`; three nits answered or recorded; Quick's default behaviour stated above. Reviewer 2 (roles, gates, readers, consent, audit rows across roles and organizations): no blocking or should-fix; one nit fixed in `b7420e9`; two pre-existing gaps recorded above.
