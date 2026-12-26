# FLOORCARD: a personal "earned" page for every user (plan only)

Plan only, no code. Main read at `ee2fc79f0f2bfcd087f7023eef89d0d9d27d799b` (2026-12-03 20:36 -0500). Labels: OBSERVED (read in code or file, with file:line), INFERRED, UNVERIFIED. Nothing here is built until "OVERWATCH: GO". Sizes in section 7 are my estimates (INFERRED). Updated 2026-12-20 for the Q3 decision (sections 3, 5, 7 and 9), against main `a90b73f19c5a0a858cf50676c8b7baf79160a833`.

## Answers (recorded 2026-12-04)

- **GO** (App Overwatch, this PR, comment 7399447220): Q1 A, Q2 A, Q4 A (the person only), Q5 A (current certifications except the state-statutory ones), Q7 A, Q8 A.
- **Q-W A** (App Overwatch on PR 2413): the first completed session shows as "Walked in".
- **Jason, 2026-12-04** (App Overwatch, this PR, comment 7416015535):
  - **Q3 B:** Jason sets the finish ladder. FC-2b waits for it, and nothing is built for the finishes until App Overwatch posts it here. *Superseded 2026-12-20 by ladder A; see the 2026-12-20 answers below.*
  - **Q6 C:** no new adult recognition record. FC-6a and FC-6b are dropped, so the plan has one migration (`earned-choices`, FC-2a, merged). Adult cards carry existing records only, and a board member's card says only that nothing is on it yet. Under Q8 A, a parent's card is family goals met (no adult recognitions).
  - **Names:**
    - The athlete's page is **Locker**, at `/athlete/locker`, `/coach/locker` and `/parent/locker`. The coach's and guardian's doors carry the name too. The Room Map's room "The Locker" keeps its name.
    - An adult's own page is **What You Have Earned**, at `/earned`.
    - The reads stay under `/api/pilot/earned/` (`athlete` merged in FC-1a; `me` in FC-3a).

## Answers (recorded 2026-12-20)

- **Q3 is decided: ladder A** (App Overwatch, this PR, comment 7896013464). FC-2b and FC-2c may be built.
  - Authority, as App Overwatch gives it: Jason's 2026-12-20 words in App Overwatch's chat, "every this decide by AI, I will review the app in depth once we are finished". They extend OD-2026-12-11-005, "B: AI will finish everything" (`OWNER_DECISIONS.md:1527`).
  - This supersedes Q3 B above, which was asked once and never answered.
  - UNVERIFIED by me, so this plan cites the comment:
    - the 2026-12-20 words are not in `OWNER_DECISIONS.md` on main `a90b73f1`;
    - the two validation files the comment names are not on main (`research/plan-validation/FLOORCARD-FC2b-FC2c-2026-12-20.md` and `FLOORCARD-FC2-chatgpt-2026-12-20.md`).
- The comment also gives:
  - six changes to FC-2b, marked "change 1" to "change 6" in sections 3 and 5;
  - changes to FC-2c, in section 7;
  - three product calls, marked "call (a)" to "call (c)" in section 3.
- Both of App Overwatch's review lanes review each build PR (FC-2b, FC-2c). That is in addition to this lane's two reviewers.
- **The ladder is revised** (App Overwatch, this PR, comment 7896095822, after a second independent check). It replaces the ladder in comment 7896013464; the rest of that comment stands.
  - App Overwatch's reason: under ladder A, hide and brass could be reached only through a coach's choice, so some athletes could never unlock them, and brass would mark a selective group. Now every finish has a route through the athlete's own attendance, using the seals already on the page (no new numbers).
  - The ladder is in section 3.
  - UNVERIFIED by me: the check it cites (`research/plan-validation/FLOORCARD-finish-ladder-chatgpt-2026-12-20.md`, and lane B's note citing the USOPC American Development Model) is not on main `a90b73f1`.

## 0. Sources

- **The ruling.** Jason 2026-12-04, App Overwatch question dialog, answer *"C: Every user"* (against the recommended A; the records PR is to follow, so this plan cites it from the lane brief). Option C as put: "B for athletes, plus cards for coaches, staff and parents. Needs new accomplishment records for adults. 2 or more lanes, about 6 or more PRs." Option B as put: a read-only page of what the athlete has already earned (session seals, milestones, coach recognitions, goals reached, confirmed 1% Club), each with what earned it, plus the athlete chooses what is on display and a locker finish and pins their own goal (stored choices, one migration). The cost was stated to Jason once: adults have nothing to earn in the app today, so C needs new accomplishment records for them.
- **The idea.** OD-2026-09-29-003 item 7 (`OWNER_DECISIONS.md:17253-17259`): "a personal space per user; extras unlock by real accomplishments, no points or rankings"; "The name needs a decision later". Ideas row: `ACTIVE_WORK.md:255` ("extras unlock from real accomplishments and are never taken back; no points, no comparing or ranking"). The 2026-08-17 capture: `docs/archive/2026-09-29_branch-salvage/claude-session-018wv6gmzwuufsy3a7d5bbir-ew6wsd/docs-capabilities-modules-202-floor-card-individual-workspace.md` (history, not authority; its own open questions are which roles, the data model, which accomplishments unlock what).
- **Sizing file.** OBSERVED: `docs/content-review/w4-sizing/W4_SIZING.md` has no section for this item (grep for floor card, workspace, earned, 1% club, recognition: no hit about it). There is no sizing to re-check.
- **The research facts** (REPORTED by Claude Science at `3fad279c`, an ancestor of main; `git diff --name-only 3fad279c ee2fc79f` lists 6 files, none about achievements, goals, the 1% Club, access, the wall or credentials). Each re-checked below:

| Fact as reported | Re-check on main `ee2fc79f` |
|---|---|
| A design mock is on main, `design-system/screens/floor-card.html` (#417) | OBSERVED: the file (555 lines), card name "Floor Card" (`floor-card.html:1`, `:174`), manifest row `design-system/manifest.json:389-394`. #417 merged 2026-08-18 and lists the file (`gh api pulls/417/files`). |
| "Floor Card" already names two other things | OBSERVED: (1) "Group and Individual Floor Cards", the card that puts a plan on the floor (`PRODUCT_CAPABILITIES.json:9201`, `:832-834`); (2) the Floor cards on the athlete workspace that open in place (D14, WO-N5-03, `components/athleteWorkspace.test.tsx:3147-3151`). The page needs a new name; Jason is asked at build time, not by this lane. |
| The achievements migration has no ranking columns | OBSERVED: `infra/azure/pilot_slice_postgres_achievements_migration.sql:32-39` ("no score column, no points column, no weight, no tier, no ordinal, and no aggregate view"); the rule in code `apps/web/src/shared/achievementPaths.ts:28-31`. |
| An athlete may undo their own mark within 10 minutes, a coach's never | OBSERVED: OD-2026-10-17-003 (`OWNER_DECISIONS.md:8787`); `pilot_slice_postgres_milestone_undo_migration.sql:40-53` (`undone_at`, check `undone_at is null or awarded_by_role = 'self'`); `achievements.ts:590` (`MILESTONE_UNDO_WINDOW_MINUTES = 10`), `:621-647` (`undoSelfMilestone`); goals: `achievements.ts:235` (window), `:258` (`undoPersonalGoalReached`, `reached_at` back to null). |
| Never on the gym TV | OBSERVED: OD-2026-10-07-008 ruling 1 (`OWNER_DECISIONS.md:10427`): initials and session milestones go only to a paired gym TV. The TV board reads only session-count crossings (`wallDisplayDb.ts:195-216`); `/api/pilot/wall` has none (`wall/route.ts:26`); none of the wall or TV modules reads recognitions, milestones, goals or the 1% Club (grep). |
| The athlete, their coach and guardian see an athlete's page | OBSERVED in the mock only (`floor-card.html:178`, "You, your coach, your guardian"; and its closing note, "visible to the athlete, their coach and their guardian, and nobody else"). This is a design, not a ruling of Jason's: section 2 applies it, and Q1 asks about the gym admin. |
| No points or rankings | OD-2026-09-29-003 item 7 (above). |

## 1. What already exists (athlete)

- OBSERVED: **an "earned" panel already exists**: `components/AthleteAchievements.tsx` (738 lines; header :24-49, "WHAT AN ATHLETE HAS EARNED HERE"), shown on the athlete workspace (`AthleteWorkspace.tsx:4690`) and the Parent Hub (`ParentHub.tsx:2280`, `audience` 'family'). It reads three routes (:151-158). FLOORCARD reuses its reads, phrases and ceremony; it does not build a second copy of that panel. What is new is one page per athlete that gathers all five kinds in one place, each with what earned it, readable by the coach as well, and (FC-2) the athlete's own display choices.
- The five kinds named by option B, where each lives and how it follows its award:

| Kind | Storage (OBSERVED) | Read today (OBSERVED) | Taken back? |
|---|---|---|---|
| Session seals | No table. Computed from completed `pilot.sessions` rows (`pilot_slice_postgres.sql:114-122`, `completed_flag`); thresholds `[5, 13, 34, 89, 233]` (`TrainingCard.tsx:79`); the ceremony is local to the device (`milestoneCeremony.ts:48`). The TV's crossing query is the per-athlete pattern (`wallDisplayDb.ts:195-216`, `row_number()` gives the crossing session's date). | `countCompletedSessions` `achievements.ts:662`, returned as `completed_sessions` by `GET achievements/milestones` | Follows the session rows: a seal is there only while the count is. |
| Milestones | `pilot.athlete_milestones` (`achievements_migration.sql:227-243`; `awarded_by_role` coach, self or parent :255; `undone_at` from the undo migration) | `listMilestoneAwards` `achievements.ts:677-688` (`undone_at is null`); `GET achievements/milestones`, readers coach, organization_admin, admin, athlete, parent (`milestones/route.ts:44`, :50, :57) | Athlete's own mark: 10 minutes. Coach's: never. A coach's award on a self-marked row inside the 10 minutes makes it the coach's, first date kept (`achievements.ts:551-566`). |
| Coach recognitions | `pilot.recognitions` (`achievements_migration.sql:141-156`), append-only, no status or revoked column (:130-134), closed positive kinds (:168-179), note at most 140 (:194) | `listRecognitionsForAthlete` `achievements.ts:468` (no `coach_account_id` in its fields, :312); `GET achievements/recognition`, same five readers (`recognition/route.ts:36`, :41, :48) | Never. |
| Goals reached | `pilot.goals.reached_at`, own-words goals only (`achievements_migration.sql:84-89`; `markPersonalGoalReached` sets it only where `goal_kind = 'own_words'`, `achievements.ts:206-222`). SMART goals have a free-text `status` and no reached date (`validation.ts:203`). | `listPersonalGoals` `achievements.ts:163`; `GET goals/personal`, roles athlete, coach, organization_admin, admin, parent (`goals/personal/route.ts:37`, :46); a parent or admin gets no `why_it_matters` (`goalProjection.ts:26-35`; OD-2026-10-12-011) | Athlete's own mark: 10 minutes (`reached_at` back to null). |
| Confirmed 1% Club | `pilot.one_percent_nominations.status = 'confirmed'` (`one_percent_club_migration.sql:34-69`); confirmed is permanent (:26-29); `source` is one of three (:41-43) | `listMembers` `onePercentClub.ts:473-482`, gym-wide only; `GET coach/one-percent-club`, staff only (`coach/one-percent-club/route.ts:49`, :58). **No per-athlete read and no athlete or guardian read exists.** | Never. |

- OBSERVED: mentorships are on today's panel but are not in option B's list, so they are not on this page (they stay where they are).
- OBSERVED, who can open an athlete's records today (`assertActorCanAccessAthlete`, `apps/web/src/server/pilot/access.ts:384-424`): the athlete (own id only, :405-417); **any coach of the gym**, not only the assigned one (`assertCoachReachesAthlete` :25-39, Jason 2026-10-12 "lets make it coaches to whole gym", issue #1480; OD-2026-10-12-016 "Any coach all coaches coach all athletes"); a linked guardian (`isGuardianLinkedToAthlete`, `guardianAccess.ts:101-133`), whose link goes dormant at 18 (`guardianLinkEnded` :48, applied :132; OD-2026-10-07-008 ruling 3), an unknown date of birth reading as a minor (:42-46; OD-2026-10-04-010); the gym admin (:393-396). The platform owner and board are refused (:385, :389).

## 2. The athlete's page (FC-1, no new data)

- **What it shows.** Only what the athlete has earned: no unearned slots, no "next" line, no count to beat (option B: "what the athlete has already earned"; the mock's own note, "never an itemised inventory of everything they have not done"). Each item: what it is, what earned it, the date, and for a mark, who marked it (a coach's display name, or "you", never an account id; OD-2026-10-06-025 ruling 2 as applied in the REC plan). Newest first within each kind; no total across kinds.
  - Session seal: "5 sessions logged", dated the day of the 5th completed session.
  - Milestone: the milestone's own phrase (`achievementPaths.ts`), who marked it, the date; a parent-marked row reads as the parent's mark.
  - Recognition: the sentence and the coach's words exactly as the athlete already reads them (`recognitionPhrase`), the coach's name, the date.
  - Goal reached: the athlete's own words and the reached date. "Why it matters" only to the athlete and the coach (OD-2026-10-12-011); the server leaves it out for anyone else (reusing `goalProjection.ts`).
  - Confirmed 1% Club: "1% Club", the decided date, and how it started in the 1% Club screen's existing words (`coach/one-percent-club/page.tsx:41-43`; a milestone-surfaced one must not read as a person's nomination, migration :38-40). Not sent: the nominator's account id, name or note, and the votes (INFERRED as the safe minimum; the ruling names the membership, not the vote).
- **Follows the award, at read time.** Every read recomputes from the live rows: an undone milestone (`undone_at` set) or an undone goal (`reached_at` null) is simply not there on the next read; recognitions and confirmed memberships never leave; seals follow the session rows. Nothing is copied into a new table, so there is no second record to fall out of step.
- **Who sees it** (applied from the code and the mock; gym admin in Q1): the athlete; any coach of the gym (the whole-gym reach above); a linked guardian, dormant at 18. Everyone who may open it sees the same items, framed for the audience the way `AthleteAchievements` frames 'family' (no ceremony or bell on a guardian's or coach's screen).
- **Screens.** `/athlete/<slug>` (athlete; door from the Athlete Workspace corridor row), `/parent/<slug>` (guardian; the chosen-child pattern of the other parent pages), `/coach/<slug>` (coach; one athlete at a time, picked the way `/coach/recognition` picks, `components/SentRecognitions.tsx:10-21`). `<slug>` is held in one constant and set with the name: `locker`.
- **Name.** The page name and slug live in one constant. FC-1b posts on its PR that the name is needed; App Overwatch gets it from Jason. FC-1b does not reach READY-FOR-MERGE-CHECK without it. "Floor Card" is not used (section 0). Jason's name: **Locker** (see Answers).
- **Look.** Built from `design-system/` (the seal and stamp classes the training card uses; Law 2, rarity is material never colour, as the mock says). The mock's gear art is "placeholder geometry ... for the artist" (`floor-card.html`, closing note); no plate or image is made or placed by this lane. Floor minimums: 55px taps, 19.1px text.
- **Off the TV and off public pages.** Nothing on this page goes to `/api/pilot/tv/*`, `/api/pilot/wall`, the Wall of Names or any signed-out page. The session seals already on the paired TV (OD-2026-10-07-008 ruling 1) are unchanged. FC-1a carries a test that the wall and TV modules do not import the new read, seen red by adding the import.
- **Minors.** No new warning, gate or disclaimer (L1 rule). No count of anything is shown beside another athlete's.

## 3. The athlete's display choices (FC-2, one migration)

- **What is stored** (one migration, `pilot_slice_postgres_earned_choices_migration.sql`, working name): per athlete, one row: `finish` (a closed list, CHECK) and `pinned_goal_id` (nullable); and per item, whether it is "out" (on display) or "in the bag", keyed by kind and the item's own key (seal threshold, `milestone_key`, `recognition_id`, `goal_id`, `nomination_id`). `organization_id` on every row, composite foreign key to `pilot.athletes`, cascade with the athlete, no points, score, rank or count column. Idempotent, no `begin;/commit;` (runner convention), with its `pilot:apply-*` runner, registered in `apps/web/package.json`, `.github/workflows/apply-migrations.yml` and `migrationDispatchCoverage.test.ts`. I never apply it.
- **A choice affects display only while its award is live, and resumes if the same award returns** (change 6; this replaces "a choice never outlives its award").
  - The read applies a stored choice only to an item it returns, and it returns only live items.
  - An undone milestone's choice is ignored, not deleted. A later real mark of the same milestone brings the same row back (undo migration :12-15), and the choice with it.
  - An item's identity is the award record's own key, per athlete and per kind (the FC-2a table's primary key):
    - a seal's threshold;
    - `milestone_key`, which is one row per athlete per milestone (`achievements_migration.sql:239`);
    - `recognition_id`, `goal_id` and `nomination_id`, each made by the server when the award is made (`achievements.ts:492`, `:139`; `onePercentClub.ts:316`).
  - So a different award cannot inherit a choice by reusing a key.
  - The comment stored on the FC-2a table keeps its own words (Q9).
  - "You choose what is on display; you do not choose what you have" (the mock's words).
- **Out or in the bag.**
  - Any item with no stored choice is out. That includes items earned before this ships (call (b)).
  - Nothing is hidden from anyone. Everyone who may open the Locker sees the same Locker: what is out, and the bag of everything earned.
    - The mock's closing note: "Everyone with access sees the same bay, so there is no second version of an athlete's own record".
    - Its gear bag: "Everything earned, whether or not it is out on the bench".
  - The athlete's control says plainly that it changes only what is out on the Locker. FC-2c writes those words from what the coach's and guardian's Locker pages then show, so that they are true (call (a)).
- **Pinned goal** (change 3, call (c)).
  - The pin is null, or one of the same athlete's own-words goals (`goal_kind = 'own_words'`), reached or not. Unpinning is supported.
  - An unreached goal shows as "Working toward:" with the athlete's own words, so it is never read as earned.
  - If that goal goes, the pin shows nothing.
  - For every reader, the pin carries the goal's title and whether it is reached, never "why it matters". This adds no reader: a guardian already reads own-words titles, reached or not (`goalProjection.ts` `toFamilyPersonalGoal`; `goals/personal/route.ts`, GOAL_ROLES includes parent).
- **Locker finish: the revised ladder** (App Overwatch, comment 7896095822, replacing ladder A).
  - plank: the default finish, not an award.
  - canvas: the first seal, or the first milestone.
  - hide: the second seal, or the first coach recognition.
  - brass: the third seal, or a confirmed 1% Club membership.
  - The seals are the page's own ladder, `SESSION_SEAL_THRESHOLDS` (`earnedItems.ts`): the first, second and third are 1, 5 and 13 completed sessions. No new number.
  - A single qualifying item unlocks a finish.
  - A milestone unlocks a finish only once its undo window has closed, so nobody keeps a wrong mark to hold on to a finish.
    - Only the athlete's own mark can be taken back, for 10 minutes, measured in the database as `awarded_at >= now() - 10 minutes` (`achievements.ts:753-757`).
    - So a milestone counts when it is not the athlete's own mark, or its `awarded_at` is more than 10 minutes ago.
  - It is computed at read time, and falls back when the item goes, with no loss message. The read returns:
    - the finish shown: the stored one if it is unlocked now, otherwise plank. The stored choice stays.
    - the unlocked finishes, and only those;
    - whether the athlete's chosen finish is waiting for its award, so the picker can say "Comes back if the award it needs is restored." without naming a locked finish.
  - The write re-checks the unlock when a finish is chosen (change 3). The read and the write test the unlock with the same SQL, so they cannot disagree.
  - Finishes look equal: no rarity labels, prestige order, "upgrade" wording, "next unlock" hints, streaks or time limits. A locked finish is never shown.
- **Who writes, and how** (changes 1 to 5).
  - The athlete only, for their own record. A coach or guardian reads the choices and never sets them.
  - One route, `PATCH /api/pilot/earned/choices`, behind `requireRole(['athlete'])`.
    - The athlete is the session's own (`principal.athleteId`). The own-id arm of `assertActorCanAccessAthlete` checks that the record is live.
    - The request names no athlete.
  - Each request writes one field:
    - one item's `out`, true or false, stated explicitly;
    - or `finish`;
    - or `pinned_goal_id`, a goal id or null.
  - This replaces the whole-set PUT. Two tabs cannot revert each other, and no version column is needed (change 1).
  - Strict schema (change 2):
    - exactly one of `item` (`kind`, `key` and `out`, nothing else), `finish` or `pinned_goal_id`;
    - any other field, a second field or a bad value is a 400;
    - one item per request, so the cap is one.
  - Every check is inside the write's own statement (change 2):
    - an item key must name a live, earned item of this athlete, in this organization, of that kind;
    - a finish must be unlocked now;
    - a pin must be one of this athlete's own-words goals.
    - Anything else gets the usual single 404, "Not found", whatever was wrong.
  - An identical retry changes no row and writes no audit event. A change writes one audit event, in the same transaction, with field names only (change 1).
  - An award undone between the check and the write: the write depends on the award in the same statement, and the read-time filter stays authoritative (change 4).
  - Cross-site requests (change 5):
    - The app's defence is the session cookie's `SameSite=Lax`, set by every sign-in route (for example `auth/login/route.ts:135-141`). A browser does not send that cookie on a cross-site PATCH.
    - This route reads who is asking only from that cookie (`requirePrincipal`), and exports no GET. Under Lax, a cross-site link that opens a page does carry the cookie, so nothing here may write on GET.
    - The route test shows that a request without the session is refused and writes nothing, and that the route has no GET.

## 4. Adults (FC-3)

"Every user" (the ruling): every gym role gets a card of their own. Roles (OBSERVED, `contracts.ts:4-13`): coach; staff, volunteer, organization_admin (with its alias admin, `access.ts:15-17`) and board, read here as the ruling's "staff"; parent. The platform owner is not of the gym and is refused gym records (`access.ts:385`), so gets no card (INFERRED; say if wrong).

Existing records first. Each is read at request time and follows its record. No total, no hours, no comparison; each card is read through a route that takes no id and returns only the signed-in person's own items.

| Role | Candidate from records the app already keeps (OBSERVED) | Notes |
|---|---|---|
| Coach | **Sessions coached**: `pilot.session_script_runs`, `delivered_by_account_id` (`session_scripts_migration.sql:139`), `run_state = 'completed'` (`session_run_state` migration :60-61). Seals at the athletes' thresholds (5, 13, 34, 89, 233), dated the day of the crossing run. | Rows with `run_state` null (written before that column) are not counted, since nothing says they finished (INFERRED). |
| Coach | **Drills floor-tested**: `pilot.drill_floor_validations.validated_by_account_id` (`drill_floor_validations` migration :40-56), each drill with its date. | |
| Coach | **Own development goals completed**: `coach_development` (migration :168-239, self-entered; header :28-60 forbids totals, hours and progress numbers). Each completed goal by itself, labelled as the coach's own goal. | Never summed; never beside a certification as if it were one. |
| Coach, staff, volunteer, gym admin | **Certifications held**: `pilot.person_clearances` (`clearance_register` migration :52-75), `status = 'current'` (which requires an admin's check, :73-74), with the type's name and issued date. Already shown to every signed-in user on `/staff-credentials` (`app/staff-credentials/page.tsx:169-178`; `listStaffCredentialStatus` `clearanceRegister.ts:486`), so a card adds no new reader. Which types: Q5. | Sensitive: never `document_ref`, `verified_by_account_id` or `verification_note` (`clearanceRegister.ts:472-476`). A lapsed one leaves the card. |
| Parent | **Family goals met**: `pilot.family_goals`, `state = 'completed'` with `completed_at` (`family_goals` migration :100-103), the goals this guardian may read (their own and staff's for their child, migration header :25-30, `listFamilyGoalsForGuardian` `familyGoals.ts:130`). | Unticking is allowed (header :15-17), so it follows the record. Not counted: parent tasks (`parentTasks.ts:8-14`: household errands such as "bring gloves", not accomplishments), consents and waivers (safeguarding records). |
| Board | No existing record is an accomplishment (`board_seats` is a seat held, not something earned). | Card is empty (Q6 C: no new record), and says only that nothing is on it yet. |

Considered and not proposed: volunteer hours in `pilot.activity_log` (`gym_service`, `community_service`): `recordActivity` (`activityLog.ts:100`) has no caller outside tests, so nothing writes it today, and a running total of hours is a number a card should not carry. Audit events, waivers entered, compliance records, coverage grants: safeguarding or admin records, not accomplishments.

**No new table (Q6 C, Jason 2026-12-04).** The proposed `pilot.adult_recognitions` (FC-6) is not built. Adult cards carry the existing records above only.

**Who sees an adult's card:** Q4. Recommended: the person only.

**Screens.** One page, **What You Have Earned** at `/earned`, gated to the adult gym roles, showing the signed-in person's own card; a door in the Office corridor. A parent has both their own card there and their child's Locker at `/parent/locker`. Nothing from an adult's card goes to the TV, the wall, the Wall of Names or any signed-out page.

## 5. Permission, role and gate lines this plan names (for App Overwatch's approval)

No existing route or page changes its roles. New lines only:

1. FC-1a: `GET /api/pilot/<slug>/athlete?athlete_id=`: `requireRole(['athlete', 'coach', 'parent'])` (plus the gym admin roles if Q1 is B), then `assertActorCanAccessAthlete`. It is the first athlete and guardian read of a confirmed 1% Club membership (option B puts it on the page; fields as in section 2).
2. FC-1b: `/athlete/<slug>`: page gate `['athlete']`.
3. FC-1c: `/parent/<slug>`: `['parent']`; `/coach/<slug>`: `['coach']` (plus `'admin'` if Q1 is B).
4. FC-2b: `PATCH /api/pilot/earned/choices`: `requireRole(['athlete'])`; the session's own athlete only, with no athlete id in the request; one field per request (changes 1 and 2, section 3). This replaces the whole-set `PUT /api/pilot/<slug>/choices` named here before 2026-12-20.
5. FC-3a: `GET /api/pilot/<slug>/me`: `requireRole` over coach, organization_admin, admin, staff, volunteer, board, parent; no id parameter; reads only `actor.accountId`'s rows.
6. FC-3b: `/<slug>`: page gate, the same seven roles.
7. ~~FC-6b: `POST /api/pilot/<slug>/adult-recognitions`~~: dropped (Q6 C). No such line.

Each new route gets its row in `apps/web/src/server/pilot/apiRouteInventory.json` (registration-file exception).

## 6. Who sees what, on which screen

| Card | Who sees it | Screens | Never |
|---|---|---|---|
| Athlete's page | The athlete; any coach of the gym; a linked guardian until the athlete is 18 (unknown date of birth: still linked); gym admin per Q1 | `/athlete/<slug>`, `/coach/<slug>` (one athlete at a time), `/parent/<slug>` | Gym TV, `/wall`, Wall of Names, signed-out pages, any list of several athletes |
| An adult's own card | Q4 (recommended: the person only) | `/<slug>` | Same as above |

## 7. PR split (each its own draft PR from main, in order; about 400 changed lines or fewer outside tests)

| PR | What | Allowlist (all under `apps/web/` unless shown) | Size outside tests (INFERRED) | Migration |
|---|---|---|---|---|
| FC-1a | Server read of the five kinds for one athlete; the route | new `src/server/pilot/earnedItems.ts`; new `app/api/pilot/<slug>/athlete/route.ts`; `src/server/pilot/onePercentClub.ts` (a per-athlete confirmed read); `src/server/pilot/apiRouteInventory.json` (+1); tests: new `earnedItems.test.ts`, route test, new `earnedItems.pg.test.ts` (undo and follow-the-award on a real database), wired into `package.json` `test:migrations` and `scripts/ci-classify-paths.mjs` `PG_SUITE_DEPENDENCIES`; new no-TV import test | ~250 | none |
| FC-1b | Shared read-only card component; the athlete's page; its door | new `components/EarnedItemsCard.tsx` (working name); new `app/athlete/<slug>/page.tsx`; `components/buildingMap.ts` (+1 row); tests | ~280 | none |
| FC-1c | The guardian's and the coach's pages; their doors | new `app/parent/<slug>/page.tsx`; new `app/coach/<slug>/page.tsx`; `components/buildingMap.ts` (+2 rows); `components/roomPlaces.ts` if a room lists them; tests | ~220 | none |
| FC-2a | The choices migration and its runner | new `infra/azure/pilot_slice_postgres_earned_choices_migration.sql`; new `scripts/pilot-apply-earned-choices-migration.mjs`; `package.json`; `.github/workflows/apply-migrations.yml`; `migrationDispatchCoverage.test.ts`; new pg test | ~320 (the precedent runner alone is 185 lines) | `earned-choices` |
| FC-2b | Server write and route for out or in the bag, finish and pin; the read applies them (section 3, changes 1 to 6) | new `src/server/pilot/earnedChoices.ts` (the writes, the ladder, reading the stored choices); `src/server/pilot/earnedItems.ts` (applies them); new `app/api/pilot/earned/choices/route.ts`; `apiRouteInventory.json` (+1); `package.json` (+1 `test:migrations:` line, registration exception); tests: new `earnedChoices.test.ts`, route test (roles, strict schema, cross-site), new `earnedChoices.pg.test.ts` (conditional and idempotent writes, one audit event per change, the read follows the award), `earnedItems.pg.test.ts` | ~300 | none |
| FC-2c | The athlete's controls (out or in the bag, finish, pin); see the FC-2c changes below | `components/EarnedItemsCard.tsx`; `app/athlete/locker/page.tsx`; tests | ~250 | none |
| FC-3a | Adult cards from existing records (coach, staff, volunteer, gym admin, parent, board): server read and route | new `src/server/pilot/adultEarnedItems.ts`; new `app/api/pilot/<slug>/me/route.ts`; `apiRouteInventory.json` (+1); tests, pg test wired as FC-1a | ~300 | none |
| FC-3b | The adult card page and its door | new `app/<slug>/page.tsx`; `components/EarnedItemsCard.tsx` (adult kinds); `components/buildingMap.ts` (+1 row); tests | ~200 | none |
| ~~FC-6a~~ | Dropped (Q6 C): no adult recognitions migration | | | |
| ~~FC-6b~~ | Dropped (Q6 C) | | | |

Eight build PRs (FC-1a, 1b, 1c, 2a, 2b, 2c, 3a, 3b) and one migration (`earned-choices`), since Q6 is C. Q3 is decided (2026-12-20; the ladder as revised in comment 7896095822), so FC-2b is built now, and FC-2c follows it. The ruling put C at "2 or more lanes": FC-1 and FC-2 (athlete) and FC-3 (adults) share only `EarnedItemsCard.tsx` and the registration files. The GO kept one lane "for now" and leaves a second lane for FC-3 to App Overwatch after FC-1b merges.

**FC-2c changes** (App Overwatch, comment 7896013464):
- Native labelled controls:
  - a switch on each item for out or in the bag;
  - a radiogroup for the finish, offering the unlocked finishes only, each with its name in text;
  - the pin, with unpin.
- `role=status` for "Saved". `role=alert` for "Could not save"; a failed switch goes back to where it was and says so.
- Changes are sent one at a time, in order.
- Empty states: nothing earned yet; no own-words goal to pin.
- The finish picker (comment 7896095822):
  - When the chosen finish is waiting for its award, the picker says "Comes back if the award it needs is restored." There is no loss message.
  - Finishes look equal, with no rarity, prestige order, "upgrade" wording or "next unlock" hint.
- The coach's and guardian's Locker pages show the same out and bag through the same card, with no controls. The control's words are written from what those pages show (call (a)).

**Each build PR:** tests written first and seen red on main; two adversarial reviewers (fresh-context subagents given the brief and the diff), since every PR here touches minors' records or a permission line; CI green; the declaration block and `MIGRATIONS:` line; then READY-FOR-MERGE-CHECK. App Overwatch merges and applies migrations.

## 8. Collision check (open PRs at `ee2fc79f`, read with `gh api pulls/<n>/files`)

- This plan PR: one new file, `docs/current/FLOORCARD_PLAN.md`; no open PR touches it.
- Files the build PRs plan to change that an open PR holds today: `components/buildingMap.ts` and `components/roomPlaces.ts` (#2397 PRIV-1); `apiRouteInventory.json` (#2397, #2393; registration exception); `package.json`, `apply-migrations.yml` (#2403, #2400, #2398; registration exception). Not planned but near: `AthleteWorkspace.tsx` and `athleteWorkspace.test.tsx` (#2401 REC-1); FC-1 adds no link inside the workspace for that reason (the corridor door is the way in).
- Before each build PR is pushed, its files are checked again against every open PR; any shared file outside the registration exception is posted here and waits for App Overwatch.

## 9. Questions

**QUESTION FOR App Overwatch: Q1. Does the gym admin see an athlete's earned page?**
Official: (A) No: the athlete, any coach of the gym and a linked guardian, as the mock says; the existing achievement reads keep their roles unchanged (Recommended). (B) Yes: the gym admin too, as today's achievement reads already allow.
Plain English: the design says "you, your coach, your guardian, and nobody else". A gym admin can already read most of these items on other screens; A keeps this page to the three people the design names.
Checked, not answered in: OWNER_DECISIONS (floor card, workspace, earned, recognition, 1% club, goals, guardian, admin), docs/research (no floor card hit beyond an unrelated stage-1 scrub line), W4_SIZING (no section), the brief, this PR's comments.

**QUESTION FOR App Overwatch: Q2. Which goals count as "goals reached"?**
Official: (A) The athlete's own-words goals that have a recorded reached moment (`reached_at`, the "I did it" mark, undone within 10 minutes) (Recommended). (B) Also coach-set SMART goals whose free-text status reads "completed", which carry no reached date.
Plain English: only own-words goals record when they were reached. A SMART goal's status is a word anyone with access can type, with no date.
Checked, not answered in: OD-2026-10-12-011, OD-2026-10-17-003, OD-2026-10-09-004, the brief, docs/research, this PR's comments.

**QUESTION FOR App Overwatch: Q3. What unlocks each locker finish?** Decided 2026-12-20: **A** (App Overwatch, comment 7896013464), then replaced the same day by the revised ladder in section 3 (comment 7896095822; see Answers).
Official: (A) Each finish is tied to one kind of item already on the page, no counts: plank from the start; canvas with the first milestone; hide with the first coach recognition; brass with a confirmed 1% Club membership; computed at read time so it follows the award (Recommended). (B) Jason sets the ladder (the mock shows "Plank · start", "Canvas duck · 30 days", hide and brass unearned, with no rule for the last two), asked of him through App Overwatch.
Plain English: the ruling says the athlete picks a locker finish and the idea says extras are unlocked by real accomplishments. The mock does not say what unlocks hide or brass. A reuses things the athlete already earns, with no new number to chase.
Checked, not answered in: OD-2026-09-29-003 item 7, the salvage capture (lists "which accomplishments unlock what" as open), `floor-card.html`, the brief, this PR's comments.

**QUESTION FOR App Overwatch: Q4. Who sees an adult's card?**
Official: (A) The person only (Recommended). (B) The person and the gym admin. (C) Everyone signed in at the gym.
Plain English: the athlete's page has three readers because a coach and a parent look after a child. An adult has nobody in that position, and "a personal space per user" reads as theirs.
Checked, not answered in: OD-2026-09-29-003 item 7, the ruling's option text, the salvage capture, the brief, this PR's comments.

**QUESTION FOR App Overwatch: Q5. Which certifications show on an adult's card?**
Official: (A) Every current clearance type except the state-statutory ones (Background Check is the only seeded one, `clearance_type_seeds` migration :101-104), with its name and issued date; a lapsed one leaves the card (Recommended). (B) All current types, Background Check included. (C) None: certifications stay on Certified & Cleared only.
Plain English: SafeSport, the USA Boxing coach certification and CPR are things a person earns. A background check is a safeguarding clearance, not an accomplishment.
Checked, not answered in: OWNER_DECISIONS (credential, certification, clearance, SafeSport, background), the coach development migration header, the brief, this PR's comments.

**QUESTION FOR App Overwatch: Q6. Build a new adult recognition record (FC-6)?**
Official: (A) Yes; given by the gym admin only (organization_admin, admin); closed list of positive kinds approved in FC-6a; append-only; no points (Recommended). (B) Yes; given by the gym admin and coaches. (C) No new table: adult cards carry existing records only, and a board member's card stays empty.
Plain English: staff, volunteers, board members and most parents have nothing in the app that counts as something earned. A gives them one thing that does, given by a person, the same way a coach recognises an athlete.
Checked, not answered in: the ruling's option text (it says new records are needed, not which), OWNER_DECISIONS (recognition, volunteer, board), the brief, this PR's comments.

**QUESTION FOR App Overwatch: Q7. What is on a coach's card from existing records?**
Official: (A) Sessions coached (seals at 5, 13, 34, 89, 233 completed runs), drills floor-tested, the coach's own completed development goals, and certifications per Q5 (Recommended). (B) Sessions coached and certifications only (development goals are self-entered and unverified).
Plain English: A uses four things the app already records about what a coach did. B leaves out the one the coach types in about themselves.
Checked, not answered in: OWNER_DECISIONS (coach development, sessions coached, floor-tested), the coach development migration header, the brief, this PR's comments.

**QUESTION FOR App Overwatch: Q8. What is on a parent's card from existing records?**
Official: (A) Family goals marked done for their children (the goals that guardian may read), plus adult recognitions if Q6 is A or B (Recommended). (B) Also parent tasks marked done.
Plain English: family goals are what the household agreed to do to support the child. Parent tasks are errands a coach asked for ("bring gloves Thursday"), which read as chores, not accomplishments.
Checked, not answered in: OWNER_DECISIONS (family goals, parent tasks), the family goals migration header, `parentTasks.ts` header, the brief, this PR's comments.

**QUESTION FOR App Overwatch: Q9. Does change 6 also reword the comment stored on the FC-2a table?** (Asked 2026-12-20. It does not hold up FC-2b; FC-2b goes ahead on A unless you answer B.)
Official: (A) No. The plan and the new code carry the new words. The comment already stored on `pilot.athlete_earned_item_display` stays (`earned_choices_migration.sql:172`: "A choice never outlives its award: it is shown only while the item is live, and kept, not shown, while it is undone"), because it says the same thing in substance. FC-2b and FC-2c then add no migration (Recommended). (B) Yes. A small follow-up to the `earned-choices` migration changes that one comment; its runner already rewrites a comment only when it differs. App Overwatch applies it.
Plain English: change 6 quotes the plan's rule, and the same words are also stored in the database as a note on the table. Changing that stored note means changing a migration, which these two PRs otherwise do not need.
Checked, not answered in: comment 7896013464, OWNER_DECISIONS (FLOORCARD, Locker, finish ladder, earned choices), docs/research (no FLOORCARD file), W4_SIZING (no section), the brief, this PR's comments.

## 10. Not in this plan

- Any database, staging or production action; applying any migration.
- The page's name (Jason, at build time).
- Gear artwork or any image.
- Mentorships on the page; anything on the gym TV, the wall or public pages.
- A change to `AthleteAchievements.tsx`, the existing achievement routes, or any existing role, gate or permission line.
