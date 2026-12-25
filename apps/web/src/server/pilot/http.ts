import { NextResponse, type NextRequest } from 'next/server';

import type { LabellingPrincipal, PilotPrincipal } from './auth';
import type { PilotRole } from './contracts';
import { resolveLabellingPrincipal, resolvePrincipal } from './auth';
import { PilotError } from './errors';
import { roleEquals } from './roleAlias';
import { ShadowRuntimeUnavailableError } from './shadowRuntimeError';
import { GuardianConsentMissingError } from './guardianConsent';

/**
 * The default gate for every authenticated route.
 *
 * It refuses legacy accounts marked for a PIN change. New athlete accounts
 * remain inactive and have no PIN until one-time activation-code redemption;
 * login also refuses the retired shared bootstrap PIN outright.
 *
 * The routes that must still work mid-bootstrap -- reading the session,
 * changing the PIN, and signing out -- call resolvePrincipal,
 * requirePrincipalAllowingPinChange or requirePrincipalForSignOut instead.
 */
export async function requirePrincipal(request: NextRequest): Promise<PilotPrincipal> {
  const principal = await requirePrincipalAllowingPinChange(request);
  // Explicit === true: the field is optional on the interface, and a
  // security stop should read as "block when this is set", not "block on
  // anything truthy".
  if (principal.mustChangePin === true) {
    throw new Error('Forbidden: PIN change required before using this account');
  }
  return principal;
}

// Same authentication, without the bootstrap-PIN stop. Only for the PIN
// change route itself; anything else must use requirePrincipal (sign-out has
// its own named reader below).
export async function requirePrincipalAllowingPinChange(request: NextRequest): Promise<PilotPrincipal> {
  const principal = await resolvePrincipal(request);
  if (!principal) {
    throw new Error('Unauthorized');
  }
  return principal;
}

// Same authentication, without the bootstrap-PIN stop, for ENDING a session.
// Only auth/logout and auth/logout-all may call this; signOutGate.convention
// .test.ts pins the callers to those two files.
//
// WHY. requirePrincipal refuses a session that still owes a PIN change, which
// is right for every route that would serve data -- but logout and logout-all
// serve nothing: they revoke the caller's own token(s) and clear the cookie.
// Refusing them left an athlete who had been sent to /change-pin unable to
// sign out of a shared gym tablet, so the next person at the tablet found
// that account still signed in. A route that can only take access AWAY from
// the caller does not need the stop that protects data from the caller.
//
// Unauthenticated, revoked, expired and deleted-account sessions are refused
// exactly as requirePrincipal refuses them: resolvePrincipal is the same.
export async function requirePrincipalForSignOut(request: NextRequest): Promise<PilotPrincipal> {
  return requirePrincipalAllowingPinChange(request);
}

// The one gate that also admits a labelling session (PUNCH-1 item 4); its
// callers are pinned by signOutGate.convention.test.ts. A full session passes
// as requirePrincipal passes it; labellingModeId tells the two apart.
export async function requireLabellingPrincipal(request: NextRequest): Promise<LabellingPrincipal> {
  const principal = await resolveLabellingPrincipal(request);
  if (!principal) {
    throw new Error('Unauthorized');
  }
  if (principal.mustChangePin === true) {
    throw new Error('Forbidden: PIN change required before using this account');
  }
  return principal;
}

// Microsoft-authenticated SESSION requirement for privileged operations.
// PIN/local sessions are explicitly restricted to athlete self-service and
// cannot be used for user management, role management, or other privileged
// actions.
//
// Reads how the session was signed in (pilot.session_tokens.sign_in_method),
// not only the account's provider: staff provisioning gives coaches, staff,
// volunteers and parents auth_provider 'microsoft' while they sign in by
// emailed link or password, and those sessions used to pass here (audit
// CL-A7). A session with no recorded method predates the Microsoft insert
// recording it and is refused; signing in again records it.
export async function requireMicrosoftAuthenticatedPrincipal(request: NextRequest): Promise<PilotPrincipal> {
  const principal = await requirePrincipal(request);
  if (principal.authProvider !== 'microsoft' || principal.signInMethod !== 'microsoft') {
    throw new Error('Forbidden: Microsoft-authenticated session required');
  }
  return principal;
}

// Any adult (non-PIN) session: Microsoft, emailed link or password. For the
// routes coaches author on -- announcements and rabbit holes -- which used to
// sit behind requireMicrosoftAuthenticatedPrincipal and admitted coaches only
// because that gate read the account's provider. Coaches sign in by emailed
// link (credentialPolicy MAGIC_LINK_ROLES), so a true Microsoft gate would
// shut them out. Credential only; the route still applies its role gate.
export async function requireStaffSessionPrincipal(request: NextRequest): Promise<PilotPrincipal> {
  const principal = await requirePrincipal(request);
  const method = principal.signInMethod;
  if (
    principal.authProvider === 'ppbf_local'
    || (method !== 'microsoft' && method !== 'magic_link' && method !== 'password')
  ) {
    throw new Error('Forbidden: an adult (non-PIN) session is required');
  }
  return principal;
}

// Credential gate for privileged reads the offline base model must also
// reach. Admits a Microsoft session, or a local PIN session the server itself
// attested: resolvePrincipal sets pinAuthPermitted only after pinLoginPermitted
// admitted the session, so this reads that decision and never re-derives it.
// Strict `=== true` -- absence, false and a truthy string all refuse. This is
// credential only; the caller still applies its own role gate. The Microsoft
// branch reads the session's recorded sign-in method, as
// requireMicrosoftAuthenticatedPrincipal does (audit CL-A7).
export async function requireMicrosoftOrAttestedLocalPinPrincipal(request: NextRequest): Promise<PilotPrincipal> {
  const principal = await requirePrincipal(request);
  if (principal.authProvider === 'microsoft' && principal.signInMethod === 'microsoft') {
    return principal;
  }
  if (principal.authProvider === 'ppbf_local' && principal.pinAuthPermitted === true) {
    return principal;
  }
  throw new Error('Forbidden: Microsoft-authenticated or server-attested local PIN session required');
}

// Same alias as access.ts's requireRole: 'admin' and organization_admin satisfy
// each other (roleAlias.ts). This used to be an exact match.
export function requireRole(principal: PilotPrincipal, allowedRoles: PilotRole[]): void {
  if (!allowedRoles.some((item) => roleEquals(principal.role, item))) {
    throw new Error('Forbidden');
  }
}

/**
 * A consent scope flag: absent takes the documented default, present must be
 * an actual boolean. `undefined` alone is absence -- `null` is a value the
 * caller sent and could not have meant, so it is refused rather than silently
 * read as the default.
 *
 * "Unsupported" is jsonError's recognized 400 prefix; anything else falls into
 * the generic 500 branch, which would tell a caller the server broke when what
 * actually happened is that their client sent a string.
 *
 * WHY THIS LIVES HERE AND NOT AT EITHER CALL SITE. Two routes now write the
 * same two columns -- the guardian's own console and the admin/coach writer
 * that records a paper signature -- and they are read by the same gate. Two
 * copies of a coercion rule is exactly the drift normalizeWaiverStatusText was
 * extracted to fix on this very column, where one reader trimmed and the other
 * did not and a guardian's signature meant different things to each.
 *
 * WHAT WAS ACTUALLY WRONG, kept with the helper because it is the reason the
 * helper is strict. The original derivation was `body?.covers_video !== false`,
 * and the string "false", 0, "no" and null are all `!== false` -- so a guardian
 * unticking video through any client that sends form values as strings had
 * their choice stored as FULL VIDEO CONSENT. The gate at video/[videoId] then
 * never fires, and a 60-minute bearer credential for a minor's footage is
 * minted against a consent nobody gave. A value the server has to guess at is
 * refused rather than coerced: this record is read as a guardian's decision by
 * every gate downstream. public_use_allowed is held to the same rule -- its
 * `=== true` failed the safe way (the string "true" under-granted), but it
 * still misrecorded the answer, and one rule for both flags is one rule to
 * keep right.
 */
export function requireOptionalBoolean(value: unknown, field: string, fallback: boolean): boolean {
  if (value === undefined) {
    return fallback;
  }
  if (typeof value !== 'boolean') {
    throw new Error(`Unsupported ${field}: must be true or false`);
  }
  return value;
}

// Used for per-record lookups where a distinct 403 would disclose that a
// record exists but the caller can't access it. Every "doesn't exist" and
// "exists but forbidden" case for these routes must return this exact
// response so the two are indistinguishable to the caller.
export function hiddenNotFound(): NextResponse {
  return NextResponse.json({ error: 'Not found' }, { status: 404 });
}

/**
 * Runs a stored-owner access check and answers null when it REFUSES, so a
 * by-id route can give the answer it already gives for an id that does not
 * exist (audit F-10). The real reason is logged here and never sent.
 *
 * Only a refusal becomes null. Any other failure (a database error) is
 * rethrown, so a check that could not run never reads as either answer.
 * `route` is a fixed route name; never pass a record id into the log.
 */
export async function nullIfAccessRefused<T>(route: string, check: () => Promise<T>): Promise<T | null> {
  try {
    return await check();
  } catch (error) {
    if (!(error instanceof Error) || !error.message.startsWith('Forbidden')) {
      throw error;
    }
    console.warn('record access refused, answered as not found', { route, reason: error.message });
    return null;
  }
}

export function jsonError(error: unknown, fallbackStatus = 500): NextResponse {
  const message = error instanceof Error ? error.message : 'Unknown server error';

  // Checked FIRST, before the three specific types below and before any
  // message matching. A PilotError carries its own status and asserts, by
  // being that type, that its message was authored for the caller to read --
  // which is the property the string-prefix branches further down were trying
  // to infer from spelling. See errors.ts for why the inference failed.
  //
  // This is deliberately additive: every prefix branch below still runs for
  // un-migrated call sites, so nothing changes for a throw that has not moved
  // onto the type yet.
  if (error instanceof PilotError) {
    return NextResponse.json(
      { error: error.message, ...(error.code ? { code: error.code } : {}) },
      { status: error.status },
    );
  }

  // Checked by type before any message matching. A missing migration or unset
  // environment variable is a server-side availability problem, not a bad
  // request, and must not be reported to the caller as one. The diagnostic
  // detail is logged here and deliberately kept out of the response body.

  // T-008: missing guardian consent is an expected, safe-to-disclose
  // precondition failure on a DIFFERENT resource (the guardian's consent
  // record), not a fault of this request. A 400/403 would misdescribe it; 500 would hide the reason.
  if (error instanceof GuardianConsentMissingError) {
    return NextResponse.json({ error: error.message }, { status: 409 });
  }

  if (error instanceof ShadowRuntimeUnavailableError) {
    console.error('shadow-runtime-unavailable', {
      ...(error.missingTables.length > 0 ? { missingTables: error.missingTables } : {}),
      ...(error.missingEnvVar ? { missingEnvVar: error.missingEnvVar } : {}),
    });
    return NextResponse.json(
      { error: 'SHADOW is temporarily unavailable. Please try again later.' },
      { status: 503 },
    );
  }

  if (message.startsWith('Unauthorized')) {
    return NextResponse.json({ error: message }, { status: 401 });
  }
  if (message.startsWith('Forbidden')) {
    return NextResponse.json({ error: message }, { status: 403 });
  }
  if (message.startsWith('Missing') || message.startsWith('Request body') || message.startsWith('Unsupported') || message.startsWith('PIN')) {
    return NextResponse.json({ error: message }, { status: 400 });
  }
  if (message.startsWith('Not found') || message.startsWith('Athlete not found')) {
    return NextResponse.json({ error: message }, { status: 404 });
  }

  // A caller retrying a partially-failed create (e.g. account created but
  // code issuance failed) hits this on the second attempt -- it must read
  // as "already done", not an opaque 500, or the UI has no way to tell the
  // admin the account already exists and stop them retrying forever. The
  // roster-create conflict belongs here for the same reason: the admin needs
  // to see that the athlete_id is taken so they correct the id rather than
  // resubmit and overwrite someone else's record.
  if (
    message.startsWith('Account already exists')
    || message.startsWith('Athlete is already linked')
    || message.startsWith('Athlete record already exists')
    || message.startsWith('Coverage already exists')
    || message.startsWith('Hold already exists')
  ) {
    return NextResponse.json({ error: message }, { status: 409 });
  }

  // Anything else is an unexpected failure (database, parser, upstream
  // provider, ...). The fallback status of 500 means the caller never
  // authored a specific, safe-to-disclose message for it, so the raw
  // message -- which can contain connection strings, SQL, or stack
  // details -- must never reach the client. Non-500 fallbacks are always
  // an explicit, intentional status a route chose for a known condition,
  // so those are left untouched.
  if (fallbackStatus === 500) {
    const safeClass = error instanceof Error
      ? error.constructor?.name?.replace(/[^A-Za-z0-9_$-]/g, '').slice(0, 80) || 'Error'
      : typeof error;
    const safeCode = error && typeof error === 'object' && 'code' in error
      && typeof (error as { code?: unknown }).code === 'string'
      && /^[0-9A-Z_]{3,20}$/.test((error as { code: string }).code)
      ? (error as { code: string }).code
      : undefined;
    console.error('unhandled-route-error', {
      errorClass: safeClass,
      ...(safeCode ? { code: safeCode } : {}),
    });
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }

  return NextResponse.json({ error: message }, { status: fallbackStatus });
}

const MAX_SAFE_LIMIT_VALUE = 1_000_000;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_PATTERN.test(value);
}

// Parses a "limit" query parameter into a finite positive integer clamped to
// `max`. Returns null for anything that isn't a plain positive integer
// string (empty, negative, zero, decimal, NaN, Infinity, non-numeric) so
// the caller can reject the request instead of silently coercing it.
export function parseSafeLimit(raw: string | null, defaultValue: number, max: number): number | null {
  if (raw === null || raw === '') {
    return defaultValue;
  }

  if (!/^[0-9]+$/.test(raw)) {
    return null;
  }

  const value = Number(raw);
  if (!Number.isFinite(value) || !Number.isSafeInteger(value) || value <= 0 || value > MAX_SAFE_LIMIT_VALUE) {
    return null;
  }

  return Math.min(value, max);
}
