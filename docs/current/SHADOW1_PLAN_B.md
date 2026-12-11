STATUS: WAITING-FOR-OVERWATCH (plan only, no code yet; waiting for a comment starting "OVERWATCH: GO")

# SHADOW-1, PR b plan: an athlete sees the Film Study observations their coach accepted; the cutter lists the whole gym's released teaching footage

```text
SESSION: SHADOW-1 PR b
MIGRATIONS: NONE
STACKED ON: NONE (PR a, #2545, merged as 7e16f0d68a0790e2c7508b28d40fb3bacd9f8183)
CONTESTED: NONE (open PRs #2560, #2559, #2558, #2552, #2551, #2550, #2548, #2547, #2479, #2408, #2364 checked with gh api on 2026-12-11: none changes a file below or names one in its plan; #2550 and #2548 change components/AthleteWorkspace.tsx, which this plan reads and does not change)
SCOPE: App Overwatch lane brief SHADOW-1 of 2026-12-10, PR b (17F-F6, 17G-F10), from the outside review's training-with-SHADOW round (REVIEW-3P, 2026-12-10)
```

Base: origin/main `92d6afc`. PR a merged at `7e16f0d`; nothing merged since then changes a file named here. All paths are under `apps/web/`. OBSERVED means I read it in code at `92d6afc` (file:line); it was not run unless a test is named.

Rulings this plan builds on. Jason answered these on App Overwatch's card, 2026-12-10; the OWNER_DECISIONS entries are still owed, so they are cited from the brief:
- **17F-F6:** *"A: Yes, accepted only (Recommended)"*. The athlete sees coach-accepted Film Study observations in "What SHADOW noticed", and nothing unaccepted.
- **17G-F10:** *"A: All coaches' footage (Recommended)"*. The cutter lists all released teaching footage in the gym, not only the coach's own uploads.

Other rulings checked in `docs/current/OWNER_DECISIONS.md` on `92d6afc` (searched "Film Study", "SHADOW noticed", "accepted", "released teaching footage", "own uploads", "cut screen", "cutter", "clip cutter"):
- OD-2026-09-28-006 (rulings 1 and 4): Teach Shadow and Film Study never mix, and Film Study keeps its consent check. This plan keeps both: the athlete reads Film Study text only, and the cutter lists teaching footage only.
- The clip-cutter ruling (OWNER_DECISIONS.md:17486, *"build the clip cutter"*): every stage of the teaching loop has a screen a coach can use.
- PUNCH-1 Q3 A (:1359): the marks panel goes on the cut screen too.
- None of them limits the cutter to a coach's own uploads, or keeps accepted Film Study observations from the athlete.

## Findings, confirmed at origin/main 92d6afc

**17F-F6: the athlete never sees what their coach accepted. CONFIRMED.**
- OBSERVED: "What SHADOW noticed" (`app/athlete/video-analysis/page.tsx:244-261`) shows `POST /api/pilot/shadow/observation-projection` (fetched at `:117-131`), filtered by `observationsForAthlete` (`:149`).
- OBSERVED: that feed is built only from shadow events and telemetry (`src/server/pilot/shadowReadModels.ts:1317-1363`, `getShadowObservationProjection`). It never reads `pilot.shadow_film_study_proposals`.
- OBSERVED: an accepted-only, one-athlete reader already exists. `listReviewedFilmStudyMaterial` (`src/server/pilot/shadowFilmStudyProposals.ts:519-535`) filters on organization, `athlete_id` and `REVIEWED_FILM_STUDY_SCOPE_SQL = "review_state = 'accepted'"` (`:445`). Its only caller is `getAthleteIntelligence` (`src/server/pilot/athleteIntelligence.ts:174-178`), and that is reached only from the coach route `app/api/pilot/coach/athlete-intelligence/route.ts:45`. So no athlete-facing path reads accepted observations.
- OBSERVED, the wording a coach settled on: accepting keeps any earlier correction in `corrected_observation_text`; the model's text stays in `observation_text` (`shadowFilmStudyProposals.ts:338-344`, "the wording the coach finally settled on").

**17G-F10: the cutter lists only the coach's own uploads. CONFIRMED.**
- OBSERVED: the cut screen reads `GET /api/pilot/teach-shadow/released` (`app/teach-shadow/cut/page.tsx:124`).
- OBSERVED: for a coach, that route restricts the list to their own uploads (`app/api/pilot/teach-shadow/released/route.ts:54-61`). The query applies the restriction as `v.uploaded_by_account_id = $n` (`src/server/pilot/teachShadow/releasedFootage.ts:93-97`). An organization admin gets the whole gym.
- OBSERVED: everything after the list is already gym-wide for any coach:
  - Footage stream (`app/api/pilot/teach-shadow/footage/[videoId]/stream/route.ts:74-94`): `requireAnnotator`, then `assertVideoClippable`, which checks organization, ready status and teaching footage. It has no uploader check.
  - Cutting a clip (`app/api/pilot/calibration/clips/route.ts:79`, `:92`): the same two checks.
  - Writing marks (`app/api/pilot/video/capture-session/route.ts:161`, `:199-226`): coach or organization admin, scoped to the organization.
  - So the list is the only thing that holds a coach to their own uploads.
- OBSERVED: the own-uploads rule also protects archiving. The Teach Shadow home's released list uses the same route without a parameter (`app/teach-shadow/page.tsx:228`), and that list offers archive. The route comment (`route.ts:54-56`) and the module comment (`releasedFootage.ts:22-26`) say a wider list would offer archive on footage the coach may not archive. The archive route enforces the uploader server-side (`app/api/pilot/video/[videoId]/archive/route.ts:92-94`: a caller who is neither an organization admin nor the uploader gets 404).

## The fix, per finding

**17F-F6** (Q1 below; a GO without an answer is read as A):
1. `src/server/pilot/shadowReadModels.ts`, `getShadowObservationProjection`. When the reader is an **athlete** (and only then):
   - Resolve their own live id through the existing `resolveAthleteScope` (`:187-208`). This is the same `accessibleAthleteIds` check the events reader uses, so a deleted or unbound athlete gets none.
   - Then call `listReviewedFilmStudyMaterial({ organizationId: context.organizationId, athleteId: <that id>, limit })`. It reads accepted rows only, for this one athlete, in the session's organization.
   - Each row becomes one feed item:
     - `id: 'film-study-<proposal_id>'`
     - `source: 'film_study'`
     - `label`: the coach's settled wording, `corrected_observation_text ?? observation_text`
     - `review_state: 'approved'`
     - `entity_type: null`, `entity_id: null`
     - `created_at: reviewed_at ?? created_at`
   - Nothing else from the row crosses: no reviewer or reporter account, no model deployment, no origin, no video id, and not the model's original text when a coach corrected it.
   - The event and telemetry part keeps its current read and slice. The accepted items are read with the same clamped limit and merged in by time. This stops a run of newer sign-in rows from pushing them off the list. An athlete's response can therefore hold up to twice the limit.
   - If the accepted read fails, the request fails. The page already shows "This part did not load" for that. The alternative would be a quiet "Nothing noticed yet", which would be a false statement.
   - `ShadowObservationProjectionItem.source` gains `'film_study'`.
2. `app/athlete/video-analysis/page.tsx`:
   - The item type gains `'film_study'`.
   - A film-study item is kept whenever its label is not blank. It is not passed through the system-event-name test, because a one-word accepted note such as "Balanced." matches `isSystemEventName`'s `^[A-Za-z0-9._]+$`. Other items are filtered as today.
   - The list shows the note and the existing line for `'approved'`, "A coach looked at it and agreed." (`components/shadowObservationsForAthlete.ts`). No new wording, warning or state.
- **Who is unchanged:**
  - A parent, coach, admin, volunteer, staff member or the platform owner gets exactly today's feed, with no film-study read.
  - The coach's own readers (`athleteIntelligence.ts`, the Film Study queue) are not touched.
  - Video playback and its consent check (`app/api/pilot/video/[videoId]/route.ts`) are not touched.
  - The brief's "no new reader of minors' records beyond the athlete's own accepted observations" holds: the new read is the athlete reading their own accepted rows.
- `athleteIntelligence.ts` and `shadowFilmStudyProposals.ts` are read only. The accepted-only reader already exists and is used as is.

**17G-F10:**
1. `app/api/pilot/teach-shadow/released/route.ts` gains a `scope` query parameter:
   - `?scope=gym`, sent only by the cut screen: for any annotator (coach or organization admin, `requireAnnotator` unchanged), the list is the whole gym's released teaching footage, ready rows only.
   - No parameter: the Teach Shadow home's list with its archive actions is unchanged. A coach sees their own uploads; an admin sees the whole gym, ready and archived.
   - Any other `scope` value: 400 and nothing read.
   - The organization comes from the session in every case.
   - The comments are updated to cite the ruling.
2. `src/server/pilot/teachShadow/releasedFootage.ts`: an optional fourth argument `{ readyOnly: true }` reads `v.status = 'ready'` in place of `v.status in ('ready', 'archived')`. The teaching-footage filter (`capture_take_id is not null`) and the organization filter are unchanged. Existing callers (`videoArchive.pg.test.ts:398`, `:405`) are unaffected.
   - Why ready only: the cutter cannot cut archived footage (`assertVideoClippable` requires ready, and the cut page already drops archived rows at `cut/page.tsx:146-149`). An archived row also carries another coach's archive reason, which the cutter does not need.
3. `app/teach-shadow/cut/page.tsx:124` fetches `.../released?scope=gym`. Nothing else on the page changes.
- **What stays:**
  - Archive authority (`video/[videoId]/archive/route.ts`) and the home list are unchanged.
  - The stream route is read only. Its gate is already gym-wide and needs no change.
  - Marks on another coach's take from the cut screen use the existing organization-scoped write that any coach already has (`capture-session/route.ts:186-197` already describes two coaches changing the same take).
  - No athlete name or athlete id crosses the route (the selected columns are unchanged).
  - `teach-shadow/capture/` and `TakeMarksPanel.tsx` are not edited (WRONGREC-1 PR c).

## File allowlist, PR b (all under `apps/web/`)

Source:
- `src/server/pilot/shadowReadModels.ts`
- `app/athlete/video-analysis/page.tsx`
- `app/api/pilot/teach-shadow/released/route.ts`
- `src/server/pilot/teachShadow/releasedFootage.ts`
- `app/teach-shadow/cut/page.tsx`
- `src/server/pilot/apiRouteInventory.json`: the `notes` text of the two route entries only (observation-projection: the athlete's accepted Film Study items; released: the `scope=gym` list). This is a shared file, so origin/main is merged in before READY.

Tests:
- `src/server/pilot/shadowReadModels.test.ts`
- `app/athlete/video-analysis/page.test.tsx`
- `app/api/pilot/teach-shadow/released/route.test.ts` (the ~91 case is updated, citing the ruling)
- `app/teach-shadow/cut/page.test.tsx`

Read, not changed: `src/server/pilot/shadowFilmStudyProposals.ts`, `src/server/pilot/athleteIntelligence.ts`, `app/api/pilot/teach-shadow/footage/[videoId]/stream/route.ts`, `components/shadowObservationsForAthlete.ts`, `components/AthleteWorkspace.tsx`.

Plus this plan file, `docs/current/SHADOW1_PLAN_B.md`.

## Named test (pass/fail) and negative control

```bash
cd apps/web && npx jest src/server/pilot/shadowReadModels.test.ts app/athlete/video-analysis/page.test.tsx app/api/pilot/teach-shadow/released/route.test.ts app/teach-shadow/cut/page.test.tsx app/teach-shadow/page.test.tsx src/server/pilot/teachShadow/takeMarksIsolation.test.ts
```

New cases:
- **shadowReadModels:**
  - An athlete's feed carries their own accepted observations: the coach's corrected wording when there is one, otherwise the original; `review_state` `'approved'`; no account, model, origin or video field.
  - The read binds the session's organization and the athlete's own id, with `review_state = 'accepted'`.
  - A deleted or unbound athlete gets no film-study read.
  - No film-study read for parent, coach, organization admin, volunteer, staff or platform owner.
  - Accepted items are not crowded out by newer event rows.
  - A failed film-study read fails the feed.
- **Athlete page:**
  - An accepted note shows with "A coach looked at it and agreed."
  - A one-word accepted note shows.
  - System event names are still left off.
- **released route:**
  - `?scope=gym` for a coach reads the whole gym, ready rows only, with the organization from the session (17G-F10, the ruling quoted in the test).
  - The same for an organization admin.
  - Non-annotators are still refused, and nothing is read.
  - An unknown scope gets 400 and nothing is read.
  - The ~91 case stays for the home list (no scope: a coach sees their own uploads) and is retitled to say why: archive.
- **Cut page:** it asks for `?scope=gym`. The Teach Shadow home still asks with no scope (the existing `app/teach-shadow/page.test.tsx`, run unchanged).

Negative control: the new cases run against origin/main's source files (tests from the branch, source from `92d6afc`), and each failing case is recorded in this PR.

Baseline at `7e16f0d`: `released/route`, `cut/page`, `athlete/video-analysis/page`, `shadowReadModels` and `teach-shadow/page` test files: 5 suites, 310 tests passed (run 2026-12-11 in this container).

Also before READY: `npm run typecheck`, `npm run lint` on the changed files, and CI. The full `npm test` is not run here (it is OOM-killed in this sandbox, per AGENT_KERNEL.md).

## Size

About 75 changed lines outside tests: shadowReadModels ~40, athlete page ~8, released route ~15, releasedFootage ~6, cut page ~1, inventory notes 2. Tests about 200.

## Review

Before READY, two fresh-context reviewer subagents review the diff:
- One checks each fix against its finding and edge cases.
- One checks, across roles and organizations, that no role, gate, reader, consent rule or audit row changed meaning.

## For Overwatch (INFORMATION, not blocking)

- The athlete workspace's SHADOW tab (`components/AthleteWorkspace.tsx:2002-2026`) reads the same feed. It will show the accepted notes too, through the same `reviewStateLine`. Its filter (`observationsForAthlete`) would drop a one-word accepted note. That file is outside this allowlist, and #2550 and #2548 hold it, so it is not changed here.
- The coach screen's feed (`app/coach/video-analysis/page.tsx`) gets no film-study items: the read is athlete-only.

## Questions

QUESTION FOR App Overwatch: Q1. For 17F-F6, when a guardian has withdrawn media consent (or narrowed it to photos only) after a coach accepted a Film Study observation, does the athlete still see that observation's text?
- **A (recommended): yes, it still shows.** The ruling is "accepted only", with no consent condition. The note is the athlete's own record, written while consent held: Film Study refuses to run without consent (`filmStudyConsent.ts`, OD-2026-10-05-005). Playback of the video stays refused as today. No new check is added.
- B: hide it while the athlete cannot play that video. This reuses the playback consent decision for each video in the feed: one more consent read per request and about 30 more lines. It is a new condition on what the athlete reads.
- Plain English: if a parent later takes back video consent, A keeps showing the athlete the coach-approved notes but not the video; B hides the notes too until consent is back.

Checked, not answered in: `docs/current/OWNER_DECISIONS.md` (searched "Film Study" with "withdraw" and "consent"; OD-2026-10-05-005, OD-2026-09-28-006 ruling 4, the 2026-08-28 playback-withdrawal decision quoted at `videoPlaybackConsent.ts:41-46`), this brief, and this PR's comments (none yet).

A GO without an answer to Q1 is read as A.

## Later PR

- **PR c (17F-F5)** starts after this one merges, as its own draft PR with its own plan and GO.
- Preliminary read at `458a0286`, to be re-confirmed: decision outcomes are keyed by decision id (`shadowDecisionOutcomes.ts:84-97`, `:119-127`). The learning loop and the Scout metrics read `pilot.shadow_recommendation_effectiveness`, keyed by feedback and message ids (`shadowLearningLoop.ts:326-341`, `shadowMetrics.ts:155-170`).
- If a migration is needed, PR c's plan names it and waits for GO.
