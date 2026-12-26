/**
 * One athlete's clearance and active Training Hold, read the way the
 * Clearance Board reads them.
 *
 * Moved, not copied, from app/coach/sports-medicine/page.tsx (lane AS-5,
 * AS5-2b; Overwatch Q-3 = A on #2030, Q-B2 and Q-B3 = A on #2041), so that the
 * board and Athlete Safety read a clearance and an active Training Hold with
 * one set of rules. Read paths only: setting a clearance, and placing and
 * lifting a hold, stay on the Clearance Board.
 */

import { apiBase } from '@/lib/apiBase';

export type ClearanceValue = 'cleared' | 'restricted' | 'not_cleared' | 'pending';

/** One athlete's clearance reading. */
export interface ClearanceReading {
  // null = no clearance record on file; 'unavailable' = the read itself failed.
  // This is the route's `effectiveStatus`, the reading the gates act on, never
  // the stored word: a lapsed clearance is still stored as 'cleared'.
  clearance: ClearanceValue | 'cleared_expired' | null | 'unavailable';
  effective_at: string | null;
  // The end date of a lapsed clearance, shown in place of "since".
  expired_at: string | null;
  // The end date of a clearance still in force: when to ask the route again.
  ends_at: string | null;
  // When the database evaluated this answer (the route's `evaluatedAt`), for ordering answers; null when the answer
  // did not say. Athlete Safety orders by it; the Clearance Board does not.
  evaluated_at?: string | null;
  // Set when the server refused the read (401, 403), always with 'unavailable'. Athlete Safety takes medical information
  // down on it; the Clearance Board does not look at it.
  refused?: 'signed_out' | 'not_allowed';
}

/* The one form the route sends: UTC, six decimals. Same width every time, so two of them compare as text to the
   microsecond, which a Date (milliseconds) would lose. Anything else is no time, and so is a date or a time of day that
   does not exist: as text, month 99 is later than every real answer. Date moves 30 February and 24:00 on to another
   day, so what it gives back is compared. */
const EVALUATED_AT = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})\.\d{6}Z$/;

function evaluatedAt(value: unknown): string | null {
  const second = typeof value === 'string' ? EVALUATED_AT.exec(value)?.[1] : undefined;
  if (!second) return null;
  const read = new Date(`${second}Z`);
  return !Number.isNaN(read.getTime()) && read.toISOString().startsWith(second) ? (value as string) : null;
}

const CLEARANCE_VALUES: ReadonlySet<string> = new Set(['cleared', 'restricted', 'not_cleared', 'pending']);

export function isClearanceRow(
  value: unknown,
  athleteId: string,
): value is { status: ClearanceValue; effective_at: string } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  return (
    typeof row.status === 'string' && CLEARANCE_VALUES.has(row.status)
    && row.athlete_id === athleteId
    && typeof row.effective_at === 'string' && row.effective_at.trim().length > 0
  );
}

/* The route sends `expires_at` as Postgres text ('2026-09-01 16:00:00+00'),
   which not every browser's Date will read. ISO 8601 all of them do. */
export function isoInstant(value: string): string {
  return value.trim().replace(' ', 'T').replace(/(T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?[+-]\d{2})$/, '$1:00');
}

export const CLEARANCE_UNREAD: ClearanceReading = { clearance: 'unavailable', effective_at: null, expired_at: null, ends_at: null };

/* One athlete's clearance, as the route reports it. Never throws: whatever
   goes wrong is the fail-closed reading, 'unavailable'.

   "cleared" is the most consequential word on a row, so it is printed only
   from a success envelope carrying a status row that is this athlete's:
   `{ ok: true, status }`, status null (no record) or a row with an allowed
   value.

   And the word printed is `effectiveStatus`, taken only when it agrees with
   the row it came with: 'no_record' for no row, the stored value, or
   'cleared_expired' for a stored 'cleared'. A body without it, or one that
   contradicts its own row, is 'unavailable' too. */
export async function readClearance(athleteId: string): Promise<ClearanceReading> {
  try {
    const statusRes = await fetch(
      `${apiBase()}/api/pilot/shadow/medical-status?athleteId=${encodeURIComponent(athleteId)}`,
      { method: 'GET', credentials: 'include' },
    );
    if (statusRes.status === 401) return { ...CLEARANCE_UNREAD, refused: 'signed_out' };
    if (statusRes.status === 403) return { ...CLEARANCE_UNREAD, refused: 'not_allowed' };
    if (!statusRes.ok) return CLEARANCE_UNREAD;
    const payload = (await statusRes.json()) as { ok?: unknown; status?: unknown; effectiveStatus?: unknown; evaluatedAt?: unknown } | null;
    if (!payload || payload.ok !== true || !('status' in payload)) return CLEARANCE_UNREAD;
    const evaluated_at = evaluatedAt(payload.evaluatedAt);
    const effective = payload.effectiveStatus;
    if (payload.status === null) {
      return effective === 'no_record' ? { ...CLEARANCE_UNREAD, clearance: null, evaluated_at } : CLEARANCE_UNREAD;
    }
    if (!isClearanceRow(payload.status, athleteId)) return CLEARANCE_UNREAD;
    const stored = payload.status;
    const expiresAt = (stored as { expires_at?: unknown }).expires_at;
    const endDate = typeof expiresAt === 'string' ? isoInstant(expiresAt) : null;
    if (effective === stored.status) {
      return {
        clearance: stored.status,
        effective_at: stored.effective_at,
        expired_at: null,
        ends_at: stored.status === 'cleared' ? endDate : null,
        evaluated_at,
      };
    }
    if (stored.status === 'cleared' && effective === 'cleared_expired') {
      return { clearance: 'cleared_expired', effective_at: null, expired_at: endDate, ends_at: null, evaluated_at };
    }
    return CLEARANCE_UNREAD;
  } catch {
    return CLEARANCE_UNREAD;
  }
}

// Moved, not copied, from the Clearance Board with the reads above (Q-B1 = A
// on #2041), so the board and Athlete Safety draw a clearance with one badge.
//
// Room DNA (clinic): --locked (#A81E22) marks a medical or safeguarding FACT;
// red itself is not reserved (OD-2026-09-29-001). `not_cleared` is one: a
// clinician looked at this child and
// said no. `none` is not. It means nobody has typed a clearance record in yet,
// which the board's own copy calls what it is -- a coach or the office
// sets one. Both wore --locked, so a coach scanning the roster could
// not tell "a doctor said no" from "the front desk hasn't got to it", and the
// red that should stop a coach cold stopped meaning anything.
//
// `none` drops one rung to --restricted, where `pending` and `unavailable`
// already sit: still an action state, still fail-closed (nothing here reads as
// cleared), and still Law 3-legible because the LABEL, not the colour, is what
// separates "no record" from "pending" from "unavailable".
// Not exported: a page draws a clearance through clearanceBadge(), and the
// medical-stop guard (components/escalationMedicalStopMark.test.tsx) pins which
// pages call it, since it cannot see the mark's token in a file that only reads
// the map.
const CLEARANCE_BADGE: Record<string, { className: string; glyph: string; label: string }> = {
  cleared: { className: 'badge badge--cleared', glyph: '✓', label: 'cleared' },
  restricted: { className: 'badge badge--restricted', glyph: '▲', label: 'restricted' },
  not_cleared: { className: 'badge badge--locked', glyph: '✕', label: 'not cleared' },
  pending: { className: 'badge badge--restricted', glyph: '▲', label: 'pending' },
  // Amber, not red: the clearance ran out; no clinician said no
  // (OD-2026-10-01-007 section 4).
  cleared_expired: { className: 'badge badge--restricted', glyph: '▲', label: 'clearance expired' },
  none: { className: 'badge badge--restricted', glyph: '▲', label: 'no record' },
  unavailable: { className: 'badge badge--restricted', glyph: '▲', label: 'unavailable' },
};

export function clearanceBadge(reading: Pick<ClearanceReading, 'clearance'>) {
  if (reading.clearance === 'unavailable') return CLEARANCE_BADGE.unavailable;
  if (reading.clearance === null) return CLEARANCE_BADGE.none;
  return CLEARANCE_BADGE[reading.clearance] ?? CLEARANCE_BADGE.unavailable;
}

/* The clock is looked at again at least this often while waiting. One long
   timer would not do: a timer does not run while a tablet sleeps, so a
   clearance ending during the night would be noticed hours into the morning;
   and setTimeout overflows a little under 25 days out and fires at once. */
const LONGEST_WAIT_MS = 60_000;
const RECHECK_MS = 30_000;

/* Calls `onDue` once `instant` has passed, and again every RECHECK_MS until it
   is cancelled. It decides nothing: `onDue` asks the route again, and the
   caller cancels when the route stops answering 'cleared'. The repeat is for a
   device whose clock runs ahead of the server's, which gets 'cleared' back the
   first time it asks. */
export function whenPassed(instant: string, onDue: () => void): () => void {
  const due = new Date(isoInstant(instant)).getTime();
  if (Number.isNaN(due)) return () => {};
  let cancelled = false;
  let timer: ReturnType<typeof setTimeout>;
  const arm = () => {
    if (cancelled) return;
    const wait = due - Date.now();
    timer = setTimeout(() => {
      if (Date.now() >= due) onDue();
      arm();
    }, wait > 0 ? Math.min(wait, LONGEST_WAIT_MS) : RECHECK_MS);
  };
  arm();
  return () => {
    cancelled = true;
    clearTimeout(timer);
  };
}

// The staff projection of an active hold. Staff read the full row from GET, but
// the Clearance Board shows only the athlete-safe fields (the surface constraint
// at the top of its page) plus hold_id, which its lift action needs and nothing
// renders. Athlete Safety shows the same fields, and has no lift.
export interface ActiveHold {
  hold_id?: string;
  /** Who placed it. A coach may lift only a coach-placed hold
   *  (OD-2026-10-05-024 ruling 1); the route decides, this only hides a
   *  button the route would refuse. */
  placed_by_role?: string;
  scope: string;
  athlete_explanation: string;
  lift_condition_text: string;
}

/* What a page needs from a hold before it will show one. An entry that
   is not this -- null, false, an empty object, a row with no sentence for the
   athlete -- is not a hold and is not "no hold" either: the read did not
   deliver what the route always sends, so the hold is unread. */
export function isActiveHold(value: unknown): value is ActiveHold {
  if (!value || typeof value !== 'object') return false;
  const hold = value as Record<string, unknown>;
  return (
    typeof hold.hold_id === 'string' && hold.hold_id.length > 0
    && typeof hold.scope === 'string' && hold.scope.trim().length > 0
    && typeof hold.athlete_explanation === 'string' && hold.athlete_explanation.trim().length > 0
    && typeof hold.lift_condition_text === 'string'
  );
}

// The one hold read, used by the Clearance Board's initial load AND by its
// refresh after a write, so a placed or lifted hold is displayed by exactly
// the same GET-based logic that displayed it before -- no write response is
// trusted to paint the board on its own. Athlete Safety reads a hold with it
// too. It throws when the hold could not be read: that is never "no hold".
/**
 * How long one hold read may take before it counts as failed. A read that never answers is a failure, never "no hold". 30 s, not 10: the
 * timer starts when the read is called, and the board starts one read per athlete at once, so time spent waiting for a free connection
 * counts against it (lane A, #2945): a long roster must not fail reads that were never sent. A hung read still fails.
 */
export const HOLD_READ_TIMEOUT_MS = 30_000;

/** The read was refused because the session is not signed in (401) or not allowed (403): the screen must not keep showing medical detail it can no longer confirm. */
export class HoldReadRefused extends Error {
  readonly status: number;
  constructor(status: number) {
    super('Unable to read this athlete’s holds.');
    this.name = 'HoldReadRefused';
    this.status = status;
  }
}

export async function readActiveHold(athleteId: string): Promise<ActiveHold | null> {
  // `cache: 'no-store'` (and the route's own Cache-Control) so a hold is never answered from a cache; a timer aborts a read that never answers.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), HOLD_READ_TIMEOUT_MS);
  let response: Response;
  let payload: { ok?: unknown; holds?: unknown } | null;
  try {
    response = await fetch(
      `${apiBase()}/api/pilot/training-holds?athlete_id=${encodeURIComponent(athleteId)}&status=active`,
      { method: 'GET', credentials: 'include', cache: 'no-store', signal: controller.signal },
    );
    if (response.status === 401 || response.status === 403) throw new HoldReadRefused(response.status);
    if (!response.ok) throw new Error('Unable to read this athlete’s holds.');
    payload = (await response.json()) as { ok?: unknown; holds?: unknown } | null;
  } finally {
    clearTimeout(timer);
  }
  // The route's success is `{ ok: true, holds: [...] }`. A 200 that does not
  // say ok, or does not carry the array, is not a statement that there are
  // no holds -- and an EMPTY array is the only array that is. `[null]`,
  // `[false]` or `[{}]` has an entry, and an entry that is not a hold is an
  // unread hold.
  // And an entry has to be THIS athlete's, and active: the read asked for
  // exactly that, so a row that is someone else's or already lifted means
  // the answer is not the answer to this question. Painting it would put
  // another child's hold sentence on this row.
  const isThisAthletesActiveHold = (entry: unknown): boolean => {
    if (!isActiveHold(entry)) return false;
    const hold = entry as ActiveHold & { status?: unknown; athlete_id?: unknown };
    return hold.athlete_id === athleteId && hold.status === 'active';
  };
  if (
    !payload
    || payload.ok !== true
    || !Array.isArray(payload.holds)
    || !payload.holds.every(isThisAthletesActiveHold)
  ) {
    throw new Error('Unable to read this athlete’s holds.');
  }
  return (payload.holds as ActiveHold[])[0] ?? null;
}
