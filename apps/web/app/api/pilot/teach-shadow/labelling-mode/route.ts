import { NextResponse, type NextRequest } from 'next/server';

import {
  endLabellingMode,
  LABELLING_MODE_SECONDS,
  startLabellingMode,
  switchLabeller,
} from '@/src/server/pilot/auth';
import { writePilotAuditEvent } from '@/src/server/pilot/audit';
import { sanitizedSqlState } from '@/src/server/pilot/db';
import { PILOT_SESSION_COOKIE } from '@/src/server/pilot/env';
import { jsonError, requireLabellingPrincipal, requirePrincipal } from '@/src/server/pilot/http';
import { listLabellerPicker, verifyLabellerPin } from '@/src/server/pilot/labellerCredentials';

import { requireAnnotator } from '../../calibration/annotatorGate';

export const runtime = 'nodejs';

/**
 * Labelling mode on a shared tablet (PUNCH-1 item 4, design comment
 * 7411059591; OD-2026-10-03-001 H1-H8). Only requireLabellingPrincipal admits
 * a labelling session; auth.ts resolvePrincipal refuses it everywhere else.
 *   POST    start, from a FULL session, for 60 minutes (H7), or until that
 *           session's own end if sooner. A labelling session cannot start
 *           one, so it cannot renew its hour.
 *   GET     this device's mode; in labelling mode, the picker.
 *   PUT     switch labeller by PIN, slowed per labeller and per device (H6 A).
 *   DELETE  end labelling mode; the tablet is then signed out (H5).
 * A wrong PIN writes only the limiter's buckets, and no audit row (H8).
 */

function privateNoStore(response: NextResponse): NextResponse {
  response.headers.set('Cache-Control', 'private, no-store');
  return response;
}

function setSessionCookie(response: NextResponse, token: string, maxAge: number): void {
  response.cookies.set(PILOT_SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge,
  });
}

// The login route's doctrine: the session is already minted (start, switch)
// or revoked (end) when this runs, so a lost audit row must not withhold the
// cookie. On an end, a withheld clear left the tablet holding a revoked token.
async function auditSessionEvent(event: Parameters<typeof writePilotAuditEvent>[0]): Promise<void> {
  try {
    await writePilotAuditEvent(event);
  } catch (error) {
    const rawCode = error && typeof error === 'object' && 'code' in error ? (error as { code: unknown }).code : undefined;
    const code = sanitizedSqlState(rawCode);
    // Which lost row: the route's own fixed action word (start, switch, end), never a person.
    const action = typeof event.details.action === 'string' ? event.details.action : undefined;
    console.error({ event: 'pilot-labelling-mode-audit-write-failed', ...(action ? { action } : {}), ...(code ? { code } : {}) });
  }
}

export async function POST(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireAnnotator(principal);
    const minted = await startLabellingMode(principal);

    await auditSessionEvent({
      event_type: 'login',
      actor_account_id: principal.accountId,
      actor_role: principal.role,
      organization_id: principal.organizationId,
      entity_type: 'account',
      entity_id: principal.accountId,
      details: { action: 'labelling_mode_start' },
    });

    const response = NextResponse.json({ ok: true, ends_at: minted.expiresAt.toISOString() });
    setSessionCookie(response, minted.token, LABELLING_MODE_SECONDS);
    return privateNoStore(response);
  } catch (error) {
    return privateNoStore(jsonError(error));
  }
}

export async function GET(request: NextRequest) {
  try {
    const principal = await requireLabellingPrincipal(request);
    requireAnnotator(principal);
    if (!principal.labellingModeId || !principal.expiresAt) {
      return privateNoStore(NextResponse.json({ mode: 'full' }));
    }
    const picker = (await listLabellerPicker(principal.organizationId))
      .map(({ account_id, display_name }) => ({ account_id, display_name }));
    return privateNoStore(NextResponse.json({
      mode: 'labelling',
      display_name: picker.find((entry) => entry.account_id === principal.accountId)?.display_name ?? null,
      ends_at: principal.expiresAt.toISOString(),
      picker,
    }));
  } catch (error) {
    return privateNoStore(jsonError(error));
  }
}

export async function PUT(request: NextRequest) {
  try {
    const principal = await requireLabellingPrincipal(request);
    requireAnnotator(principal);
    if (!principal.labellingModeId) {
      throw new Error('Forbidden: switching labeller needs labelling mode');
    }
    const raw: unknown = await request.json().catch(() => null);
    const body = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
    const accountId = typeof body.account_id === 'string' ? body.account_id.trim() : '';
    if (!accountId) {
      throw new Error('Missing account_id');
    }

    // Throws its own 403 or 429 on a miss, having written only the limiter's buckets.
    const labeller = await verifyLabellerPin({
      organizationId: principal.organizationId,
      accountId,
      pin: body.pin,
      extraLimiterKeys: [`labeller_pin_station:${principal.labellingModeId}`],
    });
    const minted = await switchLabeller(principal, labeller.account_id);

    await auditSessionEvent({
      event_type: 'login',
      actor_account_id: labeller.account_id,
      actor_role: minted.role,
      organization_id: principal.organizationId,
      entity_type: 'account',
      entity_id: labeller.account_id,
      details: { action: 'labeller_switch' },
    });

    const response = NextResponse.json({ ok: true, ends_at: minted.expiresAt.toISOString() });
    // The whole seconds left in the mode, by the database clock: the cookie never outlives the row.
    setSessionCookie(response, minted.token, minted.secondsLeft);
    return privateNoStore(response);
  } catch (error) {
    return privateNoStore(jsonError(error));
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const principal = await requireLabellingPrincipal(request);
    if (!principal.labellingModeId) {
      throw new Error('Forbidden: only a labelling session ends labelling mode');
    }
    // Every live row of the mode; none left means another end got there first.
    if ((await endLabellingMode(principal)) > 0) {
      await auditSessionEvent({
        event_type: 'logout',
        actor_account_id: principal.accountId,
        actor_role: principal.role,
        organization_id: principal.organizationId,
        entity_type: 'account',
        entity_id: principal.accountId,
        details: { action: 'labelling_mode_end' },
      });
    }

    const response = NextResponse.json({ ok: true });
    setSessionCookie(response, '', 0);
    return privateNoStore(response);
  } catch (error) {
    return privateNoStore(jsonError(error));
  }
}
