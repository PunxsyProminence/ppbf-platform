# ARRIVAL-1 plan: the athlete's arrival, in order, and a door-tablet arrival mode

Lane: APP DESIGN (signed-in app screens), opened 2026-12-15 by App Overwatch on the owner's words "lets open a lane to do what the website and hompage lane is doing only for inside the app".

Owner's pick, 2026-12-15, in this lane: asked "Build athlete arrival as mocked, with the tablet arrival mode?" (options "Yes, as mocked" / "Mock Parent Hub first"), he answered **"Yes, as mocked"**. OWNER_DECISIONS entry owed (App Overwatch's records PR).

The mock he picked is outside the repo (`Documents\PPBF-overwatch\app-design\mock-arrival\index.html`, placeholder athlete "Sam Example"). It was checked by ChatGPT through the third-party review lane on 2026-12-15 (desk review; it added the tablet arrival mode).

Facts read at origin/main `7a419e1b6`. Paths are under `apps/web`. Labels: OBSERVED (read in code, with file:line), INFERRED, UNVERIFIED.

## 1. What is wrong today

| Finding | Where | Label |
|---|---|---|
| Three arrival buttons in three places: Start training in My Corner, "I'm here" under the tab rail, How I feel today as the tab's content further down. | `components/AthleteWorkspace.tsx:3831-3856` (My Corner), `:3919` (I'm here), `:4882` (the panel) | OBSERVED |
| Before the check-in panel come: header, My Corner (7 panels and 2 links), the rail (2 rows), I'm here, the on-the-floor line, the fight card, Gym Notices, the chalkboard. | `AthleteWorkspace.tsx:3778-3955` | OBSERVED |
| How I feel today shows four 1-5 questions at once; each is a 5-across grid on a tablet and 5 stacked buttons on a phone: 20 big buttons in a column, then sleep and body mass. | `components/AthleteCheckInPanel.tsx:121`, `:593-650` | OBSERVED |
| On a shared gym tablet the only ways to end a turn are the header's Logout and the 1-hour idle sign-out. | `components/GlobalRoleHeader.tsx:279-296`, `components/TabletIdleSignOut.tsx`; 1 hour per OD-2026-11-19-009 | OBSERVED |
| A device can already be marked a gym tablet (a key in that browser, set by a gym admin). | `src/lib/gymTabletMark.ts:21-38` (`isGymTabletMarked`, `subscribeGymTabletMark`) | OBSERVED |

## 2. What changes (four PRs)

### PR a: How I feel today, one question at a time
Only `components/AthleteCheckInPanel.tsx` and its tests.
- The four short questions (`MINIMAL_CHECK_IN_KEYS`: energy, soreness, mood, stress; `src/shared/wellnessScales.ts:135`) come **one at a time**, with "1 of 4" under the question.
- Each answer is a full-width button with its number and word, on every screen size. The words, numbers and accessible names stay as they are (`:132`).
- Tapping an answer saves it in the draft and opens the next question. Each question has **Back** and **Skip**. "Not answered — you can skip this." stays.
- After question 4: a list of the four answers in the words picked ("Not answered" where skipped), each with **Change**, then "+ Add more detail", then "Save how I feel".
- **Moved (named):** "How many hours did you sleep?" and "Body mass (optional)" move from the always-shown block into "+ Add more detail", with the five extra questions and the note, as the mock says.
- A restored draft with any answer opens on the list.
- The draft stays in page memory, as today (`checkInDraftRef`, `AthleteWorkspace.tsx:1375-1379`): no sessionStorage or localStorage, so it never outlives a sign-out on a shared tablet (build lane's GO, comment 7755076029, change 3).
- When the question changes, focus moves to the new question so a keyboard or screen reader follows it.
- Not changed: what is saved, the route, the saved view, the yesterday line, the baseline line, the sleep trend, "This is not your attendance."
- New words: "1 of 4" (and 2, 3, 4), "Back", "Skip", "Change".
- About 200 to 260 lines outside tests.

### PR b: Today in arrival order
Files: `components/AthleteWorkspace.tsx`, `components/AthleteCorner.tsx`, and tests.
On the Today group's opening tab, How I feel today (`bio-checkin`, `AthleteWorkspace.tsx:198`), from the top:
1. Header (unchanged).
2. Report pain, then the training hold and the medical restriction notice (unchanged: My Corner's first panel and its `afterPain` slot).
3. **I'm here** (today's class; `AthleteImHere`, unchanged inside), moved up from under the rail.
4. **How I feel today** (the panel), moved up from the tab content.
5. **Start training** / End training (My Corner's panel, unchanged).
6. Your coach's work, Your goals, Open Schedule, Ask SHADOW (My Corner, unchanged).
7. The group rail, moved down from above I'm here.
8. The fight card.
9. **Gym today ▾**, a fold-out, closed at first: who's on the floor, Gym Notices, the chalkboard.

AthleteCorner gets one slot between its pain panel and Start training, for 3 and 4. The panel is no longer drawn a second time as tab content. The Dashboard, the Floor and every other group keep today's order, except that on the Today group the rail comes after the steps (Floor: hold notices, I'm here, rail, content).
- **Moved (named):** I'm here, the check-in panel, the rail, the on-the-floor line, Gym Notices, the chalkboard.
- **Ruling this changes:** Overwatch Q2 A on #2020 put the rail under My Corner with I'm here after it, both above the fight card, notices and chalkboard. On Today the steps now come before the rail. Q-PHONE A on #2036 (Report pain on a phone's first screen) is kept.
  - The comment at `AthleteWorkspace.tsx:3855-3860` is rewritten to say that on Today, Q2 A yields to the owner's "Yes, as mocked", so the next reader does not restore the old order.
  - PR b asks App Overwatch on its PR before it starts, after #2807 merges.
- New words: "Gym today".
- About 150 to 220 lines outside tests.

### PR c: the steps strip
Files: `components/AthleteWorkspace.tsx`, one new small component, and tests.
- Under Report pain and the hold, on How I feel today: **I'm here · How I feel today · Start training**. Each is a button that brings its card into view.
- A step that is done today shows **✓** and the word "Done". Colour is never the only sign (Law 3).
- Done comes from reads the page already makes:
  - I'm here: an attendance mark for one of today's classes (the schedule read `AthleteImHere` uses).
  - How I feel today: today's check-in record.
  - Start training: the open session or `checkedOutToday`.
- While a read is loading or failed, the step shows no ✓ and does not claim "not done".
- About 100 to 150 lines outside tests.

### PR d: arrival mode on a gym tablet
Files: `components/AthleteWorkspace.tsx`, `components/AthleteCorner.tsx`, one new small component, and tests.
- Applies when this device is marked a gym tablet (`gymTabletMark.ts`) and an athlete is signed in, on How I feel today.
- The mark is read through `subscribeGymTabletMark` (`useSyncExternalStore`, server snapshot false), so marking or unmarking takes effect without a reload.
  - Tests cover both directions, and the first render before the mark is read.
  - A test shows the athlete cannot set the mark. Only the gym admin's `GymTabletSettings.tsx:89` calls `setGymTabletMark`.
- **Shown:** Report pain with the hold and restriction notices, the steps strip, I'm here, How I feel today, Start training / End training, and the athlete's name with **Not you?**.
- **Pinned to the bottom of the screen:** **Done, sign me out**.
- **Hidden on that device only:** coach's work, goals, Schedule and SHADOW links, the rail, the fight card, Gym today. The header bar stays as it is, with its Logout and "Gym tablet" plate.
- **Done, sign me out** and **Not you?** take the full-load sign-out steps that `app/shadow/page.tsx:1281-1288` and `components/TabletIdleSignOut.tsx:138-139` take:
  1. End the session and wait for the server's answer (`endThisSessionWithOutcome`, `src/lib/signOut.ts:89`).
  2. Clear the role session (`clearRoleSession`).
  3. Load `/login` in full (`leaveForLogin`, `signOut.ts:109`, `window.location.replace('/login')`), so nothing of this athlete's page stays in memory.
  - The header's Logout is not the model here. It uses `router.replace('/login')` unless the page needs a document load (`GlobalRoleHeader.tsx:294-295`). A full load is the right choice for a shared tablet (build lane's GO, change 1).
  - Tests: Done and Not you? call `leaveForLogin` and never the router.
  - The idle sign-out also calls `markSessionBoundary()` before clearing (`TabletIdleSignOut.tsx:137`); Shadow's Logout does not. PR d settles whether it belongs here and names the choice on its PR.
  - If the server does not answer, the existing words (`SIGN_OUT_WORDS`) show under the button and the athlete stays signed in. Nothing says "signed out" when it is not.
  - No new sign-out code.
- **Not as mocked (named):** the mock's "Who's next?" screen. Done lands on `/login` as it is; the sign-in page's look belongs to the Website lane.
- **Where the name comes from:** UNVERIFIED. It will be the name the page already reads (the fight card's or the session's), checked at build time. No new read.
- New words: "Done, sign me out", "Not you?".
- About 150 to 220 lines outside tests.
- **Risk class:** it puts a sign-out on a shared tablet that minors use. Built as high risk, on Opus with high effort:
  - two fresh adversarial reviewers before READY-FOR-MERGE-CHECK;
  - the review lane's ChatGPT read before merge;
  - the owner's signed-in check on staging with a ZZ-AUDIT athlete before release.

## 3. Costs said once (built as mocked)
- **Gym Notices fold away:** they move into the closed "Gym today" fold-out, so a notice is seen only when someone opens it.
- **Fewer sleep and body-mass entries likely:** sleep and body mass move behind "+ Add more detail", one tap away. Lower burden is the point. Both papers below were checked on jssm.org on 2026-12-16:
  - A well-designed self-report measure should get quality data "with minimal burden on athletes and staff". Source: Saw, Main & Gastin 2015, "Monitoring Athletes Through Self-Report: Factors Influencing Implementation", J Sports Sci Med 14:137-146, Key Points.
  - Self-directed athletes rated minimal burden a key factor for keeping up with a self-report measure. Source: Saw, Main & Gastin 2015, "Impact of Sport Context and Support on the Use of a Self-Report Measure for Athlete Monitoring", J Sports Sci Med 14:732-739, abstract.
- **No menus in arrival mode:** on a marked gym tablet, Progress, Learn, Schedule and SHADOW are not reachable from Today. The athlete reaches them on their own phone or an unmarked device.
  - This is a device mode, not a gate on a daily action.
  - It does not touch the "not a lock" rule at `AthleteWorkspace.tsx:3896-3904`, which is about gating a minor's own data behind check-in.

## 4. Rulings kept
- Names: "How I feel today", "Start training", "I'm here" (OD-2026-10-17-001).
- Report pain first and one tap (`AthleteCorner.tsx` header comment; Q-PHONE A on #2036).
- No block on Start training from a training hold (OD-2026-10-06-024, OD-2026-11-29-001). Nothing here adds one.
- 1-hour idle sign-out on a gym tablet (OD-2026-11-19-009). Unchanged.
- Kiosk floors: 55 px taps, 19.1 px text (`kioskTapFloor`, `kioskTypeFloor`, `athleteKioskTypeFloor` tests). Every new control is a `btn btn--kiosk` or uses `--tap`.

## 5. Can / can't
| Step | Answer |
|---|---|
| Reorder Today, the stepper, the strip | CAN: the code is read above, and all the reads exist. |
| Arrival mode from the device mark | CAN: `gymTabletMark.ts` exports the read and the change event. |
| Done / Not you? with the header's sign-out steps | CAN: `signOut.ts` exports them. |
| Before/after pictures at 390 x 844 and 820 x 1180 | NOT SURE until a real `npm ci` in this worktree (about 5 minutes, about 1 GB). The method is RH-1's (#2798 body): a scratch page, never committed, renders `AthleteWorkspace` without the server guard, with the API answered from the browser. |
| How it feels on the real door tablet | CAN'T here: it needs a signed-in check on staging by the owner with a ZZ-AUDIT athlete. |

## 6. Order and overlap
- a, then b, then c, then d. Each is its own PR from main after the one before merges.
- Models and checks (build lane's GO, change 6):
  - PRs a to c: Sonnet, medium effort, one reviewer.
  - PR d: as its risk class above.
- PR a touches no shared file.
- #2807 (RH-1 PR b, open) changes `AthleteWorkspace.tsx` at hunks around lines 44, 304, 422 and 2167. PRs b to d change it around 3778-3960 and 4870-4900. No line is shared; App Overwatch's go-ahead is asked before PR b.
