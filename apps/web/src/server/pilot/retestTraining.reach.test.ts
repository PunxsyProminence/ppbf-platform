// WHOSE REST MARKS THE RETEST READOUT SHOWS A COACH (COACHREACH-1 PR c; GO on
// #2609, Q2). The rest-marks list a coach reads is every live athlete of their
// gym since PR a; the readout's rest-marks part follows it. Its route already
// admits only a live athlete of the caller's gym, so 'not_on_roster' is left
// for an athlete deleted after that gate.

import { athleteIdsForCoach, type ActorIdentity } from './access';
import { organizationActionableRoster } from './coachAthleteRoster';
import { listRestMarks } from './restMarks';
import { readRestMarks } from './retestTraining';

jest.mock('./access', () => {
  const actual = jest.requireActual('./access');
  return { ...actual, athleteIdsForCoach: jest.fn(async () => []) };
});
jest.mock('./coachAthleteRoster', () => ({ organizationActionableRoster: jest.fn() }));
jest.mock('./restMarks', () => ({ listRestMarks: jest.fn(async () => []) }));

const mockRoster = jest.mocked(organizationActionableRoster);
const mockListRestMarks = jest.mocked(listRestMarks);
const mockAthleteIdsForCoach = jest.mocked(athleteIdsForCoach);

const actor = (overrides: Partial<ActorIdentity> = {}): ActorIdentity => ({
  accountId: 'coach-1',
  role: 'coach',
  organizationId: 'org-1',
  athleteId: null,
  ...overrides,
});

const live = (...ids: string[]) => ids.map((athlete_id) => ({ athlete_id })) as Awaited<ReturnType<typeof organizationActionableRoster>>;

afterEach(() => {
  jest.clearAllMocks();
});

test("COACHREACH-1: a coach assigned no athlete reads a live gym athlete's rest marks", async () => {
  mockRoster.mockResolvedValueOnce(live('ath-1', 'ath-2'));
  const marks = [{ kind: 'rest', first_day: '2026-10-05', last_day: '2026-10-06' }];
  mockListRestMarks.mockResolvedValueOnce(marks as never);

  expect(await readRestMarks(actor(), 'ath-2', '2026-10-01', '2026-10-31')).toBe(marks);
  expect(mockRoster).toHaveBeenCalledWith('org-1');
  expect(mockAthleteIdsForCoach).not.toHaveBeenCalled();
  expect(mockListRestMarks).toHaveBeenCalledWith(actor(), ['ath-2'], '2026-10-01', '2026-10-31');
});

test('COACHREACH-1: the roster is read for the caller\'s own organization only', async () => {
  mockRoster.mockResolvedValueOnce(live('ath-9'));

  await readRestMarks(actor({ organizationId: 'org-2' }), 'ath-9', '2026-10-01', '2026-10-31');

  expect(mockRoster).toHaveBeenCalledTimes(1);
  expect(mockRoster).toHaveBeenCalledWith('org-2');
});

test("an athlete deleted since the route's gate is 'not_on_roster', and no marks are read", async () => {
  mockRoster.mockResolvedValueOnce(live('ath-1'));

  expect(await readRestMarks(actor(), 'ath-gone', '2026-10-01', '2026-10-31')).toBe('not_on_roster');
  expect(mockListRestMarks).not.toHaveBeenCalled();
});

test.each(['organization_admin', 'admin'] as const)('an %s reads without a roster check, as before', async (role) => {
  await readRestMarks(actor({ role }), 'ath-1', '2026-10-01', '2026-10-31');

  expect(mockRoster).not.toHaveBeenCalled();
  expect(mockListRestMarks).toHaveBeenCalledWith(actor({ role }), ['ath-1'], '2026-10-01', '2026-10-31');
});
