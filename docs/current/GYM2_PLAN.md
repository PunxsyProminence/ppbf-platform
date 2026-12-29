# GYM-2: a second gym, built for wrestling

Authority: OD-2026-12-24-005 and OD-2026-12-28-001. First read on `main` `ac828530cde66d64b16e0916a0cfdf7b85eb6ee6`, 2026-12-24; step 1 re-read on `49e61a6e8ffa1f46f9daf6f0e1e9e81c4b322628`, 2026-12-28. Source inspection unless a line says otherwise.

One app, one schema, one set of safety rules. The wrestling gym is an ordinary organization row plus a sport setting, not a copy of the code.

## Step 1: a safe second gym

No real member's record goes into the second gym until step 1 is done, 1a's open routes included.

| PR | What | State |
|---|---|---|
| 1a | Read isolation: `gymIsolationSweep.pg.test.ts` asks every GET route from gym A with gym B's rows present, then gone | PR #3006. 267 of 317 proven, 1 public by design, 49 open (below) |
| 1b | Write isolation: `gymWriteIsolation.pg.test.ts` finds a request that works on each POST, PATCH, PUT and DELETE route, then sends it from gym A | PR #3142. 208 of 383 proven, 175 open (below) |
| 1c-1 | A gym removes a guardian only from itself (`loginLeavesGym.ts`) | PR #3162. OD-2026-12-28-002 |
| 1c | One login for a person in both gyms, with a gym switch | Next. Jason's answer below. Touches sign-in: two reviewers |
| 1d | Each gym's own name on its own screens | Signed-in screens built; the paired TV, sign-in email and SHADOW are open, listed below |

### What is still open, by name

`apps/web/src/server/pilot/gymIsolationOpen.json` names every route the two suites do not prove, and every action they know of and did not see work. Both suites fail on one that is not in it, so a new route is proven or listed. An action hidden in a helper, which neither the route's text nor its refusal names, is not listed. Measured 2026-12-28:

| List | Reads (GET) | Writes |
|---|---|---|
| Young people's records | 9 | 104 |
| Young people's records, queries read by hand | 10 | |
| Gym settings, staff, library and tools | 16 | 44 |
| Always the operating gym, signed in or not (1d) | 3 | |
| Sign-in, platform owner, signed out, or no gym's records | 11 | 27 |
| **Total** | **49** | **175** |

`writeActions` holds 117 more: a thing a route can be asked to do that was not seen to work in both gyms, 52 of them on proven routes. Some are only a status the code compares.

Not proven is not leaking: every route was asked from gym A, and no answer showed gym B's text and no request changed a gym B row. It means the suite never saw the route do its work, so it cannot tell. A route is done when it is proven, or when its queries are read by hand and noted here.

Read by hand means (SOURCE-INSPECTED) the query that fetches the record takes the session's organization. Not every helper around it was read.

### 1a: athlete tables no GET answer showed

Of 118 tables that name an athlete, 94 changed an answer when gym B's rows were there. These 24 did not (`PPBF_ISOLATION_EVERY_TABLE=1`): `app_note_events`, `assessments`, `athlete_competence`, `athlete_earned_choices`, `athlete_earned_item_display`, `athlete_floor_plans`, `athlete_pathway_minor_allowances`, `athlete_reached_out_marks`, `athlete_release_restrictions`, `athlete_weight_cut_plans`, `behaviour_observations`, `behaviour_observations_drafts`, `capture_participants`, `knowledge_ladder_snapshots`, `medical_intake`, `nutrition_recovery_alerts`, `nutrition_recovery_rule_runs`, `progression_gap_start_day_attempts`, `retained_media_consent_restrictions`, `session_load`, `shadow_formula_baseline_snapshots`, `shadow_formula_observations`, `skill_rating_pair_reviews`, `waivers`. `shadow_message_citations` names no athlete and showed no text either; its join carries the organization (`shadowConversations.ts`).

### 1b: what the write sweep does, and what it found

Every row a request touches is journaled with its gym, then put back. A route is proven when a request that works in gym B, and one that works in gym A, both leave the other gym's rows alone. Working means a row of that gym's changed, or, for the 17 routes that only read by POST, that the answer held that gym's rows. Then:

- each working gym A request is sent again with gym B's ids in its links, lists included;
- a parent's requests are sent again with the parent linked to the child in gym B only;
- every working request is sent again with gym B's rows gone, so a count or a status taken from gym B shows. Times of day are left out of that comparison, and so is an answer that is never the same twice.

**Links that were stored unchecked, fixed in the same PR.** Each could name another gym's record, or one nobody holds. A safety flag and a conduct concern are now saved without a bad link, and the answer says it was dropped; the others are refused. Every reader of these links found by a text search stays inside the gym (SOURCE-INSPECTED), so none was seen to show the other gym's record.

| Record | Link |
|---|---|
| SHADOW recommendation | formula result (also another child's) |
| Safety flag | activity (also another child's) |
| New athlete (roster form, or a promoted intake case), a change of coach, a coach review | coach |
| Data collection request | assessment protocol |
| Conduct concern | behavior standard |
| Local finding | activities, assessments |
| Session run | activity |

**Left unchecked on purpose:** the incident id on a medical restriction. A coach types it by hand, and a wrong one must not stop a medical stop from being saved.

**The first version of this suite overstated its result.** It said 202 proven. Two independent reviews showed that 22 of those had changed nothing, that several routes had only one of their actions tried, and that nine breaks went unseen, among them a consent withdrawal, a sign-off, a pain-report count and a list of links. A second round found three actions neither tried nor listed. The breaks from both rounds that were shown to do harm are caught now.

**Deliberate breaks, one at a time, 2026-12-28, on this version:** the organization filter taken out of 30 writes and checks: 27 caught. Three did no harm without it: two injury updates cancel themselves when a second row matches, and a gap id is unique across gyms. Each of the seven new link checks taken out: caught. In the read sweep: with the guardian check broken, 31 routes reported; with the filter gone from the list that expires old recommendations when it is opened, caught.

Thirty-five columns link to a gym's row by id alone (`linksByIdAlone` in the report), and others have no foreign key at all. There only the code stops a wrong link. Whether a link names another child of the SAME gym is checked where the table above says so, and is not swept. Known miss in the read sweep: whether a symptom report was answered (`sparringSymptoms.ts`, `answered_since`) can lose its gym filter unseen.

### 1c: one login, a gym switch

Jason, 2026-12-28 (OD-2026-12-28-001): a person in both gyms has one login. This replaces App Overwatch's reading in PR #3006 (comment 8036853595) for two gyms only.

What is there: `pilot.organization_memberships` holds one role per person per gym, and a session carries its gym and takes its role from that gym's membership (`auth.ts` `resolvePrincipal`; `sessionRoleFromMembership.pg.test.ts`). Both sweeps run on such people.

What is missing:

- **Before a guardian can join a second gym: the purge must learn one gym's side.** A gym that deletes a guardian whose login another gym still uses puts its guardian record, membership and profile on a closed login of its own, and that is what is marked deleted and purged a year later (`guardianLeavesOneGym.pg.test.ts`). What the person WROTE OR READ in that gym still names the login that lives on: messages, replies, goals, read marks and SHADOW chats. After an ordinary deletion the purge clears those too. More than 30 tables refuse a change of author, so this needs its own design. The purge already works one gym at a time for an athlete's login (`deidentifyLoginShadowRows`), which is the pattern to extend. The closed login's id carries which login it came from (`closedSideOfSql`), so the purge can find both; it already does for the two-year hold on a flagged SHADOW chat, and for the name scrub.
- **Also before that: what a gym can still tell or lose after such a deletion** (reviews of #3162). Inviting the same email again, or moving a guardian to it, answers "cannot be used here" instead of "was deleted". The closed login's id shows as `closed-...` on `admin/staff`, `admin/data-quality/duplicate-guardians` and, after an unlink, the admin audit log. Adding the guardian back is refused, because the closed side holds their record's id. A session made while the deletion ran is not ended; it opens nothing unless they are added back. After a move to a new email the old login shows as active on the people list, with its membership ended. The feedback queue (`feedback.ts`) shows a submitter's email only from their home gym, so it loses it, and a closed report of theirs stays listed. A login's change of home gym and role is in no audit row. A coach another gym switched off keeps their login when this gym deletes them as a guardian, because only that gym should decide about its own staff; nothing in the app deletes a staff login, so it stays until that gym acts.
- A switch. Every sign-in mints the session in the account's home gym, and no route changes it.
- A safe way to add a second membership. `/api/pilot/platform/organizations/memberships` moves the login's home gym instead, and since #3162 refuses a guardian of another gym (`GUARDIAN_IN_ANOTHER_GYM`), as a parent invite refuses someone active in another gym. Lift both when the two points above are done. For someone already in both, changing their role there still moves the login's home, and switching them off there still closes it in both gyms; `/api/pilot/platform/staff` refuses a login that exists in another gym, and an athlete's login is refused a second gym.
- Code that treats the home gym as the only one. By a text count, 43 statements in 28 files match on `accounts.organization_id`. Seen in the sweep: a coach whose home is gym A is not an active coach in gym B for `admin/coach-coverage`. Each needs reading before the switch ships.

### 1d: each gym's name

`pilot.organization_profiles` holds one profile per gym. `screenGym.ts` chooses for the root layout: with nobody signed in, the operating gym (`OPERATING_ORGANIZATION_ID`), as before; signed in, the session's gym. A gym with no profile shows its organization name and no other fact. The homepage and `/wall` name the operating gym whoever reads them, because their content is the operating gym's.

Still the operating gym's name for everybody:

- the paired gym TV (`app/wall/page.tsx`): its key is sent only to `/api/pilot/tv`, so the page cannot tell which gym it is in, and that answer carries no name;
- the sign-in email (`magicLinkStore.ts`, `gymProfile`);
- SHADOW's first line, live and queued (`shadow/chat/route.ts`; `shadowJobProcessor.ts`, three places; a queued job's trust check does not hand over the gym);
- the installed app's name (`app/manifest.ts`), which a browser asks for without a session;
- the title, not the text, of the donate, privacy and refund pages, the other way round: a signed-in person of another gym sees their own gym's name after the page's;
- a labelling session, which the layout reads as signed out;
- fixed words: `UsabMembershipPanel.tsx` says PPBF is a registered USA Boxing club, which is a fact about one gym and not a name to swap.

## Step 2: wrestling setup

A sport setting per gym that chooses its starting sport, contact levels, coach certifications, SHADOW wording and safeguarding words. Found so far:

- `disciplineSeeds.ts` registers wrestling for every new gym, inactive.
- `session_scripts`, `drill_library` and `cohort_definitions` default `discipline` to `boxing`.
- Contact levels stop at `controlled_sparring` and `open_sparring`; there is no live-wrestling level.
- `clearanceTypeSeeds.ts` gives every new gym a USA Boxing coach certification.
- The SHADOW chat and film-study prompts describe boxing.
- `shadowDisclosure.ts` tells sport talk from harm with boxing words. INFERRED: ordinary wrestling talk may file as harm. This is a safeguarding change and gets its own PR and review.

## Step 3: wrestling tools

Drills, practice plans, weigh-ins, matches and results. The wrestling league tables hold seasons, events and a roster only; their migration says the rest must come from a real league's requirements, so this step starts with those, not with a guess.
