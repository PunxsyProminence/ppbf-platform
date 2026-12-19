# VIDREVIEW-1 PR b plan: the two lists that stop at 50

STATUS: WAITING-FOR-OVERWATCH (plan only; nothing is built until "OVERWATCH: GO")

Brief: VIDREVIEW-1, PR b (items 5-7), in `docs/lane-briefs/WAVE6_2026-12-14.md` (branch `overwatch/lane-briefs`), with "Every lane" (WAVE3) and "Every lane, added" (WAVE5). PR a merged as `a5df624d` (#2784).

Base: origin/main `a5df624d`. Paths are under `apps/web`. OBSERVED = read in the code at that file:line.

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

## Questions

**QUESTION FOR App Overwatch: how far should the compliance queue's waiting lists reach, and may `publication.ts` be added for the order?**
- A (recommended): oldest first, each list cut at 100 with a "more than" line. A decision brings the next one in. This bounds the per-load links and reads at twice today's, and the oldest is never hidden.
- B: oldest first, each cut at 500, as published and retracted already are. It reaches nearly every gym's whole queue, but one load can make up to 500 consent-checked links and 2,500 reads.
- C: oldest first, 50 a page, with a "Show more" cursor on each list. It reaches every one, but this console does not have paging yet, so it adds the most code.

For the order: (1, recommended) add `publication.ts`, `getOrganizationPublications` only, with an `oldestFirst` option (about 8 lines); or (2) write the two waiting reads in the route itself, which repeats the deleted-athlete rule and the organization filter there.

Checked, not answered in: `docs/current/OWNER_DECISIONS.md` (searched video-compliance, pending_review, My Film; OD-2026-10-05-016 covers consent on the queue's playback and is kept), the WAVE6, WAVE5 and WAVE3 briefs, and the comments on #2784.
