# GYM-2: a second gym, built for wrestling

Authority: OD-2026-12-24-005 and OD-2026-12-28-001. First read on `main` `ac828530cde66d64b16e0916a0cfdf7b85eb6ee6`, 2026-12-24; step 1 re-read on `49e61a6e8ffa1f46f9daf6f0e1e9e81c4b322628`, 2026-12-28. Source inspection unless a line says otherwise.

One app, one schema, one set of safety rules. The wrestling gym is an ordinary organization row plus a sport setting, not a copy of the code.

Its name is **Punxsy Prominence Wrestling**, and the main gym's opening list is reviewed before it (OD-2027-01-01-004). A gym's id cannot be changed once it is made, and no screen renames a gym; the id to enter is `punxsy_prominence_wrestling`.

## Step 1: a safe second gym

No real member's record goes into the second gym until step 1 is done, 1a's open routes included.

**Who it starts with (OD-2027-01-01-001): Jason, one coach and the athletes.** Nobody there signs in as a parent, so a parent's login in two gyms is not needed to open it. An athlete under 18 still has a guardian on the gym's record, by name and relationship, without a login. Some athletes will be in both gyms (OD-2027-01-01-003): to start, as two people to the app, with a record and a sign-in ID in each, and nothing carried between them.

| PR | What | State |
|---|---|---|
| 1a | Read isolation: `gymIsolationSweep.pg.test.ts` asks every GET route from gym A with gym B's rows present, then gone | PR #3006. 283 of 320 proven on 2027-01-01, 1 public by design, 36 open (below). None of the nine listed as young people's records is left |
| 1b | Write isolation: `gymWriteIsolation.pg.test.ts` finds a request that works on each POST, PATCH, PUT and DELETE route, then sends it from gym A | PR #3142. 212 of 386 proven on 2027-01-01, 174 open (below) |
| 1c-1 | A gym removes a guardian only from itself (`loginLeavesGym.ts`) | PR #3162. OD-2026-12-28-002 |
| 1c | One login for a person in both gyms, with a gym switch | Next. Jason's answer below. Touches sign-in: two reviewers |
| 1d | Each gym's own name on its own screens | Signed-in screens built; the paired TV, sign-in email and SHADOW are open, listed below |

### What is still open, by name

`apps/web/src/server/pilot/gymIsolationOpen.json` names every route the two suites do not prove, and every action they know of and did not see work. Both suites fail on one that is not in it, so a new route is proven or listed. An action hidden in a helper, which neither the route's text nor its refusal names, is not listed. Measured 2027-01-01, on this branch:

| List | Reads (GET) | Writes |
|---|---|---|
| Young people's records | 0 | 100 |
| Young people's records, queries read by hand | 7 | |
| Gym settings, staff, library and tools | 15 | 45 |
| Always the operating gym, signed in or not (1d) | 3 | |
| Sign-in, platform owner, signed out, or no gym's records | 11 | 29 |
| **Total** | **36** | **174** |

**A screen's other views are proven by name too, since 2027-01-01.** Many GET routes answer a second question when one word is added: `?past=1`, `?scope=organization`, `?finished=true`. The first version of the read sweep never added one, so a route counted as proven on its first view alone. 50 such views are asked now: 37 are proven, and 13 are listed by name in `readViews` with why. Two of the 13 are young people's records, each read by hand: `training-holds?past=1` answers an adult athlete only, and the made-up one is a child; `session-scripts/runs?finish_answer=latest` needs a class that was finished with its answers. A view asked for in a way the sweep does not recognise (`modesIn`) is not listed.

**Deliberate breaks, 2027-01-01:** the gym filter taken out of 18 reads, 8 behind the nine screens and 10 behind other views. The sweep as it was before reported none of them; it reports every one now.

`writeActions` holds 119 more: a thing a route can be asked to do that was not seen to work in both gyms, 54 of them on proven routes. Some are only a status the code compares.

Not proven is not leaking: every route was asked from gym A, and no answer showed gym B's text and no request changed a gym B row. It means the suite never saw the route do its work, so it cannot tell. A route is done when it is proven, or when its queries are read by hand and noted here.

Read by hand means (SOURCE-INSPECTED) the query that fetches the record takes the session's organization. Not every helper around it was read.

### 1a: athlete tables no GET answer showed

Measured 2027-01-01: of 119 tables that name an athlete, 96 changed an answer when gym B's rows were there. These 23 did not (`PPBF_ISOLATION_EVERY_TABLE=1`): `app_note_events`, `assessments`, `athlete_competence`, `athlete_earned_choices`, `athlete_earned_item_display`, `athlete_floor_plans`, `athlete_pathway_minor_allowances`, `athlete_reached_out_marks`, `athlete_release_restrictions`, `athlete_weight_cut_plans`, `capture_participants`, `improvement_drafts`, `knowledge_ladder_snapshots`, `medical_intake`, `nutrition_recovery_alerts`, `nutrition_recovery_rule_runs`, `progression_gap_start_day_attempts`, `retained_media_consent_restrictions`, `session_load`, `shadow_formula_baseline_snapshots`, `shadow_formula_observations`, `skill_rating_pair_reviews`, `waivers`. `shadow_message_citations` names no athlete and showed no text either; its join carries the organization (`shadowConversations.ts`). Step 1 is not done until each of the 23 is shown in an answer, or its readers are read by hand and noted here.

### 1b: what the write sweep does, and what it found

Every row a request touches is journaled with its gym, then put back. A route is proven when a request that works in gym B, and one that works in gym A, both leave the other gym's rows alone. Working means a row of that gym's changed, or, for the 17 routes that only read by POST, that the answer held that gym's rows. It counts only when the same request, sent again, is answered the same way and changes the same tables; new ids and times of day are left out of that comparison. The read sweep likewise counts only a request gym B is answered twice the same. One that varies is not proven. Then:

- each working gym A request is sent again with gym B's ids in its links, lists included;
- a parent's requests are sent again with the parent linked to the child in gym B only;
- every working request is sent again with gym B's rows gone, so a count or a status taken from gym B shows. Times of day are left out of that comparison, and so is an answer that is never the same twice.

**Links that were stored unchecked, fixed in the same PR.** Each could name another gym's record, or one nobody holds. A safety flag, a conduct concern and a medical restriction are now saved without a bad link, and the answer says it was dropped; the others are refused. Every reader of these links found by a text search stays inside the gym (SOURCE-INSPECTED), so none was seen to show the other gym's record.

| Record | Link |
|---|---|
| SHADOW recommendation | formula result (also another child's) |
| Safety flag | activity (also another child's) |
| New athlete (roster form, or a promoted intake case), a change of coach, a coach review | coach |
| Data collection request | assessment protocol |
| Conduct concern | behavior standard |
| Local finding | activities, assessments |
| Session run | activity |
| Medical restriction | sparring incident |

**The first version of this suite overstated its result.** It said 202 proven. Two independent reviews showed that 22 of those had changed nothing, that several routes had only one of their actions tried, and that nine breaks went unseen, among them a consent withdrawal, a sign-off, a pain-report count and a list of links. A second round found three actions neither tried nor listed. The breaks from both rounds that were shown to do harm are caught now.

**Deliberate breaks, one at a time, 2026-12-28, on this version:** the organization filter taken out of 30 writes and checks: 27 caught. Three did no harm without it: two injury updates cancel themselves when a second row matches, and a gap id is unique across gyms. Each of the seven new link checks taken out: caught. In the read sweep: with the guardian check broken, 31 routes reported; with the filter gone from the list that expires old recommendations when it is opened, caught.

Thirty-five columns link to a gym's row by id alone (`linksByIdAlone` in the report), and others have no foreign key at all. There only the code stops a wrong link. Whether a link names another child of the SAME gym is checked where the table above says so, and is not swept. Known miss in the read sweep: whether a symptom report was answered (`sparringSymptoms.ts`, `answered_since`) can lose its gym filter unseen.

### 1c: one login, a gym switch

Jason, 2026-12-28 (OD-2026-12-28-001): a person in both gyms has one login. This replaces App Overwatch's reading in PR #3006 (comment 8036853595) for two gyms only.

What is there: `pilot.organization_memberships` holds one role per person per gym, and a session carries its gym and takes its role from that gym's membership (`auth.ts` `resolvePrincipal`; `sessionRoleFromMembership.pg.test.ts`). Both sweeps run on such people.

What is missing:

- **Not needed to open (OD-2027-01-01-001). Before a guardian can join a second gym: finish the purge of one gym's side.** A gym that deletes a guardian whose login another gym still uses puts its guardian record, membership and profile on a closed login of its own, which is marked deleted and purged a year later. That purge also clears what the person wrote or read in that gym, by the same rules as an ordinary deletion, and nothing of the other gym's (`purgeOneGymsSide`; `guardianLeavesOneGym.pg.test.ts` compares the two row by row). **One case is refused instead of half done:** 35 columns in 24 tables (`NOT_CLEARABLE` in `loginLeavesGym.ts`: family thread posts, family goals, the three read marks and staff records) have guards that let go of a writer only when the whole login is deleted. A guardian with a row there is not deleted while another gym uses the login (409, `GUARDIAN_RECORDS_NOT_CLEARABLE`). A migration that lets those guards admit one login in one gym empties the list.
- **Also before that: what a gym can still tell or lose after such a deletion** (reviews of #3162). Inviting the same email again, or moving a guardian to it, answers "cannot be used here" instead of "was deleted". The closed login's id shows as `closed-...` on `admin/staff`, `admin/data-quality/duplicate-guardians` and, after an unlink, the admin audit log. Adding the guardian back is refused, because the closed side holds their record's id. A session made while the deletion ran is not ended; it opens nothing unless they are added back. After a move to a new email the old login shows as active on the people list, with its membership ended. The feedback queue (`feedback.ts`) shows a submitter's email only from their home gym, so it loses it, and a closed report of theirs stays listed. A login's change of home gym and role is in no audit row. The other gym's own screens that read the home gym change when the login's home moves to it. Implementation decision, not an owner ruling: a coach another gym switched off keeps their login when this gym deletes them as a guardian, because only that gym should decide about its own staff; nothing in the app deletes a staff login, so it stays until that gym acts.
- A switch. Every sign-in mints the session in the account's home gym, and no route changes it.
- A safe way to add a second membership. `/api/pilot/platform/organizations/memberships` moved the login's home gym instead, and since #3162 refuses a guardian of another gym (`GUARDIAN_IN_ANOTHER_GYM`), as a parent invite refuses anyone another gym uses, its switched-off staff included (`otherGymUsingLogin`). Both refusals are implementation decisions, not owner rulings. Lift both when the two points above are done. Since OD-2026-12-31-002 the two platform routes ask someone another gym has, and change one gym's side of someone in both. An athlete's login is refused a second gym.
- **Who may add, as ruled (OD-2026-12-30-001):** the platform owner and each gym's own admin. An admin may learn that the person belongs to the other gym. The person is in the gym only once they accept (OD-2026-12-31-001). Built for coaches, staff and volunteers asked by a gym's own admin (`gymInvitations.ts`, table `pilot.gym_invitations`, migration `gym-invitations`):
  - The add-staff form, given an address whose login is another gym's, asks instead of refusing. The question waits until it is answered or taken back; it has no end date, and gives no access.
  - The person answers in the gym switch, with the sign-in that role needs. The gym's record says yes or no; no message is sent to either side.
  - A login that is deleted, an athlete's, a PIN login or the platform owner's is refused as before, with the same neutral words. One that is switched off is asked like any other, or asking twice would tell this gym when another one switched the person off; it cannot answer until it is on.
  - Any other write of the person's membership in that gym closes the question (a trigger, in the migration), so it cannot be used to come back in later.
  - Until the person joins, the gym's record names them by the address its admin typed, never by their login's id.
  - Not yet: anyone who is a guardian in another gym (the refusal below). Someone who coaches at home may be an administrator or a board member in the other gym: they accept and switch on a Microsoft sign-in, which is the same one for both roles.
  - The platform owner asks too (OD-2026-12-31-002), from both of his forms and by one rule (`setMembershipOrAsk`), in any role but a parent's. He still sets straight away someone no open gym has, and a role change inside a gym. His Membership Off takes an open question back; for someone in both gyms it ends that gym alone, whatever their role there, which is how an administrator or board member who visits is removed; for someone who is not on in that gym it is refused, whoever else has them, because Off and then On would put them in unasked. Account Status switches the whole login: off from the page of any gym they are on in, back on from their home gym's page only, because that switches their place there on as well. While it is off that way they are still their gym's: adding them to the other one asks them, and they can answer once he restores them. It put them straight in before (review of 2027-01-01). If their gym itself lets them go, or he ends their place there with Membership Off, they are nobody's and are set straight away.
  - Known and left: a change of role in someone's home gym signs them out of both gyms; a gym's only admin can be switched off with no warning, by the platform owner as by the app before this; a gym that had switched someone off, asked them back and was told no can still switch them on (not ruled). Someone added while their first gym was closed or had let them go is in both, unasked there, if that gym then takes them back. Asked twice, a gym can tell that a login was deleted in between. An old switch-off by the platform owner still keeps a login off after two gyms have each switched it off, until he switches it on.
  - A volunteer who accepts gets their line on the volunteer roster then, by their address, pending.
  - Not ruled, and built the plain way: no end date, and the asking gym is not told of a "no" beyond its own record.
- **Switching a coach off, as ruled (OD-2026-12-30-001):** ends that gym's use only. Built in `switchInGym.ts` for coaches, staff and volunteers: either gym can switch off, and back on, its own side; the login goes off when both have; the platform owner's Account Status is still the whole login. What he switched off no gym switches on while another gym uses the login; a login only one gym uses is as before, and that gym's admin can switch it back on.
- **Signing out of every device now ends the login's sessions in every gym**, whether the person or a gym's admin presses it. It ended one gym's before. With a switch, a lost phone that had moved to the other gym would have stayed in, and could have moved back. An implementation decision, not a ruling: a gym's admin can so make someone sign in again at the other gym, and nothing more.
- **Still to do before the second gym has people** (reviews of 2026-12-31): a pop-up alert for the other gym only says "Open the app" and opens the gym you are in, where nothing shows; the gym button should say the other gym needs you. A class save still waiting to resend is dropped by a switch without a word (`saveQueue.ts` holds it in memory).
- **The gym switch is built** (`gymSwitch.ts`, `/api/pilot/auth/gyms`, step 1c-4): a person in two gyms moves this session to the other, for what is left of it, on the sign-in already given. A role that needs a stronger sign-in is refused with what to do. Away from home a session is judged by how it was signed in (`visitingSessionFits`), so a coach at home can be an administrator there on a Microsoft sign-in; at home the home role still decides. Other tabs keep showing the first gym until reloaded, but act in the second.
- Code that treats the home gym as the only one. About 190 statements on `pilot.accounts` were read by hand on 2026-12-29, about 115 of which use the home gym or home role. **Fixed for staff whose home is the other gym** (`visitingStaff.pg.test.ts`): push and email alerts, safety escalations among them, which were skipped; the credentials page and the verification queue; assigning a coach, by hand and by roster import; and names on schedules, cards, votes, feedback and the roster export. The login's `athlete_id` belongs to its home gym, so it is never looked up in the other one, where the same id is another child. Switching off and re-inviting end one gym's use (`switchInGym.ts`, `staffProvisioning.ts`). **Still open, by reading:** `transferOrganizationAdmin` and `promoteAccountToOrganizationAdmin` match on the home gym; a person whose home gym is suspended or left cannot reach the other, though alerts of the other are still sent to them; the SHADOW reviewer's view of a flagged chat shows no role for a visitor. An athlete login stays refused a second gym: several of these would then name another child.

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
