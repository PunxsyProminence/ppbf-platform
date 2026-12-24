import { apiBase } from '@/lib/apiBase';
import { announceSessionChange } from '@/src/lib/sessionChanged';

/**
 * The browser's only door to /api/pilot/teach-shadow/labelling-mode
 * (PUNCH-1 item 4b; design comment 7411059591 on #2390; 4b-Q1 A, 7431777214).
 *
 * A labelling session is refused by /api/pilot/auth/session, every page gate
 * and every route but the labelling page's own 18 handlers (4a-1, 4a-2). The
 * server decides what it may DO; this file only lets two pages decide what to
 * DRAW for it. readLabellingMode is imported by the page gate component alone,
 * and that gate by the annotation page and the labelling page alone
 * (labellingPageAdmission.convention.test.ts).
 *
 * No PIN is kept here: switchLabeller sends it in the PUT's JSON body and
 * holds no copy.
 */

const URL_PATH = '/api/pilot/teach-shadow/labelling-mode';

export interface LabellerChoice {
  readonly account_id: string;
  readonly display_name: string;
}

export interface LabellingModeState {
  readonly displayName: string | null;
  /** When the mode ends, on THIS device's clock (the server's end time, moved by the clock difference). */
  readonly endsAtLocalMs: number;
  readonly picker: readonly LabellerChoice[];
}

export type LabellingModeRead =
  | { readonly kind: 'labelling'; readonly state: LabellingModeState }
  | { readonly kind: 'not_labelling' }
  | { readonly kind: 'error' };

function isChoice(value: unknown): value is LabellerChoice {
  if (!value || typeof value !== 'object') return false;
  const entry = value as Record<string, unknown>;
  return typeof entry.account_id === 'string' && typeof entry.display_name === 'string';
}

/**
 * The server's end time, moved onto this device's clock with the response's
 * Date header, so a tablet whose clock is wrong still stops drawing the page
 * when the server's hour is up. With no readable Date header, the end time is
 * used as sent.
 */
export function localEndMs(endsAtIso: string, serverDateHeader: string | null, nowMs: number): number | null {
  const endsAt = Date.parse(endsAtIso);
  if (!Number.isFinite(endsAt)) return null;
  const serverNow = serverDateHeader ? Date.parse(serverDateHeader) : Number.NaN;
  return Number.isFinite(serverNow) ? nowMs + (endsAt - serverNow) : endsAt;
}

/** A new document, not a soft navigation: nothing of the last page survives it. */
export function leaveLabelling(destination = '/login'): void {
  announceSessionChange();
  window.location.replace(destination);
}

/** Whole minutes left in the mode, rounded up, never below 0. */
export function minutesLeft(endsAtLocalMs: number, nowMs: number): number {
  return Math.max(0, Math.ceil((endsAtLocalMs - nowMs) / 60_000));
}

/**
 * GET: is THIS device in labelling mode? Only a 200 that says so, with an end
 * time still ahead, reads as labelling. A 401 or 403, or a 200 for a full
 * session, is "not labelling", and the page's normal gate then decides. Any
 * other answer is an error, which draws nothing but a retry.
 */
export async function readLabellingMode(signal?: AbortSignal): Promise<LabellingModeRead> {
  let response: Response;
  try {
    response = await fetch(`${apiBase()}${URL_PATH}`, { credentials: 'include', cache: 'no-store', signal });
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') throw error;
    return { kind: 'error' };
  }
  if (response.status === 401 || response.status === 403) return { kind: 'not_labelling' };
  if (!response.ok) return { kind: 'error' };
  const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || body.mode !== 'labelling') return { kind: 'not_labelling' };
  if (typeof body.ends_at !== 'string' || !Array.isArray(body.picker)) return { kind: 'error' };
  const endsAtLocalMs = localEndMs(body.ends_at, response.headers?.get('date') ?? null, Date.now());
  if (endsAtLocalMs === null) return { kind: 'error' };
  if (endsAtLocalMs <= Date.now()) return { kind: 'not_labelling' };
  return {
    kind: 'labelling',
    state: {
      displayName: typeof body.display_name === 'string' ? body.display_name : null,
      endsAtLocalMs,
      picker: body.picker.filter(isChoice),
    },
  };
}

export interface ModeWriteResult {
  readonly ok: boolean;
  readonly error: string | null;
  /** The HTTP status, or null when no answer came. A 401 means this device's labelling session is gone. */
  readonly status: number | null;
}

async function send(method: 'POST' | 'PUT' | 'DELETE', body?: unknown): Promise<ModeWriteResult> {
  try {
    const response = await fetch(`${apiBase()}${URL_PATH}`, {
      method,
      credentials: 'include',
      cache: 'no-store',
      ...(body === undefined
        ? {}
        : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    });
    const payload = (await response.json().catch(() => ({}))) as { ok?: boolean; error?: unknown };
    if (response.ok && payload.ok) {
      // Start, switch and end each rewrite the session cookie.
      announceSessionChange();
      return { ok: true, error: null, status: response.status };
    }
    return {
      ok: false,
      error: typeof payload.error === 'string' && payload.error ? payload.error : null,
      status: response.status,
    };
  } catch {
    return { ok: false, error: null, status: null };
  }
}

/** POST: a coach or organization admin, signed in normally, turns this device into a labelling tablet. */
export function startLabellingMode(): Promise<ModeWriteResult> {
  return send('POST');
}

/** PUT: hand the tablet to `accountId`, who proves it with their four-digit PIN. */
export function switchLabeller(accountId: string, pin: string): Promise<ModeWriteResult> {
  return send('PUT', { account_id: accountId, pin });
}

/** DELETE: end labelling mode; the tablet is then signed out. */
export function endLabellingMode(): Promise<ModeWriteResult> {
  return send('DELETE');
}
