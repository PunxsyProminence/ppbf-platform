import type { ClubRole } from './roleRoutes';
import { getPilotRoleDestination, isBoardSeatSlug } from '@/src/shared/pilotRoleRouting';
import type { BoardSeatSlug } from '@/app/board/boardWorkspaceConfig';
import { forgetChosenChild } from '@/src/lib/chosenChild';
import { forgetOpenWorkCards } from '@/src/lib/openWorkCards';
import {
  bumpSessionGeneration,
  isCurrentSessionAnswer,
  markSessionBoundary,
  noteConfirmedSession,
  sessionGeneration,
} from '@/src/lib/gymTabletMark';

export { getPilotRoleDestination, isBoardSeatSlug } from '@/src/shared/pilotRoleRouting';

export const ROLE_SESSION_KEY = 'ppbf-role-session';
// Pre-authoritative-cache key, dead since the client role cache stopped being
// keyed on the raw role string. Nothing has written it in a long time, but a
// browser that received a write before that never has it cleaned up on its
// own -- see purgeLegacyRoleSessionStorage.
const LEGACY_CLUB_ROLE_KEY = 'ppbf-club-role';
export const ROLE_SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const ROLE_SESSION_CHANGE_EVENT = 'ppbf-role-session-change';
let cachedRoleSessionValue: RoleSession | null = null;

/**
 * Best-effort removal of localStorage keys older builds wrote for the role
 * session. The authoritative session is the HttpOnly server cookie plus the
 * in-memory cache above; nothing reads either legacy key back, so their only
 * effect is a browser carrying stale data forever with nothing to clean it up.
 *
 * Deliberately called ONLY from the write/transition paths below (a fresh
 * login, an explicit logout) rather than from readRoleSession or
 * getRoleSessionSnapshot: the latter is the getSnapshot function passed to
 * useSyncExternalStore, which React may invoke repeatedly per render to check
 * for tearing, and a getSnapshot with a storage side effect is exactly the
 * category of bug that crashed sign-in before the snapshot fix above. Every
 * active session eventually logs in or out, which is enough to converge a
 * browser that still carries the old key to clean.
 */
function purgeLegacyRoleSessionStorage(): void {
  if (typeof window === 'undefined') {
    return;
  }

  try {
    window.localStorage?.removeItem(ROLE_SESSION_KEY);
    window.localStorage?.removeItem(LEGACY_CLUB_ROLE_KEY);
  } catch {
    // Storage is not part of the auth contract; a blocked or full store must
    // never turn a valid login or logout into a client-side failure.
  }
}

export interface RoleSession {
  role: ClubRole;
  expiresAt: number;
  /**
   * The governing-board seat this session holds, when it holds one.
   *
   * A seat is additional identity carried alongside the role, never a role of
   * its own: the authoritative client role for every board member stays
   * 'board', and every page guard keeps asking exactly that. The seat decides
   * which page the member lands on and lets a board surface address the holder
   * by their office. Present only for board sessions that hold a seat, so a
   * cached session for any other role stores nothing extra.
   */
  boardSeat?: BoardSeatSlug;
  /**
   * What the session bar calls the signed-in person: their own name as the
   * server chose it, never an email or account id. Memory only, like the rest.
   */
  displayName?: string;
}

export interface AuthoritativePilotSessionPayload {
  authenticated?: unknown;
  role?: unknown;
  auth_provider?: unknown;
  must_change_pin?: unknown;
  // The server's PIN-policy verdict for this session. Read, never computed --
  // see resolveAuthoritativeRoleSession for why this side cannot compute it.
  pin_auth_permitted?: unknown;
  // The one seat a board session lands on, and every seat it holds -- a small
  // board doubles up. Both are absent for every other role.
  board_seat?: unknown;
  board_seats?: unknown;
  session_ref?: unknown;
  display_name?: unknown;
}

function cleanDisplayName(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

export type AuthoritativeRoleSessionResolution =
  | { ok: true; session: RoleSession; destination: string }
  | {
      ok: false;
      reason:
        | 'unauthenticated'
        | 'unsupported_role'
        | 'privileged_auth_required'
        | 'pin_change_required'
        | 'server_error';
      statusCode?: number;
      /** The server answered, and said nobody is signed in here (authenticated: false). */
      signedOut?: true;
    };

function notifyRoleSessionChange(): void {
  if (typeof window === 'undefined') {
    return;
  }

  try {
    window.dispatchEvent(new Event(ROLE_SESSION_CHANGE_EVENT));
  } catch {
    // Best-effort change notification for subscribed UI only.
  }
}

function sanitizeRoleSession(session: RoleSession | null): RoleSession | null {
  if (!session) {
    return null;
  }

  if (typeof session.expiresAt !== 'number' || !Number.isFinite(session.expiresAt) || session.expiresAt <= Date.now()) {
    return null;
  }

  return {
    role: session.role,
    expiresAt: session.expiresAt,
    ...(session.role === 'board' && isBoardSeatSlug(session.boardSeat) ? { boardSeat: session.boardSeat } : {}),
    ...(cleanDisplayName(session.displayName) ? { displayName: cleanDisplayName(session.displayName) as string } : {}),
  };
}

let lastSourceValue: RoleSession | null = null;
let lastSnapshot: RoleSession | null = null;

// useSyncExternalStore requires getSnapshot to return a STABLE reference when
// nothing has changed -- a fresh object on every single call reads as "the
// store changed" on every check, and React's own tearing guard treats a
// getSnapshot that never settles as an infinite loop. That is exactly what
// signing in used to do: createPersistentRoleSession's change notification
// forced every subscriber to re-check, and sanitizeRoleSession allocated a
// new (structurally identical) object each time, so the check never
// concluded "unchanged" -- crashing the whole page with "Maximum update
// depth exceeded" on the very first successful login.
//
// Memoized on cachedRoleSessionValue's REFERENCE, not on a deep comparison:
// that reference only changes from createPersistentRoleSession or
// clearRoleSession, so between those calls this returns the exact same
// object every time. The one thing a reference check cannot catch -- the
// session simply aging past its own expiresAt with no write in between --
// is checked explicitly, once per source reference, rather than by
// re-sanitizing (and re-allocating) on every call regardless of whether
// anything actually changed.
function computeRoleSessionSnapshot(): RoleSession | null {
  if (cachedRoleSessionValue !== lastSourceValue) {
    lastSourceValue = cachedRoleSessionValue;
    lastSnapshot = sanitizeRoleSession(cachedRoleSessionValue);
    return lastSnapshot;
  }

  if (lastSnapshot && lastSnapshot.expiresAt <= Date.now()) {
    lastSnapshot = null;
  }

  return lastSnapshot;
}

export function readRoleSession(): RoleSession | null {
  const session = computeRoleSessionSnapshot();
  if (!session && cachedRoleSessionValue) {
    dropExpiredRoleCache();
  }
  return session;
}

export function createPersistentRoleSession(role: ClubRole, boardSeat?: unknown, displayName?: unknown): RoleSession {
  const name = cleanDisplayName(displayName);
  const session: RoleSession = {
    role,
    expiresAt: Date.now() + ROLE_SESSION_TTL_MS,
    // Only a board session that actually holds a seat stores one. Every other
    // role's cache keeps only the role, the expiry and the name.
    ...(role === 'board' && isBoardSeatSlug(boardSeat) ? { boardSeat } : {}),
    ...(name ? { displayName: name } : {}),
  };
  cachedRoleSessionValue = session;
  purgeLegacyRoleSessionStorage();

  notifyRoleSessionChange();
  return session;
}

export function getRoleSessionSnapshot(): RoleSession | null {
  const session = computeRoleSessionSnapshot();
  if (!session && cachedRoleSessionValue) {
    dropExpiredRoleCache();
  }
  return session;
}

/** Drops the cached name alone, while who is signed in is being asked again. */
export function forgetRoleSessionName(): void {
  if (!cachedRoleSessionValue?.displayName) return;
  const { role, expiresAt, boardSeat } = cachedRoleSessionValue;
  cachedRoleSessionValue = { role, expiresAt, ...(boardSeat ? { boardSeat } : {}) };
  notifyRoleSessionChange();
}

// The client's role cache ran out (it lives 8 hours; the server's session can
// outlive it). The person may still be signed in, so only the cache goes.
function dropExpiredRoleCache() {
  cachedRoleSessionValue = null;
  purgeLegacyRoleSessionStorage();

  notifyRoleSessionChange();
}

/**
 * A sign-in request has just succeeded, so the cookie is someone's new session.
 * Said at once, BEFORE asking who: the last person's name goes and other tabs
 * are told, whether or not that question is answered.
 */
export function announceSignIn(): void {
  markSessionBoundary();
  clearRoleSession();
}

/**
 * `askedIn` is given when a session ANSWER is why the cache is being cleared:
 * if a sign-in or sign-out has happened since it was asked for, nothing is
 * cleared and this returns false.
 */
export function clearRoleSession(askedIn?: string): boolean {
  if (!isCurrentSessionAnswer(askedIn)) return false;
  // An answer asked for before this must not put the person back.
  bumpSessionGeneration();
  cachedRoleSessionValue = null;
  purgeLegacyRoleSessionStorage();
  // Signing out, or the server refusing the session: a guardian's chosen
  // child (the print hand-off, #1596 item 2b) is not left for whoever signs
  // in next on this device.
  forgetChosenChild();
  // The athlete's open workout cards (lane RH-1): ids only, but not for whoever signs in next.
  forgetOpenWorkCards();
  // NOT the gym tablet's idle clock (lane U1, AS2-b review A): this runs on
  // a cache clear too, which can happen while the session is still alive.
  // The clock is cleared on a confirmed sign-out and on a fresh sign-in.

  notifyRoleSessionChange();
  return true;
}

export function subscribeRoleSession(listener: () => void) {
  if (typeof window !== 'undefined') {
    window.addEventListener(ROLE_SESSION_CHANGE_EVENT, listener);
  }

  return () => {
    if (typeof window !== 'undefined') {
      window.removeEventListener(ROLE_SESSION_CHANGE_EVENT, listener);
    }
  };
}

/** Pilot roles whose client name is their server name, unchanged. */
const PASSTHROUGH_CLUB_ROLES: readonly ClubRole[] = [
  'coach',
  'athlete',
  'parent',
  'board',
  'staff',
  'volunteer',
];

export function mapPilotRoleToClubRole(role: unknown): ClubRole | null {
  // platform_owner used to fold in here with the org admins. It cannot: the
  // server treats Omega as broader in breadth and strictly narrower in depth,
  // so a single 'admin' bucket made every page guard wrong in one direction
  // or the other. Two live symptoms, both reported: an organization_admin
  // could not open /coach/video-analysis even though the upload API admits
  // that role, and Omega rendered admin pages whose API then refused it
  // ("admin takes me to omega, i dont have access").
  if (role === 'platform_owner') {
    return 'platform_owner';
  }

  // 'admin' remains the ORGANIZATION administrator bucket, so every existing
  // ['admin'] guard keeps meaning what it already meant for these two roles.
  if (role === 'organization_admin' || role === 'admin') {
    return 'admin';
  }

  // Membership, not a chain of equalities. Same six roles, same result -- but
  // written so the credential-policy drift guard can read this file without
  // tripping on a role-NAME mapping. That guard looks for equality against the
  // athlete literal because that is the shape a restated PIN rule takes, and it
  // deliberately does not fire on `.includes('athlete')`. This mapping decides
  // what a role is CALLED on the client, never what credential it may use.
  if (PASSTHROUGH_CLUB_ROLES.includes(role as ClubRole)) {
    return role as ClubRole;
  }

  return null;
}

export function resolveAuthoritativeRoleSession(
  payload: AuthoritativePilotSessionPayload | null,
): AuthoritativeRoleSessionResolution {
  if (!payload || payload.authenticated !== true) {
    // Only an explicit `authenticated: false` is the server saying nobody is
    // signed in; an unreadable body is not (lane U1, AS2-b: the gym tablet's
    // idle clock is reset on this, and only on this).
    return payload?.authenticated === false
      ? { ok: false, reason: 'unauthenticated', signedOut: true }
      : { ok: false, reason: 'unauthenticated' };
  }

  const role = mapPilotRoleToClubRole(payload.role);
  // The seat only ever refines where a board member lands. It cannot make an
  // unroutable role routable, and it is never mapped to a role of its own.
  const boardSeat = role === 'board' && isBoardSeatSlug(payload.board_seat) ? payload.board_seat : null;
  const destination = getPilotRoleDestination(payload.role, boardSeat);
  if (!role || !destination) {
    return { ok: false, reason: 'unsupported_role' };
  }

  if (payload.auth_provider !== 'microsoft' && payload.auth_provider !== 'ppbf_local') {
    return { ok: false, reason: 'unauthenticated' };
  }

  // A local session proceeds only on the server's own PIN-policy verdict.
  //
  // This used to read `role !== 'athlete' && provider !== 'microsoft'` -- a
  // second copy of a rule credentialPolicy.ts owns, and one this side cannot
  // evaluate: the real rule reads NODE_ENV, the offline runtime flag, whether
  // the server's database connection is loopback, and whether the account holds
  // a board seat. The client has none of those and must not. So it asked the
  // only question it could answer, got a different answer from the server's,
  // and refused sessions the server had just admitted.
  //
  // Strictly `=== true`: absence is not consent, and neither is a truthy
  // string. An unattested local session is still privileged_auth_required, so
  // nothing here can widen what the server decided.
  if (payload.auth_provider === 'ppbf_local' && payload.pin_auth_permitted !== true) {
    return { ok: false, reason: 'privileged_auth_required' };
  }

  // Authenticated, but still on the starting PIN the gym handed out. The
  // server refuses every route except the PIN change in this state, so
  // sending this session on to its dashboard would render a page made
  // entirely of 403s. It is not 'unauthenticated' either -- bouncing to
  // /login would loop, because signing in again lands right back here.
  if (payload.must_change_pin === true) {
    return { ok: false, reason: 'pin_change_required' };
  }

  const displayName = cleanDisplayName(payload.display_name);
  return {
    ok: true,
    session: {
      role,
      expiresAt: Date.now() + ROLE_SESSION_TTL_MS,
      ...(boardSeat ? { boardSeat } : {}),
      ...(displayName ? { displayName } : {}),
      // Compared, never shown, and not kept in the cache (noteConfirmedSession).
      ...(typeof payload.session_ref === 'string' && payload.session_ref ? { sessionRef: payload.session_ref } : {}),
    },
    destination,
  };
}

// Stores a session the server just authorized, seat included. Callers that
// only have a role can keep calling createPersistentRoleSession directly; this
// exists so a caller holding the whole resolved session does not have to know
// which of its fields are worth persisting.
//
// `askedIn` is the generation the answer was asked in. The check is HERE, in
// the same step as the write: a caller's continuation runs after the answer was
// found current, and a boundary can land in between. Null: nothing was written.
export function persistAuthoritativeRoleSession(
  session: RoleSession & { sessionRef?: string },
  askedIn?: string,
): RoleSession | null {
  if (!isCurrentSessionAnswer(askedIn)) return null;
  if (session.sessionRef) noteConfirmedSession(session.sessionRef);
  return createPersistentRoleSession(session.role, session.boardSeat, session.displayName);
}

const SESSION_ASK_ATTEMPTS = 3;

/**
 * Asks who is signed in, and hands back only an answer asked for since the
 * latest sign-in or sign-out. An older one, however late it lands, is asked
 * again, so it can never be written over the person signed in now. Null when
 * boundaries keep arriving. Every writer of the role cache asks through this.
 */
export async function askCurrentSession<T>(
  ask: () => Promise<T>,
): Promise<{ answer: T; askedIn: string } | null> {
  for (let attempt = 0; attempt < SESSION_ASK_ATTEMPTS; attempt += 1) {
    const askedIn = sessionGeneration();
    const answer = await ask();
    if (sessionGeneration() === askedIn) return { answer, askedIn };
  }
  return null;
}

export async function loadAuthoritativeRoleSession(
  url: string,
  options: {
    signal?: AbortSignal;
    fetcher?: typeof fetch;
    method?: 'GET' | 'POST';
  } = {},
): Promise<AuthoritativeRoleSessionResolution & { askedIn?: string }> {
  const fetcher = options.fetcher ?? fetch;
  const method = options.method ?? 'POST';
  const current = await askCurrentSession(async () => {
    const response = await fetcher(url, {
      method,
      credentials: 'include',
      cache: 'no-store',
      signal: options.signal,
    });
    const payload = response.ok
      ? await response.json().catch(() => null) as AuthoritativePilotSessionPayload | null
      : null;
    return { response, payload };
  });
  // Nothing current to say: retryable, and nobody's cache is touched for it.
  if (!current) return { ok: false, reason: 'server_error' };
  const { askedIn, answer: { response, payload } } = current;

  if (!response.ok) {
    return {
      ok: false,
      reason: response.status >= 500 ? 'server_error' : 'unauthenticated',
      statusCode: response.status,
      askedIn,
    };
  }

  return { ...resolveAuthoritativeRoleSession(payload), askedIn };
}

export function isRoleSessionAllowed(session: RoleSession, allowedRoles: readonly ClubRole[]): boolean {
  return allowedRoles.includes(session.role);
}
