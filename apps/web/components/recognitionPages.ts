import { apiBase } from '@/lib/apiBase';

/**
 * CAPS-2 (23F-F8): reading one athlete's recognitions a page at a time, and
 * putting pages together. Shared by the coach's "What has been said to them",
 * the athlete and family wall, and the earned card, so the three never differ
 * on what a refusal is, or on how a fresh first page joins the rows on screen.
 *
 * One athlete per read, always. Nothing here takes a list of athletes, counts
 * anything, or orders one athlete against another (achievementsNoRanking.test.ts
 * holds the server half of that; this file has no sort and no total).
 */

/** The position "Show older" starts from, exactly as the route handed it out. */
export interface RecognitionCursor {
  created_at: string;
  recognition_id: string;
}

export interface RecognitionPage<T> {
  items: T[];
  /** Where the next, older page starts; null when nothing is older. */
  next: RecognitionCursor | null;
}

/** A joined list; `restarted` is true when it started again from the fresh page (no row in common). */
export interface JoinedRecognitions<T> extends RecognitionPage<T> {
  restarted: boolean;
}

/**
 * A read that did not give a page. `refused` is the one answer that means the
 * list is no longer this reader's (signed out, not allowed, gone): 401, 403 and
 * 404, the set AthleteAchievements already uses. Everything else (a 400, which is
 * a fault in our own position, a 5xx, a dropped connection, an answer in the
 * wrong shape) leaves the rows on screen.
 */
export class RecognitionReadError extends Error {
  readonly status: number | null;

  constructor(status: number | null) {
    super(status === null ? 'recognition read failed' : `recognition read ${status}`);
    this.status = status;
  }

  get refused(): boolean {
    return this.status === 401 || this.status === 403 || this.status === 404;
  }
}

export function readNext(value: unknown): RecognitionCursor | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'object' || Array.isArray(value)) throw new RecognitionReadError(null);
  const row = value as Record<string, unknown>;
  if (typeof row.created_at !== 'string' || typeof row.recognition_id !== 'string') {
    throw new RecognitionReadError(null);
  }
  return { created_at: row.created_at, recognition_id: row.recognition_id };
}

/**
 * One page of one athlete's recognitions. `isRow` is the caller's own check of a
 * row (the coach screen also checks the row is this athlete's); a row that
 * fails it makes the whole answer unreadable rather than half shown.
 */
export async function readRecognitionPage<T extends { recognition_id: string }>(
  athleteId: string,
  options: {
    limit?: number;
    before?: RecognitionCursor | null;
    signal?: AbortSignal;
    isRow?: (entry: unknown) => entry is T;
  } = {},
): Promise<RecognitionPage<T>> {
  const params = new URLSearchParams({ athlete_id: athleteId });
  if (options.limit) params.set('limit', String(options.limit));
  if (options.before) {
    params.set('before_created_at', options.before.created_at);
    params.set('before_recognition_id', options.before.recognition_id);
  }
  const response = await fetch(`${apiBase()}/api/pilot/achievements/recognition?${params.toString()}`, {
    method: 'GET',
    credentials: 'include',
    signal: options.signal,
  });
  if (!response.ok) throw new RecognitionReadError(response.status);
  const payload = (await response.json().catch(() => null)) as { ok?: unknown; items?: unknown; next?: unknown } | null;
  if (!payload || payload.ok !== true || !Array.isArray(payload.items)) throw new RecognitionReadError(null);
  const isRow = options.isRow;
  if (!payload.items.every((entry) => (isRow ? isRow(entry) : typeof (entry as { recognition_id?: unknown })?.recognition_id === 'string'))) {
    throw new RecognitionReadError(null);
  }
  return { items: payload.items as T[], next: readNext(payload.next) };
}

/** Older rows added under the ones shown, each id once. */
export function addOlder<T extends { recognition_id: string }>(shown: readonly T[], older: readonly T[]): T[] {
  const have = new Set(shown.map((row) => row.recognition_id));
  return [...shown, ...older.filter((row) => !have.has(row.recognition_id))];
}

/**
 * A fresh first page joined to the rows already on screen, by id.
 *
 * If the fresh page shares a row with what is shown, it is the same list a
 * moment later: new rows go in front, every row shown stays, and "Show older"
 * keeps the position of the LAST row shown. If it shares no row (a long gap, so
 * there is a hole between them, or the list was empty), nothing can be put
 * together honestly: start again from the fresh page and its own position.
 */
export function joinFreshPage<T extends { recognition_id: string }>(
  shown: readonly T[],
  shownNext: RecognitionCursor | null,
  fresh: readonly T[],
  freshNext: RecognitionCursor | null,
): JoinedRecognitions<T> {
  const have = new Set(shown.map((row) => row.recognition_id));
  const overlaps = fresh.some((row) => have.has(row.recognition_id));
  if (!overlaps) return { items: [...fresh], next: freshNext, restarted: true };
  const added = fresh.filter((row) => !have.has(row.recognition_id));
  return { items: [...added, ...shown], next: shownNext, restarted: false };
}
