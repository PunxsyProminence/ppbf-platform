# ADULTVIEW-1 PR a plan: an adult reads back their own session type and enjoyment (D18)

STATUS: plan only until a comment starting "OVERWATCH: GO".

## Source of the decision

D18 (16B-F5, Q-DC-3) is an AI decision: two Claude reviewers read main at
1e1478a9 and ran nothing. It sits under Jason's words of 2026-12-11, "i am going
to let AI finsih an approve everything, ill review everything at the end of the
build". It is not one of Jason's own rulings. Quoted from the lane brief:

> Does the athlete see the session type and enjoyment they typed at check-out?
> YES, for athletes 18 and over, on their own sessions only. Under 18 stays as
> it is now. Why: They read back their own words in a record they already open.
> Gate it on date of birth on the server. (familyRecordView.ts:132-142)

## Rulings checked (docs/current/OWNER_DECISIONS.md at 6cd0b926)

Searched for session_type, enjoyment and "read back". Found OD-2026-10-17-023
(the session-type tag is added to the check-in) and OD-2026-10-17-026 (a) (the
1-5 enjoyment tap). Neither says who reads the answers back. No ruling covers
the question, and none blocks D18. No CONFLICT.

## Finding confirmed at origin/main 6cd0b926 (OBSERVED)

- `apps/web/src/server/pilot/familyRecordView.ts:136-142`: `session_type` and
  `enjoyment` are in `SESSION_WITHHELD_FROM_FAMILY_FIELDS`, "until the code that
  writes it decides who reads it back". `toFamilySession` (`:165-182`) sends
  neither field, whatever the athlete's age. CONFIRMED. (The cited range
  132-142 starts four lines early. The finding is at 136-142.)
- `apps/web/app/api/pilot/sessions/get/route.ts:30`: an athlete caller gets
  `toFamilySession(sessionRecord)`. This is the read behind the record the
  athlete opens. `AthleteWorkspace.tsx:4189` mounts
  `<SessionDetail reader="athlete">` under Your Last Sessions, and
  `RecordDetails.tsx:193-195` reads `sessions/get`.
- `apps/web/components/RecordDetails.tsx:22-25`: the screen never draws
  `session_type` or `enjoyment`, for anyone.
- `apps/web/src/server/pilot/privacyTiers.ts:219-230` and
  `apps/web/src/shared/enjoyment.ts:10-13` describe the withholding as waiting
  on a ruling.
- Already true, and unchanged here: `assertActorCanAccessAthlete`
  (`access.ts:410-421`) admits an athlete only to their own athlete_id. Parents
  are refused by `requireRole` at `sessions/get/route.ts:13`.
- What is stored. The check-out writes `session_type` and `enjoyment` from the
  athlete's own answer (`entities.ts:260`, `:326-327`; `contracts.ts:90-98`,
  where an absent key leaves the stored value unchanged and null means "not
  said"). The read-back shows the stored value as it is: null reads "Not
  recorded". Nothing is inferred or filled in.

## Fix

1. `familyRecordView.ts`
   - New `toAdultOwnSession(row)`: `toFamilySession(row)` plus `session_type`
     and `enjoyment`. Each is the stored value if it is valid (`isSessionType`,
     `isEnjoymentLevel`), and null otherwise.
   - New `athleteIsAdultOnFile(organizationId, athleteId, now)`: reads the
     stored `dob` with `to_char(dob,'YYYY-MM-DD')` from the live athlete row in
     this organization, then applies `!isMinor(dob, now)` from
     `src/lib/minorAge.ts`, the one rule (18 on the gym's day). An unknown or
     unreadable dob is a minor (OD-2026-10-04-010). This is the same pattern as
     `athlete/injuries/route.ts:75-83`.
   - The two arrays (`FAMILY_SESSION_FIELDS` and
     `SESSION_WITHHELD_FROM_FAMILY_FIELDS`) are not changed. The column test in
     guardianContactProjection.pg.test.ts holds as it is. Only the comment
     changes.
2. `sessions/get/route.ts`: the adult shape goes only to a caller who meets all
   three conditions: (a) role `athlete`, (b) `principal.athleteId ===
   session.athlete_id`, and (c) `athleteIsAdultOnFile` is true. Every other
   athlete gets today's `toFamilySession` answer, byte for byte, with no new
   key. Staff keep the row. The parent refusal and the access check are
   unchanged. The dob read runs only for an athlete caller.
3. `RecordDetails.tsx`, `SessionDetail` with `reader="athlete"`: two rows,
   "Session type" (the label from `SESSION_TYPES`) and "Enjoyment" (the label
   from `enjoymentLabel`). Each is drawn only when the server sent that key, and
   a null value reads "Not recorded". The staff view draws exactly what it
   draws today: staff are already sent the row, and D18 is about the athlete
   only. The header comment is updated.
4. Comments only: `privacyTiers.ts` notes for `sessions.session_type` and
   `sessions.enjoyment` (the tier and `enforcedBy` are unchanged), and the
   header of `shared/enjoyment.ts`.
5. `sessions/list` is unchanged (INFERRED scope). D18 names "a record they
   already open", which is `sessions/get`. The list screen
   (`AthleteWorkspace.tsx` StoredSession) draws neither field. If Overwatch wants
   the list included as well, say so in the GO.

## Not changed

No role, gate, reader, consent rule or audit row changes. No migration. No new
warning, no AI. Minors, an athlete with no dob or an unreadable dob, and parents
get exactly today's answer.

## File allowlist

- `apps/web/src/server/pilot/familyRecordView.ts`
- `apps/web/app/api/pilot/sessions/get/route.ts`
- `apps/web/components/RecordDetails.tsx`
- `apps/web/src/server/pilot/privacyTiers.ts` (comment only; shared file, so
  origin/main is merged in before READY)
- `apps/web/src/shared/enjoyment.ts` (comment only)
- `apps/web/src/server/pilot/apiRouteInventory.json` (the sessions/get notes
  line only; shared file, so origin/main is merged in before READY)
- Tests: `apps/web/app/api/pilot/sessions/get/route.test.ts`,
  `apps/web/src/server/pilot/familyRecordView.test.ts`,
  `apps/web/components/recordDetails.test.tsx`
- This plan file.

## Named test (pass/fail)

```
cd apps/web && npx jest app/api/pilot/sessions/get/route.test.ts src/server/pilot/familyRecordView.test.ts components/recordDetails.test.tsx
```

Cases:

- An adult (18 today) reads their own session and gets `session_type` and
  `enjoyment`, null when unanswered.
- These callers get exactly today's body, with no new key: 17 with the 18th
  birthday tomorrow on the gym's day, a null dob, an unreadable dob, and a
  deleted athlete row.
- A coach gets the row unchanged. A parent is still refused.
- The athlete screen draws the two rows only when the keys are sent. The staff
  screen draws neither.

Negative control: the same adult cases fail against origin/main's source.

## Size

About 90 changed lines outside tests. This is one PR. There is no later PR.

## Reviewers

There will be two fresh-context subagents. One checks the fix against D18 and
its edge cases. The other checks that no role, gate, reader, consent rule or
audit row changed meaning, across roles and organizations.
