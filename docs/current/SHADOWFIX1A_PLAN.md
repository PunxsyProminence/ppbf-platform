# SHADOWFIX-1 PR a plan: SHADOW sign-out waits for the server (10F-F10); one research record per child (11A-F1)

Plan only. No code is written before a PR comment starting "OVERWATCH: GO".

- Brief: `docs/lane-briefs/WAVE5_2026-12-14.md`, section "SHADOWFIX-1", on branch `overwatch/lane-briefs` (rulings there are App Overwatch's technical rulings, not Jason's).
- Rules: `docs/current/CLOUD_LANE_RULES.md`; "Every lane" in `WAVE3_2026-12-13.md`; "Every lane, added" in `WAVE5_2026-12-14.md`.
- Re-read at origin/main `8b62a91c3990bb528232b770014d2e4a522ec084` (the brief's findings were read at `bbd316e0`). Paths are under `apps/web`. Labels: OBSERVED (read in code, file:line), INFERRED, UNVERIFIED.
- Not a W4 item: `docs/content-review/w4-sizing/W4_SIZING.md` names none of 10F-F10, 11A-F1, 11F-F2 (grep, 0 matches). Source is the outside review (REVIEW-3P) as carried by the brief.

## 10F-F10: SHADOW Logout leaves for /login even when the session did not end

**Confirmed at 8b62a91c (OBSERVED).**

- `app/shadow/page.tsx:1238-1245`: `handleLogout` is `try { await revokeShadowSession(apiBase()) } finally { clearRoleSession(); router.replace('/login') }`. The `finally` runs on a thrown error too, so a refused or unanswered sign-out still clears the role cache and moves to /login.
- `src/client/shadowLogout.ts:24-26` throws on any non-OK answer, including 401 (which the shared rule counts as done) and gateway 502/503/504.
- The button is the refusal screen's own Logout, `app/shadow/page.tsx:1602-1604`. The allowed surface has no local Logout (`:1634-1640`, and `page.dna.test.tsx:219` pins that).
- The shared sign-out exists: `src/lib/signOut.ts:89-103` `endThisSessionWithOutcome` ('done' | 'refused' | 'unanswered'), `:77-80` `SIGN_OUT_WORDS`, `:109-111` `leaveForLogin` (full document load, replace). The session bar uses it: `components/GlobalRoleHeader.tsx:279-295` (stays on a non-done outcome, shows the words in a `role="alert"` line, `:200-205`).
- `revokeShadowSession` is used only by `app/shadow/page.tsx:18` and its own test `src/client/shadowLogout.test.ts` (grep over `apps/web` and `scripts` for `shadowLogout`, .ts/.tsx/.mjs/.json, node_modules excluded).

**Fix (per the ruling).**

- `handleLogout` calls `endThisSessionWithOutcome()`. On `'done'`: `clearRoleSession()` then `leaveForLogin()`. Otherwise: stay, keep the role cache, and show `SIGN_OUT_WORDS[outcome]` beside the button in a `role="alert"` line with the same `▲` text marker the session bar uses (so colour is not the only channel), using a text class this page already uses. The person can press Logout again; while one is still out the button is disabled and a press does nothing (the session bar's rule, `GlobalRoleHeader.tsx:280` and `:423`).
- "The page's own session data" here is the role cache, `clearRoleSession()` (the only thing the old `finally` cleared, `:1243`). It is cleared only on `'done'`.
- `router.replace('/login')` becomes `leaveForLogin()` (a full load, as the ruling says): nothing of the refused page stays in memory.
- Delete `src/client/shadowLogout.ts` and `src/client/shadowLogout.test.ts` (nothing else uses it). Fix the comment at `:1634-1640`, which names `revokeShadowSession`.
- No new words: the two lines are `SIGN_OUT_WORDS` as they stand. Changed action named (kernel UI rule 3): the refusal screen's Logout now stays on the page when the sign-out did not end the session; nothing is removed.

**Tests (added to `app/shadow/page.test.tsx`, "a role SHADOW chat refuses" block, which already renders this screen with `mockServerSaying('board')`).** One `describe('Logout on the refusal screen')`, the named pass/fail test:

1. logout answers 500: no move to /login (`window.location.replace` and `router.replace` not called), the role cache is kept, `SIGN_OUT_WORDS.refused` is shown in an alert.
2. fetch rejects (dropped connection) and logout answers 502: `SIGN_OUT_WORDS.unanswered`, no move, cache kept.
3. press again after a refusal, now 200: cache cleared, `window.location.replace('/login')` called once.
4. logout answers 401: counts as done (cleared, leaves).

Negative control: the same file run against origin/main's `page.tsx` - cases 1 and 2 fail there (main calls `clearRoleSession` and `router.replace('/login')` from the `finally`), and 3/4 fail on `window.location.replace` (main uses the router). I will record the run.

## 11A-F1: a parent's same question about two children shares one record tied to the first child

**Confirmed at 8b62a91c (OBSERVED).**

- `src/server/pilot/shadowResearchFiling.ts:135-137`: a non-staff asker's key is `acct:<account id>:<sha256 of the normalized question>`. The child is not in it.
- `:155-158`: `metadata.asker_athlete_id` is `askerAthleteId?.trim() || athleteId?.trim()`; the chat route passes `athleteId` (the child asked about, access checked at `app/api/pilot/shadow/chat/route.ts:1001-1002`) and `askerAthleteId: principal.athleteId` (`route.ts:1826-1833`).
- `src/server/pilot/shadowResearch.ts:59-63`: the insert is `on conflict (organization_id, source_event_name, source_entity_type, source_entity_id)` and the conflict arm writes nothing new, so the second child's filing returns the first row with the first child's `asker_athlete_id`.
- `src/server/pilot/shadowResearch.ts:211-234` (`omitDeletedAskerRows`) hides a row whose `asker_athlete_id` is a deleted athlete; `scripts/pilot-cleanup-deleted-data.mjs:1849-1852` purges by the same field. So deleting the first child hides (then purges) the only row, which also stood for the second child's question.

**Every place that builds or reads this key** (grep for `acct:`, `shadow_asker_question`, `SHADOW_ASKER_ENTITY`, `asker_athlete_id`, `fileUnansweredShadowQuestion` across `apps/web` .ts/.tsx/.mjs and `infra/`, tests excluded):

- Built: only `shadowResearchFiling.ts:137`.
- Read as a key: nowhere parses it. `researchFamilyView.ts:90-111` (family view) omits `source_entity_id`; `researchFamilyView.ts:242` (coach view) replaces it with the row id; `app/research/researchLabels.ts:56` notes it is never shown; `research-requirements/route.ts:42` refuses callers that try to write this entity type. Deletion and purge read `metadata.asker_athlete_id` and `created_by_account_id`, not the key.
- The one existing test of the key's form: `shadowResearchFiling.test.ts:72` (`startsWith('acct:acct-1:')`), still true after the fix.

**Fix (per the ruling).**

- Compute the tie athlete once, `askerAthleteId?.trim() || athleteId?.trim() || null`, and use it for both `metadata.asker_athlete_id` (unchanged value) and the key.
- With a tie athlete: `acct:<account id>:ath:<athlete id>:<hash>`. Without one: today's `acct:<account id>:<hash>`, byte for byte. The `ath:` segment keeps the two forms from ever being equal (the old form's third part is 64 hex characters, never `ath`). Staff keys (`unansweredQuestionKey`, `:105-107`) do not change.
- Who can read a record does not change: no reader uses the key (list above). The child's id in the key is seen only by readers of whole rows (coach view replaces the key; family view omits it), i.e. the organization admin, who already reads the same id in `metadata.asker_athlete_id` (`researchLabels.ts:93`).
- **Records already filed are left alone** (no migration, no backfill). When an old question is asked again about a child, the new key does not match the old row, so a new row is filed under the new key, tied to that child; it is open, so the chat says "passed on" truthfully. The old row stays as it is, tied to its first child, and is still hidden and purged when that child is deleted. The admin may see the old row and the new one for the same words once. An athlete asking about themselves gets a new-form key too (their own athlete id), with the same one-time effect.

**Tests.**

- Named pass/fail database test, added to `src/server/pilot/askerQuestionDeletion.pg.test.ts` (already in the `test:migrations` chain, so no new registration): a parent linked to two children asks the same unanswered question about each (through `fileUnansweredShadowQuestion`, as the chat route calls it). Expect two rows, each with its own `asker_athlete_id`. Delete the first child with `deleteAthleteRecord`; the second child's row is still returned to the admin and to the parent's family view, the first child's is not. Negative control: on origin/main's `shadowResearchFiling.ts` there is one row, and after the delete the second child's question is gone - the test fails.
- Unit, `src/server/pilot/shadowResearchFiling.test.ts`: two children give two different keys; no athlete gives exactly the old form; a staff key is unchanged.

## Every lane, added

- Reads: PR a adds and repeats no read. The sign-out is one POST per press, as the session bar's.
- No list, count or badge depends on a read here.
- After a 5xx (other than the gateway three) the shared helper reports "refused" (`signOut.ts:72-75`); a 502/503/504 or a dropped connection is "unanswered" and the words say the sign-out could not be confirmed. The person stays signed in on screen either way and can press again. This is the shared helper's existing rule, not new.

## Allowlist and size

| File | Change | About |
|---|---|---|
| `app/shadow/page.tsx` | `handleLogout`, the alert line, import, comment | +30 / -10 |
| `src/client/shadowLogout.ts` | deleted | -27 |
| `src/server/pilot/shadowResearchFiling.ts` | key and tie athlete | +10 / -6 |
| `app/shadow/page.test.tsx` | 4 cases | test |
| `src/client/shadowLogout.test.ts` | deleted | test |
| `src/server/pilot/shadowResearchFiling.test.ts` | 3 cases | test |
| `src/server/pilot/askerQuestionDeletion.pg.test.ts` | two-children case | test |
| `docs/current/SHADOWFIX1A_PLAN.md` | this plan | doc |

About 50 changed lines outside tests and deletions. MIGRATIONS: NONE. No role, gate or permission line changes.

## Collisions

Checked 2026-12-14 against the files of all 13 open PRs (`gh api` pulls and pulls/N/files): none touches any file above.

## CAN / CAN'T / NOT SURE

- Unit tests (jest, jsdom) here: CAN after `npm ci` (registry reachable from this container's network list). `npm test` in full is OOM-killed here (kernel); I run by path.
- The pg test here: NOT SURE. The kernel says this container has no Postgres server; the suites use the `embedded-postgres` npm package, which is not installed yet. Smallest test, first after GO: `npm ci`, then run `askerQuestionDeletion.pg.test.ts` as it is on main. If it cannot run, I say so and the negative control rests on `pre-release-migrations.yml` / CI.

## Questions

None. Checked, not answered in: nothing open; the brief's rulings cover each point, `docs/current/OWNER_DECISIONS.md` (OD-2026-10-13-018 F-054 readers: unchanged here).
