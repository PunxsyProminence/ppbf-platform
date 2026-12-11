/**
 * @jest-environment node
 */
import { NextRequest } from 'next/server';

import { DELETE, GET, POST, PUT } from './route';
import { writePilotAuditEvent } from '@/src/server/pilot/audit';
import {
  endLabellingMode,
  resolveLabellingPrincipal,
  resolvePrincipal,
  startLabellingMode,
  switchLabeller,
  type LabellingPrincipal,
  type PilotPrincipal,
} from '@/src/server/pilot/auth';
import { PILOT_SESSION_COOKIE } from '@/src/server/pilot/env';
import {
  labellerPinRefused,
  labellerPinSlowDown,
  listLabellerPicker,
  verifyLabellerPin,
} from '@/src/server/pilot/labellerCredentials';

/*
  What the ROUTE adds (PUNCH-1 item 4, design comment 7411059591): which gate
  each verb uses, which roles pass, what each body says, the cookie, and the
  audit row. The real http.ts gates run over mocked resolvers, so "a labelling
  session cannot start a mode" is the route calling requirePrincipal, whose
  resolver refuses one. The session rows themselves, the default deny in SQL
  and the clock are proven against real Postgres in labellingMode.pg.test.ts.
*/

jest.mock('@/src/server/pilot/auth', () => ({
  ...jest.requireActual('@/src/server/pilot/auth'),
  resolvePrincipal: jest.fn(),
  resolveLabellingPrincipal: jest.fn(),
  startLabellingMode: jest.fn(),
  switchLabeller: jest.fn(),
  endLabellingMode: jest.fn(async () => true),
}));

jest.mock('@/src/server/pilot/labellerCredentials', () => ({
  ...jest.requireActual('@/src/server/pilot/labellerCredentials'),
  listLabellerPicker: jest.fn(async () => []),
  verifyLabellerPin: jest.fn(),
}));

jest.mock('@/src/server/pilot/audit', () => ({
  writePilotAuditEvent: jest.fn(async () => undefined),
}));

const mockResolve = jest.mocked(resolvePrincipal);
const mockResolveLabelling = jest.mocked(resolveLabellingPrincipal);
const mockStart = jest.mocked(startLabellingMode);
const mockSwitch = jest.mocked(switchLabeller);
const mockEnd = jest.mocked(endLabellingMode);
const mockPicker = jest.mocked(listLabellerPicker);
const mockVerify = jest.mocked(verifyLabellerPin);
const mockAudit = jest.mocked(writePilotAuditEvent);

const MODE_ID = '7d4b8a52-2f1e-4c1a-9b8e-3a6f0c2d1e55';
const ENDS_AT = new Date(Date.now() + 30 * 60 * 1000);

function full(role: PilotPrincipal['role'], accountId = 'coach-a'): LabellingPrincipal {
  return {
    accountId,
    role,
    organizationId: 'org-pp',
    athleteId: null,
    sessionToken: 'full-token',
    authProvider: 'microsoft',
    mustChangePin: false,
    signInMethod: 'magic_link',
    labellingModeId: null,
    expiresAt: null,
  };
}

function labelling(role: PilotPrincipal['role'] = 'coach', accountId = 'coach-a'): LabellingPrincipal {
  return {
    ...full(role, accountId),
    sessionToken: 'labelling-token',
    signInMethod: 'labelling_pin',
    labellingModeId: MODE_ID,
    expiresAt: ENDS_AT,
  };
}

/** What resolvePrincipal returns for a full session: no labelling fields. */
function plain(principal: LabellingPrincipal): PilotPrincipal {
  const rest: Partial<LabellingPrincipal> = { ...principal };
  delete rest.labellingModeId;
  delete rest.expiresAt;
  return rest as PilotPrincipal;
}

function request(method: string, body?: unknown) {
  return new NextRequest('http://localhost/api/pilot/teach-shadow/labelling-mode', {
    method,
    headers: { cookie: `${PILOT_SESSION_COOKIE}=whatever`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

const REFUSED_ROLES = ['athlete', 'parent', 'staff', 'volunteer', 'platform_owner', 'board'] as const;
const ADMITTED_ROLES = ['coach', 'organization_admin', 'admin'] as const;

beforeEach(() => {
  jest.clearAllMocks();
  mockResolve.mockResolvedValue(null);
  mockResolveLabelling.mockResolvedValue(null);
});

function expectPrivateNoStore(response: Response) {
  expect(response.headers.get('cache-control')).toBe('private, no-store');
}

describe('POST: start labelling mode', () => {
  beforeEach(() => {
    mockStart.mockResolvedValue({ token: 'new-labelling-token', labellingModeId: MODE_ID, expiresAt: ENDS_AT });
  });

  it.each(ADMITTED_ROLES)('a %s on a full session starts a mode and gets a one-hour labelling cookie', async (role) => {
    mockResolve.mockResolvedValue(plain(full(role)));
    const response = await POST(request('POST'));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, ends_at: ENDS_AT.toISOString() });
    expect(mockStart).toHaveBeenCalledTimes(1);
    expect(mockStart.mock.calls[0][0]).toMatchObject({ accountId: 'coach-a', sessionToken: 'full-token', role });
    const cookie = response.cookies.get(PILOT_SESSION_COOKIE);
    expect(cookie).toMatchObject({
      value: 'new-labelling-token',
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      maxAge: 3600,
    });
    expectPrivateNoStore(response);
  });

  it('audits a login with the starter as actor', async () => {
    mockResolve.mockResolvedValue(plain(full('coach')));
    await POST(request('POST'));
    expect(mockAudit).toHaveBeenCalledTimes(1);
    expect(mockAudit.mock.calls[0][0]).toEqual({
      event_type: 'login',
      actor_account_id: 'coach-a',
      actor_role: 'coach',
      organization_id: 'org-pp',
      entity_type: 'account',
      entity_id: 'coach-a',
      details: { action: 'labelling_mode_start' },
    });
  });

  it('a lost audit row does not undo a mode already started: the cookie is still set', async () => {
    mockResolve.mockResolvedValue(plain(full('coach')));
    mockAudit.mockRejectedValueOnce(Object.assign(new Error('db down'), { code: '08006' }));
    const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const response = await POST(request('POST'));
    const logged = error.mock.calls.map((call) => call[0]);
    error.mockRestore();
    expect(response.status).toBe(200);
    expect(response.cookies.get(PILOT_SESSION_COOKIE)?.value).toBe('new-labelling-token');
    // Says which row was lost, so a lost start is not read as a lost end.
    expect(logged).toEqual([{ event: 'pilot-labelling-mode-audit-write-failed', action: 'labelling_mode_start', code: '08006' }]);
  });

  it.each(REFUSED_ROLES)('refuses a %s', async (role) => {
    mockResolve.mockResolvedValue(plain(full(role)));
    const response = await POST(request('POST'));
    expect(response.status).toBe(403);
    expect(mockStart).not.toHaveBeenCalled();
    expect(response.cookies.get(PILOT_SESSION_COOKIE)).toBeUndefined();
    expectPrivateNoStore(response);
  });

  it('a labelling session cannot start a mode: the full-session resolver refuses it, and the labelling one is never asked', async () => {
    mockResolveLabelling.mockResolvedValue(labelling());
    const response = await POST(request('POST'));
    expect(response.status).toBe(401);
    expect(mockResolveLabelling).not.toHaveBeenCalled();
    expect(mockStart).not.toHaveBeenCalled();
  });

  it('refuses a session that still owes a PIN change', async () => {
    mockResolve.mockResolvedValue({ ...plain(full('coach')), mustChangePin: true });
    const response = await POST(request('POST'));
    expect(response.status).toBe(403);
    expect(mockStart).not.toHaveBeenCalled();
  });
});

describe('GET: the mode this device is in', () => {
  it('a labelling session gets its labeller, its end time and the picker, and nothing else', async () => {
    mockResolveLabelling.mockResolvedValue(labelling());
    mockPicker.mockResolvedValue([
      { account_id: 'coach-a', display_name: 'Coach A' },
      { account_id: 'coach-b', display_name: 'Coach B', pin_hash: 'scrypt$never' } as never,
    ]);
    const response = await GET(request('GET'));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      mode: 'labelling',
      display_name: 'Coach A',
      ends_at: ENDS_AT.toISOString(),
      picker: [
        { account_id: 'coach-a', display_name: 'Coach A' },
        { account_id: 'coach-b', display_name: 'Coach B' },
      ],
    });
    expect(mockPicker).toHaveBeenCalledWith('org-pp');
    expect(mockResolve).not.toHaveBeenCalled();
    expectPrivateNoStore(response);
  });

  it('a labeller who is no longer in the picker shows no name rather than a stale one', async () => {
    mockResolveLabelling.mockResolvedValue(labelling());
    mockPicker.mockResolvedValue([{ account_id: 'coach-b', display_name: 'Coach B' }]);
    const body = await (await GET(request('GET'))).json();
    expect(body.display_name).toBeNull();
  });

  it.each(ADMITTED_ROLES)('a full %s session gets {mode: full} and no picker', async (role) => {
    mockResolveLabelling.mockResolvedValue(full(role));
    const response = await GET(request('GET'));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ mode: 'full' });
    expect(mockPicker).not.toHaveBeenCalled();
  });

  it.each(REFUSED_ROLES)('refuses a %s', async (role) => {
    mockResolveLabelling.mockResolvedValue(full(role));
    const response = await GET(request('GET'));
    expect(response.status).toBe(403);
    expect(mockPicker).not.toHaveBeenCalled();
  });

  it('refuses no session with 401', async () => {
    const response = await GET(request('GET'));
    expect(response.status).toBe(401);
    expectPrivateNoStore(response);
  });

  it('refuses a session that still owes a PIN change', async () => {
    mockResolveLabelling.mockResolvedValue({ ...labelling(), mustChangePin: true });
    expect((await GET(request('GET'))).status).toBe(403);
  });
});

describe('PUT: switch labeller', () => {
  beforeEach(() => {
    mockVerify.mockResolvedValue({ account_id: 'coach-b', display_name: 'Coach B' });
    mockSwitch.mockResolvedValue({ token: 'next-token', labellingModeId: MODE_ID, expiresAt: ENDS_AT, secondsLeft: 1234, role: 'coach' });
  });

  it('checks the PIN against the picked labeller with the station key, then switches', async () => {
    mockResolveLabelling.mockResolvedValue(labelling());
    const response = await PUT(request('PUT', { account_id: ' coach-b ', pin: '2580', organization_id: 'org-other' }));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, ends_at: ENDS_AT.toISOString() });
    expect(mockVerify).toHaveBeenCalledWith({
      organizationId: 'org-pp',
      accountId: 'coach-b',
      pin: '2580',
      extraLimiterKeys: [`labeller_pin_station:${MODE_ID}`],
    });
    expect(mockSwitch).toHaveBeenCalledTimes(1);
    expect(mockSwitch.mock.calls[0][0]).toMatchObject({ sessionToken: 'labelling-token', labellingModeId: MODE_ID });
    expect(mockSwitch.mock.calls[0][1]).toBe('coach-b');
    expectPrivateNoStore(response);
  });

  it('sets the new cookie for the seconds left in the mode by the database clock, never a fresh hour', async () => {
    mockResolveLabelling.mockResolvedValue(labelling());
    const response = await PUT(request('PUT', { account_id: 'coach-b', pin: '2580' }));
    const cookie = response.cookies.get(PILOT_SESSION_COOKIE);
    expect(cookie).toMatchObject({ value: 'next-token', httpOnly: true, sameSite: 'lax', path: '/', maxAge: 1234 });
  });

  it('audits a login with the NEW labeller as actor, and never the PIN', async () => {
    mockResolveLabelling.mockResolvedValue(labelling());
    await PUT(request('PUT', { account_id: 'coach-b', pin: '2580' }));
    expect(mockAudit).toHaveBeenCalledTimes(1);
    expect(mockAudit.mock.calls[0][0]).toEqual({
      event_type: 'login',
      actor_account_id: 'coach-b',
      actor_role: 'coach',
      organization_id: 'org-pp',
      entity_type: 'account',
      entity_id: 'coach-b',
      details: { action: 'labeller_switch' },
    });
    expect(JSON.stringify(mockAudit.mock.calls)).not.toContain('2580');
  });

  it.each([
    ['a wrong PIN', labellerPinRefused(), 403],
    ['the slowdown', labellerPinSlowDown(), 429],
  ] as const)('on %s: the limiter answer, no switch, no audit, no cookie', async (_label, refusal, status) => {
    mockResolveLabelling.mockResolvedValue(labelling());
    mockVerify.mockRejectedValueOnce(refusal);
    const response = await PUT(request('PUT', { account_id: 'coach-b', pin: '0000' }));
    expect(response.status).toBe(status);
    expect(mockSwitch).not.toHaveBeenCalled();
    expect(mockAudit).not.toHaveBeenCalled();
    expect(response.cookies.get(PILOT_SESSION_COOKIE)).toBeUndefined();
    expectPrivateNoStore(response);
  });

  it('refuses a full session before any PIN is tried', async () => {
    mockResolveLabelling.mockResolvedValue(full('coach'));
    const response = await PUT(request('PUT', { account_id: 'coach-b', pin: '2580' }));
    expect(response.status).toBe(403);
    expect(mockVerify).not.toHaveBeenCalled();
    expect(mockSwitch).not.toHaveBeenCalled();
  });

  it.each([{}, { account_id: '   ', pin: '2580' }, { account_id: 7, pin: '2580' }])(
    'refuses a body with no labeller named (%j) before any PIN is tried',
    async (body) => {
      mockResolveLabelling.mockResolvedValue(labelling());
      const response = await PUT(request('PUT', body));
      expect(response.status).toBe(400);
      expect(mockVerify).not.toHaveBeenCalled();
    },
  );

  it.each(REFUSED_ROLES)('refuses a %s', async (role) => {
    mockResolveLabelling.mockResolvedValue(labelling(role));
    const response = await PUT(request('PUT', { account_id: 'coach-b', pin: '2580' }));
    expect(response.status).toBe(403);
    expect(mockVerify).not.toHaveBeenCalled();
  });

  it('refuses no session (an ended or expired mode resolves to nobody) with 401', async () => {
    const response = await PUT(request('PUT', { account_id: 'coach-b', pin: '2580' }));
    expect(response.status).toBe(401);
    expect(mockVerify).not.toHaveBeenCalled();
  });
});

describe('DELETE: end labelling mode', () => {
  it('revokes the labelling session, clears the cookie and audits a logout', async () => {
    mockResolveLabelling.mockResolvedValue(labelling());
    mockEnd.mockResolvedValue(2);
    const response = await DELETE(request('DELETE'));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(mockEnd).toHaveBeenCalledTimes(1);
    expect(mockEnd.mock.calls[0][0]).toMatchObject({ sessionToken: 'labelling-token', labellingModeId: MODE_ID });
    expect(response.cookies.get(PILOT_SESSION_COOKIE)).toMatchObject({
      value: '',
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      maxAge: 0,
    });
    expect(mockAudit.mock.calls[0][0]).toEqual({
      event_type: 'logout',
      actor_account_id: 'coach-a',
      actor_role: 'coach',
      organization_id: 'org-pp',
      entity_type: 'account',
      entity_id: 'coach-a',
      details: { action: 'labelling_mode_end' },
    });
    expectPrivateNoStore(response);
  });

  // SHADOW-1 17H-X1: the rows are revoked before the audit write, so a lost
  // audit row must not leave the tablet holding the revoked token.
  it('a lost audit row does not withhold the sign-out: rows revoked, 200, cookie cleared, SQLSTATE logged only', async () => {
    mockResolveLabelling.mockResolvedValue(labelling());
    mockEnd.mockResolvedValue(2);
    mockAudit.mockRejectedValueOnce(Object.assign(new Error('db down for coach-a'), { code: '08006' }));
    const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const response = await DELETE(request('DELETE'));
    const logged = error.mock.calls.map((call) => call[0]);
    error.mockRestore();

    expect(mockEnd).toHaveBeenCalledTimes(1);
    expect(mockAudit).toHaveBeenCalledTimes(1);
    expect(mockAudit.mock.calls[0][0]).toMatchObject({ event_type: 'logout', details: { action: 'labelling_mode_end' } });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(response.cookies.get(PILOT_SESSION_COOKIE)).toMatchObject({ value: '', httpOnly: true, path: '/', maxAge: 0 });
    expectPrivateNoStore(response);
    expect(logged).toEqual([{ event: 'pilot-labelling-mode-audit-write-failed', action: 'labelling_mode_end', code: '08006' }]);
    expect(JSON.stringify(logged)).not.toContain('coach-a');
  });

  it('when another end got there first and nothing was left to revoke, still answers 200 and clears the cookie, with no audit row', async () => {
    mockResolveLabelling.mockResolvedValue(labelling());
    mockEnd.mockResolvedValue(0);
    const response = await DELETE(request('DELETE'));
    expect(response.status).toBe(200);
    expect(response.cookies.get(PILOT_SESSION_COOKIE)).toMatchObject({ value: '', maxAge: 0 });
    expect(mockAudit).not.toHaveBeenCalled();
  });

  it('has no role gate: a labelling session can always end itself, whatever its role now resolves to', async () => {
    mockResolveLabelling.mockResolvedValue(labelling('parent'));
    expect((await DELETE(request('DELETE'))).status).toBe(200);
    expect(mockEnd).toHaveBeenCalledTimes(1);
  });

  it('refuses a full session: ending labelling mode is not a sign-out', async () => {
    mockResolveLabelling.mockResolvedValue(full('coach'));
    const response = await DELETE(request('DELETE'));
    expect(response.status).toBe(403);
    expect(mockEnd).not.toHaveBeenCalled();
    expect(response.cookies.get(PILOT_SESSION_COOKIE)).toBeUndefined();
  });

  it('refuses no session with 401', async () => {
    expect((await DELETE(request('DELETE'))).status).toBe(401);
    expect(mockEnd).not.toHaveBeenCalled();
  });
});
