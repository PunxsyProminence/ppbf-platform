import { NextRequest } from 'next/server';

import { GET, PATCH, POST } from './route';
import {
  DrillNameTakenError,
  DrillRestoreRefusedError,
  createDrill,
  getDrill,
  listDrills,
  updateDrill,
} from '@/src/server/pilot/drills';
import { requirePrincipal } from '@/src/server/pilot/http';
import { writePilotAuditEvent } from '@/src/server/pilot/audit';
import type { PilotPrincipal } from '@/src/server/pilot/auth';
import { query, queryOne, withTransaction } from '@/src/server/pilot/db';
import { reinstateDrillVersion } from '@/src/server/pilot/drillVersioning';
import { setDrillHomeSafe } from '@/src/server/pilot/drillHomeSafeMarks';
import { ConflictError, NotFoundError } from '@/src/server/pilot/errors';
import type { PilotRole } from '@/src/server/pilot/contracts';

jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn() };
});

jest.mock('@/src/server/pilot/drills', () => {
  const actual = jest.requireActual('@/src/server/pilot/drills');
  return {
    ...actual,
    listDrills: jest.fn(),
    createDrill: jest.fn(),
    getDrill: jest.fn(),
    updateDrill: jest.fn(),
  };
});

jest.mock('@/src/server/pilot/drillVersioning', () => ({
  ...jest.requireActual('@/src/server/pilot/drillVersioning'),
  reinstateDrillVersion: jest.fn(),
}));

jest.mock('@/src/server/pilot/drillHomeSafeMarks', () => ({
  ...jest.requireActual('@/src/server/pilot/drillHomeSafeMarks'),
  setDrillHomeSafe: jest.fn(),
}));

jest.mock('@/src/server/pilot/db', () => ({
  query: jest.fn(async () => []),
  queryOne: jest.fn(async () => null),
  withTransaction: jest.fn(),
}));

jest.mock('@/src/server/pilot/audit', () => ({
  writePilotAuditEvent: jest.fn().mockResolvedValue(undefined),
}));

const mockRequirePrincipal = requirePrincipal as jest.Mock;
const mockListDrills = listDrills as jest.Mock;
const mockCreateDrill = createDrill as jest.Mock;
const mockUpdateDrill = updateDrill as jest.Mock;
const mockGetDrill = getDrill as jest.Mock;
const mockAudit = writePilotAuditEvent as jest.Mock;
const mockReinstate = reinstateDrillVersion as jest.Mock;
const mockSetHomeSafe = setDrillHomeSafe as jest.Mock;

function principal(overrides: Partial<PilotPrincipal> = {}): PilotPrincipal {
  return {
    accountId: 'coach-1',
    role: 'coach',
    organizationId: 'org-1',
    athleteId: null,
    sessionToken: 'token',
    authProvider: 'microsoft',
    ...overrides,
  } as PilotPrincipal;
}

function drill(overrides: Record<string, unknown> = {}) {
  return {
    organization_id: 'org-1',
    drill_id: 'drill-1',
    name: 'Straight Jab Retraction Snap',
    category: 'Striking',
    focus: 'Quick fist return to protect the chin.',
    cues: ['Elbow tucked'],
    difficulty: 'intermediate',
    active: true,
    reference_drill_id: null,
    created_at: '2026-07-30T12:00:00.000Z',
    updated_at: '2026-07-30T12:00:00.000Z',
    ...overrides,
  };
}

function getRequest(search = '') {
  return new NextRequest(`http://localhost/api/pilot/drills${search}`);
}

function bodyRequest(method: 'POST' | 'PATCH', body: Record<string, unknown>) {
  return new NextRequest('http://localhost/api/pilot/drills', {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  mockListDrills.mockResolvedValue([drill()]);
  mockCreateDrill.mockResolvedValue(drill());
  mockUpdateDrill.mockResolvedValue(drill({ active: false }));
  // What the edit route finds before writing: a retired drill that carries a cue.
  mockGetDrill.mockResolvedValue(drill({ active: false }));
});

afterEach(() => {
  jest.clearAllMocks();
});

describe('GET /api/pilot/drills', () => {
  test('rejects an unauthenticated caller', async () => {
    mockRequirePrincipal.mockRejectedValueOnce(new Error('Unauthorized'));

    const res = await GET(getRequest());

    expect(res.status).toBe(401);
    expect(mockListDrills).not.toHaveBeenCalled();
  });

  // The board sees organization-level aggregates only. Unchanged by the
  // 2026-08-27 decision, which extended this refusal to the two v3 library
  // surfaces rather than relaxing it here.
  test('rejects the board', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'board' }));

    const res = await GET(getRequest());

    expect(res.status).toBe(403);
    expect(mockListDrills).not.toHaveBeenCalled();
  });

  // CHANGED by the same decision. This route used to refuse the platform owner
  // on the reasoning that "a gym's drills are the gym's". The read is reached
  // only through the principal's own organization, so that reasoning is
  // satisfied rather than overridden -- an Omega read IS one gym's, and the
  // assertion below is what says so.
  test('admits the platform owner, and only to its own organization', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'platform_owner' }));

    const res = await GET(getRequest());

    expect(res.status).toBe(200);
    expect(mockListDrills).toHaveBeenCalledWith('org-1', { includeRetired: false });
  });

  test('the platform owner does not thereby see retired drills', async () => {
    // include_retired is gated on the AUTHOR list, which the decision left
    // alone. Reading the library and reading what the gym has taken out of it
    // are different questions, and only the first one was answered.
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'platform_owner' }));

    const res = await GET(getRequest('?include_retired=true'));

    expect(res.status).toBe(200);
    expect(mockListDrills).toHaveBeenCalledWith('org-1', { includeRetired: false });
  });

  test('an athlete reads their own gym library', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'athlete', athleteId: 'ath-1' }));

    const res = await GET(getRequest());

    expect(res.status).toBe(200);
    expect(mockListDrills).toHaveBeenCalledWith('org-1', { includeRetired: false });
  });

  // The organization comes from the session, never from the request, so no
  // caller can read another gym's drills.
  test('ignores an organization_id supplied by the caller', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal());

    const res = await GET(getRequest('?organization_id=org-2'));

    expect(res.status).toBe(200);
    expect(mockListDrills).toHaveBeenCalledWith('org-1', { includeRetired: false });
  });

  test('a coach may see retired drills; an athlete may not', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal());
    await GET(getRequest('?include_retired=true'));
    expect(mockListDrills).toHaveBeenLastCalledWith('org-1', { includeRetired: true });

    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'athlete', athleteId: 'ath-1' }));
    await GET(getRequest('?include_retired=true'));
    expect(mockListDrills).toHaveBeenLastCalledWith('org-1', { includeRetired: false });
  });

  // Every test above asserts how listDrills was CALLED. None asserted what the
  // caller receives, and that gap is the whole reason the library shipped
  // broken: the route sent `items`, both clients read `drills`, each side's
  // tests passed, and the drill library rendered empty for every coach and
  // every athlete from the day it shipped.
  //
  // This asserts the body itself. The rows must arrive under the key the
  // clients actually read.
  test('answers with the drill rows under `items`, the key both clients read', async () => {
    const row = {
      organization_id: 'org-1',
      drill_id: 'drill-1',
      name: 'Pivot off the jab',
      category: 'footwork',
      focus: 'angle',
      cues: ['step first', 'hands home'],
      difficulty: 'beginner',
      active: true,
      created_at: '2026-08-01T00:00:00.000Z',
      updated_at: '2026-08-01T00:00:00.000Z',
    };
    mockRequirePrincipal.mockResolvedValueOnce(principal());
    mockListDrills.mockResolvedValueOnce([row]);

    const res = await GET(getRequest());
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.items).toEqual([row]);
    expect(body.organization_id).toBe('org-1');

    // The rows must not ALSO appear under the key the clients used to read, or
    // a client could be fixed back to the broken key and still pass.
    expect(body.drills).toBeUndefined();
  });

  /**
   * W-D2, owner rule of 2026-09-17: the promotion pointer is internal
   * provenance and does not go to an athlete.
   *
   * This is a redaction at the response, not a change to the read: listDrills
   * still returns the column, the coach library still depends on it, and the
   * athlete simply never receives it.
   */
  describe('the promotion pointer on an athlete response', () => {
    const promoted = () => drill({ drill_id: 'drill-promoted', reference_drill_id: 'drl_3c2aad1eb8baa9' });

    test('an athlete response omits reference_drill_id entirely', async () => {
      mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'athlete', athleteId: 'ath-1' }));
      mockListDrills.mockResolvedValueOnce([promoted()]);

      const body = await (await GET(getRequest())).json();

      expect(body.items).toHaveLength(1);
      // OMITTED, not nulled. `null` is a real value on this column meaning "a
      // coach typed this drill from scratch"; writing it here would tell the
      // athlete client something false rather than telling it nothing.
      expect(body.items[0]).not.toHaveProperty('reference_drill_id');
      expect(Object.keys(body.items[0]).sort()).toEqual([
        'active',
        'category',
        'created_at',
        'cues',
        'difficulty',
        'drill_id',
        'focus',
        'name',
        'organization_id',
        'updated_at',
      ]);
    });

    test('the rest of the athlete row is untouched', async () => {
      // Redaction must remove one field and change nothing else -- an athlete
      // still reads the gym's current operational library exactly as before.
      mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'athlete', athleteId: 'ath-1' }));
      mockListDrills.mockResolvedValueOnce([promoted()]);

      const body = await (await GET(getRequest())).json();
      const expected: Record<string, unknown> = { ...promoted() };
      delete expected.reference_drill_id;

      expect(body.items[0]).toEqual(expected);
      expect(body.ok).toBe(true);
      expect(body.organization_id).toBe('org-1');
    });

    test.each(['coach', 'organization_admin', 'admin', 'platform_owner', 'parent', 'volunteer', 'staff'] as const)(
      '%s keeps reference_drill_id',
      async (role) => {
        // The coach library marks promoted drills and opens their instructions
        // through exactly this pointer, so redacting it for everyone would
        // break that surface. Every non-athlete reader role is asserted, not
        // just coach, because the redaction is keyed on athlete alone.
        mockRequirePrincipal.mockResolvedValueOnce(principal({ role }));
        mockListDrills.mockResolvedValueOnce([promoted()]);

        const body = await (await GET(getRequest())).json();

        expect(body.items[0].reference_drill_id).toBe('drl_3c2aad1eb8baa9');
      },
    );
  });
});

describe('POST /api/pilot/drills', () => {
  test('an athlete cannot write the gym library', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'athlete', athleteId: 'ath-1' }));

    const res = await POST(bodyRequest('POST', { name: 'X', category: 'Y', focus: 'Z' }));

    expect(res.status).toBe(403);
    expect(mockCreateDrill).not.toHaveBeenCalled();
  });

  test('a coach creates a drill in their own organization', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal());

    const res = await POST(bodyRequest('POST', {
      organization_id: 'org-2',
      name: '  Straight Jab Retraction Snap  ',
      category: 'Striking',
      focus: 'Quick fist return to protect the chin.',
      cues: ['Elbow tucked', '  ', 'Snap on contact'],
      difficulty: 'advanced',
    }));

    expect(res.status).toBe(201);
    expect(mockCreateDrill).toHaveBeenCalledWith({
      organizationId: 'org-1',
      name: 'Straight Jab Retraction Snap',
      category: 'Striking',
      focus: 'Quick fist return to protect the chin.',
      cues: ['Elbow tucked', 'Snap on contact'],
      difficulty: 'advanced',
    });
    expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({
      event_type: 'create',
      entity_type: 'drill',
      organization_id: 'org-1',
    }));
  });

  test('refuses a drill with no name', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal());

    const res = await POST(bodyRequest('POST', { name: '   ', category: 'Striking', focus: 'x' }));

    expect(res.status).toBe(400);
    expect(mockCreateDrill).not.toHaveBeenCalled();
  });

  test('refuses a difficulty outside the assignment vocabulary', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal());

    const res = await POST(bodyRequest('POST', {
      name: 'X', category: 'Y', focus: 'Z', difficulty: 'expert',
    }));

    expect(res.status).toBe(400);
    expect(mockCreateDrill).not.toHaveBeenCalled();
  });

  // A coach who is told "server error" has no way to find the drill that
  // already carries the name.
  test('a name the gym already uses reports the conflict', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal());
    mockCreateDrill.mockRejectedValueOnce(new DrillNameTakenError('Straight Jab Retraction Snap'));

    const res = await POST(bodyRequest('POST', {
      name: 'Straight Jab Retraction Snap', category: 'Striking', focus: 'x', cues: ['Elbow tucked'],
    }));

    expect(res.status).toBe(409);
    expect(mockCreateDrill).toHaveBeenCalled();
    expect((await res.json()).error).toContain('Straight Jab Retraction Snap');
  });
});

// OD-2026-10-06-026 ruling 2: a technique drill needs at least one coaching
// cue before it can be used; a conditioning drill does not.
describe('the cue rule on a new drill', () => {
  test('refuses a technique drill with no cues, naming the missing cue, and writes nothing', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal());

    const res = await POST(bodyRequest('POST', {
      name: 'Double Jab Entry',
      category: 'technical',
      focus: 'Close distance behind the jab.',
      cues: ['   '],
    }));

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error: '"Double Jab Entry" has no coaching cue. A technique drill needs at least one coaching cue before it can be used; only a conditioning drill may go without. Add a cue first.',
      code: 'DRILL_CUE_REQUIRED',
    });
    expect(mockCreateDrill).not.toHaveBeenCalled();
    expect(mockAudit).not.toHaveBeenCalled();
  });

  test('a conditioning drill with no cues is created (the exemption)', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal());

    const res = await POST(bodyRequest('POST', {
      name: 'Rope 3 x 3',
      category: 'Conditioning',
      focus: 'Three rounds on the rope.',
    }));

    expect(res.status).toBe(201);
    expect(mockCreateDrill).toHaveBeenCalledWith(expect.objectContaining({ category: 'Conditioning', cues: undefined }));
  });

  test('a technique drill with one cue is created', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal());

    const res = await POST(bodyRequest('POST', {
      name: 'Double Jab Entry',
      category: 'technical',
      focus: 'Close distance behind the jab.',
      cues: ['Second jab lands as the foot does'],
    }));

    expect(res.status).toBe(201);
  });
});

// The rule is judged inside updateDrill, on the row it locks, so these run the
// real writer over a stand-in database: mockGetDrill is the locked row, and
// `writes` counts the UPDATE statements that reached it.
describe('the cue rule on an edit', () => {
  const actualDrills = jest.requireActual<typeof import('@/src/server/pilot/drills')>('@/src/server/pilot/drills');
  let writes = 0;

  const run = async (text: string) => {
    if (!text.startsWith('update pilot.drills')) return [];
    writes += 1;
    return [drill()];
  };

  beforeEach(() => {
    writes = 0;
    mockUpdateDrill.mockImplementation(actualDrills.updateDrill);
    (query as jest.Mock).mockImplementation(run);
    (withTransaction as jest.Mock).mockImplementation(async (fn: (client: unknown) => Promise<unknown>) => fn({
      query: async (text: string, values: unknown[]) => {
        if (text.startsWith('select organization_id')) return { rows: [await mockGetDrill()] };
        if (text.startsWith('select discipline')) return { rows: [await queryOne(text, values)] };
        return { rows: await run(text) };
      },
    }));
  });

  afterEach(() => {
    (query as jest.Mock).mockImplementation(async () => []);
    (withTransaction as jest.Mock).mockReset();
  });

  test('refuses blanking the cues of a technique drill in use, and writes nothing', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal());
    mockGetDrill.mockResolvedValueOnce(drill({ active: true }));

    const res = await PATCH(bodyRequest('PATCH', { drill_id: 'drill-1', cues: [] }));

    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe('DRILL_CUE_REQUIRED');
    expect(writes).toBe(0);
  });

  test('refuses restoring a retired technique drill that has no cue', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal());
    mockGetDrill.mockResolvedValueOnce(drill({ active: false, cues: [] }));

    const res = await PATCH(bodyRequest('PATCH', { drill_id: 'drill-1', active: true }));

    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe('DRILL_CUE_REQUIRED');
    expect(writes).toBe(0);
  });

  test('restoring a retired cue-less technique drill succeeds when the same request brings its cues (F-068)', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal());
    mockGetDrill.mockResolvedValueOnce(drill({ active: false, cues: [] }));

    const res = await PATCH(bodyRequest('PATCH', { drill_id: 'drill-1', active: true, cues: ['Chin down'] }));

    expect(res.status).toBe(200);
    expect(mockUpdateDrill).toHaveBeenCalledWith(expect.objectContaining({
      drillId: 'drill-1', active: true, cues: ['Chin down'],
    }));
  });

  test('restoring with only blank cues is still refused (the rule stays)', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal());
    mockGetDrill.mockResolvedValueOnce(drill({ active: false, cues: [] }));

    const res = await PATCH(bodyRequest('PATCH', { drill_id: 'drill-1', active: true, cues: ['   '] }));

    expect(res.status).toBe(409);
    expect(writes).toBe(0);
  });

  test('restoring a retired conditioning drill with no cue is allowed (the exemption)', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal());
    mockGetDrill.mockResolvedValueOnce(drill({ active: false, cues: [], category: 'conditioning' }));

    const res = await PATCH(bodyRequest('PATCH', { drill_id: 'drill-1', active: true }));

    expect(res.status).toBe(200);
  });

  test('retiring a cue-less technique drill is allowed: the rule governs use, not history', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal());

    const res = await PATCH(bodyRequest('PATCH', { drill_id: 'drill-1', active: false }));

    expect(res.status).toBe(200);
    expect(mockGetDrill).not.toHaveBeenCalled();
    expect(writes).toBe(1);
  });

  test('an edit that touches neither cues nor category leaves an existing cue-less drill alone', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal());

    const res = await PATCH(bodyRequest('PATCH', { drill_id: 'drill-1', focus: 'Reworded.' }));

    expect(res.status).toBe(200);
    expect(mockGetDrill).not.toHaveBeenCalled();
    expect(writes).toBe(1);
  });

  test('active: true on a drill that is already active is not a restore, and is not judged', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal());
    mockGetDrill.mockResolvedValueOnce(drill({ active: true, cues: [] }));

    const res = await PATCH(bodyRequest('PATCH', { drill_id: 'drill-1', active: true }));

    expect(res.status).toBe(200);
    expect(writes).toBe(1);
  });

  test('resending the category a drill already has is not a change, and is not judged', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal());
    mockGetDrill.mockResolvedValueOnce(drill({ active: true, cues: [], category: 'Striking' }));

    const res = await PATCH(bodyRequest('PATCH', { drill_id: 'drill-1', category: ' striking ' }));

    expect(res.status).toBe(200);
    expect(writes).toBe(1);
  });

  test('moving a cue-less drill from conditioning to a technique category is refused', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal());
    mockGetDrill.mockResolvedValueOnce(drill({ active: true, cues: [], category: 'conditioning' }));

    const res = await PATCH(bodyRequest('PATCH', { drill_id: 'drill-1', category: 'technical' }));

    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe('DRILL_CUE_REQUIRED');
    expect(writes).toBe(0);
  });

  test("an adopted drill is judged by its reference drill's discipline, not its category word (Q-A)", async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal());
    mockGetDrill.mockResolvedValueOnce(drill({ active: true, cues: ['x'], category: 'conditioning', reference_drill_id: 'drl_ref' }));
    (queryOne as jest.Mock).mockResolvedValueOnce({ discipline: 'boxing' });

    const res = await PATCH(bodyRequest('PATCH', { drill_id: 'drill-1', cues: [] }));

    expect(res.status).toBe(409);
    expect(writes).toBe(0);
  });

  test('a drill adopted from a conditioning reference drill is exempt by that discipline', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal());
    mockGetDrill.mockResolvedValueOnce(drill({ active: true, cues: [], category: 'strength', reference_drill_id: 'drl_ref' }));
    (queryOne as jest.Mock).mockResolvedValueOnce({ discipline: 'conditioning' });

    const res = await PATCH(bodyRequest('PATCH', { drill_id: 'drill-1', cues: [] }));

    expect(res.status).toBe(200);
    expect(queryOne).toHaveBeenCalledWith(expect.stringContaining('from pilot.drill_library'), ['org-1', 'drl_ref']);
  });
});

describe('PATCH /api/pilot/drills', () => {
  test('a parent cannot edit a drill', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'parent' }));

    const res = await PATCH(bodyRequest('PATCH', { drill_id: 'drill-1', active: false }));

    expect(res.status).toBe(403);
    expect(mockUpdateDrill).not.toHaveBeenCalled();
  });

  test('a coach retires a drill in their own organization', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal());

    const res = await PATCH(bodyRequest('PATCH', { drill_id: 'drill-1', active: false }));

    expect(res.status).toBe(200);
    expect(mockUpdateDrill).toHaveBeenCalledWith({
      organizationId: 'org-1',
      drillId: 'drill-1',
      name: undefined,
      category: undefined,
      focus: undefined,
      cues: undefined,
      difficulty: undefined,
      active: false,
    });
    expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({
      event_type: 'update',
      entity_type: 'drill',
      details: expect.objectContaining({ active: false }),
    }));
  });

  // Another gym's drill_id matches no row in this organization.
  test('reports a miss instead of a silent success', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal());
    mockUpdateDrill.mockResolvedValueOnce(null);

    const res = await PATCH(bodyRequest('PATCH', { drill_id: 'drill-from-org-2', active: false }));

    expect(res.status).toBe(404);
    expect(mockAudit).not.toHaveBeenCalled();
  });

  test('refuses an update with no drill_id', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal());

    const res = await PATCH(bodyRequest('PATCH', { name: 'New name' }));

    expect(res.status).toBe(400);
    expect(mockUpdateDrill).not.toHaveBeenCalled();
  });

  test('a coach restores a retired drill, and the restore is audited', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal());
    mockUpdateDrill.mockResolvedValueOnce(drill({ active: true }));

    const res = await PATCH(bodyRequest('PATCH', { drill_id: 'drill-1', active: true }));

    expect(res.status).toBe(200);
    expect(mockUpdateDrill).toHaveBeenCalledWith(expect.objectContaining({
      organizationId: 'org-1',
      drillId: 'drill-1',
      active: true,
    }));
    expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({
      event_type: 'update',
      entity_type: 'drill',
      details: expect.objectContaining({ active: true }),
    }));
  });

  /**
   * W-D4C. A restore the lifecycle refuses is a conflict with the drill's
   * current state -- not a miss (404), not a bad request (400), and not a
   * server fault whose message is swallowed (500). The coach is told which
   * rule refused it, and `code` carries the reason so the page does not have to
   * match on wording.
   */
  describe('a restore the lifecycle refuses', () => {
    test.each([
      [
        'not_latest_version',
        'This is an earlier version of the drill. Restore its newest version instead.',
      ],
      [
        'another_version_active',
        'Another version of this drill is already in use in this gym.',
      ],
      [
        'reference_withdrawn',
        "This drill's reference has been withdrawn, so it cannot be restored.",
      ],
      // Round-1 repair R2: the guard refused but nothing refuses the drill on
      // a second look -- it changed in between. Still a 409 (the drill exists,
      // so not a 404), and the page is told to reload and retry rather than
      // which rule to satisfy.
      [
        'state_changed',
        'This drill changed while it was being restored. Reload the page and try again.',
      ],
    ] as const)('%s answers 409 with that reason as its code', async (reason, message) => {
      mockRequirePrincipal.mockResolvedValueOnce(principal());
      mockUpdateDrill.mockRejectedValueOnce(new DrillRestoreRefusedError(reason));

      const res = await PATCH(bodyRequest('PATCH', { drill_id: 'drill-1', active: true }));

      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({ error: message, code: reason });
      expect(mockUpdateDrill).toHaveBeenCalledWith(expect.objectContaining({
        organizationId: 'org-1',
        drillId: 'drill-1',
        active: true,
      }));
      // Nothing changed, so nothing is recorded as having changed.
      expect(mockAudit).not.toHaveBeenCalled();
    });
  });

  // A restore sends no name; updateDrill reads the drill's own name so the
  // conflict still names the drill that could not come back.
  test('a restore whose name has since been taken reports the name, and is not audited', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal());
    mockUpdateDrill.mockRejectedValueOnce(new DrillNameTakenError('Slip and Lateral Pivot Step'));

    const res = await PATCH(bodyRequest('PATCH', { drill_id: 'drill-1', active: true }));

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error: 'This gym already has a drill named "Slip and Lateral Pivot Step"',
    });
    expect(mockAudit).not.toHaveBeenCalled();
  });
});

describe('PATCH /api/pilot/drills reinstate (#1470)', () => {
  const v2 = drill({ drill_id: 'drill-v2', active: false });
  const v3 = drill({ drill_id: 'drill-v3', active: false });
  const v4 = drill({ drill_id: 'drill-v4', active: true });

  beforeEach(() => {
    mockReinstate.mockResolvedValue({ drill: v4, previous: v3, source: v2 });
  });

  test.each(['coach', 'organization_admin', 'admin'] as const)(
    '%s reinstates an earlier version, for the whole gym, and gets the new version back',
    async (role) => {
      mockRequirePrincipal.mockResolvedValueOnce(principal({ role, accountId: `acct-${role}` }));

      const res = await PATCH(bodyRequest('PATCH', { drill_id: 'drill-v2', reinstate: true }));

      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        ok: true,
        organization_id: 'org-1',
        drill: v4,
        reinstated_from_drill_id: 'drill-v2',
        previous_drill_id: 'drill-v3',
      });
      expect(mockReinstate).toHaveBeenCalledWith({
        organizationId: 'org-1',
        drillId: 'drill-v2',
        actorAccountId: `acct-${role}`,
        actorRole: role,
      });
      // Not an edit: no in-place update and no second audit row from the route.
      expect(mockUpdateDrill).not.toHaveBeenCalled();
      expect(mockAudit).not.toHaveBeenCalled();
    },
  );

  test.each(['athlete', 'parent', 'volunteer', 'staff', 'platform_owner', 'board'] as const)(
    '%s is refused before anything is read',
    async (role) => {
      mockRequirePrincipal.mockResolvedValueOnce(principal({ role }));

      const res = await PATCH(bodyRequest('PATCH', { drill_id: 'drill-v2', reinstate: true }));

      expect(res.status).toBe(403);
      expect(mockReinstate).not.toHaveBeenCalled();
      expect(mockGetDrill).not.toHaveBeenCalled();
      expect(queryOne).not.toHaveBeenCalled();
    },
  );

  test.each([
    ['name', 'Renamed'],
    ['category', 'Footwork'],
    ['focus', 'New focus.'],
    ['cues', ['A cue']],
    ['difficulty', 'advanced'],
    ['active', true],
    ['active', false],
  ])('reinstate with %s as well is a 400, and nothing is written', async (field, value) => {
    mockRequirePrincipal.mockResolvedValueOnce(principal());

    const res = await PATCH(bodyRequest('PATCH', { drill_id: 'drill-v2', reinstate: true, [field]: value }));

    expect(res.status).toBe(400);
    expect(mockReinstate).not.toHaveBeenCalled();
    expect(mockUpdateDrill).not.toHaveBeenCalled();
  });

  test('reinstate must be exactly true', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal());

    const res = await PATCH(bodyRequest('PATCH', { drill_id: 'drill-v2', reinstate: 'yes' }));

    expect(res.status).toBe(400);
    expect(mockReinstate).not.toHaveBeenCalled();
    expect(mockUpdateDrill).not.toHaveBeenCalled();
  });

  test.each([
    [new ConflictError('This drill is retired, so an earlier version cannot be reinstated. Restore the drill first.', 'DRILL_RETIRED')],
    [new ConflictError('This is already the newest version.', 'DRILL_ALREADY_NEWEST_VERSION')],
    [new ConflictError('This drill changed while it was being reinstated. Reload the page and try again.', 'DRILL_VERSION_CONFLICT')],
    [new ConflictError('Coaching cue required', 'DRILL_CUE_REQUIRED')],
  ])('the refusal %p passes through as a 409 with its code', async (error) => {
    mockRequirePrincipal.mockResolvedValueOnce(principal());
    mockReinstate.mockRejectedValueOnce(error);

    const res = await PATCH(bodyRequest('PATCH', { drill_id: 'drill-v2', reinstate: true }));

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: error.message, code: error.code });
  });

  test("a withdrawn reference is Restore's rule and code, worded for a reinstate", async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal());
    mockReinstate.mockRejectedValueOnce(new ConflictError('The reference this version was built from has been withdrawn, so this version cannot be reinstated.', 'reference_withdrawn'));

    const res = await PATCH(bodyRequest('PATCH', { drill_id: 'drill-v2', reinstate: true }));

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error: 'The reference this version was built from has been withdrawn, so this version cannot be reinstated.',
      code: 'reference_withdrawn',
    });
  });

  test('a name clash is the name-taken 409', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal());
    mockReinstate.mockRejectedValueOnce(new DrillNameTakenError('Jab Return'));

    const res = await PATCH(bodyRequest('PATCH', { drill_id: 'drill-v2', reinstate: true }));

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'This gym already has a drill named "Jab Return"' });
  });

  test("a drill not in this gym is the edit route's 404", async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal());
    mockReinstate.mockRejectedValueOnce(new Error('DRILL_NOT_FOUND'));

    const res = await PATCH(bodyRequest('PATCH', { drill_id: 'other-gym-drill', reinstate: true }));

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'Not found' });
  });
});

// Lane HOME-1 (CAP-L-014): "safe to do at home" is marked on the gym's drill by
// the same authors as every other write here, in the session's organization
// and no other, as a request of its own.
describe('PATCH /api/pilot/drills home_safe (lane HOME-1)', () => {
  beforeEach(() => {
    mockSetHomeSafe.mockImplementation(async (input: { drillId: string; homeSafe: boolean }) => ({
      drill_id: input.drillId,
      home_safe: input.homeSafe,
      changed: true,
    }));
  });

  it.each<[PilotRole, boolean]>([
    ['coach', true],
    ['organization_admin', false],
    ['admin', true],
  ])('lets a %s set it (%s) in the session organization, and audits it', async (role, homeSafe) => {
    mockRequirePrincipal.mockResolvedValue(principal({ role }));

    const res = await PATCH(bodyRequest('PATCH', { drill_id: 'drill-1', home_safe: homeSafe, organization_id: 'org-other' }));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, organization_id: 'org-1', drill_id: 'drill-1', home_safe: homeSafe });
    expect(mockSetHomeSafe.mock.calls).toEqual([[{ organizationId: 'org-1', drillId: 'drill-1', homeSafe }]]);
    expect(mockAudit.mock.calls).toEqual([[{
      event_type: 'update',
      actor_account_id: 'coach-1',
      actor_role: role,
      organization_id: 'org-1',
      entity_type: 'drill',
      entity_id: 'drill-1',
      details: { home_safe: homeSafe },
    }]]);
    expect(mockUpdateDrill).not.toHaveBeenCalled();
    expect(mockReinstate).not.toHaveBeenCalled();
  });

  it('answers a resend of the value the drill already has, and audits nothing', async () => {
    mockRequirePrincipal.mockResolvedValue(principal());
    mockSetHomeSafe.mockResolvedValue({ drill_id: 'drill-1', home_safe: true, changed: false });

    const res = await PATCH(bodyRequest('PATCH', { drill_id: 'drill-1', home_safe: true }));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, organization_id: 'org-1', drill_id: 'drill-1', home_safe: true });
    expect(mockAudit).not.toHaveBeenCalled();
  });

  it.each<PilotRole>(['parent', 'athlete', 'volunteer', 'staff', 'board', 'platform_owner'])(
    'refuses a %s with 403 and writes nothing',
    async (role) => {
      mockRequirePrincipal.mockResolvedValue(principal({ role }));

      const res = await PATCH(bodyRequest('PATCH', { drill_id: 'drill-1', home_safe: true }));

      expect(res.status).toBe(403);
      expect(mockSetHomeSafe).not.toHaveBeenCalled();
      expect(mockAudit).not.toHaveBeenCalled();
    },
  );

  it.each<Record<string, unknown>>([
    { home_safe: 'yes' },
    { home_safe: null },
    { home_safe: true, active: false },
    { home_safe: true, name: 'Renamed' },
    { home_safe: true, cues: ['A cue'] },
    { home_safe: true, reinstate: true },
  ])('refuses %j with 400 and writes nothing', async (extra) => {
    mockRequirePrincipal.mockResolvedValue(principal());

    const res = await PATCH(bodyRequest('PATCH', { drill_id: 'drill-1', ...extra }));

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Unsupported home_safe: send drill_id and home_safe: true or false only' });
    expect(mockSetHomeSafe).not.toHaveBeenCalled();
    expect(mockUpdateDrill).not.toHaveBeenCalled();
    expect(mockReinstate).not.toHaveBeenCalled();
    expect(mockAudit).not.toHaveBeenCalled();
  });

  it('answers 404 for a drill not in this gym, and audits nothing', async () => {
    mockRequirePrincipal.mockResolvedValue(principal());
    mockSetHomeSafe.mockRejectedValue(new NotFoundError('Not found'));

    const res = await PATCH(bodyRequest('PATCH', { drill_id: 'drill-of-another-gym', home_safe: true }));

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'Not found' });
    expect(mockAudit).not.toHaveBeenCalled();
  });

  it('answers 409 for a drill the gym wrote itself, and audits nothing', async () => {
    mockRequirePrincipal.mockResolvedValue(principal());
    mockSetHomeSafe.mockRejectedValue(
      new ConflictError('Only a drill adopted from the library can be shown to families.', 'HOME_SAFE_NEEDS_LIBRARY_DRILL'),
    );

    const res = await PATCH(bodyRequest('PATCH', { drill_id: 'drill-1', home_safe: true }));

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error: 'Only a drill adopted from the library can be shown to families.',
      code: 'HOME_SAFE_NEEDS_LIBRARY_DRILL',
    });
    expect(mockAudit).not.toHaveBeenCalled();
  });
});

describe('GET says which drills a new assignment would refuse for a missing cue (UI walk U-02)', () => {
  test("marked by the server's own rule: no cue and not conditioning", async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'coach' }));
    mockListDrills.mockResolvedValueOnce([
      drill({ drill_id: 'd-cued' }),
      drill({ drill_id: 'd-bare', cues: [] }),
      drill({ drill_id: 'd-cond', cues: [], category: 'conditioning' }),
    ]);

    const body = await (await GET(getRequest())).json();

    expect(body.items.map((item: { drill_id: string; needs_cue?: true }) => [item.drill_id, item.needs_cue ?? false]))
      .toEqual([['d-cued', false], ['d-bare', true], ['d-cond', false]]);
  });

  test("an adopted drill follows its reference drill's discipline, not its own category", async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'coach' }));
    mockListDrills.mockResolvedValueOnce([
      drill({ drill_id: 'd-ref-boxing', cues: [], category: 'conditioning', reference_drill_id: 'ref-boxing' }),
      drill({ drill_id: 'd-ref-cond', cues: [], category: 'footwork', reference_drill_id: 'ref-cond' }),
    ]);
    const disciplines: Record<string, string> = { 'ref-boxing': 'boxing', 'ref-cond': 'conditioning' };
    (queryOne as jest.Mock).mockImplementation(async (_sql: string, values: string[]) => ({ discipline: disciplines[values[1]] }));

    const body = await (await GET(getRequest())).json();
    (queryOne as jest.Mock).mockReset();

    expect(body.items.map((item: { drill_id: string; needs_cue?: true }) => [item.drill_id, item.needs_cue ?? false]))
      .toEqual([['d-ref-boxing', true], ['d-ref-cond', false]]);
  });

  test.each<PilotRole>(['parent', 'volunteer', 'staff', 'platform_owner'])(
    '%s cannot assign, so gets the items as listed with no needs_cue key',
    async (role) => {
      const listed = drill({ drill_id: 'd-bare', cues: [], reference_drill_id: 'ref-boxing' });
      mockRequirePrincipal.mockResolvedValueOnce(principal({ role }));
      mockListDrills.mockResolvedValueOnce([listed]);

      const body = await (await GET(getRequest())).json();

      expect(body.items).toStrictEqual([listed]);
      expect(body.items[0]).not.toHaveProperty('needs_cue');
    },
  );

  test.each<PilotRole>(['coach', 'admin', 'organization_admin'])('%s can assign, so is told needs_cue', async (role) => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role }));
    mockListDrills.mockResolvedValueOnce([drill({ drill_id: 'd-bare', cues: [] })]);

    const body = await (await GET(getRequest())).json();

    expect(body.items[0].needs_cue).toBe(true);
  });
});
