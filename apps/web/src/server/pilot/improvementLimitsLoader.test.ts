/**
 * loadImprovementLimits (improvementLimitsLoader.ts): which reads it makes, and in what order. The two reads
 * are mocked; their own gates are tested in shadowChat.test.ts and the limits modules' suites.
 */
import { gymToday } from './competenceCohorts';
import { loadImprovementLimits } from './improvementLimitsLoader';
import { loadShadowAthleteLimits } from './shadowChat';
import type { ShadowAthleteLimits } from './shadowContextBuilder';
import { countHardOrOpenSparringDays } from './sparringExposure';

jest.mock('./shadowChat', () => ({ loadShadowAthleteLimits: jest.fn() }));
jest.mock('./sparringExposure', () => ({ countHardOrOpenSparringDays: jest.fn() }));
const mockLimits = jest.mocked(loadShadowAthleteLimits);
const mockCount = jest.mocked(countHardOrOpenSparringDays);

const actor = { accountId: 'fake-coach', role: 'coach' as const, organizationId: 'fake-gym', athleteId: null };
const CAP = { cap_id: 'fake-cap', highest_allowed_stage: 'conditioned' as const, max_hard_open_sessions_per_7_days: 2, set_at: '2026-12-01', set_by_role: 'coach' as const };
const reading = (contactCap: ShadowAthleteLimits['contactCap']): ShadowAthleteLimits => ({
  athleteId: 'fake-athlete',
  minorLimits: { athleteIsMinor: true, limits: { heat_exposure_minutes_per_session: null, weight_cut_max_percent_body_weight: null, supervision: null } },
  contactCap,
});

beforeEach(() => {
  mockLimits.mockReset();
  mockCount.mockReset();
});

it('reads the limits through loadShadowAthleteLimits, with the actor and athlete as given', async () => {
  mockLimits.mockResolvedValue(reading(null));
  await loadImprovementLimits(actor, 'fake-athlete', '2026-12-29');
  expect(mockLimits).toHaveBeenCalledWith(actor, 'fake-athlete');
});

it.each([
  ['refused', null],
  ['no cap set', reading(null)],
  ['the cap could not be read', reading('unavailable')],
  ['no 7-day number', reading({ ...CAP, max_hard_open_sessions_per_7_days: null })],
])('%s: the sparring days are not read', async (_name, value) => {
  mockLimits.mockResolvedValue(value);
  expect(await loadImprovementLimits(actor, 'fake-athlete', '2026-12-29'))
    .toEqual({ reading: value, hardOpenDaysIn7: null, throughDay: '2026-12-29' });
  expect(mockCount).not.toHaveBeenCalled();
});

it('a cap with a 7-day number: the days are counted for this gym and athlete, through the given day', async () => {
  mockLimits.mockResolvedValue(reading(CAP));
  mockCount.mockResolvedValue(1);
  expect(await loadImprovementLimits(actor, 'fake-athlete', '2026-12-29'))
    .toEqual({ reading: reading(CAP), hardOpenDaysIn7: 1, throughDay: '2026-12-29' });
  expect(mockCount).toHaveBeenCalledWith('fake-gym', 'fake-athlete', '2026-12-29');
});

it('a count that fails is unavailable, never 0, and the log names no one', async () => {
  mockLimits.mockResolvedValue(reading(CAP));
  mockCount.mockRejectedValue(new TypeError('connection lost'));
  const log = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  try {
    expect(await loadImprovementLimits(actor, 'fake-athlete', '2026-12-29'))
      .toEqual({ reading: reading(CAP), hardOpenDaysIn7: 'unavailable', throughDay: '2026-12-29' });
    expect(log).toHaveBeenCalledWith({ event: 'improvement-limits-hard-open-count-failed', name: 'TypeError' });
  } finally {
    log.mockRestore();
  }
});

it('with no day given, the 7 days end on the gym\'s today', async () => {
  mockLimits.mockResolvedValue(reading(CAP));
  mockCount.mockResolvedValue(0);
  const result = await loadImprovementLimits(actor, 'fake-athlete');
  expect(result.throughDay).toBe(gymToday());
  expect(mockCount).toHaveBeenCalledWith('fake-gym', 'fake-athlete', result.throughDay);
});
