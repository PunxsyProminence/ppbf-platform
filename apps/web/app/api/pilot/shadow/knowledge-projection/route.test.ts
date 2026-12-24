// /api/pilot/shadow/knowledge-projection with the knowledge ladder reader (SHADOW item 16): the switch off changes nothing,
// and on, only gym staff get the ladder, read for the caller's own gym whatever the request says.

import { NextRequest } from 'next/server';

import { POST } from './route';
import { requirePrincipal } from '@/src/server/pilot/http';
import { readKnowledgeLadderStates } from '@/src/server/pilot/knowledgeLadderReader';
import { assertShadowRuntimeReadiness } from '@/src/server/pilot/shadowReadiness';
import { getShadowKnowledgeProjection } from '@/src/server/pilot/shadowReadModels';

jest.mock('@/src/server/pilot/http', () => ({
  ...jest.requireActual('@/src/server/pilot/http'),
  requirePrincipal: jest.fn(),
}));
jest.mock('@/src/server/pilot/knowledgeLadderReader', () => ({
  ...jest.requireActual('@/src/server/pilot/knowledgeLadderReader'),
  readKnowledgeLadderStates: jest.fn(),
}));
jest.mock('@/src/server/pilot/shadowReadiness', () => ({ assertShadowRuntimeReadiness: jest.fn() }));
jest.mock('@/src/server/pilot/shadowReadModels', () => ({ getShadowKnowledgeProjection: jest.fn() }));

const mockPrincipal = jest.mocked(requirePrincipal);
const mockLadder = jest.mocked(readKnowledgeLadderStates);
const mockReadiness = jest.mocked(assertShadowRuntimeReadiness);
const mockProjection = jest.mocked(getShadowKnowledgeProjection);

const SWITCH = 'PPBF_KNOWLEDGE_LADDER_READER_ENABLED';
const original = process.env[SWITCH];
const ITEM = { type: 'Observation', title: 'SHADOW_X', source_event_name: 'SHADOW_X', entity_type: 'e', entity_id: null, review_state: 'unknown', created_at: 't' };
const LADDER = { items: [{ snapshot_id: 's1', counted: true, reasons: [] }], truncated: false };

const request = (body: Record<string, unknown> = { limit: 120 }) => new NextRequest('http://localhost/api/pilot/shadow/knowledge-projection', {
  method: 'POST',
  body: JSON.stringify(body),
});
const as = (role: string) => mockPrincipal.mockResolvedValue({ accountId: 'acct-1', organizationId: 'org-1', role, athleteId: null } as never);

beforeEach(() => {
  delete process.env[SWITCH];
  mockReadiness.mockResolvedValue(undefined);
  mockProjection.mockResolvedValue([ITEM] as never);
  mockLadder.mockResolvedValue(LADDER as never);
  as('coach');
});

afterEach(() => {
  jest.clearAllMocks();
  if (original === undefined) delete process.env[SWITCH];
  else process.env[SWITCH] = original;
});

describe('POST /api/pilot/shadow/knowledge-projection, knowledge ladder reader', () => {
  test('switch off (unset, or anything but "true"): the answer and the readiness check are as before, and no ladder is read', async () => {
    for (const value of [undefined, 'false', 'TRUE', '1', 'yes']) {
      if (value === undefined) delete process.env[SWITCH];
      else process.env[SWITCH] = value;
      for (const role of ['coach', 'organization_admin', 'athlete', 'parent', 'platform_owner']) {
        as(role);
        const response = await POST(request());
        expect({ value, role, status: response.status, body: await response.json() })
          .toEqual({ value, role, status: 200, body: { ok: true, organization_id: 'org-1', items: [ITEM] } });
      }
    }
    expect(mockLadder).not.toHaveBeenCalled();
    expect(new Set(mockReadiness.mock.calls.map(([options]) => JSON.stringify(options))))
      .toEqual(new Set([JSON.stringify({ requiredTables: ['shadow_events'] })]));
  });

  test('switch on: gym staff get the ladder, for their own gym, and readiness checks the ladder tables', async () => {
    process.env[SWITCH] = 'true';
    for (const role of ['coach', 'organization_admin', 'admin']) {
      as(role);
      const response = await POST(request({ limit: 120, organization_id: 'org-2', organizationId: 'org-2' }));
      expect({ role, status: response.status, body: await response.json() })
        .toEqual({ role, status: 200, body: { ok: true, organization_id: 'org-1', items: [ITEM], ladder: LADDER } });
      expect(mockLadder).toHaveBeenLastCalledWith(expect.objectContaining({ organizationId: 'org-1', role }));
    }
    expect(mockReadiness).toHaveBeenLastCalledWith({ requiredTables: ['shadow_events', 'knowledge_ladder_snapshots', 'knowledge_ladder_supersessions'] });
  });

  test('switch on: athletes, guardians and other members get today\'s answer with no ladder; unauthenticated callers are refused', async () => {
    process.env[SWITCH] = 'true';
    for (const role of ['athlete', 'parent', 'volunteer', 'staff', 'platform_owner']) {
      as(role);
      const response = await POST(request());
      expect({ role, status: response.status, body: await response.json() })
        .toEqual({ role, status: 200, body: { ok: true, organization_id: 'org-1', items: [ITEM] } });
    }
    as('board');
    expect((await POST(request())).status).toBe(403);
    mockPrincipal.mockRejectedValue(new Error('Unauthorized'));
    expect((await POST(request())).status).toBe(401);
    expect(mockLadder).not.toHaveBeenCalled();
  });
});
