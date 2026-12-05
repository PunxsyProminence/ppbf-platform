import type { NextRequest } from 'next/server';

import { writePilotAuditEvent } from '@/src/server/pilot/audit';
import { resolveLabellingPrincipal, resolvePrincipal } from '@/src/server/pilot/auth';
import { listAdjudicationsForClip } from '@/src/server/pilot/calibration/adjudication';
import {
  listAnnotationEvents,
  listAnnotationSetsForClip,
} from '@/src/server/pilot/calibration/annotations';
import { BODY_POINTS_BY_VERSION, BOXING_ONTOLOGY_VERSION_0_4 } from '@/src/server/pilot/calibration/ontology';
import {
  getCalibrationProject,
  listCalibrationClips,
} from '@/src/server/pilot/calibration/projects';
import { query, queryOne, withTransaction } from '@/src/server/pilot/db';
import { requirePrincipal } from '@/src/server/pilot/http';

import { GET, runtime } from './route';

/**
 * BODY-POINT AGREEMENT, AT THE WIRE (lane PUNCH-1, item 5).
 *
 * Only the session and the data layer are mocked: the set, event, clip and
 * adjudication reads, and the one transaction listBodyDataForSet opens. The
 * loader in bodyPoints.ts, the QA report's choosePair, comparison.ts, the
 * read model and access.ts's role check run for real, so "which readings are
 * paired" and "nothing identifying leaves" are asserted on what the real code
 * produced from rows that carry ids.
 */

jest.mock('@/src/server/pilot/calibration/annotations', () => {
  const actual = jest.requireActual('@/src/server/pilot/calibration/annotations');
  return { ...actual, listAnnotationSetsForClip: jest.fn(), listAnnotationEvents: jest.fn() };
});
jest.mock('@/src/server/pilot/calibration/adjudication', () => ({
  listAdjudicationsForClip: jest.fn(),
}));
jest.mock('@/src/server/pilot/calibration/projects', () => {
  const actual = jest.requireActual('@/src/server/pilot/calibration/projects');
  return { ...actual, getCalibrationProject: jest.fn(), listCalibrationClips: jest.fn() };
});
jest.mock('@/src/server/pilot/db', () => {
  const actual = jest.requireActual('@/src/server/pilot/db');
  const unexpected = jest.fn(async () => { throw new Error('test: no other query is expected'); });
  return { ...actual, query: unexpected, queryOne: unexpected, withTransaction: jest.fn() };
});
jest.mock('@/src/server/pilot/audit', () => ({
  writePilotAuditEvent: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn() };
});
// The labelling-session test at the end runs the real gate over these.
jest.mock('@/src/server/pilot/auth', () => ({
  ...jest.requireActual('@/src/server/pilot/auth'),
  resolvePrincipal: jest.fn(),
  resolveLabellingPrincipal: jest.fn(),
}));

const mockPrincipal = requirePrincipal as jest.Mock;
const mockResolve = resolvePrincipal as jest.Mock;
const mockResolveLabelling = resolveLabellingPrincipal as jest.Mock;
const realGates = jest.requireActual<typeof import('@/src/server/pilot/http')>('@/src/server/pilot/http');
const mockProject = getCalibrationProject as jest.Mock;
const mockClips = listCalibrationClips as jest.Mock;
const mockSets = listAnnotationSetsForClip as jest.Mock;
const mockEvents = listAnnotationEvents as jest.Mock;
const mockAdjudications = listAdjudicationsForClip as jest.Mock;
const mockTransaction = withTransaction as jest.Mock;

const ORG = 'org-1';
const PROJECT = 'proj-1';
const V = BOXING_ONTOLOGY_VERSION_0_4;
const POINTS = BODY_POINTS_BY_VERSION[V];

const COACH = { accountId: 'acct-coach-a', role: 'coach', organizationId: ORG };
const ADMIN = { accountId: 'acct-admin', role: 'organization_admin', organizationId: ORG };
const LEGACY_ADMIN = { accountId: 'acct-admin-old', role: 'admin', organizationId: ORG };

interface Reading {
  set: Record<string, unknown> & { annotation_set_id: string; calibration_clip_id: string };
  event: Record<string, unknown>;
  moments: Record<string, unknown>[];
  points: Record<string, unknown>[];
}

/** The data layer's rows, by set and by clip. */
let readings: Map<string, Reading>;
let clipSets: Map<string, string[]>;
/** Every set whose body data the transaction was asked for. */
let bodyReads: string[];

/** One reading of one clip: a punch from 1000 to 1400 ms, its three moments
 * on a 1000 x 1000 frame, every point placed (neck to mid-hip 400 px), each
 * moved right by dx. */
function reading(
  clip: string,
  who: string,
  pass: number,
  options: { status?: string; version?: string; dx?: number; submittedAt?: string } = {},
): Reading {
  const { status = 'submitted', version = V, dx = 0, submittedAt = '2026-12-01T01:00:00.000Z' } = options;
  const setId = `${clip}-set-${who}-pass${pass}`;
  const eventId = `${setId}-evt`;
  const set = {
    organization_id: ORG,
    annotation_set_id: setId,
    calibration_clip_id: clip,
    annotator_account_id: `acct-coach-${who}`,
    ontology_version: version,
    status,
    pass_number: pass,
    created_at: '2026-12-01T00:00:00.000Z',
    submitted_at: status === 'submitted' ? submittedAt : null,
  };
  const event = {
    organization_id: ORG,
    event_id: eventId,
    annotation_set_id: setId,
    calibration_clip_id: clip,
    clip_start_ms: 0,
    clip_end_ms: 12_000,
    event_class: 'punch',
    actor_track: 'red',
    opponent_track: 'blue',
    start_ms: 1_000,
    end_ms: 1_400,
    contact_ms: null,
    peak_ms: null,
    physical_hand: 'left',
    hand_role: 'lead',
    stance: 'orthodox',
    punch_type: 'lead_straight',
    target_zone: 'head',
    contact_result: 'clean_target_contact',
    contact_zone: 'head',
    defense_type: null,
    visibility: 'clear',
    certainty: 'clear',
    combination_group: null,
    sequence_order: null,
    counter_against_event_id: null,
    defends_against_event_id: null,
    received_from_event_id: null,
    created_at: '2026-12-01T00:30:00.000Z',
  };
  const moments = (['start', 'middle', 'end'] as const).map((slot) => ({
    organization_id: ORG,
    body_moment_id: `${setId}-moment-${slot}`,
    annotation_set_id: setId,
    calibration_clip_id: clip,
    event_id: eventId,
    event_start_ms: 1_000,
    event_end_ms: 1_400,
    moment_slot: slot,
    moment_kind: slot === 'middle' ? 'contact' : slot,
    observation_ms: { start: 1_000, middle: 1_200, end: 1_400 }[slot],
    lead_side: 'orthodox',
    guard_type: 'usa_boxing__high_double_guard',
    source_frame_width_px: 1000,
    source_frame_height_px: 1000,
    created_at: '2026-12-01T00:40:00.000Z',
  }));
  const y = (code: string) => (code === 'neck' ? 0.2 : code === 'mid_hip' ? 0.6 : 0.5);
  const points = moments.flatMap((moment) => POINTS.map((code) => ({
    organization_id: ORG,
    body_point_id: `${moment.body_moment_id}-${code}`,
    annotation_set_id: setId,
    body_moment_id: moment.body_moment_id,
    point_code: code,
    state: 'placed',
    x_norm: 0.5 + dx,
    y_norm: y(code),
    created_at: '2026-12-01T00:45:00.000Z',
    updated_at: '2026-12-01T00:45:00.000Z',
  })));
  return { set, event, moments, points };
}

/** A study whose clips hold the given readings. */
function stage(clips: Record<string, Reading[]>, options: { version?: string; adjudications?: Record<string, unknown[]> } = {}) {
  readings = new Map();
  clipSets = new Map();
  for (const [clip, list] of Object.entries(clips)) {
    clipSets.set(clip, list.map((one) => one.set.annotation_set_id));
    for (const one of list) readings.set(one.set.annotation_set_id, one);
  }
  mockProject.mockResolvedValue({
    organization_id: ORG,
    calibration_project_id: PROJECT,
    name: 'Jab study',
    ontology_version: options.version ?? V,
  });
  mockClips.mockResolvedValue(Object.keys(clips).map((clip) => ({
    calibration_clip_id: clip,
    athlete_id: 'ath-under-study',
    video_session_id: 'vid-under-study',
  })));
  mockSets.mockImplementation(async (_org: string, clip: string) =>
    (clipSets.get(clip) ?? []).map((id) => readings.get(id)!.set));
  mockEvents.mockImplementation(async (_org: string, setId: string) => [readings.get(setId)!.event]);
  mockAdjudications.mockImplementation(async (_org: string, clip: string) => options.adjudications?.[clip] ?? []);
}

function request(search = `calibration_project_id=${PROJECT}`): NextRequest {
  return new Request(`http://localhost/api/pilot/calibration/body-points/agreement?${search}`) as NextRequest;
}

async function read(principal: Record<string, string> = COACH, search?: string) {
  mockPrincipal.mockResolvedValue(principal);
  const response = await GET(request(search));
  return { response, body: await response.json() };
}

/** The usual clip: two coaches' first passes and coach a's blind re-mark. */
const usualClip = (clip: string) => [
  reading(clip, 'a', 1),
  reading(clip, 'b', 1, { dx: 0.01 }),
  reading(clip, 'a', 2),
];

const compared = (body: { agreement: { kinds: Record<string, { clipsCompared: number }> } }) => ({
  two: body.agreement.kinds.two_coaches.clipsCompared,
  same: body.agreement.kinds.same_coach_remarked.clipsCompared,
});

beforeEach(() => {
  jest.clearAllMocks();
  bodyReads = [];
  mockTransaction.mockImplementation(async (fn: (client: unknown) => unknown) => fn({
    query: async (sql: string, params: unknown[]) => {
      const setId = params[1] as string;
      const one = readings.get(setId);
      if (sql.includes('from pilot.calibration_annotation_sets')) {
        bodyReads.push(setId);
        return { rows: one ? [{ ontology_version: one.set.ontology_version }] : [] };
      }
      if (sql.includes('from pilot.calibration_body_moments')) return { rows: one?.moments ?? [] };
      if (sql.includes('from pilot.calibration_body_points')) return { rows: one?.points ?? [] };
      if (sql.includes('from pilot.calibration_event_stance_labels')) return { rows: [] };
      throw new Error(`test: unexpected SQL ${sql}`);
    },
  }));
});

describe('GET /api/pilot/calibration/body-points/agreement: who may read it', () => {
  test.each([
    ['parent'], ['athlete'], ['board'], ['volunteer'], ['staff'], ['platform_owner'],
  ])('refuses a %s before anything is read', async (role) => {
    stage({ 'clip-1': usualClip('clip-1') });

    const { response } = await read({ accountId: 'acct-x', role, organizationId: ORG });

    expect(response.status).toBe(403);
    expect(mockProject).not.toHaveBeenCalled();
    expect(mockSets).not.toHaveBeenCalled();
    expect(mockTransaction).not.toHaveBeenCalled();
  });

  test('refuses a request with no session', async () => {
    mockPrincipal.mockRejectedValue(new Error('Unauthorized'));

    const response = await GET(request());

    expect(response.status).toBe(401);
    expect(mockProject).not.toHaveBeenCalled();
  });

  test('a coach, an organization admin and a legacy admin read the same answer, private and unstored', async () => {
    stage({ 'clip-1': usualClip('clip-1') });

    const answers = [];
    for (const principal of [COACH, ADMIN, LEGACY_ADMIN]) {
      const { response, body } = await read(principal);
      expect(response.status).toBe(200);
      expect(response.headers.get('Cache-Control')).toBe('private, no-store, max-age=0');
      answers.push(body);
    }
    expect(answers[1]).toStrictEqual(answers[0]);
    expect(answers[2]).toStrictEqual(answers[0]);
    expect(answers[0]).toMatchObject({ ok: true, project_name: 'Jab study', ontology_version: V });
    expect(writePilotAuditEvent).not.toHaveBeenCalled();
  });
});

describe('the study asked for', () => {
  test.each([
    ['no calibration_project_id', ''],
    ['a blank one', 'calibration_project_id=%20%20'],
  ])('%s is a 400, and nothing is read', async (_label, search) => {
    stage({ 'clip-1': usualClip('clip-1') });

    const { response, body } = await read(COACH, search);

    expect(response.status).toBe(400);
    expect(body.error).toMatch(/^Missing calibration_project_id/);
    expect(mockProject).not.toHaveBeenCalled();
  });

  test('the organization is the session\'s, never the caller\'s; a study it does not have is a 404', async () => {
    stage({ 'clip-1': usualClip('clip-1') });
    mockProject.mockResolvedValue(null);

    const { response, body } = await read(COACH, `calibration_project_id=${PROJECT}&organization_id=org-2`);

    expect(response.status).toBe(404);
    expect(body.error).toMatch(/^Not found/);
    expect(mockProject).toHaveBeenCalledWith(ORG, PROJECT);
    expect(mockSets).not.toHaveBeenCalled();
  });

  test('a study whose vocabulary has no body points answers with no agreement, and reads no clip', async () => {
    stage({ 'clip-1': usualClip('clip-1') }, { version: 'boxing-ontology-0.1' });

    const { response, body } = await read();

    expect(response.status).toBe(200);
    expect(body).toStrictEqual({ ok: true, project_name: 'Jab study', ontology_version: 'boxing-ontology-0.1', agreement: null });
    expect(mockClips).not.toHaveBeenCalled();
    expect(mockTransaction).not.toHaveBeenCalled();
  });
});

describe('which readings are paired', () => {
  test('two coaches\' first passes and one coach\'s re-mark land apart, each measured on its own', async () => {
    stage({ 'clip-1': usualClip('clip-1') });

    const { body } = await read();

    expect(compared(body)).toEqual({ two: 1, same: 1 });
    const cell = (kind: string) => body.agreement.kinds[kind].cells.find(
      (row: { momentSlot: string; pointCode: string }) => row.momentSlot === 'middle' && row.pointCode === 'left_glove',
    );
    // One clip is below the minimum: counts leave, the error figures do not.
    expect(cell('two_coaches')).toMatchObject({ measured: 1, clipsMeasured: 1, medianError: null, p90Error: null });
    expect(cell('same_coach_remarked')).toMatchObject({ measured: 1, clipsMeasured: 1, medianError: null, p90Error: null });
    expect(body.agreement.minimumClips).toBe(5);
  });

  test('a first pass read in both kinds of pair is read once', async () => {
    stage({ 'clip-1': usualClip('clip-1') });

    await read();

    expect(mockEvents.mock.calls.map(([, setId]) => setId).sort()).toEqual([
      'clip-1-set-a-pass1', 'clip-1-set-a-pass2', 'clip-1-set-b-pass1',
    ]);
    expect([...bodyReads].sort()).toEqual(['clip-1-set-a-pass1', 'clip-1-set-a-pass2', 'clip-1-set-b-pass1']);
  });

  test('the re-mark is the latest pass by number, whatever the list order: pass 1 against pass 3, not pass 2', async () => {
    stage({ 'clip-1': [
      reading('clip-1', 'a', 1),
      reading('clip-1', 'a', 3),
      reading('clip-1', 'a', 2, { dx: 0.02 }),
    ] });

    const { body } = await read();

    expect(compared(body)).toEqual({ two: 0, same: 1 });
    expect([...bodyReads].sort()).toEqual(['clip-1-set-a-pass1', 'clip-1-set-a-pass3']);
  });

  test('three first passes with no recorded choice pair nothing for two coaches, as the QA report', async () => {
    stage({ 'clip-1': [reading('clip-1', 'a', 1), reading('clip-1', 'b', 1), reading('clip-1', 'c', 1)] });

    const { body } = await read();

    expect(compared(body)).toEqual({ two: 0, same: 0 });
    expect(bodyReads).toEqual([]);
  });

  test('three first passes with an adjudication after the last pair the two it names', async () => {
    stage(
      { 'clip-1': [reading('clip-1', 'a', 1), reading('clip-1', 'b', 1), reading('clip-1', 'c', 1)] },
      { adjudications: { 'clip-1': [{
        annotation_set_id_a: 'clip-1-set-a-pass1',
        annotation_set_id_b: 'clip-1-set-c-pass1',
        adjudicated_at: '2026-12-02T00:00:00.000Z',
      }] } },
    );

    const { body } = await read();

    expect(compared(body)).toEqual({ two: 1, same: 0 });
    expect([...bodyReads].sort()).toEqual(['clip-1-set-a-pass1', 'clip-1-set-c-pass1']);
  });

  test('pairs read under another vocabulary than the study\'s are left out, not refused', async () => {
    stage({
      'clip-1': usualClip('clip-1'),
      'clip-old': [
        reading('clip-old', 'a', 1, { version: 'boxing-ontology-0.3' }),
        reading('clip-old', 'b', 1, { version: 'boxing-ontology-0.3' }),
        reading('clip-old', 'a', 2, { version: 'boxing-ontology-0.3' }),
      ],
    });

    const { response, body } = await read();

    expect(response.status).toBe(200);
    expect(compared(body)).toEqual({ two: 1, same: 1 });
    expect(bodyReads.filter((id) => id.startsWith('clip-old'))).toEqual([]);
  });

  test('a two-coach pair with one reading under another vocabulary is left out, either way round', async () => {
    stage({
      'clip-x': [reading('clip-x', 'a', 1), reading('clip-x', 'b', 1, { version: 'boxing-ontology-0.3' })],
      'clip-y': [reading('clip-y', 'a', 1, { version: 'boxing-ontology-0.3' }), reading('clip-y', 'b', 1)],
    });

    const { response, body } = await read();

    expect(response.status).toBe(200);
    expect(compared(body)).toEqual({ two: 0, same: 0 });
    expect(bodyReads).toEqual([]);
  });

  test('a re-mark under another vocabulary than its pass 1 is left out, either way round', async () => {
    // The database refuses this (a later pass opens in its pass's vocabulary,
    // annotations.ts); the loader's own check is pinned all the same.
    stage({
      'clip-x': [reading('clip-x', 'a', 1), reading('clip-x', 'a', 2, { version: 'boxing-ontology-0.3' })],
      'clip-y': [reading('clip-y', 'a', 1, { version: 'boxing-ontology-0.3' }), reading('clip-y', 'a', 2)],
    });

    const { response, body } = await read();

    expect(response.status).toBe(200);
    expect(compared(body)).toEqual({ two: 0, same: 0 });
    expect(bodyReads).toEqual([]);
  });
});

// Blinding rules 1 and 2 (blinding.ts) read over EVERY pass, as
// resolveAdjudicationEligibility reads them: one reading in progress on a clip
// leaves the whole clip out of both kinds, and nothing on it is read.
describe('a clip with any reading in progress is not read at all', () => {
  const nothingReadOn = (clip: string) => {
    expect(bodyReads.filter((id) => id.startsWith(`${clip}-`))).toEqual([]);
    expect(mockEvents.mock.calls.map(([, setId]) => setId).filter((id) => id.startsWith(`${clip}-`))).toEqual([]);
    expect(mockAdjudications.mock.calls.map(([, clipId]) => clipId)).not.toContain(clip);
  };

  test('two first passes submitted and a third still marking: no pair, as the QA report', async () => {
    stage({ 'clip-1': [reading('clip-1', 'a', 1), reading('clip-1', 'b', 1), reading('clip-1', 'c', 1, { status: 'in_progress' })] });

    const { body } = await read();

    expect(compared(body)).toEqual({ two: 0, same: 0 });
    nothingReadOn('clip-1');
  });

  test('a pass 1 still open is never read, even beside a submitted later pass', async () => {
    stage({ 'clip-1': [reading('clip-1', 'a', 1, { status: 'in_progress' }), reading('clip-1', 'a', 2)] });

    const { response, body } = await read();

    expect(response.status).toBe(200);
    expect(compared(body)).toEqual({ two: 0, same: 0 });
    nothingReadOn('clip-1');
  });

  test('a second coach still marking: the first coach\'s re-mark is not shown either (rule 2)', async () => {
    stage({
      'clip-1': [reading('clip-1', 'a', 1), reading('clip-1', 'b', 1, { status: 'in_progress' }), reading('clip-1', 'a', 2)],
      'clip-2': usualClip('clip-2'),
    });

    const { body } = await read();

    expect(compared(body)).toEqual({ two: 1, same: 1 });
    nothingReadOn('clip-1');
    expect([...bodyReads].sort()).toEqual(['clip-2-set-a-pass1', 'clip-2-set-a-pass2', 'clip-2-set-b-pass1']);
  });

  test('a later pass still open: pass 1 is not compared with pass 2 while pass 3 is marked blind (rule 1)', async () => {
    stage({ 'clip-1': [
      reading('clip-1', 'a', 1),
      reading('clip-1', 'a', 2, { dx: 0.02 }),
      reading('clip-1', 'a', 3, { status: 'in_progress' }),
    ] });

    const { body } = await read();

    expect(compared(body)).toEqual({ two: 0, same: 0 });
    nothingReadOn('clip-1');
  });

  test('a re-mark still open: the two coaches\' first passes are not compared while one of them re-marks (rule 1)', async () => {
    stage({ 'clip-1': [
      reading('clip-1', 'a', 1),
      reading('clip-1', 'b', 1, { dx: 0.01 }),
      reading('clip-1', 'a', 2, { status: 'in_progress' }),
    ] });

    const { body } = await read();

    expect(compared(body)).toEqual({ two: 0, same: 0 });
    nothingReadOn('clip-1');
  });
});

describe('what leaves', () => {
  test('an unexpected failure is a 500 with no detail', async () => {
    stage({ 'clip-1': usualClip('clip-1') });
    mockClips.mockRejectedValue(new Error('connection terminated: postgres://user:secret@db'));
    const logged = jest.spyOn(console, 'error').mockImplementation(() => undefined);

    const { response, body } = await read();

    expect(response.status).toBe(500);
    expect(body).toEqual({ error: 'Internal server error' });
    // The log carries the error's class, not its message.
    expect(logged).toHaveBeenCalledWith('unhandled-route-error', { errorClass: 'Error' });
    logged.mockRestore();
  });

  test('the route runs on Node, where the database client runs', () => {
    expect(runtime).toBe('nodejs');
  });

  test('the answer is the listed fields and nothing else, at every level', async () => {
    stage({ 'clip-1': usualClip('clip-1') });

    const { body } = await read();

    const keys = (value: object) => Object.keys(value).sort();
    expect(keys(body)).toEqual(['agreement', 'ok', 'ontology_version', 'project_name']);
    expect(body).toMatchObject({ ok: true, project_name: 'Jab study', ontology_version: V });
    expect(keys(body.agreement)).toEqual(['kinds', 'matchingPolicyVersion', 'minimumClips', 'momentToleranceMs']);
    expect(keys(body.agreement.kinds)).toEqual(['same_coach_remarked', 'two_coaches']);
    for (const kind of Object.values(body.agreement.kinds) as Array<{ cells: object[] }>) {
      expect(keys(kind)).toEqual([
        'cells', 'clipsCompared', 'markedAtDifferentTimes', 'matchedEvents',
        'middleReadDifferently', 'momentsOnOneSideOnly', 'readingPairs',
      ]);
      expect(kind.cells.length).toBeGreaterThan(0);
      for (const cell of kind.cells) {
        expect(keys(cell)).toEqual([
          'agreedNotVisible', 'clipsMeasured', 'measured', 'medianError', 'momentSlot',
          'notMeasured', 'p90Error', 'pointCode', 'pointPairs', 'visibilityDisagreements',
        ]);
      }
    }
  });

  test('five clips: the error figures leave, and no set, event, moment, point, clip, account or athlete id does', async () => {
    const clips = Object.fromEntries(['c1', 'c2', 'c3', 'c4', 'c5'].map((clip) => [clip, usualClip(clip)]));
    stage(clips);

    const { body } = await read();

    expect(compared(body)).toEqual({ two: 5, same: 5 });
    const cell = (kind: string) => body.agreement.kinds[kind].cells.find(
      (row: { momentSlot: string; pointCode: string }) => row.momentSlot === 'end' && row.pointCode === 'solar_plexus',
    );
    // 0.01 of 1000 px over a 400 px body.
    expect(cell('two_coaches').medianError).toBeCloseTo(10 / 400, 10);
    expect(cell('same_coach_remarked').medianError).toBe(0);

    const wire = JSON.stringify(body);
    for (const one of [...readings.values()]) {
      for (const id of [
        one.set.annotation_set_id,
        String(one.set.annotator_account_id),
        String(one.event.event_id),
        ...one.moments.map((moment) => String(moment.body_moment_id)),
      ]) {
        expect(wire).not.toContain(id);
      }
    }
    for (const id of ['c1', 'c5', 'ath-under-study', 'vid-under-study', 'acct-coach']) {
      expect(wire).not.toContain(id);
    }
  });

  test('nothing is written and no other query runs', async () => {
    stage({ 'clip-1': usualClip('clip-1') });

    await read();

    expect(query).not.toHaveBeenCalled();
    expect(queryOne).not.toHaveBeenCalled();
    expect(writePilotAuditEvent).not.toHaveBeenCalled();
  });
});

/*
 * PUNCH-1 item 4 (PR 4a-2): the agreement read-out is not on the labelling
 * page's list, so a labelling session is refused here. The REAL
 * requirePrincipal runs over mocked resolvers: resolvePrincipal answers null for
 * a labelling session, which is auth.ts's default deny (proven against Postgres
 * in labellingMode.pg.test.ts), and the labelling resolver is never asked.
 */
describe('a labelling session', () => {
  test('is refused with 401 and nothing is read, while a full session of the same coach reads the answer', async () => {
    stage({ 'clip-1': usualClip('clip-1') });
    mockPrincipal.mockReset();
    mockPrincipal.mockImplementation(realGates.requirePrincipal);
    mockResolveLabelling.mockResolvedValue({
      ...COACH,
      signInMethod: 'labelling_pin',
      labellingModeId: '4a2d0000-0000-4000-8000-000000000001',
      expiresAt: new Date('2026-12-04T13:00:00.000Z'),
    });
    mockResolve.mockResolvedValueOnce(null);

    expect((await GET(request())).status).toBe(401);
    expect(mockProject).not.toHaveBeenCalled();
    expect(mockResolveLabelling).not.toHaveBeenCalled();

    mockResolve.mockResolvedValueOnce(COACH);
    expect((await GET(request())).status).toBe(200);
  });
});
