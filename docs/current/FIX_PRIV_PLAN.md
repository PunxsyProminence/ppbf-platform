# Lane FIX-PRIV plan (read-only; nothing built before "OVERWATCH: GO")

Every file:line below was read on `origin/main` at
`e340b5fc1605c4b7d5e4086bc1d4a59005fd7153` on 2026-12-05. Labels follow
`docs/current/CLOUD_LANE_RULES.md`: OBSERVED (read in code), INFERRED,
UNVERIFIED. Reading code is not runtime proof. Each fix below gets a test
that is watched to fail first.

Sources: PRIV "scope complete" (#2397 comment 7399481343, and the PR body's
"Out of scope / not done"); INT-MEM "scope complete" (#2393 comment
7399506469, and comments 7398372674 and 7398594178).

## Summary

| # | Item | Real on main? | PR |
|---|---|---|---|
| 1 | A stale list can re-release or block a portrait that was already decided | REAL (OBSERVED) | FP-1 |
| 2 | A look attests the upload time, not the bytes | REAL, and wider than reported (OBSERVED) | FP-2 |
| 3 | Recent chat topics reach SHADOW prompts with no personalization gate | REAL (OBSERVED); the fix needs Q3 | FP-3 |
| 4 | A thumbs-up writes the answer style with no unlock check | REAL (OBSERVED) | FP-3 |
| 5 | A history deletion request does not clear a replace's typed value | REAL (OBSERVED), but deliberate in code; the fix needs Q4 | FP-4 |
| 6 | The POST `/api/pilot/shadow/memory` inventory row leaves out `platform_owner` | REAL (OBSERVED) | FP-4 |

No item is dropped. MIGRATIONS: NONE for every PR. Every column the fixes
read or write already exists, and the ones a fix sets to null are nullable.

## Item 1: a stale list re-decides a portrait

**Evidence (OBSERVED).**
- `app/api/pilot/profile/photo/review/route.ts:185-200`: the compare-and-swap (CAS) guard on the
  write is the state the route *just read* (`profile.photoReviewState`, at
  `:190` and `:198`), not the state the reviewer's list showed. So a row
  already `released` passes as `released`.
- A stale "block" on a released portrait then deletes it (`:212-213`).
- A stale "release" overwrites the reviewer recorded. Its look check
  (`:167-183`) still passes, because the look recorded the same
  `photo_uploaded_at` while the portrait was pending.
- The only screen that calls this route is the coach screen
  (`app/coach/portrait-review/page.tsx:110`). It lists pending portraits only
  (`:85-86`), and the look route serves pending portraits only
  (`admin/portrait-review/photo/[accountId]/route.ts:118`).
- The sibling admin console already pins `'pending_review'` on both writes
  (`app/api/pilot/admin/portrait-review/route.ts:132`, `:137`).

**Fix (needs Q1).** Pass `'pending_review'` as the expected state on both
writes in `profile/photo/review/route.ts`, the same as the admin console. A
portrait that is no longer pending answers 409 with the route's existing
"changed before your decision" message. This narrows what the route accepts.
The role line, the relationship check and the look requirement are unchanged.

**Tests that fail first** (`src/server/pilot/profilePhotoReviewRoute.atomicity.test.ts`):
- The row starts `released` and a coach sends "block": the route answers 409,
  the row stays `released`, and no blob delete is called.
- The row starts `released`, reviewed by another coach, and a coach who had
  looked earlier sends "release": the route answers 409 and the recorded
  reviewer is unchanged.
- The existing "write carries both halves" test keeps asserting
  `'pending_review'` in the parameters.

## Item 2: a look attests the upload time, not the bytes

**Evidence (OBSERVED).**
- The upload overwrites the account-stable blob
  (`app/api/pilot/profile/photo/route.ts:97`) and only then moves the row to
  `pending_review` with a new `photo_uploaded_at` (`:98`, `setPhoto`,
  `src/server/pilot/profileDb.ts:529-554`).
- The look route records `photo_uploaded_at` only
  (`admin/portrait-review/photo/[accountId]/route.ts:140`). The release
  checks that time and nothing about the bytes.

**Wider than reported (OBSERVED).** The same window also reaches a
**released** portrait.
- A row still `released` points at the overwritten blob between `:97` and
  `:98`, and for good if `setPhoto` fails.
- During that time, `profile/photo/[accountId]/route.ts:100` and
  `profile/card/coach-photo/route.ts:100` serve the new bytes, which nobody
  reviewed, to coaches and guardians.

**Fix.** Bind every look, release and released read to `photo_sha256`, which
the upload already computes and stores (`profile/photo/route.ts:80`, `:104`).
1. `profileDb.ts`: add `photo_sha256` to `PROFILE_COLUMNS` (`:109`) and the
   mapped profile. `releasePhoto` and `clearPhoto` take an optional expected
   hash that rides on the CAS, like `expectedPhotoUploadedAt` does today.
2. A small helper downloads a portrait and checks its SHA-256 against the
   row. It goes in `src/server/pilot/blob.ts`, or in a new file registered in
   `PG_SUITE_DEPENDENCIES` if a pg suite reaches it.
3. Look route: serve only bytes whose hash matches the row, otherwise the
   hidden 404 with no audit row. Record `photo_sha256` in the look's audit
   details.
4. Both release doors (`profile/photo/review/route.ts` and
   `admin/portrait-review/route.ts`): the look probe also requires
   `details->>'photo_sha256'` to equal the row's hash, and the hash rides on
   the CAS.
5. Released reads (`profile/photo/[accountId]`, `profile/card/coach-photo`):
   bytes whose hash differs from the row are not served. The caller shows the
   plate (the existing hidden 404).

The upload route and the self-serve own-photo read (`profile/card/photo`)
are unchanged. A person's own upload is theirs to see.

A row with a null `photo_sha256` is open: see Q2. The column is nullable and
was added by `add column if not exists`
(`infra/azure/pilot_slice_postgres_profile_identity_migration.sql:85`,
`:130`). How many live rows hold null is UNVERIFIED, because this lane
touches no database.

**Tests that fail first.**
- Look route: blob bytes that do not hash to the row's value give a 404 and
  no audit row. A match records `photo_sha256`.
- Review route and admin console: a look whose recorded hash differs from the
  row's is refused (403), and the CAS carries the hash.
- `profile/photo/[accountId]` and `card/coach-photo`: a released row whose
  blob bytes do not match gives a 404 and serves no bytes.
- These are jest route tests with the blob and query mocked; the hash is
  computed for real.

## Item 3: recent topics reach prompts ungated

**Evidence (OBSERVED).**
- Every answered or queued chat turn writes a topic
  (`app/api/pilot/shadow/chat/route.ts:1748-1751`). The profile keeps the
  last 10 (`src/server/pilot/shadowUserProfile.ts:258-280`).
- The builder puts them into the prompt with no check of
  `input.personalizationEnabled`: Quick Round at
  `src/server/pilot/shadowContextBuilder.ts:103-105`, and Heavy Bag through
  `buildTopicsSection` (`:144`, `:205-209`).
- The communication-style section (`:96`, `:171`) and the facts section
  (`:193`) beside them are gated.

**Fix (needs Q3).** Under option A, the topics sections pass the same
`personalizationEnabled` argument as the style and facts sections. When it
is false they are absent. Storage is unchanged.

**Tests that fail first.** In the builder's unit test: with personalization
off and `recent_topics` set, neither prompt contains the topics, for both
Quick Round and Heavy Bag. With it on, both still do.

## Item 4: a thumbs-up writes the answer style without the unlock

**Evidence (OBSERVED).**
- `src/server/pilot/shadowLearningLoop.ts:105` calls
  `maybeUpdateCommunicationStyle(signal, actions)` without `unlockState`.
- That function and `inferCommunicationPreference` (`:656-678`, `:890-911`)
  write `communication_style` on any thumbs-up.
- The fact write beside it refuses while `strong_personalization` is locked
  (`:353-355`, "remains locked (observation mode)").

**Fix.** Pass `unlockState` and skip the style write unless
`isFeatureEnabled(unlockState, 'strong_personalization')`, the same test and
the same `{ ok: true }` result as the fact write. A null unlock state is
already retried through `everyEffectDone` (`:109-115`).

**Source.** The owner decision of 2026-08-23
(`docs/SHADOW_ML_ARCHITECTURE_SPEC.md` §2.3) gates the style and the facts
at the prompt. Gating the style *write* follows the code's own precedent for
facts (INFERRED that this is the intended reading).

**Not touched (INFORMATION).** A style already written while locked stays in
`pilot.shadow_user_profiles`. Clearing stored rows would be a data change,
and this lane touches no database.

**Tests that fail first.** In the learning-loop unit test: a thumbs-up with
`strong_personalization` locked issues no `communication_style` UPDATE. With
it unlocked, the UPDATE is issued.

## Item 5: a replace's typed value outlives the history deletion request

**Evidence (OBSERVED).**
- A replace stores what the person typed in
  `pilot.shadow_chat_memory_corrections.corrected_value`
  (`src/server/pilot/shadowConversations.ts:1260-1272`). The column is
  nullable (`infra/azure/pilot_slice_postgres_shadow_runtime_migration.sql:95`).
- `completeShadowDataDeletionRequest` (`:1089-1132`) clears conversations
  only. Its header comment says this is by design (`:960-966`): corrections
  are "the record of a correction somebody asked for".
- The final purge does delete these rows
  (`scripts/pilot-cleanup-deleted-data.mjs:1720`, `:2176`).
- The rows are also the "do not learn this key again" list (overwatch ruling
  D1, `shadowUserProfile.ts:141-153`). Deleting them on a history request
  would let a forgotten fact come back.

**Fix (needs Q4).** Under option A, completion also sets `corrected_value =
null` on that account's corrections in the admin's gym, in the same
transaction. The row, its key, its action and its status stay, so D1 still
holds. The header comment and the completion's outcome say what was cleared.

**Tests that fail first.**
- Unit: completion issues the null-out with the claimed account and
  organization only.
- pg (`shadowMemoryCorrection.pg.test.ts`, run by CI's pg shards; this
  container has no Postgres): after completion, the replace row's
  `corrected_value` is null, the row still exists, and the forgotten key is
  still not re-learned.

## Item 6: the stale inventory row

**Evidence (OBSERVED).**
- The GET and POST of `app/api/pilot/shadow/memory/route.ts` both gate on
  `requirePrincipal` only (`:11-13`, `:23-25`), and refuse board inside the
  server functions (`shadowConversations.ts:1233`, `:1302`).
- The GET row lists `platform_owner` (`src/server/pilot/apiRouteInventory.json:14777-14786`).
- The POST row does not (`:14807-14815`), though its own `looksWrong` says
  "platform_owner included". Its `notes` cite stale lines
  (`shadowConversations.ts:1070-1118`, `:1077`).

Measured at `e340b5f` with a node script over the JSON: 21 rows are
`requirePrincipal`-only with no other gate. 4 of them omit `platform_owner`.
Three name an inline refusal (`board/seats` GET, `drills/proposals/review`
POST, `research-bridge/session-export` GET). Only the memory POST is
unexplained.

**Fix.** Add `platform_owner` to the POST row and correct its `notes` line
references. This edits a description only: no code or gate changes.

**Test that fails first.** In `apiRouteInventory.convention.test.ts`, the
GET and POST rows of `shadow/memory` admit the same roles, because the route
gates them identically.

## PR split (in order; each about 400 changed lines or fewer outside tests)

| PR | Items | Files (allowlist) | Size estimate (non-test) | Stacked |
|---|---|---|---|---|
| FP-1 | 1 | `app/api/pilot/profile/photo/review/route.ts`; test `src/server/pilot/profilePhotoReviewRoute.atomicity.test.ts` | ~20 | no |
| FP-2 | 2 | `src/server/pilot/profileDb.ts`, `src/server/pilot/blob.ts` (or one new helper file), `app/api/pilot/admin/portrait-review/photo/[accountId]/route.ts`, `app/api/pilot/profile/photo/review/route.ts`, `app/api/pilot/admin/portrait-review/route.ts`, `app/api/pilot/profile/photo/[accountId]/route.ts`, `app/api/pilot/profile/card/coach-photo/route.ts`; their route tests; `scripts/ci-classify-paths.mjs` only if a new shared file needs registering | ~150-220 | on FP-1 (both edit `profile/photo/review/route.ts`); retargeted to main when FP-1 merges |
| FP-3 | 3, 4 | `src/server/pilot/shadowContextBuilder.ts`, `src/server/pilot/shadowLearningLoop.ts`; their unit tests | ~30 | no |
| FP-4 | 5, 6 | `src/server/pilot/shadowConversations.ts`, `src/server/pilot/apiRouteInventory.json` (registration file); tests `shadowConversations` unit, `shadowMemoryCorrection.pg.test.ts`, `apiRouteInventory.convention.test.ts` | ~30 | no |

**Reviews.** Every PR touches minors' data, portraits or SHADOW memory, so
each gets the builder plus two fresh-context adversarial reviewers.

**Collision check.** At `e340b5f`, the 7 open PRs (#2454, #2453, #2408,
#2390, #2384, #2364, #2150) touch 18 files between them. None is in the
allowlists above, and no PUNCH-1 file is touched. The check is re-run before
each build push.

**Gate changes, named here so the GO covers them.**
- FP-1 narrows what `profile/photo/review` accepts (pending portraits only).
- FP-2 refuses to serve or attest bytes that do not match the row.
- No `requireRole`, `requirePageRole`, `allowedRoles` or role list changes in
  code. The FP-4 inventory edit is a description.

## Questions (also posted in the PR)

The rulings searched for each are listed in the PR comment.

- **Q1 (item 1).** Should `profile/photo/review` decide only on a portrait
  that is still pending?
  - **A (recommended):** yes, as the admin console does.
  - **B:** the screen sends the state it saw, and the route refuses only on a
    difference. A released portrait could still be blocked by a direct call;
    no screen does that today.
- **Q2 (item 2).** A portrait row whose `photo_sha256` is null:
  - **A (recommended):** a look or release of it is refused (re-upload to
    review it); an already-released one is still served as today.
  - **B:** refused everywhere.
  - **C:** no hash check for null rows anywhere.
- **Q3 (item 3).** Are recent chat topics personalization, gated like the
  style and facts?
  - **A (recommended):** yes, at the prompt; storage unchanged.
  - **B:** also stop recording topics while locked.
  - **C:** no change; topics are not inferred.
- **Q4 (item 5).** On a completed conversation-history deletion request,
  what happens to a replace's typed value?
  - **A (recommended):** clear the typed value and keep the correction
    record (key, action, dates), so a forgotten fact still is not re-learned.
  - **B:** no change; only the final purge removes it.
  - **C:** delete the correction rows. Not recommended: it breaks ruling D1.
