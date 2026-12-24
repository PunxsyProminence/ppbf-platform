# GYM-2: a second gym, built for wrestling

Authority: OD-2026-12-24-001. Read on `main` `ac828530cde66d64b16e0916a0cfdf7b85eb6ee6`, 2026-12-24. Source inspection unless a line says otherwise.

One app, one schema, one set of safety rules. The wrestling gym is an ordinary organization row plus a sport setting, not a copy of the code.

## Step 1: a safe second gym

No real member's record goes into the second gym until step 1 is done.

| PR | What | State |
|---|---|---|
| 1a | Read isolation: `gymIsolationSweep.pg.test.ts` asks every GET route from gym A with gym B's rows present, then gone | This PR. Tests and docs only |
| 1b | Write isolation: the same two gyms, every POST, PATCH, PUT and DELETE route; gym B's rows must not change | Next |
| 1c | One login in two gyms | Needs Jason's answer below. Touches sign-in |
| 1d | Each gym's own name on its own screens | Next |

**1c, what is there.** `pilot.organization_memberships` already holds one role per person per gym, and a session already carries its gym and takes its role from that gym's membership (`auth.ts` `resolvePrincipal`; proved by `sessionRoleFromMembership.pg.test.ts`). What is missing is a way in: every sign-in mints the session in the account's home gym, and no route switches it. The platform desk's staff route can move a login's home gym instead of adding a second. An athlete's login is refused a second gym (`auth.ts`, "Account already exists in another organization").

**1d, what is there.** `pilot.organization_profiles` holds one profile per gym, but `app/layout.tsx` always loads the operating gym's (`OPERATING_ORGANIZATION_ID`, `organizationProfileStore.ts`), signed in or not.

**Question for Jason, needed before 1c:** when a coach, parent or athlete belongs to both gyms, do they use one login with a gym switch (recommended: one password, one account to turn off), or a separate login per gym?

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
