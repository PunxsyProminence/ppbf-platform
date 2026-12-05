import type { NextRequest } from 'next/server';

import { writePilotAuditEvent } from '@/src/server/pilot/audit';
import { resolveLabellingPrincipal, resolvePrincipal } from '@/src/server/pilot/auth';
import {
  getAnnotationSet,
  listAnnotationEvents,
  submitAnnotationSet,
} from '@/src/server/pilot/calibration/annotations';
import { requireLabellingPrincipal } from '@/src/server/pilot/http';

import { POST } from './route';

/**
 * The one-way door.
 *
 * Two of these tests describe things that must NOT happen: a second submission
 * must not re-stamp submitted_at (which would move a set's position in the
 * submission order a blinding audit reads), and an empty set must not be
 * refused (which would teach annotators to invent an event to get past the
 * gate -- the single worst thing that could happen to this dataset).
 */

jest.mock('@/src/server/pilot/calibration/annotations', () => ({
  getAnnotationSet: jest.fn(),
  listAnnotationSetsForClip: jest.fn(),
  listAnnotationEvents: jest.fn(),
  submitAnnotationSet: jest.fn(),
}));

jest.mock('@/src/server/pilot/audit', () => ({
  writePilotAuditEvent: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requireLabellingPrincipal: jest.fn() };
});

// The labelling-session tests at the end run the real gate over these.
jest.mock('@/src/server/pilot/auth', () => ({
  ...jest.requireActual('@/src/server/pilot/auth'),
  resolvePrincipal: jest.fn(),
  resolveLabellingPrincipal: jest.fn(),
}));

const mockPrincipal = requireLabellingPrincipal as jest.Mock;
const mockResolve = resolvePrincipal as jest.Mock;
const mockResolveLabelling = resolveLabellingPrincipal as jest.Mock;
const realGates = jest.requireActual<typeof import('@/src/server/pilot/http')>('@/src/server/pilot/http');
const mockGetSet = getAnnotationSet as jest.Mock;
const mockSubmit = submitAnnotationSet as jest.Mock;
const mockListEvents = listAnnotationEvents as jest.Mock;
const mockAudit = writePilotAuditEvent as jest.Mock;

const COACH = { accountId: 'coach-1', role: 'coach', organizationId: 'org-1' };

const OPEN_SET = {
  annotation_set_id: 'set-1',
  calibration_clip_id: 'clip-1',
  annotator_account_id: 'coach-1',
  superseded_by_later_pass: false,
  ontology_version: 'boxing-ontology-0.1',
  status: 'in_progress',
  submitted_at: null,
};

function post(body: unknown): NextRequest {
  return new Request('http://localhost/api/pilot/calibration/annotation-set/submit', {
    method: 'POST',
    body: JSON.stringify(body),
  }) as NextRequest;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockAudit.mockResolvedValue(undefined);
});

test('submitting closes the pass and audits it without mirroring to SHADOW', async () => {
  mockPrincipal.mockResolvedValue(COACH);
  mockGetSet.mockResolvedValue(OPEN_SET);
  mockSubmit.mockResolvedValue({ ...OPEN_SET, status: 'submitted', submitted_at: '2026-08-27T10:00:00.000Z' });
  mockListEvents.mockResolvedValue([{ event_id: 'e1' }, { event_id: 'e2' }]);

  const response = await POST(post({ annotation_set_id: 'set-1' }));
  const body = await response.json();

  expect(response.status).toBe(200);
  expect(body.set.status).toBe('submitted');
  expect(body.event_count).toBe(2);
  expect(mockSubmit).toHaveBeenCalledWith('org-1', 'set-1');
  expect(mockAudit.mock.calls[0][0]).toMatchObject({
    event_type: 'update',
    entity_type: 'calibration_annotation_set',
    entity_id: 'set-1',
    shadow_mirror: false,
  });
  expect(mockAudit.mock.calls[0][0].details).toMatchObject({ action: 'submit', event_count: 2 });
});

test('an empty set is a real reading and may be submitted', async () => {
  mockPrincipal.mockResolvedValue(COACH);
  mockGetSet.mockResolvedValue(OPEN_SET);
  mockSubmit.mockResolvedValue({ ...OPEN_SET, status: 'submitted', submitted_at: '2026-08-27T10:00:00.000Z' });
  mockListEvents.mockResolvedValue([]);

  const response = await POST(post({ annotation_set_id: 'set-1' }));
  const body = await response.json();

  expect(response.status).toBe(200);
  expect(body.event_count).toBe(0);
});

test('a set that is already submitted is refused without touching submitted_at', async () => {
  mockPrincipal.mockResolvedValue(COACH);
  mockGetSet.mockResolvedValue({ ...OPEN_SET, status: 'submitted', submitted_at: '2026-08-01T00:00:00.000Z' });

  const response = await POST(post({ annotation_set_id: 'set-1' }));
  const body = await response.json();

  expect(response.status).toBe(403);
  expect(body.error).toContain('submitted');
  expect(mockSubmit).not.toHaveBeenCalled();
  expect(mockAudit).not.toHaveBeenCalled();
});

test('a double-click that races the update is refused rather than re-stamped', async () => {
  mockPrincipal.mockResolvedValue(COACH);
  mockGetSet.mockResolvedValue(OPEN_SET);
  // The module scopes its UPDATE to status='in_progress', so the second
  // request updates no row and returns null.
  mockSubmit.mockResolvedValue(null);

  const response = await POST(post({ annotation_set_id: 'set-1' }));

  expect(response.status).toBe(403);
  expect(mockAudit).not.toHaveBeenCalled();
});

test('one annotator cannot close another annotator\'s pass', async () => {
  mockPrincipal.mockResolvedValue(COACH);
  mockGetSet.mockResolvedValue({ ...OPEN_SET, annotator_account_id: 'coach-2' });

  const response = await POST(post({ annotation_set_id: 'set-1' }));
  const body = await response.json();

  expect(response.status).toBe(404);
  expect(body.error).not.toContain('Forbidden');
  expect(mockSubmit).not.toHaveBeenCalled();
});

test('a set in another organization is not there', async () => {
  mockPrincipal.mockResolvedValue(COACH);
  mockGetSet.mockResolvedValue(null);

  const response = await POST(post({ annotation_set_id: 'set-elsewhere' }));

  expect(response.status).toBe(404);
  expect(mockGetSet).toHaveBeenCalledWith('org-1', 'set-elsewhere');
  expect(mockSubmit).not.toHaveBeenCalled();
});

test.each(['athlete', 'parent', 'board', 'platform_owner', 'volunteer', 'staff'])(
  'a %s cannot submit anything',
  async (role) => {
    mockPrincipal.mockResolvedValue({ ...COACH, role });

    const response = await POST(post({ annotation_set_id: 'set-1' }));

    expect(response.status).toBe(403);
    expect(mockGetSet).not.toHaveBeenCalled();
  },
);

test('a missing set id is a 400 naming it', async () => {
  mockPrincipal.mockResolvedValue(COACH);

  const response = await POST(post({}));
  const body = await response.json();

  expect(response.status).toBe(400);
  expect(body.error).toContain('annotation_set_id');
});

test('a body-point set the database refuses as incomplete comes back as a 400 that lists what is missing', async () => {
  mockPrincipal.mockResolvedValue(COACH);
  mockGetSet.mockResolvedValue({ ...OPEN_SET, ontology_version: 'boxing-ontology-0.4' });
  // The shape pg raises from the completeness trigger: the message is the
  // code, the detail is the list.
  mockSubmit.mockRejectedValue(Object.assign(new Error('CALIBRATION_BODY_POINTS_INCOMPLETE'), {
    detail: 'evt-1: middle moment; evt-1: start points, 22 of 23',
  }));

  const response = await POST(post({ annotation_set_id: 'set-1' }));
  const body = await response.json();

  expect(response.status).toBe(400);
  expect(body.code).toBe('CALIBRATION_BODY_POINTS_INCOMPLETE');
  expect(body.missing).toEqual(['evt-1: middle moment', 'evt-1: start points, 22 of 23']);
  expect(body.error).toBe('Missing body points: 2 items still to mark before this set can be submitted');
  expect(mockAudit).not.toHaveBeenCalled();
});

test('the incomplete refusal with no detail is still a 400 with an empty list', async () => {
  mockPrincipal.mockResolvedValue(COACH);
  mockGetSet.mockResolvedValue({ ...OPEN_SET, ontology_version: 'boxing-ontology-0.4' });
  mockSubmit.mockRejectedValue(new Error('CALIBRATION_BODY_POINTS_INCOMPLETE'));

  const response = await POST(post({ annotation_set_id: 'set-1' }));
  const body = await response.json();

  expect(response.status).toBe(400);
  expect(body.missing).toEqual([]);
  expect(body.error).toBe('Missing body points: 0 items still to mark before this set can be submitted');
});

test('any other database failure at submission stays an opaque 500', async () => {
  mockPrincipal.mockResolvedValue(COACH);
  mockGetSet.mockResolvedValue(OPEN_SET);
  mockSubmit.mockRejectedValue(new Error('connection to server at 10.0.0.1 lost'));

  const response = await POST(post({ annotation_set_id: 'set-1' }));
  const body = await response.json();

  expect(response.status).toBe(500);
  expect(body.error).toBe('Internal server error');
});

/*
 * PUNCH-1 item 4 (PR 4a-2): the labelling page calls this route, so it takes a
 * labelling session. These run the REAL requireLabellingPrincipal over mocked
 * resolvers, as the labelling-mode route's suite does. That every other gate
 * refuses the session is auth.ts's default deny, proven against Postgres in
 * labellingMode.pg.test.ts.
 */
describe('a labelling session, through the real gate', () => {
  const LABELLING = {
    ...COACH,
    signInMethod: 'labelling_pin',
    labellingModeId: '4a2d0000-0000-4000-8000-000000000001',
    expiresAt: new Date('2026-12-04T13:00:00.000Z'),
  };
  const FULL = { ...COACH, signInMethod: 'magic_link', labellingModeId: null, expiresAt: null };

  beforeEach(() => {
    mockPrincipal.mockReset();
    mockPrincipal.mockImplementation(realGates.requireLabellingPrincipal);
    mockGetSet.mockResolvedValue(OPEN_SET);
    mockSubmit.mockResolvedValue({ ...OPEN_SET, status: 'submitted', submitted_at: '2026-12-04T12:30:00.000Z' });
    mockListEvents.mockResolvedValue([{ event_id: 'e1' }]);
  });

  test.each([['a labelling session', LABELLING], ['a full session', FULL]])('%s submits its own pass', async (_name, session) => {
    mockResolveLabelling.mockResolvedValue(session);

    const response = await POST(post({ annotation_set_id: 'set-1' }));

    expect(response.status).toBe(200);
    expect(mockSubmit).toHaveBeenCalledWith('org-1', 'set-1');
    expect(mockAudit.mock.calls[0][0].actor_account_id).toBe('coach-1');
    expect(mockResolve).not.toHaveBeenCalled();
  });

  test('the pass is the current labeller\'s: the next labeller cannot submit it', async () => {
    mockResolveLabelling.mockResolvedValue({ ...LABELLING, accountId: 'coach-2' });

    expect((await POST(post({ annotation_set_id: 'set-1' }))).status).toBe(404);
    expect(mockSubmit).not.toHaveBeenCalled();
  });

  test('requireAnnotator still holds: a labeller who is no longer a coach or admin is refused', async () => {
    mockResolveLabelling.mockResolvedValue({ ...LABELLING, role: 'volunteer' });

    expect((await POST(post({ annotation_set_id: 'set-1' }))).status).toBe(403);
    expect(mockGetSet).not.toHaveBeenCalled();
  });

  // requirePrincipal refused a full session that owes a PIN change; the
  // labelling gate must too, before the handler runs (review of 4a-2, B1).
  test('a full session that still owes a PIN change is refused before the handler runs', async () => {
    mockResolveLabelling.mockResolvedValue({ ...FULL, mustChangePin: true });

    const response = await POST(post({ annotation_set_id: 'set-1' }));

    expect(response.status).toBe(403);
    expect((await response.json()).error).toMatch(/PIN change required/);
    expect(mockGetSet).not.toHaveBeenCalled();
    expect(mockSubmit).not.toHaveBeenCalled();
  });

  test('no session is the gate\'s 401', async () => {
    mockResolveLabelling.mockResolvedValue(null);

    expect((await POST(post({ annotation_set_id: 'set-1' }))).status).toBe(401);
    expect(mockGetSet).not.toHaveBeenCalled();
  });
});
