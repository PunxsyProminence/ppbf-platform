# CAPS-2 PR b plan: recognitions past the newest rows (App build lane, 2026-12-14)

Read-only plan. Nothing is built until a comment starting "OVERWATCH: GO" on this PR. Brief: CAPS-2 PR b in `docs/lane-briefs/WAVE5_2026-12-14.md` (branch `overwatch/lane-briefs`, commit 6a20bcea). Started now, before PR a merges, on App Overwatch's word on PR a (comment 7693950175): "Start PR b now ... a new branch from origin/main". Branch is off origin/main `794bd80b`; PR a's files (`safetyReview.ts`, `compliance.ts`, `floorHours.ts`, the floor-hours and safety-review pages and route) are not touched here.

All paths are under `apps/web`. No migration. No role, gate or permission change. The same rule as PR a: filter before you cut, and where a cut still hides rows, give a way to see older rows.

## Finding 23F-F8 at origin/main

Recognitions are kept for ever and the route can return up to 100, but several screens read fewer and none can read past what they were given.

| Screen | Reads | Says | Way to older | At main (OBSERVED) |
|---|---|---|---|---|
| Coach, "What has been said to them" (`SentRecognitions.tsx`) | 21, shows 20 | "Only the newest 20 are shown here. Older ones are kept." | none | `:34` `SHOWN = 20`, `:82` `limit=${SHOWN + 1}`, `:96`, `:192` |
| Athlete and family wall (`AthleteAchievements.tsx`) | no `limit`, so the route's default of 50 | nothing at all | none | `:169` (no limit), `:200` `setRecognitions`; route default `recognition/route.ts:54` `parseSafeLimit(..., 50, 100)` |
| "Earned" card (`EarnedItemsCard.tsx`, from `earnedItems.ts`) | 100 | "The newest are shown here. Older ones are still kept." | none | `earnedItems.ts:200` (reads `RECOGNITION_PAGE_MAX`), `:228` `recognitions_capped = length >= 100`; `EarnedItemsCard.tsx:178-182` |
| Parent digest (`ParentDigest.tsx:121`) and Then and Now (`ThenAndNow.tsx:94`) | `limit=SHOWN`, `limit=1` | short reads on purpose | not wanted | brief: they keep their short reads |

One difference from the brief: it names "20 (coach) or 100 (athlete)". At main the athlete wall gets 50 (nothing in `AthleteAchievements` sends a limit) and the earned card gets 100. Both hide rows and neither says how to get them; this plan covers both. Not ruled elsewhere: searched `docs/current/OWNER_DECISIONS.md` for recognition, older, pager and wall; nothing covers it. The read: `achievements.ts:542-559` `listRecognitionsForAthlete(organizationId, athleteId, limit = 50)`, `order by created_at desc limit $3` (:552), clamped to 100 (:316, :547). The module header (`:40-46`) and `achievementsNoRanking.test.ts` hold the rules that stay (below).

## The fix

**Read (`achievements.ts`).** `listRecognitionsForAthlete(organizationId, athleteId, limit, after?)` keeps its name, its leading params (the guard test pins both) and its one athlete. It reads `limit + 1` rows `where organization_id = $1 and athlete_id = $2` and, with a cursor, `and (created_at, recognition_id) < ($4::timestamptz, $5::text)`, `order by created_at desc, recognition_id desc` (a tie-break the order lacked). It returns `{ items, next }`: the first `limit` rows and, when a row came back past them, `next = { created_at, recognition_id }` of the last row. The index `idx_pilot_recognitions_org_athlete_created` (org, athlete, `created_at desc`) serves it (achievements migration :202-203). Return type changes from an array to an object, so its two callers (the route and `earnedItems.ts`) and the tests that mock it change with it; the pinned guard checks (one exported read, one athlete, `athlete_id = $n` in every select) still hold.

`created_at` is a `timestamptz` and node returns it as a JS date, which keeps milliseconds; the table keeps microseconds (`db.ts:9` parses only DATE). A cursor built from the JSON date could repeat or skip rows made in one millisecond. So the read also selects `created_at::text` (full precision), uses it for `next`, and strips it from the rows, so the row shape every caller sees is unchanged. UNVERIFIED until the real-database test runs: that two rows 1 microsecond apart page correctly.

**Route (`recognition/route.ts`, GET only).** Reads `before_created_at` and `before_recognition_id`: both or neither, else 400; `created_at` must be a real timestamp (a pattern plus a real-day check, so `2026-02-31` is a 400, not a database error). Gate order is untouched: `requirePrincipal`, `requireRole`, athlete required, `assertActorCanAccessAthlete`, and only then the cursor. The answer gains `next` (null when none); `items` are as before. Still exactly one athlete; never the coach's account id (still not in `RECOGNITION_FIELDS`), never a count, never two athletes. `POST` is not touched.

**Clients.** One small shared helper, new `components/recognitionPages.ts`: `readRecognitionPage(athleteId, { limit, before, signal })` (validates the answer's shape and that every row is this athlete's, throws on a non-2xx), and `addOlder(shown, older)` (adds only ids not already shown). Then:
- `SentRecognitions.tsx`: reads 20 (the +1 probe goes; the server's `next` says whether there is more), "Show older" under the list instead of the dead-end note; a late answer for another athlete is dropped (the existing `readSeq`); a failed older read keeps the list and says "Older ones could not be read just now." with Try again; a re-read after the pad sends one puts the new rows in front and keeps any older rows already loaded.
- `AthleteAchievements.tsx`: the wall gets a "Show older" under the cards when `next` is set (same states and words, athlete and family forms); a `load()` re-read keeps older rows already loaded; athlete change resets it. It reads 50 first, as today.
- `earnedItems.ts` and `EarnedItemsCard.tsx` (named by the brief "only if the plan shows they hide rows": they do, at 100): `earnedItems` reads with the new return and adds `recognitions_next`; `recognitions_capped` becomes `next !== null` (so the note appears only when there really is an older one, not at exactly 100); the card's cap sentence gets the same "Show older" (reading the recognition route by the cursor, 100 at a time), state kept per athlete.
- `ParentDigest` and `ThenAndNow` are not touched; their short reads keep their `limit` and ignore the new `next`.

**What each read takes off the screen, what it makes the server do** (the wave rule). An older read takes nothing off the screen: the rows shown stay, only the button waits; on failure the rows and a failure line stay. A re-read after a send (coach) or a reload (athlete) keeps older rows already loaded. Server: one indexed one-athlete query of at most 101 rows per click, behind the same role and athlete checks; nothing runs until a person presses the button. The first read now asks for one more row than before (20+1 on the coach screen as today; 51 and 101 on the other two): no extra request.

**Every count, badge or "nothing" line that uses a list a failed read keeps on screen.** The wall's "Nothing here yet" line and the "could not be loaded" line (`AthleteAchievements.tsx:449-457`): a failed older read leaves the wall as is and adds its own line, never "nothing here". The earned card's `nothingYet` (a recognition makes it false) is unchanged by an older read. The coach list says "Nothing has been sent" only for a first read that came back empty, as now. No count is shown anywhere (the guard forbids counts).

**Lost replies.** After a 5xx or a dropped connection on an older read the page says it could not be read and offers Try again (the read again); only a 4xx (signed out, no longer allowed) drops the list as the screens already do for a refusal. No write is added.

## Rules that stay

Who can open each page and route; no new warning; nothing ranked. The coach pad and the athlete wall show no counts. `achievementsNoRanking.test.ts` passes unchanged (one exported recognition read, one athlete, `athlete_id = $n`, no group by, no `athlete_ids`). Note: the module header cites `recognitionNoRanking.test.ts`, which does not exist at main (OBSERVED, grep); the guard is `achievementsNoRanking.test.ts`; I fix the header's file name in the comment I am already editing.

## Files (PR b)

`src/server/pilot/achievements.ts`, `app/api/pilot/achievements/recognition/route.ts`, `components/recognitionPages.ts` (new), `components/SentRecognitions.tsx`, `components/AthleteAchievements.tsx`, `src/server/pilot/earnedItems.ts`, `components/EarnedItemsCard.tsx`, `docs/current/CAPS2_PRB_PLAN.md`; `src/server/pilot/apiRouteInventory.json` only if line cites in the notes move or its check asks.
Tests: `src/server/pilot/achievements.test.ts`, `src/server/pilot/earnedItems.test.ts`, `app/api/pilot/achievements/recognition/route.test.ts`, the three component tests, and a new `src/server/pilot/recognitionsOlder.pg.test.ts` (real database).

Collision check: the 20 open PRs listed at the time of writing; none touches any of these files (only PR 2773 touches `apiRouteInventory.json`, different lines; the registration-file exception applies).

## Named test and negative control

Named: `src/server/pilot/recognitionsOlder.pg.test.ts` (embedded Postgres): 130 recognitions for one athlete read in pages of 100 and 30, every row once, in order; rows sharing a `created_at`, and rows one microsecond apart, either side of a page edge; a recognition added between two pages neither skips nor repeats; another athlete's rows and another organization's never appear; the rows carry no coach account id; `next` is null on the last page and when exactly `limit` rows exist. Component cases: Show older appends and dedupes, a failed older read keeps the rows and says so, a late answer for another athlete is dropped, a re-read keeps older rows; route cases: cursor passed through, 400s, gate unchanged. Each is run against origin/main's source first and recorded failing.

## Size

About 320 changed lines outside tests (achievements 40, route 40, helper 40, SentRecognitions 60, AthleteAchievements 70, earned 25 + card 45). Around the allowance; if it should be two PRs, the natural cut is the server, route, helper and coach screen first, then the athlete wall and earned card.

## Reviews

Two fresh-context reviewers: one for the fix and its edge cases; one for roles, readers and other callers (the route gate and who may read which athlete; `ParentDigest`, `ThenAndNow`; the guard test; that no account id, count or second athlete can come back).

## Questions

None open. Checked, not answered in: `docs/current/OWNER_DECISIONS.md` (recognition, older rows, pager), the CAPS-2 section, the wave 3 and wave 5 "Every lane" lines, and PR a's comments (they settle the cursor form and the read-again rules, which this plan reuses).
