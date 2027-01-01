import { NextRequest } from 'next/server';

import { GET, PATCH, POST } from './route';
import { writePilotAuditEvent } from '@/src/server/pilot/audit';
import { gymDatesChanged } from '@/src/server/pilot/gymWear';
import { ConflictError } from '@/src/server/pilot/errors';
import { requirePrincipal } from '@/src/server/pilot/http';
import { cancelPhase, endPhase, startPhase } from '@/src/server/pilot/programPhases';
import type { PilotPrincipal } from '@/src/server/pilot/auth';

jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn() };
});

jest.mock('@/src/server/pilot/gymWear', () => ({ gymDatesChanged: jest.fn() }));
jest.mock('@/src/server/pilot/audit', () => ({ writePilotAuditEvent: jest.fn() }));

jest.mock('@/src/server/pilot/programPhases', () => ({
  listPhases: jest.fn().mockResolvedValue([]),
  startPhase: jest.fn(),
  endPhase: jest.fn(),
  cancelPhase: jest.fn(),
}));

const mockRequirePrincipal = requirePrincipal as jest.Mock;
const mockStart = startPhase as jest.Mock;
const mockEnd = endPhase as jest.Mock;
const mockCancel = cancelPhase as jest.Mock;
const mockChanged = gymDatesChanged as jest.Mock;
const mockAudit = writePilotAuditEvent as jest.Mock;

afterEach(() => {
  jest.clearAllMocks();
});

function principal(overrides: Partial<PilotPrincipal>): PilotPrincipal {
  return {
    accountId: 'acct-1',
    role: 'admin',
    organizationId: 'org-1',
    athleteId: undefined,
    sessionToken: 'token',
    authProvider: 'microsoft',
    ...overrides,
  } as PilotPrincipal;
}

const bodyRequest = (method: 'POST' | 'PATCH', body: Record<string, unknown>) =>
  new NextRequest('http://localhost/api/pilot/admin/program-phases', {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

const PHASE = { program_name: 'Youth Boxing', phase_name: 'Competition prep', started_on: '2026-03-01' };

test("says whether the walls wear with this gym's phases: the operating gym's, and no other's", async () => {
  for (const [organizationId, wears] of [['punxsy_prominence', true], ['another-gym', false]] as const) {
    mockRequirePrincipal.mockResolvedValue(principal({ role: 'coach', organizationId }));
    const said = await (await GET(new NextRequest('http://localhost/api/pilot/admin/program-phases'))).json();
    expect(said.gym_wears).toBe(wears);
  }
});

test("a saved date is on the walls of the next page, for the operating gym alone", async () => {
  mockStart.mockResolvedValue({ ...PHASE, phase_id: 'p1' } as never);
  mockEnd.mockResolvedValue({ ...PHASE, phase_id: 'p1' } as never);
  mockCancel.mockResolvedValue({ cancelled: { ...PHASE, phase_id: 'p1' }, reopenedPhaseId: null, reopenedEndedOn: null } as never);
  const saves = [() => POST(bodyRequest('POST', PHASE)), () => PATCH(bodyRequest('PATCH', { phase_id: 'p1', ended_on: '2026-05-31' })), () => PATCH(bodyRequest('PATCH', { phase_id: 'p1', cancel: true }))];
  for (const [organizationId, times] of [['punxsy_prominence', 1], ['another-gym', 0]] as const) {
    for (const save of saves) {
      mockChanged.mockClear();
      mockRequirePrincipal.mockResolvedValue(principal({ organizationId }));
      expect((await save()).status).toBe(200);
      expect(mockChanged).toHaveBeenCalledTimes(times);
    }
  }
});

test('coaches read phases but only admins declare them; athletes and parents have no path', async () => {
  mockRequirePrincipal.mockResolvedValue(principal({ role: 'coach' }));
  expect((await GET(new NextRequest('http://localhost/api/pilot/admin/program-phases'))).status).toBe(200);
  expect((await POST(bodyRequest('POST', PHASE))).status).toBeGreaterThanOrEqual(400);

  for (const role of ['athlete', 'parent'] as const) {
    mockRequirePrincipal.mockResolvedValue(principal({ role }));
    expect((await GET(new NextRequest('http://localhost/api/pilot/admin/program-phases'))).status).toBeGreaterThanOrEqual(400);
  }
  expect(mockStart).not.toHaveBeenCalled();
});

test('a phase needs a real date and name; starting one audits the declaration', async () => {
  mockRequirePrincipal.mockResolvedValue(principal({}));

  expect((await POST(bodyRequest('POST', { ...PHASE, started_on: 'soon' }))).status).toBe(400);
  expect((await POST(bodyRequest('POST', { ...PHASE, phase_name: '  ' }))).status).toBe(400);
  expect(mockStart).not.toHaveBeenCalled();

  mockStart.mockResolvedValue({ phase_id: 'ph-1', ...PHASE });
  const response = await POST(bodyRequest('POST', PHASE));
  expect(response.status).toBe(200);
  expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({
    entity_type: 'program_phase',
    details: expect.objectContaining({ action: 'start_phase', phase_name: 'Competition prep' }),
  }));
});

test('a phase cannot begin before the phase it replaces -- the timeline never runs backwards', async () => {
  mockRequirePrincipal.mockResolvedValue(principal({}));
  mockStart.mockResolvedValue(null);

  const response = await POST(bodyRequest('POST', { ...PHASE, started_on: '2025-01-01' }));
  expect(response.status).toBe(400);
  const payload = await response.json();
  expect(payload.error).toMatch(/must start after the current and upcoming phases begin/);
  expect(mockAudit).not.toHaveBeenCalled();
});

test('ending an already-closed or unknown phase is a hidden not-found', async () => {
  mockRequirePrincipal.mockResolvedValue(principal({}));
  mockEnd.mockResolvedValue(null);

  expect((await PATCH(bodyRequest('PATCH', { phase_id: 'ph-gone', ended_on: '2026-05-31' }))).status).toBe(404);
  expect(mockAudit).not.toHaveBeenCalled();

  const ended = { phase_id: 'ph-1', program_name: 'Youth Boxing', ended_on: '2026-05-31' };
  const txClient = {};
  mockEnd.mockImplementation(async (input) => {
    await input.record(txClient, ended);
    return ended;
  });
  expect((await PATCH(bodyRequest('PATCH', { phase_id: 'ph-1', ended_on: '2026-05-31' }))).status).toBe(200);
  expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({
    details: expect.objectContaining({ action: 'end_phase', ended_on: '2026-05-31' }),
  }), txClient);
});

test('cancel is for the write roles only', async () => {
  for (const role of ['coach', 'athlete', 'parent'] as const) {
    mockRequirePrincipal.mockResolvedValue(principal({ role }));
    expect((await PATCH(bodyRequest('PATCH', { phase_id: 'ph-2', cancel: true }))).status).toBeGreaterThanOrEqual(400);
  }
  expect(cancelPhase).not.toHaveBeenCalled();
  expect(mockAudit).not.toHaveBeenCalled();
});

test('cancelling a queued phase writes its own audit row; an unknown one is a hidden not-found', async () => {
  mockRequirePrincipal.mockResolvedValue(principal({}));
  (cancelPhase as jest.Mock).mockResolvedValueOnce(null);
  expect((await PATCH(bodyRequest('PATCH', { phase_id: 'ph-gone', cancel: true }))).status).toBe(404);
  expect(mockAudit).not.toHaveBeenCalled();

  const txClient = {};
  (cancelPhase as jest.Mock).mockImplementationOnce(async (input) => {
    const result = { cancelled: { phase_id: 'ph-2', ...PHASE, notes: 'n' }, reopenedPhaseId: 'ph-1', reopenedEndedOn: null };
    await input.record(txClient, result);
    return result;
  });
  expect((await PATCH(bodyRequest('PATCH', { phase_id: 'ph-2', cancel: true }))).status).toBe(200);
  expect(cancelPhase).toHaveBeenLastCalledWith(expect.objectContaining({ organizationId: 'org-1', phaseId: 'ph-2' }));
  // The removed row is kept in the audit, written on the delete's own transaction.
  expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({
    entity_id: 'ph-2',
    details: expect.objectContaining({
      action: 'cancel_phase', reopened_phase_id: 'ph-1', removed: expect.objectContaining({ notes: 'n' }),
    }),
  }), txClient);
  expect(mockEnd).not.toHaveBeenCalled();
});

test('the last day the page showed goes to the store; a page that sends none was shown none', async () => {
  mockRequirePrincipal.mockResolvedValue(principal({}));
  mockEnd.mockResolvedValue({ ...PHASE, phase_id: 'p1' } as never);
  for (const [was, passed] of [[undefined, null], [null, null], ['2026-04-30', '2026-04-30']] as const) {
    await PATCH(bodyRequest('PATCH', { phase_id: 'p1', ended_on: '2026-05-31', was_ended_on: was }));
    expect(mockEnd).toHaveBeenLastCalledWith(expect.objectContaining({ wasEndedOn: passed }));
  }
  mockEnd.mockClear();
  expect((await PATCH(bodyRequest('PATCH', { phase_id: 'p1', ended_on: '2026-05-31', was_ended_on: 'then' }))).status).toBe(400);
  expect(mockEnd).not.toHaveBeenCalled();
});

test('a last day changed since the page was loaded answers 409 with the sentence', async () => {
  mockRequirePrincipal.mockResolvedValue(principal({}));
  mockEnd.mockRejectedValue(new ConflictError('The last day was changed.'));
  const response = await PATCH(bodyRequest('PATCH', { phase_id: 'p1', ended_on: '2026-05-31' }));
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({ error: 'The last day was changed.' });
  expect(mockChanged).not.toHaveBeenCalled();
});
