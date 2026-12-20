# VIDREVIEW-1 PR b plan: the two lists that stop at 50

STATUS: AMENDED 2026-12-20 after App Overwatch's GO with option C (see "Amendments" below, which supersede the text under them where they differ). Plan only: build after HEALTH-1 and HOLDREAD-1. HIGH (consent on minors' video): both review lanes review every PR.

Brief: VIDREVIEW-1, PR b (items 5-7), in `docs/lane-briefs/WAVE6_2026-12-14.md` (branch `overwatch/lane-briefs`), with "Every lane" (WAVE3) and "Every lane, added" (WAVE5). PR a merged as `a5df624d` (#2784).

Base: origin/main `a5df624d`. Paths are under `apps/web`. OBSERVED = read in the code at that file:line.

## Amendments (App Overwatch GO, option C, 2026-12-20)

Decision: **C, cursor paging, so every waiting publication is reachable and each GET stays small** (App Overwatch, combining lane B's outside-source pass and ChatGPT's independent pass; both favour A or C over B, and C wins because every waiting publication must be reachable). The two passes are `research/plan-validation/VIDREVIEW-1b-2026-12-20.md` and `VIDREVIEW-1b-chatgpt-2026-12-20.md` (outside the repo, in the overwatch notes). Facts below were re-read at `origin/main` `a90b73f1` on 2026-12-20 (the plan's own line numbers were read at `a5df624d`): the compliance GET still reads `pending_review` and `draft` with no limit (`app/api/pilot/admin/video-compliance/route.ts`, the first two `getOrganizationPublications` calls); `getOrganizationPublications` still orders `created_at desc` and cuts at `filters?.limit || 50` (`src/server/pilot/publication.ts:688-689`); the video list route still defaults `limit` to 50 (`app/api/pilot/video/list/route.ts:125`) and still refuses a cursor from an athlete (`:172`); My Film still reads the list once in a mount effect (`app/athlete/video-analysis/page.tsx`, about `:129-140`).

**Split.** Option C adds the compliance console's first paging, so this is two PRs, each about 400 changed lines or fewer outside tests, each reviewed by both lanes:
- **PR b1 (items 6 and 7): My Film.** The video list route's athlete branch and `app/athlete/video-analysis/page.tsx`.
- **PR b2 (item 5): the compliance queue.** `app/api/pilot/admin/video-compliance/route.ts` (GET), `app/admin/video-compliance/page.tsx`, and `getOrganizationPublications` in `src/server/pilot/publication.ts` (an `oldestFirst` option and a cursor; the answer to the plan's second question is yes).
No migration in either (see point 5).

**Item 5 under option C (compliance queue).** The two waiting lists (`pending_review` and `draft`) are each read **oldest first by `created_at`, then publication id**, a page of at most **50** with one extra row read to learn `has_more`. Published and retracted keep the newest 500, as now. Each list has its own "Show more" that reads the next 50 from an explicit cursor. The extra row is dropped **before** the consent checks and playback links are built, so a page makes at most 50 consent-checked links. Naming the timestamp: `created_at` is when the publication row was made, not when it entered review (the table has no "submitted for review" time), so the page says "oldest first" and never "waited longest".
- **How one GET serves "Show more" for one list.** The first GET (no cursor) still returns BOTH lists' first pages. "Show more" on one list sends the same GET with that list named (`list=waiting` or `list=drafts`) and its own cursor (`after_at` and `after_id`, both or neither); the answer then carries only that list's next page and its flag, and the other list is untouched on screen. A malformed list name or cursor is a 400. After a decision or a reword the page **resets to page 1** of both lists (a reset is simpler and safe: the admin sees the current oldest 50 and presses "Show more" again if needed); it does not try to reload the same depth. **If that page-1 reset fails (App Overwatch's ruling, 2026-12-20), the rows already loaded stay visible but are marked as not current; play and decide are disabled on them until a re-read succeeds; the retry line shows ("The queue could not be refreshed. Try again.", `role="alert"`); and the row that was just decided is removed at once.** (The retry line's words are the plan's proposal for App Overwatch and the lanes to confirm.)
- **A read is good only if every part of ITS shape validates. There are two shapes, each validated on its own:** (1) **the first GET**: both arrays (`items`, `drafts`) are arrays and both flags (`items_more`, `drafts_more`) are booleans; (2) **a "Show more" answer**: only the named list's array and that list's flag (`items` and `items_more` for `list=waiting`; `drafts` and `drafts_more` for `list=drafts`), and the other list's fields are not required (and are ignored if sent). Each cursor, when present, has the right types. A missing array or flag in the FIRST GET is a failed read ("The queue could not be loaded"), never "Nothing pending", and never a silent return to a cut list. A failed "Show more" (a failed read, or an answer that does not validate for its shape) keeps the loaded list and the previous cursor and flag and shows only a short retry line ("More could not be read. Try again.", `role="alert"`); "The queue could not be loaded" is for the first GET only, so a failed page never blanks a queue the admin already has on screen. A body that is not JSON is a failed read too (tested apart from missing arrays).
- **Separate warnings** for waiting and drafts, each driven by its own flag.
- **After a decision or a reword, the list is read again** (the earlier "deciding them brings the next in" now has a mechanism), and the cost per GET is stated per list: at most 50 consent-checked links and about 250 reads per waiting page (the plan's own figure is 5 reads per row; read at `a90b73f1`, the code makes up to 6 per row: uploader, athlete, video session, latest check when not pending, clip tags, and the filmed athlete when it differs, so up to 300), and, as the plan's own table already says, only waiting rows make a link.

**Cursor rules** (they apply to every paged list in these two PRs: My Film in b1, and the two compliance waiting lists, waiting and drafts, in b2): the answer carries `has_more` (a boolean, required) and an explicit **`next_cursor` built from the last row actually returned**, never from the extra row read to learn `has_more`; the server validates the cursor's types (a timestamp that parses, a non-empty id) and refuses a malformed or partial one with a 400; a failed older read keeps the previous cursor and `has_more`. The two directions differ:
- **My Film (b1) reads newest first: descending on both keys, a strict `<`**; the client sends `before_at` and `before_id` back, both or neither.
- **The compliance waiting lists (b2) read OLDEST first: ascending on both keys, a strict `>`**; the client sends `after_at` and `after_id`, both or neither.
- **Both use the same millisecond truncation in the ORDER BY and in the predicate** (`date_trunc('milliseconds', created_at)`, with the id as the second key), as the coach list already does (`list/route.ts:341-342`). The reason (lane B, PostgreSQL's row-comparison and datetime pages): the column holds microseconds, so a boundary compared at different precisions can drop or repeat a row; that a timestamp passed through JSON or a JavaScript `Date` keeps only milliseconds is this plan's own inference about how the cursor travels.

**Item 7 under the amendments (read again on return).** Lane B and ChatGPT found problems in how the plan placed a fresh page in front of the rows already shown; the rule is now:
1. **The loaded list stays continuous.** If the refreshed first page does not overlap what is loaded (no row of it is already shown), the list is rebuilt from page 1 (the older pages are dropped; `has_more` and the cursor come from the fresh answer). If it overlaps, the fresh page is **authoritative for the range it covers**: a loaded row inside that range that the fresh page no longer contains (tagged, or no longer ready) disappears, and the rows older than the fresh page's last row are kept as they are. A loaded clip OLDER than the fresh page's last row that has since become ineligible stays shown until a rebuild (the list makes no playback link, and opening a clip goes through `GET /api/pilot/video/[videoId]`, which re-checks that the clip is `ready` and the consent gate when it mints the link (`app/api/pilot/video/[videoId]/route.ts`, read at `a90b73f1`), so a stale row cannot play: it only shows its title and date until the next rebuild. This is said here rather than hidden). Once the list has reached its end (`has_more` false), a refresh never brings "Show older" back unless it rebuilt the list. Tests: more than one page of new clips arriving while away; a clip becoming ineligible while shown; a refresh after everything is loaded.
2. **Separate request ids** for the refresh and for "Show older", plus one **list generation** that a rebuild bumps. A late answer is applied only if its generation and its id are current. The loading state of each is released on every finish, failure or discard. Tested in both completion orders (refresh lands then older; older lands then refresh) and when the page unmounts (the listeners are removed).
3. **Freshness criterion: "fresh on return".** `visibilitychange` and `pageshow` do not refresh a page that stays visible, so the page also has a manual "Check for new film" button; overlapping return events are coalesced into one read.

**Messages and focus (WCAG 2.2 SC 4.1.3, status messages).** `role="status"` for the appended and end states ("Older film added.", "That is all of your film.", "Loading…") and for the compliance queue's "more waiting" lines; `role="alert"` for errors ("Older film could not be read. Try again.", "Your film could not be checked just now.", "The queue could not be loaded", and the failed "Show more" line "More could not be read. Try again."). When the "Show older" or "Show more" button disappears, focus stays in the list (on the first added row, or the list heading if none was added), never on the document body; tested by keyboard.

**The server-work claim, corrected.** The plan said "one indexed query, at most 51 rows" for My Film. Lane B's reading of PostgreSQL's docs (indexes-ordering, indexes-expressional): the existing indexes are `idx_video_sessions_athlete` on `(organization_id, athlete_id, created_at desc)` (video_sessions migration lines 85-86; `idx_video_sessions_org_created` on `(organization_id, created_at desc)` is at lines 82-83) and `idx_video_publications_status` on `(organization_id, status, created_at desc)` (publications migration line 95); the planned order is by `date_trunc('milliseconds', created_at)` and the id, so the index filters on its prefix and the rows may be sorted afterwards. That a `LIMIT` bounds the rows returned and not the rows examined is this plan's own inference (ChatGPT raised it too), not a quoted source. My Film also filters ready, untagged, Film Study clips beyond what that index covers, which the plans should show. **The build runs `EXPLAIN (ANALYZE, BUFFERS)` on the first page and on a deep page for each list, against a LOCAL TEST database (never production), puts the plans in the PR body, and replaces the "one indexed query" claim with what they show.** The PR names the volume each local table was seeded to (at least 120 rows for the athlete or list under test among at least 10,000 rows of the table) and runs `ANALYZE` first (PostgreSQL's page does not say it must, and warns that results on a toy-sized table cannot be assumed to apply to large tables and that statistics are random samples), and says the plans show the SHAPE (index filter, sort, buffers), not production timing. `EXPLAIN ANALYZE` executes the statement; these are SELECTs. **No new index** (that would need a migration, which is out of scope); an expression index is named only as a possible later option if the plans show a problem.

**Tests added to the plan's list.** 49, 50 and 51 waiting and drafts independently (a page is 50), and a multi-page case with a decision between two pages; 49, 50, 51 and 100 My Film clips; more than 50 clips in one millisecond; equal timestamps ordered by id in both directions; malformed flags, cursors and drafts; an athlete sending a cursor with `athlete_id`; a failed quiet read after an empty read; duplicate return events and unmount; keyboard focus after the button disappears. Each test fails against `origin/main`'s source first.

**Rules that stay** (unchanged from below): who may review and decide; consent before every playback link; no link made by the video list; the parent list still refuses a cursor.

## Brief header

```text
SESSION: VIDREVIEW-1 PR b
MIGRATIONS: NONE
STACKED ON: NONE
CONTESTED: none. Checked against every open PR's files on 2026-12-14: none touches app/api/pilot/admin/video-compliance/, app/admin/video-compliance/, app/api/pilot/video/list/route.ts, app/athlete/video-analysis/ or src/server/pilot/publication.ts.
SCOPE: VIDREVIEW-1 PR b, WAVE6 brief (App build lane, 2026-12-14)
```

## Each fault, checked at origin/main

5. **Publications waiting for a decision stop at the newest 50. CONFIRMED.**
   OBSERVED: the compliance GET reads `pending_review` and `draft` with no limit (`app/api/pilot/admin/video-compliance/route.ts:131`, `:137`). `getOrganizationPublications` then orders `created_at desc` and cuts at `filters?.limit || 50` (`src/server/pilot/publication.ts:688-689`). Published and retracted pass `limit: 500` (`route.ts:146-147`). So the 51st-newest waiting publication, which is the one that has waited longest, is never shown, and nothing says so. The page shows "Nothing pending" only from `items.length === 0` (`app/admin/video-compliance/page.tsx:328-333`).
   Also seen: a 2xx whose body cannot be read becomes `{}`, then `items ?? []`, so the page says "Nothing pending" (`page.tsx:124`, `:135`).
6. **My Film stops at the newest 50 clips. CONFIRMED.**
   OBSERVED: the athlete branch reads the athlete's own ready, untagged, Film Study clips, `order by created_at desc limit $3`, and `limit` defaults to 50 (`app/api/pilot/video/list/route.ts:124`, `:248-265`). A cursor from an athlete is refused: "before_at and before_id are only for the coach and admin video lists" (`route.ts:169-173`). The page sends no limit and no cursor (`app/athlete/video-analysis/page.tsx:132`).
7. **Film released while My Film is open never appears. CONFIRMED.**
   OBSERVED: the list is read once, in a mount effect with no dependencies (`page.tsx:129-158`). Nothing reads it again when the person comes back to the page.
   Also seen: a 2xx with no `items` sets an empty list (`page.tsx:134-135`, `data.items ?? []`), and the page then says the athlete has no film.

## The fix

### Item 5: the compliance queue (`route.ts` GET, `page.tsx`)

- `pending_review` and `draft` are read **oldest first**, with the publication id as the second key, so the one that has waited longest is never the one cut.
- **How far each list reaches is the question below.** My recommendation (A) is to cut each at 100, read one past it, and add `items_more` and `drafts_more` to the answer. The page then says "More than 100 are waiting. The 100 that have waited longest are shown; deciding them brings the next in." The drafts list says the same.
- Published and retracted keep the newest 500, as now.
- The order needs one option on `getOrganizationPublications`, a new `oldestFirst` flag. That file is not in the brief's list: see the question below.
- Each waiting row still runs the consent check before its playback link (`mintQueuePlayback`, OD-2026-10-05-016), as now. No row gets a link it does not get today.
- **Page:** a read is good only with a 2xx and an `items` array. Otherwise the page shows "The queue could not be loaded", never "Nothing pending". The "Nothing pending" line and the "more than" lines show only after a good read.

### Item 6: My Film pages (`list/route.ts` athlete branch, `athlete/video-analysis/page.tsx`)

- **Route.** The athlete branch takes the coach list's cursor:
  - `before_at` and `before_id`, both or neither, as now;
  - only when no `athlete_id` is sent;
  - the same statement, with the position compared at millisecond precision and the id as the second key (`(date_trunc('milliseconds', created_at), video_session_id) < ($4::timestamptz, $5)`);
  - ordered by the same truncated date and id, reading one past the limit.
- The answer is `{ items, has_more }`. The items still go through `toFamilyVideoListItem` and gain nothing.
- Only the athlete's own ready, untagged, Film Study clips, exactly as now. The parent's list does not change and still refuses a cursor.
- **Page:**
  - "Show older" reads the next 50 from the last row's `created_at` and id. It appends, and skips a row already shown.
  - It uses `aria-disabled` with a ref guard, so a second press sends nothing.
  - When it finishes, focus moves to the first added row, but only if focus was on the button or nowhere, with `preventScroll`.
  - A failed older read keeps the list and says "Older film could not be read. Try again."
  - "Show older" shows only when `has_more` is true.

### Item 7: read again on return (`athlete/video-analysis/page.tsx`)

- When the page becomes visible again (`visibilitychange` to visible, and `pageshow` from the back-forward cache), the first page is read again, quietly. The list stays on screen while it runs.
- Reads are numbered, and only the newest lands.
- A first-page read that lands puts the new first page in front of the older rows already on screen, skipping any row already shown. An older-page answer is dropped if a first-page read landed after it was sent, so a stale page never appends to a newer list.
- **A failed quiet read keeps the list.** If the list on screen is empty, the page does not say "no film yet" but "Your film could not be checked just now." If rows are on screen, the page says nothing new.
- The first load keeps its words. A 2xx without `items` is now a failure, not an empty list.

### Every read, added or changed ("Every lane, added")

| Read | Taken off the screen while it runs | When it fails | Server work |
|---|---|---|---|
| Compliance GET | as now: "Loading the review queue…" | as now: "The queue could not be loaded… unavailable, not empty"; also now when a 2xx has no `items` | waiting and draft: at most 101 rows each, instead of 50. Each waiting row still makes its 5 reads and a consent-checked link: up to 100, instead of 50 |
| My Film, Show older | nothing (the button reads "Loading…") | the list stays; "Older film could not be read. Try again." | one indexed query, at most 51 rows |
| My Film, read again on return | nothing | the list stays; an empty list says "could not be checked just now", not "no film yet" | one indexed query, at most 51 rows, each time the page is shown again |

Counts and "nothing" lines that use an old list:
- the compliance page's "Nothing pending" and the "more than" lines show only after a good read;
- My Film's "no film yet" line is replaced when the read that would confirm it failed.

There are no badges or counts on My Film.

## Rules that stay

No list makes a playback link that it does not make today: the compliance queue's links are unchanged, behind the same consent check, and the video list makes none. Consent is checked where it is now. Who may review and decide is unchanged: `requireRole(['admin', 'organization_admin'])` on the compliance route; the athlete and parent branches and their gates; the page gates. No migration, no new warning, no new message.

## Files (allowlist)

- `apps/web/app/api/pilot/admin/video-compliance/route.ts` (GET only)
- `apps/web/app/admin/video-compliance/page.tsx`
- `apps/web/app/api/pilot/video/list/route.ts` (athlete branch and the cursor check)
- `apps/web/app/athlete/video-analysis/page.tsx`
- `apps/web/src/server/pilot/publication.ts` (`getOrganizationPublications` only, the `oldestFirst` option), **only if you say yes below**
- Tests:
  - the existing tests of those files;
  - `apps/web/src/server/pilot/myFilmPaging.pg.test.ts` (new);
  - `apps/web/src/server/pilot/complianceQueueOldest.pg.test.ts` (new);
  - one `test:migrations:` line each in `apps/web/package.json` (registration file).
- `docs/current/VIDREVIEW1_PRB_PLAN.md` (this file)

## Tests (named pass/fail test, real database for the reads)

- **pg:**
  - A waiting publication older than 60 newer waiting ones shows, and so does a draft.
  - 120 clips of one athlete read in three pages, every clip once, including clips that share a millisecond.
  - Another athlete's clip never appears, nor a tagged, not-ready or teaching clip, on any page.
  - The parent still cannot send a cursor.
- **Page:**
  - Show older appends, skips repeats and says when it fails.
  - Coming back to the page shows newly released film.
  - A failed quiet read keeps the list and never says "no film yet".
  - A 2xx without `items` is a failure on both pages.
- **Negative control:** each case fails against origin/main's source first.

## Size

About 250 changed lines outside tests:

| File | Lines |
|---|---|
| compliance route | 25 |
| compliance page | 40 |
| `publication.ts` | 8 |
| list route | 35 |
| My Film page | 140 |

That is above the brief's 120, mostly from the My Film page, which needs the paging, the re-read and its ordering. I learned from PR a that my first estimate runs low, so I will say at once if the build goes past 400.

## Reviewers

Two fresh-context reviewer subagents on the build: one for the fix; one for roles, consent and what each answer now carries.

## Questions (ANSWERED by App Overwatch, 2026-12-20: reach = option C; `publication.ts` yes)

**QUESTION FOR App Overwatch: how far should the compliance queue's waiting lists reach, and may `publication.ts` be added for the order?**
- A (recommended): oldest first, each list cut at 100 with a "more than" line. A decision brings the next one in. This bounds the per-load links and reads at twice today's, and the oldest is never hidden.
- B: oldest first, each cut at 500, as published and retracted already are. It reaches nearly every gym's whole queue, but one load can make up to 500 consent-checked links and 2,500 reads.
- C: oldest first, 50 a page, with a "Show more" cursor on each list. It reaches every one, but this console does not have paging yet, so it adds the most code.

For the order: (1, recommended) add `publication.ts`, `getOrganizationPublications` only, with an `oldestFirst` option (about 8 lines); or (2) write the two waiting reads in the route itself, which repeats the deleted-athlete rule and the organization filter there.

Checked, not answered in: `docs/current/OWNER_DECISIONS.md` (searched video-compliance, pending_review, My Film; OD-2026-10-05-016 covers consent on the queue's playback and is kept), the WAVE6, WAVE5 and WAVE3 briefs, and the comments on #2784.
