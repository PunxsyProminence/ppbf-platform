import { apiBase } from '@/lib/apiBase';

/**
 * THE COACH VIDEO LIST, PAGE BY PAGE (COACHREACH-1 PR c; REVIEW-3P 30C-F2).
 *
 * GET /api/pilot/video/list with no athlete answers a coach the newest page of
 * the gym's clips and says whether older ones exist (`has_more`); a cursor --
 * the last row the reader holds -- asks for the next page back. Video Analysis
 * and Video Publications both read it, so the paging lives here once. The
 * shape follows the attempt log's "Show older" (CAPS-1).
 */

/** The two fields of a row the cursor is made from. */
export interface CoachVideoCursorRow {
  video_session_id: string;
  created_at: string;
}

export interface CoachVideoPage<T> {
  items: T[];
  more: boolean;
}

/** Re-reads fetch this many rows a page (the route's ceiling). */
const RELOAD_PAGE = 100;
/** And at most this many pages, so a re-read is bounded. */
const RELOAD_PAGES = 10;

function listUrl(before?: CoachVideoCursorRow, limit?: number): string {
  const params = new URLSearchParams();
  if (limit) params.set('limit', String(limit));
  if (before) {
    params.set('before_at', before.created_at);
    params.set('before_id', before.video_session_id);
  }
  const query = params.toString();
  return `${apiBase()}/api/pilot/video/list${query ? `?${query}` : ''}`;
}

/**
 * One page. `null` when the server refused or failed the read (a status that
 * is not ok), so each page keeps its own "could not be read" words; a network
 * failure or an abort throws, as fetch does.
 */
export async function fetchCoachVideoPage<T extends CoachVideoCursorRow>(
  options: { signal?: AbortSignal; before?: CoachVideoCursorRow; limit?: number } = {},
): Promise<CoachVideoPage<T> | null> {
  const res = await fetch(listUrl(options.before, options.limit), { credentials: 'include', signal: options.signal });
  if (!res.ok) return null;
  const data = (await res.json()) as { items?: T[]; has_more?: boolean };
  return { items: data.items ?? [], more: data.has_more === true };
}

/** Whether `row` comes after `target` in the list's order (newest first, id breaks ties). */
function olderThan(row: CoachVideoCursorRow, target: CoachVideoCursorRow): boolean {
  const rowAt = new Date(row.created_at).getTime();
  const targetAt = new Date(target.created_at).getTime();
  return rowAt < targetAt || (rowAt === targetAt && row.video_session_id < target.video_session_id);
}

/**
 * The newest rows again, down to the oldest row the reader already holds and
 * no further, so a re-read (a return to the screen, an upload, a decision)
 * neither drops the older rows the coach paged back to nor grows the list by
 * itself, and shows a change to any of them. With nothing held it is one
 * ordinary first page. Bounded at RELOAD_PAGES x RELOAD_PAGE rows: a coach who
 * paged back further keeps the newest of those on a re-read, still with "Show
 * older". `null` as fetchCoachVideoPage.
 */
export async function readCoachVideosThrough<T extends CoachVideoCursorRow>(
  held: readonly CoachVideoCursorRow[],
  signal?: AbortSignal,
): Promise<CoachVideoPage<T> | null> {
  const target = held[held.length - 1];
  let rows: T[] = [];
  let more = false;
  for (let i = 0; i < RELOAD_PAGES; i += 1) {
    const page = await fetchCoachVideoPage<T>({
      signal,
      before: rows[rows.length - 1],
      limit: target ? RELOAD_PAGE : undefined,
    });
    if (page === null) return null;
    rows = [...rows, ...page.items];
    more = page.more;
    const last = rows[rows.length - 1];
    if (!more || !target || !last || !olderThan(target, last)) break;
  }
  if (target) {
    // Back to where the reader was: rows past the oldest held one were read
    // only to cover it, and are offered again by "Show older".
    const kept = rows.filter((row) => !olderThan(row, target));
    if (kept.length < rows.length) return { items: kept, more: true };
  }
  return { items: rows, more };
}
