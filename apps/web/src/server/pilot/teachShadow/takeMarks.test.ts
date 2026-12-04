// Unit tests for takeMarks.ts (lane PUNCH-1, PR 1b): the pure parts (the boxer
// label, the fixed angle list, the frame-size bound, the input rules) and the
// tolerant read, with the database stubbed. The SQL itself is exercised against
// a real database in teachShadowTakeMarks.pg.test.ts.

import { query, withTransaction } from '../db';
import type { PilotPrincipal } from '../auth';
import { ConflictError, NotFoundError, ValidationError } from '../errors';

import {
  CAMERA_ANGLES,
  CAMERA_HEIGHTS,
  MAX_FRAME_PX,
  boxerGroupLabel,
  createBoxerGroup,
  isCameraAngle,
  isCameraHeight,
  isFrameSide,
  isSyncCueMs,
  listBoxerGroups,
  readFileFacts,
  readTakeMarks,
  setFileMarks,
  setTakeMarks,
} from './takeMarks';

jest.mock('../db', () => ({ query: jest.fn(), queryOne: jest.fn(), withTransaction: jest.fn() }));
jest.mock('../audit', () => ({ writePilotAuditEvent: jest.fn() }));

const mockQuery = query as jest.Mock;
const mockWithTransaction = withTransaction as jest.Mock;

afterEach(() => {
  jest.clearAllMocks();
});

const coach: PilotPrincipal = {
  accountId: 'coach-1',
  role: 'coach',
  organizationId: 'org-1',
  athleteId: null,
  sessionToken: 'token',
  authProvider: 'microsoft',
};

describe('createBoxerGroup', () => {
  test('gives up after 20 lost races with a 409 the coach can read, and never loops on', async () => {
    const clientQuery = jest.fn(async () => ({ rows: [] }));
    mockWithTransaction.mockImplementationOnce(async (work: (client: unknown) => Promise<unknown>) => work({ query: clientQuery }));
    const refusal = createBoxerGroup(coach);
    await expect(refusal).rejects.toBeInstanceOf(ConflictError);
    await expect(refusal).rejects.toThrow('Could not add a boxer: too many were added at once. Try again.');
    expect(clientQuery).toHaveBeenCalledTimes(20);
  });
});

describe('boxerGroupLabel', () => {
  test.each([
    [1, 'Boxer A'],
    [2, 'Boxer B'],
    [26, 'Boxer Z'],
    [27, 'Boxer AA'],
    [28, 'Boxer AB'],
    [52, 'Boxer AZ'],
    [53, 'Boxer BA'],
    [702, 'Boxer ZZ'],
    [703, 'Boxer AAA'],
  ])('%i reads as %s', (groupNumber, label) => {
    expect(boxerGroupLabel(groupNumber)).toBe(label);
  });

  test('never shows a digit, so it cannot be read as Fighter 1 or Fighter 2', () => {
    for (let n = 1; n <= 2000; n += 1) expect(boxerGroupLabel(n)).toMatch(/^Boxer [A-Z]+$/);
  });

  test('two numbers never share a label', () => {
    const seen = new Set<string>();
    for (let n = 1; n <= 2000; n += 1) seen.add(boxerGroupLabel(n));
    expect(seen.size).toBe(2000);
  });

  test.each([0, -1, 1.5, Number.NaN])('refuses %p', (bad) => {
    expect(() => boxerGroupLabel(bad)).toThrow(RangeError);
  });
});

describe('the fixed lists', () => {
  test('the six angles, in the order App Overwatch approved (Q1 A)', () => {
    expect(CAMERA_ANGLES).toEqual(['front', 'front_45', 'side', 'rear_45', 'rear', 'overhead']);
    for (const angle of CAMERA_ANGLES) expect(isCameraAngle(angle)).toBe(true);
    for (const bad of ['diagonal', 'Front', 'front ', '', null, undefined, 1, {}]) expect(isCameraAngle(bad)).toBe(false);
  });

  test('the five heights, as the database holds them', () => {
    expect(CAMERA_HEIGHTS).toEqual(['floor', 'waist', 'chest', 'head', 'above_head']);
    for (const height of CAMERA_HEIGHTS) expect(isCameraHeight(height)).toBe(true);
    for (const bad of ['knee', 'Head', 'overhead', '', null, 150]) expect(isCameraHeight(bad)).toBe(false);
  });

  test('a sync cue is a whole number of milliseconds above 0: 0 never means not marked', () => {
    for (const ok of [1, 33, 1500, 2_147_483_647]) expect(isSyncCueMs(ok)).toBe(true);
    for (const bad of [0, -1, 1.5, 2_147_483_648, Number.NaN, '1500', null, undefined]) expect(isSyncCueMs(bad)).toBe(false);
  });

  test('a frame side is a whole number of pixels from 1 to 16384', () => {
    expect(MAX_FRAME_PX).toBe(16384);
    for (const ok of [1, 360, 1080, 1920, 16384]) expect(isFrameSide(ok)).toBe(true);
    for (const bad of [0, -1, 16385, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '1080', null, undefined]) {
      expect(isFrameSide(bad)).toBe(false);
    }
  });
});

const NOTHING_SHOWN = { fighter1BoxerGroupId: null, fighter2BoxerGroupId: null, adultsOnlyConfirmed: false };

describe('before the database is updated, every read answers not_applied', () => {
  test.each(['42703', '42P01'])('a missing column or table (%s) reads as not_applied', async (code) => {
    mockQuery.mockRejectedValue(Object.assign(new Error('missing'), { code }));
    await expect(listBoxerGroups('org-1')).resolves.toBe('not_applied');
    await expect(readTakeMarks('org-1', ['take-1'])).resolves.toBe('not_applied');
    await expect(readFileFacts('org-1', ['vid-1'])).resolves.toBe('not_applied');
  });

  // 42501 (permission denied), 42601 (syntax) and 42883 (no such function) share 42703's class: only the two "missing" codes mean not applied.
  test.each(['08006', '42501', '42601', '42883'])('any other database error (%s) is thrown, not hidden', async (code) => {
    mockQuery.mockRejectedValue(Object.assign(new Error('database refused'), { code }));
    await expect(listBoxerGroups('org-1')).rejects.toThrow('database refused');
    await expect(readTakeMarks('org-1', ['take-1'])).rejects.toThrow('database refused');
    await expect(readFileFacts('org-1', ['vid-1'])).rejects.toThrow('database refused');
  });

  test('a write in that window answers not_applied, and the error is not swallowed otherwise', async () => {
    mockWithTransaction.mockRejectedValueOnce(Object.assign(new Error('missing'), { code: '42703' }));
    await expect(
      setTakeMarks({ principal: coach, captureTakeId: 'take-1', fighter1BoxerGroupId: null, fighter2BoxerGroupId: null, adultsOnly: false, shown: NOTHING_SHOWN }),
    ).resolves.toBe('not_applied');
    mockWithTransaction.mockRejectedValueOnce(Object.assign(new Error('missing'), { code: '42P01' }));
    await expect(setFileMarks({ principal: coach, videoSessionId: 'vid-1', changes: { cameraAngle: 'side' } })).resolves.toBe('not_applied');
    mockWithTransaction.mockRejectedValueOnce(new NotFoundError('Not found'));
    await expect(setFileMarks({ principal: coach, videoSessionId: 'vid-1', changes: { cameraAngle: 'side' } })).rejects.toBeInstanceOf(NotFoundError);
  });

  test('no read is made for an empty list', async () => {
    await expect(readTakeMarks('org-1', [])).resolves.toEqual(new Map());
    await expect(readFileFacts('org-1', [])).resolves.toEqual(new Map());
    expect(mockQuery).not.toHaveBeenCalled();
  });
});

describe('the input rules, checked before anything is read or written', () => {
  // adultsOnly is passed through as given (no default), so an undefined really reaches the module.
  const marks = (fighter1: unknown, fighter2: unknown, ...rest: [unknown?]) =>
    setTakeMarks({
      principal: coach,
      captureTakeId: 'take-1',
      fighter1BoxerGroupId: fighter1 as string | null,
      fighter2BoxerGroupId: fighter2 as string | null,
      adultsOnly: (rest.length === 0 ? false : rest[0]) as boolean,
      shown: NOTHING_SHOWN,
    });
  const BOXER = '00000000-0000-4000-8000-000000000001';

  test.each([
    ['no screen state', undefined],
    ['null', null],
    ['a confirmation that is not true or false', { ...NOTHING_SHOWN, adultsOnlyConfirmed: 'yes' }],
    ['a boxer that is a number', { ...NOTHING_SHOWN, fighter1BoxerGroupId: 7 }],
    // No stored boxer has these shapes, and a NUL byte would reach the database as 22021, a 500 (1c review A).
    ['a Fighter 1 with a NUL byte', { ...NOTHING_SHOWN, fighter1BoxerGroupId: '\u0000' }],
    ['a Fighter 2 that is not a boxer id', { ...NOTHING_SHOWN, fighter2BoxerGroupId: 'Boxer A' }],
  ])('a take save with %s for what the screen showed is refused', async (_label, shown) => {
    await expect(
      setTakeMarks({ principal: coach, captureTakeId: 'take-1', fighter1BoxerGroupId: null, fighter2BoxerGroupId: null, adultsOnly: false, shown: shown as never }),
    ).rejects.toBeInstanceOf(ValidationError);
    expect(mockWithTransaction).not.toHaveBeenCalled();
  });

  test.each([
    ['a take id with a NUL byte', 'take-1\u0000', BOXER],
    ['a take id over 200 characters', 't'.repeat(201), BOXER],
    ['an empty take id', '', BOXER],
    ['a boxer id that is not a UUID', 'take-1', 'g-1'],
    ['a boxer id in capitals', 'take-1', BOXER.toUpperCase().replace('0001', '000A')],
  ])('%s is not found, before anything is read', async (_label, captureTakeId, fighter1) => {
    await expect(
      setTakeMarks({ principal: coach, captureTakeId, fighter1BoxerGroupId: fighter1, fighter2BoxerGroupId: null, adultsOnly: false, shown: NOTHING_SHOWN }),
    ).rejects.toBeInstanceOf(NotFoundError);
    expect(mockWithTransaction).not.toHaveBeenCalled();
  });

  test('a file id no row can have is not found, before anything is read', async () => {
    await expect(setFileMarks({ principal: coach, videoSessionId: 'vid-1\u0007', changes: { cameraAngle: 'side' } })).rejects.toBeInstanceOf(NotFoundError);
    expect(mockWithTransaction).not.toHaveBeenCalled();
  });

  test.each([
    ['Fighter 2 without Fighter 1', null, 'g-2'],
    ['the same boxer twice', 'g-1', 'g-1'],
    ['a number for a boxer', 7, null],
    ['an empty id', '', null],
    ['an object for a boxer', null, { id: 'g-2' }],
  ])('%s is refused', async (_label, fighter1, fighter2) => {
    await expect(marks(fighter1, fighter2)).rejects.toBeInstanceOf(ValidationError);
    expect(mockWithTransaction).not.toHaveBeenCalled();
  });

  test.each([['yes'], [1], [null], [undefined]])('adults only must be true or false, not %p', async (adultsOnly) => {
    await expect(marks('g-1', null, adultsOnly)).rejects.toBeInstanceOf(ValidationError);
    expect(mockWithTransaction).not.toHaveBeenCalled();
  });

  test.each([
    ['an angle off the list', { cameraAngle: 'diagonal' }],
    ['a height off the list', { cameraHeight: 'knee' }],
    ['a sync cue at 0', { syncCueMs: 0 }],
    ['a sync cue in seconds with a fraction', { syncCueMs: 1.5 }],
    ['an unknown mark', { cameraView: 'by the ropes' }],
    ['nothing at all', {}],
  ])('a file mark write with %s is refused', async (_label, changes) => {
    await expect(setFileMarks({ principal: coach, videoSessionId: 'vid-1', changes: changes as never })).rejects.toBeInstanceOf(ValidationError);
    expect(mockWithTransaction).not.toHaveBeenCalled();
  });
});
