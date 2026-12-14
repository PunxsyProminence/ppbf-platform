import type { NextRequest } from 'next/server';

import { resolveLabellingPrincipal, resolvePrincipal } from '@/src/server/pilot/auth';
import { getAnnotationSet } from '@/src/server/pilot/calibration/annotations';
import { listBodyDataForSet, listMissingBodyData } from '@/src/server/pilot/calibration/bodyPoints';
import { VideoNotClippableError, assertVideoClippable, getCalibrationClip } from '@/src/server/pilot/calibration/projects';
import { requireLabellingPrincipal } from '@/src/server/pilot/http';

import { GET } from './route';

/**
 * The read of one annotator's own marks. Two things matter here: the set
 * reaching the module is the CALLER'S (another annotator's set is reported
 * absent and the module is never asked about it), and footage the platform
 * has withdrawn stops the read, as it stops the workspace GET.
 */

jest.mock('@/src/server/pilot/calibration/annotations', () => ({
  getAnnotationSet: jest.fn(),
  listAnnotationSetsForClip: jest.fn(),
}));

jest.mock('@/src/server/pilot/calibration/bodyPoints', () => ({
  listBodyDataForSet: jest.fn(),
  listMissingBodyData: jest.fn(),
}));

jest.mock('@/src/server/pilot/calibration/projects', () => {
  const actual = jest.requireActual('@/src/server/pilot/calibration/projects');
  return { ...actual, getCalibrationClip: jest.fn(), assertVideoClippable: jest.fn() };
});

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
const mockList = listBodyDataForSet as jest.Mock;
const mockMissing = listMissingBodyData as jest.Mock;
const mockGetClip = getCalibrationClip as jest.Mock;
const mockClippable = assertVideoClippable as jest.Mock;

const COACH = { accountId: 'coach-1', role: 'coach', organizationId: 'org-1' };
const OWN_SET = {
  organization_id: 'org-1',
  annotation_set_id: 'set-1',
  calibration_clip_id: 'clip-1',
  annotator_account_id: 'coach-1',
  superseded_by_later_pass: false,
  ontology_version: 'boxing-ontology-0.4',
  status: 'in_progress',
  submitted_at: null,
};

function get(setId?: string): NextRequest {
  const url = setId === undefined
    ? 'http://localhost/api/pilot/calibration/body-points'
    : `http://localhost/api/pilot/calibration/body-points?annotation_set_id=${setId}`;
  return new Request(url) as NextRequest;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockList.mockResolvedValue({ expected_points: ['nose'], moments: [{ body_moment_id: 'm1', points: [] }], stance_labels: [] });
  mockMissing.mockResolvedValue(['evt-1: stance type']);
  mockGetClip.mockResolvedValue({ organization_id: 'org-1', calibration_clip_id: 'clip-1', video_session_id: 'vid-1' });
  mockClippable.mockResolvedValue({ videoSessionId: 'vid-1', athleteId: null });
});

test.each(['in_progress', 'submitted'])('the caller\'s own %s set reads with its marks and what is still missing', async (status) => {
  mockPrincipal.mockResolvedValue(COACH);
  mockGetSet.mockResolvedValue({ ...OWN_SET, status });

  const response = await GET(get('set-1'));
  const body = await response.json();

  expect(response.status).toBe(200);
  expect(body.set.status).toBe(status);
  expect(body.expected_points).toEqual(['nose']);
  expect(body.moments).toHaveLength(1);
  expect(body.missing).toEqual(['evt-1: stance type']);
  expect(mockList).toHaveBeenCalledWith('org-1', 'set-1');
  expect(mockClippable).toHaveBeenCalledWith('org-1', 'vid-1');
  expect(response.headers.get('cache-control')).toContain('no-store');
});

test('footage that has left ready stops the read before the module is asked', async () => {
  mockPrincipal.mockResolvedValue(COACH);
  mockGetSet.mockResolvedValue(OWN_SET);
  mockClippable.mockRejectedValue(new VideoNotClippableError('Forbidden: video is not ready for clipping'));

  const response = await GET(get('set-1'));

  expect(response.status).toBe(403);
  expect(mockList).not.toHaveBeenCalled();
  expect(mockMissing).not.toHaveBeenCalled();
});

test('another annotator\'s set is absent, and the module is never asked', async () => {
  mockPrincipal.mockResolvedValue(COACH);
  mockGetSet.mockResolvedValue({ ...OWN_SET, annotator_account_id: 'coach-2' });

  const response = await GET(get('set-1'));
  const body = await response.json();

  expect(response.status).toBe(404);
  expect(body.error).not.toContain('Forbidden');
  expect(mockList).not.toHaveBeenCalled();
  expect(mockMissing).not.toHaveBeenCalled();
});

test('a set in another organization is absent', async () => {
  mockPrincipal.mockResolvedValue(COACH);
  mockGetSet.mockResolvedValue(null);

  const response = await GET(get('set-elsewhere'));

  expect(response.status).toBe(404);
  expect(mockGetSet).toHaveBeenCalledWith('org-1', 'set-elsewhere');
  expect(mockList).not.toHaveBeenCalled();
});

test.each(['athlete', 'parent', 'board', 'platform_owner', 'volunteer', 'staff'])('a %s cannot read any marks', async (role) => {
  mockPrincipal.mockResolvedValue({ ...COACH, role });

  const response = await GET(get('set-1'));

  expect(response.status).toBe(403);
  expect(mockGetSet).not.toHaveBeenCalled();
});

test('an organization admin reads their own set', async () => {
  mockPrincipal.mockResolvedValue({ ...COACH, role: 'organization_admin' });
  mockGetSet.mockResolvedValue(OWN_SET);

  const response = await GET(get('set-1'));

  expect(response.status).toBe(200);
});

test('no session is a 401', async () => {
  mockPrincipal.mockRejectedValue(new Error('Unauthorized'));

  const response = await GET(get('set-1'));

  expect(response.status).toBe(401);
});

test('a missing set id is a 400 naming it', async () => {
  mockPrincipal.mockResolvedValue(COACH);

  const response = await GET(get());
  const body = await response.json();

  expect(response.status).toBe(400);
  expect(body.error).toContain('annotation_set_id');
});

/*
 * PUNCH-1 item 4 (PR 4a-2): the labelling page reads marks here, so this GET
 * takes a labelling session. These run the REAL requireLabellingPrincipal over
 * mocked resolvers, as the labelling-mode route's suite does. That every other
 * gate refuses the session is auth.ts's default deny, proven against Postgres
 * in labellingMode.pg.test.ts.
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
    mockGetSet.mockResolvedValue(OWN_SET);
  });

  test.each([['a labelling session', LABELLING], ['a full session', FULL]])('%s reads its own set', async (_name, session) => {
    mockResolveLabelling.mockResolvedValue(session);

    const response = await GET(get('set-1'));

    expect(response.status).toBe(200);
    expect(mockList).toHaveBeenCalledWith('org-1', 'set-1');
    expect(mockResolve).not.toHaveBeenCalled();
  });

  test('the set is the current labeller\'s: the next labeller on the tablet finds it absent', async () => {
    mockResolveLabelling.mockResolvedValue({ ...LABELLING, accountId: 'coach-2' });

    expect((await GET(get('set-1'))).status).toBe(404);
    expect(mockList).not.toHaveBeenCalled();
  });

  test('requireAnnotator still holds: a labeller who is no longer a coach or admin is refused', async () => {
    mockResolveLabelling.mockResolvedValue({ ...LABELLING, role: 'volunteer' });

    expect((await GET(get('set-1'))).status).toBe(403);
    expect(mockGetSet).not.toHaveBeenCalled();
  });

  // requirePrincipal refused a full session that owes a PIN change; the
  // labelling gate must too, before the handler runs (review of 4a-2, B1).
  test('a full session that still owes a PIN change is refused before the handler runs', async () => {
    mockResolveLabelling.mockResolvedValue({ ...FULL, mustChangePin: true });

    const response = await GET(get('set-1'));

    expect(response.status).toBe(403);
    expect((await response.json()).error).toMatch(/PIN change required/);
    expect(mockGetSet).not.toHaveBeenCalled();
  });

  test('no session is the gate\'s 401', async () => {
    mockResolveLabelling.mockResolvedValue(null);

    expect((await GET(get('set-1'))).status).toBe(401);
    expect(mockGetSet).not.toHaveBeenCalled();
  });
});
