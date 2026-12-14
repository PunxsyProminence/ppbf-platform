# VIDPRIV-1 PR a plan: Private Archive stays off the research library (10E-F1); Approve only for a ready video (10B-F8)

Read-only plan. No code changes in this commit. Re-checked at origin/main 1e1478a.

## Confirmed at origin/main (OBSERVED)
- 10E-F1 CONFIRMED. The coach form offers `Private Archive` (`apps/web/app/coach/video-publications/page.tsx:411`) and stores it (`publication.ts:25`, `:51`). Nothing on the publish path reads it: `getPublicationForPublish` does not select `publication_type` (`src/server/pilot/publication.ts:120-134`); the route checks only status and compliance (`app/api/pilot/publications/publish/route.ts:110`); the claim `publishToResearchLibrary` (`publication.ts:136-207`, predicate at `:177-181`) flips the row to `published` and inserts a `pilot.research_library` row, which `getResearchLibrary` (`:515-550`) serves gym-wide (OD-2026-10-08-004). The coach page offers Publish for any approved, passed row (`page.tsx:497`) and says "Published to the research library" (`:71`).
- 10B-F8 CONFIRMED. The queue mints a playback link only for a `ready`, untagged video (`app/api/pilot/admin/video-compliance/route.ts:185`), but the page hides Approve only when `playback_blocked` is set (`app/admin/video-compliance/page.tsx:388`); a not-ready video (null `stream_url`, null `playback_blocked`) shows "Video not playable ... isn't in a released state yet" next to an Approve button. The approve branch checks attribution and consent (`route.ts:438-449`, `:471-477`, `:505-511`) and never the video's status.

## Fix
- 10E-F1, server (the authority): `getPublicationForPublish` also selects `publication_type`. The publish route refuses a `private_archive` row with 409 `PRIVATE_ARCHIVE_NOT_PUBLISHABLE` ("This publication is a Private Archive, so it stays off the research library.") after the consent pre-checks (so a consent refusal is still audited as one; reviewer finding); no shelf row, no status change. The claim's own predicate in `publishToResearchLibrary` adds `and publication_type <> 'private_archive'`, so no caller can outrun it. No audit row for this refusal (it is not a consent block; the existing audit rows keep their meaning).
- 10E-F1, coach page: no Publish button for a `private_archive` row; its next-step line says it is kept off the research library. Published/retracted wording unchanged.
- 10E-F1, rows already on the shelf (Overwatch ruling C, #2670): `getResearchLibrary`, the only reader of `pilot.research_library`, leaves out a row whose publication is `private_archive`. Nothing on the row changes; admin Retract still works on it.
- 10B-F8, server: approve also refuses a video that is not `ready` or is teaching footage (`capture_take_id` set), with the same predicate the publish claim holds (`assertVideoStillPublishable`, moved from the publish route into `publication.ts` and exported, unchanged), checked after the consent pre-checks and again inside the approve transaction (`verifyBeforeCommit`, after the consent reads, keeping the lock order the publish route documents). 409 `VIDEO_NOT_PUBLISHABLE`, the existing code. Reject and request changes unchanged.
- 10B-F8, page: Approve shows only when the queue has a playback link (`stream_url`), i.e. the admin can watch the footage being approved. Reject and Request Changes stay.
- Not touched: who can read or write any record, roles, gates (`requireRole` lines unchanged), consent rules, existing audit rows, `public_coaching` (it reaches the gym-wide library today; the finding and ruling are about Private Archive only; INFERRED that a "public" type belongs there). MIGRATIONS: NONE.

## Allowlist
apps/web/app/api/pilot/publications/publish/route.ts, apps/web/src/server/pilot/publication.ts, apps/web/app/coach/video-publications/page.tsx, apps/web/app/api/pilot/admin/video-compliance/route.ts, apps/web/app/admin/video-compliance/page.tsx, their tests, this plan file. Open PRs checked 2026-12-12: none touch these files.

## Test (pass/fail), named
`cd apps/web && npx jest app/api/pilot/publications/publish/route.test.ts app/api/pilot/admin/video-compliance/route.test.ts app/coach/video-publications/page.test.tsx app/admin/video-compliance/page.test.tsx`. New cases: publish of a `private_archive` row is 409 and `publishToResearchLibrary` is never called; the claim SQL carries the type predicate; the coach page shows no Publish button for an approved Private Archive row; approve of a non-ready video and of teaching footage is 409 and nothing is decided; the queue page shows no Approve for an item without a playback link. Negative control: the same cases against origin/main's source, expected to fail, output recorded in the PR.

## Size
About 60-90 changed lines outside tests.

## PR b (after a merges, its own plan and GO)
10E-F5 and 10E-F9: `app/athlete/video-analysis/page.tsx:144-156` and `app/parent/video/page.tsx:160-174` let any late playback answer replace the player (no check it is the latest tap); `app/parent/video/page.tsx:124-127` clears the player inside the child effect, which runs after the render that already shows the new child's heading with the old child's player (`:186-188`, `:227`). Fix: a latest-open ticket on both pages, and the parent player kept with the child it was opened for and drawn only under that child.

## Questions
ANSWERED by Overwatch (C, #2670). Was: QUESTION FOR App Overwatch: Private Archive rows already on the research library. This PR stops new ones; any row published before it stays on the shelf. (A, recommended) A later lane lists and retracts them through the existing admin Retract (no migration, no new path); (B) a migration that suppresses them. Checked, not answered in: docs/current/OWNER_DECISIONS.md (searched "Private Archive", "private_archive", "research library"), docs/research/, this brief. I cannot read production, so whether any exist is UNVERIFIED.
