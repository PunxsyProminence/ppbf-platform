import { NextResponse, type NextRequest } from 'next/server';

import { writePilotAuditEvent } from '@/src/server/pilot/audit';
import { sanitizedSqlState } from '@/src/server/pilot/db';
import {
  DEV_SIGNIN_SECRET_HEADER,
  devSignInSecretMatches,
  mintDevSession,
  readDevSignInConfig,
  type DevSignInRefusal,
} from '@/src/server/pilot/devSignIn';
import { PILOT_SESSION_COOKIE } from '@/src/server/pilot/env';
import { clearDurableRateLimit, getClientIp, reserveAttempts } from '@/src/server/pilot/rateLimit';

export const runtime = 'nodejs';

/** Longer than any account id; a longer one is not looked up. */
const MAX_ACCOUNT_ID_LENGTH = 200;

function sqlStateOf(error: unknown): string | undefined {
  const raw = error && typeof error === 'object' && 'code' in error ? (error as { code: unknown }).code : undefined;
  return sanitizedSqlState(raw);
}

/**
 * The refusal's audit row: a reason code, never a secret. `asked` is the
 * account id only when the allowlist names it; for any other submitted value
 * it is that value's length, recorded as 'unlisted' plus the length and never
 * the value itself, which could be anything, a pasted secret included (review
 * of PR #2968, finding 5); null when no account id was read. Organization
 * null, so no SHADOW mirror is written for a stranger's request. A lost row
 * is logged and the answer stays 404.
 */
async function refuse(reason: DevSignInRefusal, asked: string | number | null): Promise<NextResponse> {
  console.warn('pilot-dev-signin refused', { reason });
  try {
    await writePilotAuditEvent({
      event_type: 'dev_signin',
      actor_account_id: null,
      actor_role: null,
      organization_id: null,
      entity_type: 'account',
      entity_id: typeof asked === 'string' ? asked : asked === null ? 'unknown' : 'unlisted',
      details: { outcome: 'refused', reason, ...(typeof asked === 'number' ? { submitted_length: asked } : {}) },
    });
  } catch (error) {
    const code = sqlStateOf(error);
    console.error({ event: 'pilot-dev-signin-audit-write-failed', ...(code ? { code } : {}) });
  }
  return notFound();
}

function notFound(): NextResponse {
  return new NextResponse(null, { status: 404 });
}

/**
 * STAGING-ONLY development sign-in for allowlisted test accounts
 * (devSignIn.ts; docs/current/STAGING_DEV_SIGN_IN.md). Linked from no page.
 *
 * Every refusal is the same bare 404. Off staging, or with the door closed
 * (disabled, expiry unset, past or within the hour, secret or allowlist
 * unset), the route returns before anything is read or written: no rate-limit
 * bucket, no audit row, so a production database never receives a row from
 * this route and a closed door costs nothing. With the door open, every
 * attempt is first counted per IP, before the secret is compared (the
 * bootstrap route's order); a success clears the bucket. Every outcome from the secret check on
 * is audited as event 'dev_signin'. A limited attempt is logged, not audited,
 * so the per-IP limit also bounds the audit rows a stranger can cause.
 */
export async function POST(request: NextRequest) {
  const gate = readDevSignInConfig(process.env, new Date());
  if (!gate.ok) {
    console.warn('pilot-dev-signin refused', { reason: gate.reason });
    return notFound();
  }

  try {
    const ipKey = `dev_signin_ip:${getClientIp(request)}`;
    if ((await reserveAttempts([ipKey])).isLimited) {
      console.warn('pilot-dev-signin refused', { reason: 'rate_limited' });
      return notFound();
    }
    if (!devSignInSecretMatches(request.headers.get(DEV_SIGNIN_SECRET_HEADER), gate.config.secret)) {
      return await refuse('bad_secret', null);
    }

    // `?? {}`: a body of literal null parses, and is not an object to read from.
    const body = ((await request.json().catch(() => ({}))) ?? {}) as { account_id?: unknown };
    const accountId = typeof body.account_id === 'string' ? body.account_id.trim() : '';
    if (!accountId || accountId.length > MAX_ACCOUNT_ID_LENGTH) return await refuse('no_account_id', accountId.length || null);
    if (!gate.config.accountIds.has(accountId)) return await refuse('not_allowlisted', accountId.length);

    const minted = await mintDevSession(accountId, gate.config);
    if (!minted.ok) return await refuse(minted.reason, accountId);

    await clearDurableRateLimit(ipKey);

    const response = NextResponse.json({
      ok: true,
      account_id: minted.principal.accountId,
      role: minted.principal.role,
      organization_id: minted.principal.organizationId,
      sign_in_method: minted.signInMethod,
      expires_at: minted.expiresAt.toISOString(),
    });
    response.cookies.set(PILOT_SESSION_COOKIE, minted.token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      path: '/',
      maxAge: Math.max(1, Math.floor((minted.expiresAt.getTime() - Date.now()) / 1000)),
    });
    return response;
  } catch (error) {
    const code = sqlStateOf(error);
    console.error({ event: 'pilot-dev-signin-failed', ...(code ? { code } : {}) });
    return notFound();
  }
}
