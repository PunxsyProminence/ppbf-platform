import type { NextRequest } from 'next/server';

import { resolveLabellingPrincipal, resolvePrincipal } from '@/src/server/pilot/auth';
import { BOXING_ONTOLOGY_VERSION_0_5 } from '@/src/server/pilot/calibration/ontology';
import {
  createCalibrationProject,
  listCalibrationProjects,
} from '@/src/server/pilot/calibration/projects';
import { requireLabellingPrincipal, requirePrincipal } from '@/src/server/pilot/http';

import { writeCalibrationAuditEvent } from '../annotatorGate';
import { GET, POST } from './route';

// The study list. Small surface, two things worth pinning: who may see it, and
// that it is scoped to the caller's own gym rather than to anything the caller
// can name.
//
// jsonError is NOT mocked anywhere in this directory's tests. The mapping from
// message prefix to status ('Forbidden' -> 403, 'Missing ' -> 400, 'Not found'
// -> 404, anything else -> 500 with the message withheld) is the contract these
// routes rely on to report refusals, and a hand-written stand-in would test the
// stand-in.

jest.mock('@/src/server/pilot/calibration/projects', () => ({
  listCalibrationProjects: jest.fn(),
  createCalibrationProject: jest.fn(),
}));

// Doubled so this suite exercises the ROUTE. The helper forces
// shadow_mirror: false on every calibration write; annotatorGate.ts owns that.
jest.mock('../annotatorGate', () => {
  const actual = jest.requireActual('../annotatorGate');
  return { ...actual, writeCalibrationAuditEvent: jest.fn() };
});

// GET takes a labelling session (PUNCH-1 item 4) and POST does not, so each
// gate has its own double.
jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn(), requireLabellingPrincipal: jest.fn() };
});

// The labelling-session tests at the end run the real gates over these.
jest.mock('@/src/server/pilot/auth', () => ({
  ...jest.requireActual('@/src/server/pilot/auth'),
  resolvePrincipal: jest.fn(),
  resolveLabellingPrincipal: jest.fn(),
}));

const mockPrincipal = requirePrincipal as jest.Mock;
const mockLabellingPrincipal = requireLabellingPrincipal as jest.Mock;
const mockResolve = resolvePrincipal as jest.Mock;
const mockResolveLabelling = resolveLabellingPrincipal as jest.Mock;
const realGates = jest.requireActual<typeof import('@/src/server/pilot/http')>('@/src/server/pilot/http');
const mockList = listCalibrationProjects as jest.Mock;
const mockCreateProject = createCalibrationProject as jest.Mock;
const mockAudit = writeCalibrationAuditEvent as jest.Mock;

const COACH = {
  accountId: 'coach-1',
  role: 'coach',
  organizationId: 'org-1',
  athleteId: null,
  sessionToken: 'token',
  authProvider: 'ppbf_local',
};

function request(): NextRequest {
  return new Request('http://localhost/api/pilot/calibration/projects') as NextRequest;
}

beforeEach(() => {
  jest.clearAllMocks();
});

test('a coach sees the studies their own organization is running', async () => {
  mockLabellingPrincipal.mockResolvedValueOnce({ accountId: 'coach-1', role: 'coach', organizationId: 'org-1' });
  mockList.mockResolvedValueOnce([{ calibration_project_id: 'proj-1', name: 'Pilot' }]);

  const response = await GET(request());
  const body = await response.json();

  expect(response.status).toBe(200);
  expect(body.projects).toEqual([{ calibration_project_id: 'proj-1', name: 'Pilot' }]);
  expect(mockList).toHaveBeenCalledWith('org-1');
});

test('the list says which vocabulary new studies use and which ones can be labelled', async () => {
  // The cut page disables any study it cannot label. New studies are 0.5
  // (plan #2350, RP-4); 0.1 and 0.4 stay labellable so running studies finish
  // on their own labels (OD-2026-10-02-008 4A); 0.2 and 0.3 are never opened
  // (-024 2A).
  mockLabellingPrincipal.mockResolvedValueOnce({ accountId: 'coach-1', role: 'coach', organizationId: 'org-1' });
  mockList.mockResolvedValueOnce([]);

  const body = await (await GET(request())).json();

  expect(body.supported_ontology_version).toBe('boxing-ontology-0.5');
  expect(body.annotatable_ontology_versions).toEqual([
    'boxing-ontology-0.1',
    'boxing-ontology-0.4',
    'boxing-ontology-0.5',
  ]);
});

test('the organization comes from the session, never from the request', async () => {
  mockLabellingPrincipal.mockResolvedValueOnce({ accountId: 'admin-1', role: 'organization_admin', organizationId: 'org-2' });
  mockList.mockResolvedValueOnce([]);

  await GET(new Request(
    'http://localhost/api/pilot/calibration/projects?organization_id=org-1',
  ) as NextRequest);

  expect(mockList).toHaveBeenCalledWith('org-2');
});

test.each(['athlete', 'parent', 'volunteer', 'staff', 'board', 'platform_owner'])(
  'a %s is refused without the list being read',
  async (role) => {
    mockLabellingPrincipal.mockResolvedValueOnce({ accountId: 'who-1', role, organizationId: 'org-1' });

    const response = await GET(request());

    expect(response.status).toBe(403);
    expect(mockList).not.toHaveBeenCalled();
  },
);

test('the legacy admin role is the same person as organization_admin', async () => {
  mockLabellingPrincipal.mockResolvedValueOnce({ accountId: 'admin-1', role: 'admin', organizationId: 'org-1' });
  mockList.mockResolvedValueOnce([]);

  const response = await GET(request());

  expect(response.status).toBe(200);
});

/*
 * STARTING A STUDY.
 *
 * This route's own docblock used to say creating one was "an operator act" and
 * that it "deliberately offers no way to create" a study. That was true, and it
 * was the defect: the only path was a hand-run script holding a production
 * connection string, so no coach could open a study and the teaching loop
 * stopped before it began.
 */

const CREATED_PROJECT = {
  organization_id: 'org-1',
  calibration_project_id: 'proj-new',
  name: 'Calibration round 2',
  ontology_version: 'boxing-ontology-0.1',
  status: 'draft',
};

function postProject(body: unknown): NextRequest {
  return new Request('http://localhost/api/pilot/calibration/projects', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }) as NextRequest;
}

describe('POST /api/pilot/calibration/projects', () => {
  test('401 when unauthenticated, and nothing is written', async () => {
    mockPrincipal.mockRejectedValueOnce(new Error('Unauthorized'));

    expect((await POST(postProject({ name: 'X' }))).status).toBe(401);
    expect(mockCreateProject).not.toHaveBeenCalled();
  });

  test.each(['athlete', 'parent', 'volunteer', 'staff', 'board', 'platform_owner'])(
    'a %s cannot start a study',
    async (role) => {
      mockPrincipal.mockResolvedValueOnce({ ...COACH, role });

      expect((await POST(postProject({ name: 'X' }))).status).toBe(403);
      expect(mockCreateProject).not.toHaveBeenCalled();
    },
  );

  test('a coach starts a study, stamped with this build\'s vocabulary', async () => {
    mockPrincipal.mockResolvedValueOnce(COACH);
    mockCreateProject.mockResolvedValueOnce(CREATED_PROJECT);

    const response = await POST(postProject({ name: '  Calibration round 2  ' }));

    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ ok: true, project: { name: 'Calibration round 2' } });
    /*
     * THE ONTOLOGY VERSION AND THE STATUS ARE NOT PARAMETERS. A caller-supplied
     * version would open a study this UI cannot honestly label; a
     * caller-supplied status would let one open straight into 'adjudicating',
     * making createCalibrationProject's own claim -- that every study begins
     * unsettled -- false.
     */
    expect(mockCreateProject).toHaveBeenCalledWith(expect.objectContaining({
      organizationId: 'org-1',
      name: 'Calibration round 2',
      ontologyVersion: BOXING_ONTOLOGY_VERSION_0_5,
      createdByAccountId: 'coach-1',
    }));
    expect(mockCreateProject.mock.calls[0]![0]).not.toHaveProperty('status');
  });

  test.each([['absent', {}], ['blank', { name: '   ' }]])(
    'a %s name is a 400 before anything is written',
    async (_label, body) => {
      mockPrincipal.mockResolvedValueOnce(COACH);

      expect((await POST(postProject(body))).status).toBe(400);
      expect(mockCreateProject).not.toHaveBeenCalled();
    },
  );

  test('a name already used is a 409 that names it, not a raw constraint violation', async () => {
    // "duplicate key value violates unique constraint" is not a sentence to
    // put in front of a coach who has just typed a name.
    mockPrincipal.mockResolvedValueOnce(COACH);
    mockCreateProject.mockRejectedValueOnce(Object.assign(new Error('duplicate key value'), {
      code: '23505',
      constraint: 'pilot_calibration_projects_name_uq',
    }));

    const response = await POST(postProject({ name: 'Calibration round 2' }));
    const body = await response.json();

    expect(response.status).toBe(409);
    expect(body.reason).toBe('CALIBRATION_PROJECT_NAME_TAKEN');
    expect(body.error).toContain('Calibration round 2');
  });

  test('a DIFFERENT unique violation is not reported as a name collision', async () => {
    mockPrincipal.mockResolvedValueOnce(COACH);
    mockCreateProject.mockRejectedValueOnce(Object.assign(new Error('duplicate key value'), {
      code: '23505',
      constraint: 'pilot_calibration_projects_pkey',
    }));

    expect((await POST(postProject({ name: 'X' }))).status).not.toBe(409);
  });

  test('a failed audit write is reported, and names the study that survived it', async () => {
    /*
     * The study exists and a name is unique per organization, so a caller told
     * only "failed" would try again with the same name and hit a collision
     * with a row nobody knew existed. The message must survive jsonError,
     * which replaces anything it does not recognise with "Internal server
     * error" -- so this path returns rather than throws.
     */
    mockPrincipal.mockResolvedValueOnce(COACH);
    mockCreateProject.mockResolvedValueOnce(CREATED_PROJECT);
    mockAudit.mockRejectedValueOnce(new Error('audit table unavailable'));

    const response = await POST(postProject({ name: 'Calibration round 2' }));
    const body = await response.json();

    expect(response.status).not.toBe(201);
    expect(body.error).toContain('Calibration round 2');
    expect(body.error).toContain('still exists');
  });
});

/*
 * PUNCH-1 item 4 (PR 4a-2): the labelling page lists studies, so GET
 * takes a labelling session; starting a study is not labelling, so POST stays
 * full session only. These run the REAL gates over mocked resolvers, as the
 * labelling-mode route's suite does: resolvePrincipal answers null for a
 * labelling session, which is auth.ts's default deny (proven against Postgres
 * in labellingMode.pg.test.ts).
 */
describe('a labelling session, through the real gates', () => {
  const LABELLING = {
    ...COACH,
    signInMethod: 'labelling_pin',
    labellingModeId: '4a2d0000-0000-4000-8000-000000000001',
    expiresAt: new Date('2026-12-04T13:00:00.000Z'),
  };
  const FULL = { ...COACH, signInMethod: 'magic_link', labellingModeId: null, expiresAt: null };

  beforeEach(() => {
    mockPrincipal.mockReset();
    mockPrincipal.mockImplementation(realGates.requirePrincipal);
    mockLabellingPrincipal.mockReset();
    mockLabellingPrincipal.mockImplementation(realGates.requireLabellingPrincipal);
    mockList.mockResolvedValue([]);
    mockCreateProject.mockResolvedValue(CREATED_PROJECT);
  });

  function asLabellingSession(session: object | null = LABELLING) {
    mockResolve.mockResolvedValue(null);
    mockResolveLabelling.mockResolvedValue(session);
  }

  test('a labelling session reads the list', async () => {
    asLabellingSession();

    const response = await GET(request());

    expect(response.status).toBe(200);
    expect(mockList).toHaveBeenCalledWith('org-1');
  });

  test('a labelling session cannot use POST: 401, and nothing is written', async () => {
    asLabellingSession();

    expect((await POST(postProject({ name: 'Round 3' }))).status).toBe(401);
    expect(mockResolveLabelling).not.toHaveBeenCalled();
    expect(mockCreateProject).not.toHaveBeenCalled();
    expect(mockAudit).not.toHaveBeenCalled();
  });

  test('a full session reads the list and uses POST as before', async () => {
    mockResolve.mockResolvedValue(COACH);
    mockResolveLabelling.mockResolvedValue(FULL);

    expect((await GET(request())).status).toBe(200);
    expect((await POST(postProject({ name: 'Round 3' }))).status).toBe(201);
  });

  test('requireAnnotator still holds: a labeller who is no longer a coach or admin is refused', async () => {
    asLabellingSession({ ...LABELLING, role: 'volunteer' });

    expect((await GET(request())).status).toBe(403);
    expect(mockList).not.toHaveBeenCalled();
  });

  // requirePrincipal refused a full session that owes a PIN change; the
  // labelling gate must too, before the handler runs (review of 4a-2, B1).
  test('a full session that still owes a PIN change is refused on both methods, before either handler runs', async () => {
    mockResolve.mockResolvedValue({ ...COACH, mustChangePin: true });
    mockResolveLabelling.mockResolvedValue({ ...FULL, mustChangePin: true });

    for (const response of [await GET(request()), await POST(postProject({ name: 'Round 3' }))]) {
      expect(response.status).toBe(403);
      expect((await response.json()).error).toMatch(/PIN change required/);
    }
    expect(mockList).not.toHaveBeenCalled();
    expect(mockCreateProject).not.toHaveBeenCalled();
    expect(mockAudit).not.toHaveBeenCalled();
  });

  test('no session is a 401 on both methods', async () => {
    asLabellingSession(null);

    expect((await GET(request())).status).toBe(401);
    expect((await POST(postProject({ name: 'Round 3' }))).status).toBe(401);
  });
});
