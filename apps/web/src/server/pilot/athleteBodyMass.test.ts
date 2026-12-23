import {
  bodyMassCorrectionAuditEvent,
  bodyMassInputError,
  recordCheckInBodyMass,
  summarizeBodyMass,
  summarizeBodyMassForCoach,
  toKilograms,
} from './athleteBodyMass';
import { query } from './db';
import { saveFormulaObservation } from './formulas/repository';

jest.mock('./db', () => ({ query: jest.fn(), queryOne: jest.fn() }));
jest.mock('./formulas/repository', () => ({ saveFormulaObservation: jest.fn() }));

const mockQuery = query as jest.Mock;
const mockSave = saveFormulaObservation as jest.Mock;

const NOW = new Date('2026-10-04T18:00:00Z');
const HOUR = 60 * 60 * 1_000;
const DAY = 24 * HOUR;

function row(id: string, value: number, msBeforeNow: number, unit = 'kilograms') {
  return {
    observation_id: id,
    numeric_value: String(value),
    unit,
    observed_at: new Date(NOW.getTime() - msBeforeNow),
  };
}

afterEach(() => jest.clearAllMocks());

describe('bodyMassInputError', () => {
  test('absence is legal', () => {
    expect(bodyMassInputError(undefined, undefined)).toBeNull();
    expect(bodyMassInputError(null, 'lb')).toBeNull();
  });

  test('a value needs a known unit and a finite number in range', () => {
    expect(bodyMassInputError(150, undefined)).toMatch(/body_mass_unit/);
    expect(bodyMassInputError(150, 'stone')).toMatch(/body_mass_unit/);
    expect(bodyMassInputError('150', 'lb')).toMatch(/number/);
    expect(bodyMassInputError(Number.NaN, 'kg')).toMatch(/number/);
    expect(bodyMassInputError(19.9, 'kg')).toMatch(/20 to 250 kg/);
    expect(bodyMassInputError(250.1, 'kg')).toMatch(/20 to 250 kg/);
    expect(bodyMassInputError(40, 'lb')).toMatch(/lb/);
    expect(bodyMassInputError(20, 'kg')).toBeNull();
    expect(bodyMassInputError(150.5, 'lb')).toBeNull();
  });

  test('pounds convert to kilograms to the hundredth', () => {
    expect(toKilograms(150, 'lb')).toBe(68.04);
    expect(toKilograms(68.04, 'kg')).toBe(68.04);
  });
});

describe('recordCheckInBodyMass', () => {
  test('stores the same body_weight observation the sparring form writes, keyed by the check-in', async () => {
    await recordCheckInBodyMass({
      organizationId: 'org-1',
      athleteId: 'ath-1',
      checkInId: 'ci-1',
      kilograms: 68.04,
      observedAt: '2026-10-04T17:00:00.000Z',
      accountId: 'acct-1',
    });
    expect(mockSave).toHaveBeenCalledWith(expect.objectContaining({
      organizationId: 'org-1',
      athleteId: 'ath-1',
      kind: 'body_weight',
      value: 68.04,
      unit: 'kilograms',
      contextId: 'check-in:ci-1',
      idempotencyKey: 'check-in:ci-1:body_weight',
      observedAt: '2026-10-04T17:00:00.000Z',
      createdByAccountId: 'acct-1',
    }));
  });
});

describe('summarizeBodyMassForCoach: the gain side checked on its own (build item 25, D17)', () => {
  const rows = (...points: Array<[number, number]>) => mockQuery.mockResolvedValue(points.map(([daysAgo, kilograms], index) => ({
    observation_id: `obs-${index}`, numeric_value: kilograms, unit: 'kilograms', observed_at: new Date(NOW.getTime() - daysAgo * 24 * 60 * 60 * 1_000),
  })));
  const read = () => summarizeBodyMassForCoach('org-1', 'ath-1', NOW);

  test('a larger loss no longer hides a gain: both sentences, and everything the other readers get is unchanged', async () => {
    rows([6, 80], [3, 70], [0, 75]);
    const coach = await read();
    expect(coach.flag_text).toBe('Weight down 12.5% in 3 days (176.4 lb → 154.3 lb). Check in with the athlete.');
    expect(coach.gain_flag_text).toBe('Weight up 7.1% in 3 days (154.3 lb → 165.3 lb). Check in with the athlete.');
    const { gain_flag_text: _gain, ...rest } = coach;
    expect(_gain).not.toMatch(/fat|muscle|fluid|growth/i);
    expect(rest).toEqual(await summarizeBodyMass('org-1', 'ath-1', NOW));
  });

  test('the threshold is the existing one: exactly 5% up is no gain flag, 5.04% is', async () => {
    rows([6, 120], [3, 100], [0, 105]);
    expect(await read()).toMatchObject({ flagged: true, gain_flag_text: null, threshold_percent: 5, window_days: 7 });
    rows([6, 120], [3, 100], [0, 105.04]);
    expect((await read()).gain_flag_text).toMatch(/^Weight up 5\.0%/);
  });

  test('the 5% gain test is exact at the stored weights, with a larger loss present (PR #2977 round 2, F2): just below, exactly at and just above', async () => {
    // 60 to 52 kg is down 13.3%, the larger change, so flag_text names it every time. 52 to 54.6 kg is up exactly 5%, which binary floating point reads as
    // 5.000000000000003%: not over. 0.01 kg either side is the smallest step a check-in stores (toKilograms keeps 2 decimals).
    const loss = 'Weight down 13.3% in 3 days (132.3 lb → 114.6 lb). Check in with the athlete.';
    expect(((54.6 - 52) / 52) * 100).toBeGreaterThan(5); // the float error this guards against
    for (const [later, gain] of [[54.59, null], [54.6, null], [54.61, /^Weight up 5\.0% in 3 days \(114\.6 lb → 120\.4 lb\)/]] as const) {
      rows([6, 60], [3, 52], [0, later]);
      const { gain_flag_text: gainText, ...rest } = await read();
      expect({ later, flag_text: rest.flag_text }).toEqual({ later, flag_text: loss });
      if (gain === null) expect({ later, gainText }).toEqual({ later, gainText: null });
      else expect(gainText).toMatch(gain);
      // Parents and the athlete read the same summary as before.
      expect(rest).toEqual(await summarizeBodyMass('org-1', 'ath-1', NOW));
    }
    // The same, read the way PostgreSQL hands a numeric column back: as text.
    mockQuery.mockResolvedValue(([['p', '60.00', 6], ['q', '52.00', 3], ['r', '54.60', 0]] as const).map(([id, text, daysAgo]) => ({ ...row(id, 0, daysAgo * DAY), numeric_value: text })));
    expect(await read()).toMatchObject({ flag_text: loss, gain_flag_text: null });
  });

  test('the largest gain that PASSES the exact 5% test, chosen by exact ratio (PR #2977 round 3, F2): an exactly-5% gain ranked higher in floating point cannot hide one just over', async () => {
    // 42.4 to 44.52 kg is exactly 5%; 40.1 to 42.105000000000004 kg is just over (the sparring form stores any number). Floating point ranks the first higher.
    expect((44.52 - 42.4) / 42.4).toBeGreaterThan((42.105000000000004 - 40.1) / 40.1);
    rows([6, 42.4], [5, 44.52], [3, 40.1], [0, 42.105000000000004]);
    const { gain_flag_text: gainText, ...rest } = await read();
    expect(gainText).toBe('Weight up 5.0% in 3 days (88.4 lb → 92.8 lb). Check in with the athlete.');
    expect(rest.flag_text).toBe('Weight down 9.9% in 2 days (98.1 lb → 88.4 lb). Check in with the athlete.'); // the larger change, as before
    expect(rest).toEqual(await summarizeBodyMass('org-1', 'ath-1', NOW)); // parents and the athlete: unchanged
    // Of two gains over 5% (the seven-day 40.1 to 42.2 kg, 5.2%, and 40 to 42.2 kg, 5.5%), the larger is named; an exact tie keeps the seven-day one (tested below).
    rows([6, 40.1], [5, 42.105000000000004], [3, 40], [0, 42.2]);
    expect((await read()).gain_flag_text).toBe('Weight up 5.5% in 3 days (88.2 lb → 93 lb). Check in with the athlete.');
    // Two gains just over 5% that floating point ranks the wrong way round: 40.1 to 42.105000000000004 kg reads larger, 60.7 to 63.73500000000001 kg is larger.
    expect((42.105000000000004 - 40.1) / 40.1).toBeGreaterThan((63.73500000000001 - 60.7) / 60.7);
    rows([6, 60.7], [5, 63.73500000000001], [3, 40.1], [0, 42.105000000000004]);
    expect((await read()).gain_flag_text).toBe('Weight up 5.0% in 1 day (133.8 lb → 140.5 lb). Check in with the athlete.');
  });

  test('the window is the existing one: a gain from over seven days back is not counted', async () => {
    rows([7.1, 70], [3, 85], [0, 76]);
    expect(await read()).toMatchObject({ flag_text: expect.stringMatching(/^Weight down 10\.6%/), gain_flag_text: null });
  });

  test('a gain that is the larger change gives the same sentence twice, so a screen shows one', async () => {
    rows([7, 70], [3, 68], [0, 75]);
    const coach = await read();
    expect(coach.flag_text).toMatch(/^Weight up 10\.3%/);
    expect(coach.gain_flag_text).toBe(coach.flag_text);
    // Equal changes: both picks take the seven-day comparison.
    rows([7, 70], [6, 70], [0, 77]);
    const tied = await read();
    expect(tied.gain_flag_text).toBe(tied.flag_text);
  });

  test('only losses, or one weigh-in, or none: no gain sentence', async () => {
    rows([6, 80], [0, 70]);
    expect(await read()).toMatchObject({ flagged: true, gain_flag_text: null });
    rows([0, 70]);
    expect((await read()).gain_flag_text).toBeNull();
    rows();
    expect((await read()).gain_flag_text).toBeNull();
  });
});

describe('summarizeBodyMass', () => {
  test('nothing in the last month is no summary', async () => {
    mockQuery.mockResolvedValue([]);
    const summary = await summarizeBodyMass('org-1', 'ath-1', NOW);
    expect(summary).toMatchObject({ latest: null, change: null, flagged: false, flag_text: null });
  });

  test('the read is scoped, body_weight only, bounded to the last 30 days, and skips superseded entries', async () => {
    mockQuery.mockResolvedValue([]);
    await summarizeBodyMass('org-1', 'ath-1', NOW);
    const [sql, params] = mockQuery.mock.calls[0];
    expect(sql).toMatch(/organization_id = \$1/);
    expect(sql).toMatch(/athlete_id = \$2/);
    expect(sql).toMatch(/observation_kind = 'body_weight'/);
    expect(sql).toMatch(/supersedes_observation_id = o\.observation_id/);
    expect(params).toEqual(['org-1', 'ath-1', new Date(NOW.getTime() - 30 * DAY).toISOString(), NOW.toISOString()]);
  });

  test('one weigh-in gives a latest weight and no change', async () => {
    mockQuery.mockResolvedValue([row('a', 70, DAY)]);
    const summary = await summarizeBodyMass('org-1', 'ath-1', NOW);
    expect(summary.latest).toEqual({ observation_id: 'a', kilograms: 70, pounds: 154.3, observed_at: new Date(NOW.getTime() - DAY).toISOString() });
    expect(summary.change).toBeNull();
    expect(summary.flagged).toBe(false);
  });

  test.each([
    ['exactly 5% down is not flagged', 100, 95, -5, false],
    ['5.1% down is flagged', 100, 94.9, -5.1, true],
    ['5.1% up is flagged too', 100, 105.1, 5.1, true],
    ['a small change is not flagged', 100, 98, -2, false],
  ])('%s', async (_label, prior, latest, percent, flagged) => {
    mockQuery.mockResolvedValue([row('p', prior, 8 * DAY), row('l', latest, DAY)]);
    const summary = await summarizeBodyMass('org-1', 'ath-1', NOW);
    expect(summary.change).toMatchObject({ percent, days: 7 });
    expect(summary.flagged).toBe(flagged);
    expect(summary.flag_text === null).toBe(!flagged);
  });

  test('the flag sentence', async () => {
    mockQuery.mockResolvedValue([row('p', 60, 8 * DAY), row('l', 56.4, DAY)]);
    const summary = await summarizeBodyMass('org-1', 'ath-1', NOW);
    expect(summary.flag_text).toBe('Weight down 6.0% in 7 days (132.3 lb → 124.3 lb). Check in with the athlete.');
  });

  test('the earlier weigh-in must fall 6 to 7 days before the latest', async () => {
    // 9 days before the latest: further back than 7 days.
    mockQuery.mockResolvedValue([row('p', 100, 10 * DAY), row('l', 80, DAY)]);
    const summary = await summarizeBodyMass('org-1', 'ath-1', NOW);
    expect(summary.change).toBeNull();
    expect(summary.flagged).toBe(false);
  });

  test('exactly seven days (168 hours) back counts; one hour further does not (WEIGH-1, 19A-F6)', async () => {
    mockQuery.mockResolvedValue([row('p', 100, 8 * DAY), row('l', 90, DAY)]);
    expect((await summarizeBodyMass('org-1', 'ath-1', NOW)).change).toMatchObject({ days: 7 });
    mockQuery.mockResolvedValue([row('p', 100, 8 * DAY + HOUR), row('l', 90, DAY)]);
    expect((await summarizeBodyMass('org-1', 'ath-1', NOW)).change).toBeNull();
  });

  test('6 days before the latest still counts; under 6 days is not the seven-day comparison', async () => {
    mockQuery.mockResolvedValue([row('p', 100, 7 * DAY), row('l', 90, DAY)]);
    expect((await summarizeBodyMass('org-1', 'ath-1', NOW)).change).toMatchObject({ days: 6 });
    mockQuery.mockResolvedValue([row('p', 100, 7 * DAY - HOUR), row('l', 90, DAY)]);
    expect((await summarizeBodyMass('org-1', 'ath-1', NOW)).change).toBeNull();
  });

  test('of several earlier weigh-ins, the one closest to seven days back is used', async () => {
    mockQuery.mockResolvedValue([
      row('far', 90, 7 * DAY + 4 * HOUR),
      row('near', 100, 7 * DAY + 22 * HOUR),
      row('l', 94, DAY),
    ]);
    const summary = await summarizeBodyMass('org-1', 'ath-1', NOW);
    expect(summary.change).toMatchObject({ prior_kilograms: 100, percent: -6 });
  });

  test('a weigh-in stored in pounds is compared in kilograms', async () => {
    mockQuery.mockResolvedValue([row('p', 150, 8 * DAY, 'pounds'), row('l', 64.3, DAY)]);
    const summary = await summarizeBodyMass('org-1', 'ath-1', NOW);
    expect(summary.change).toMatchObject({ prior_kilograms: 68.04, percent: -5.5 });
    expect(summary.flagged).toBe(true);
  });
});

describe('review fixes', () => {
  test('the 5% test uses the unrounded change: 5.04% is flagged though it reads 5.0%', async () => {
    mockQuery.mockResolvedValue([row('p', 100, 8 * DAY), row('l', 94.96, DAY)]);
    const summary = await summarizeBodyMass('org-1', 'ath-1', NOW);
    expect(summary.change).toMatchObject({ percent: -5 });
    expect(summary.flagged).toBe(true);
  });

  test('a weigh-in outside 20-250 kg (a typing slip on the sparring form) is left out', async () => {
    mockQuery.mockResolvedValue([row('p', 70, 8 * DAY), row('typo', 700, DAY)]);
    const summary = await summarizeBodyMass('org-1', 'ath-1', NOW);
    expect(summary.latest).toMatchObject({ kilograms: 70 });
    expect(summary.flagged).toBe(false);
  });
});

describe('option B: any two weigh-ins within the 7 days up to the latest (Jason 2026-10-04)', () => {
  test('a Monday-to-Friday cut flags with no weigh-in a week earlier', async () => {
    mockQuery.mockResolvedValue([row('mon', 70, 5 * DAY), row('fri', 66, DAY)]);
    const summary = await summarizeBodyMass('org-1', 'ath-1', NOW);
    expect(summary.change).toBeNull();
    expect(summary.largest_change_in_window).toMatchObject({ percent: -5.7, days: 4 });
    expect(summary.flagged).toBe(true);
    expect(summary.flag_text).toBe('Weight down 5.7% in 4 days (154.3 lb → 145.5 lb). Check in with the athlete.');
  });

  test('a dip and recovery inside the week flags even when day 0 and day 7 match', async () => {
    mockQuery.mockResolvedValue([row('d0', 70, 8 * DAY), row('d5', 66, 3 * DAY), row('d7', 69.5, DAY)]);
    const summary = await summarizeBodyMass('org-1', 'ath-1', NOW);
    expect(summary.change).toMatchObject({ percent: -0.7 });
    expect(summary.flagged).toBe(true);
    expect(summary.flag_text).toMatch(/^Weight down 5\.7% in 5 days/);
  });

  test('the sentence names the larger of the two changes', async () => {
    // 7-day-back: 100 -> 94 (-6.0%), listed first. Inside the week 101 -> 94
    // (-6.9% in 4 days) is larger, so that one is named.
    mockQuery.mockResolvedValue([row('p', 100, 8 * DAY), row('m', 101, 5 * DAY), row('l', 94, DAY)]);
    const summary = await summarizeBodyMass('org-1', 'ath-1', NOW);
    expect(summary.change).toMatchObject({ percent: -6 });
    expect(summary.flag_text).toMatch(/^Weight down 6\.9% in 4 days/);
  });

  test('two weigh-ins the same day read "within a day"', async () => {
    mockQuery.mockResolvedValue([row('am', 70, DAY + 6 * 60 * 60 * 1_000), row('pm', 66, DAY)]);
    const summary = await summarizeBodyMass('org-1', 'ath-1', NOW);
    expect(summary.flag_text).toBe('Weight down 5.7% within a day (154.3 lb → 145.5 lb). Check in with the athlete.');
  });

  test('a weigh-in older than the week before the latest is not part of the window', async () => {
    mockQuery.mockResolvedValue([row('old', 80, 9 * DAY + 60 * 60 * 1_000), row('l', 70, DAY)]);
    const summary = await summarizeBodyMass('org-1', 'ath-1', NOW);
    expect(summary.largest_change_in_window).toBeNull();
    expect(summary.flagged).toBe(false);
  });
});

describe('seven days is 168 hours (WEIGH-1, 19A-F6; OD-2026-10-04-006, -016)', () => {
  test('a 10% change over 8 days raises no flag', async () => {
    mockQuery.mockResolvedValue([row('p', 100, 9 * DAY), row('l', 90, DAY)]);
    const summary = await summarizeBodyMass('org-1', 'ath-1', NOW);
    expect(summary.change).toBeNull();
    expect(summary.largest_change_in_window).toBeNull();
    expect(summary.flagged).toBe(false);
    expect(summary.flag_text).toBeNull();
  });

  test('one millisecond over 168 hours raises no flag, in either check', async () => {
    mockQuery.mockResolvedValue([row('p', 100, 8 * DAY + 1), row('l', 90, DAY)]);
    const summary = await summarizeBodyMass('org-1', 'ath-1', NOW);
    expect(summary.change).toBeNull();
    expect(summary.largest_change_in_window).toBeNull();
    expect(summary.flagged).toBe(false);
  });

  test('a 10% change over 7 days and 1 hour raises no flag either', async () => {
    mockQuery.mockResolvedValue([row('p', 100, 8 * DAY + HOUR), row('l', 90, DAY)]);
    const summary = await summarizeBodyMass('org-1', 'ath-1', NOW);
    expect(summary.change).toBeNull();
    expect(summary.largest_change_in_window).toBeNull();
    expect(summary.flagged).toBe(false);
    expect(summary.flag_text).toBeNull();
  });

  test('a large change just past 7 days is passed over; a smaller one inside 7 days is the one named', async () => {
    // 100 -> 88 over 7 days 1 hour (-12%) is out; 95 -> 88 over 6 days (-7.4%) is in.
    mockQuery.mockResolvedValue([row('out', 100, 8 * DAY + HOUR), row('in', 95, 7 * DAY), row('l', 88, DAY)]);
    const summary = await summarizeBodyMass('org-1', 'ath-1', NOW);
    expect(summary.change).toMatchObject({ prior_kilograms: 95, percent: -7.4, days: 6 });
    expect(summary.flagged).toBe(true);
    expect(summary.flag_text).toBe('Weight down 7.4% in 6 days (209.4 lb → 194 lb). Check in with the athlete.');
  });

  test('no flag sentence ever names a span over 7 days', async () => {
    for (let hours = 6 * 24; hours <= 9 * 24; hours += 1) {
      mockQuery.mockResolvedValue([row('p', 100, DAY + hours * HOUR), row('l', 85, DAY)]);
      const summary = await summarizeBodyMass('org-1', 'ath-1', NOW);
      expect(summary.flagged).toBe(hours <= 7 * 24);
      for (const change of [summary.change, summary.largest_change_in_window]) {
        if (change) expect(change.days).toBeLessThanOrEqual(7);
      }
      if (summary.flag_text) expect(summary.flag_text).toMatch(/ in [67] days /);
    }
  });
});

describe('bodyMassCorrectionAuditEvent', () => {
  test('names the athlete, carries no weight, and is never mirrored into the SHADOW feed', () => {
    const event = bodyMassCorrectionAuditEvent({
      actor: { accountId: 'acct-coach', role: 'coach' },
      organizationId: 'org-1',
      athleteId: 'ath-1',
      observationId: 'obs-2',
      supersedesObservationId: 'obs-1',
    });
    expect(event).toEqual({
      event_type: 'update',
      actor_account_id: 'acct-coach',
      actor_role: 'coach',
      organization_id: 'org-1',
      entity_type: 'athlete_body_mass',
      entity_id: 'obs-2',
      details: { athlete_id: 'ath-1', supersedes_observation_id: 'obs-1' },
      // The athlete and their guardians read /api/pilot/shadow/events; a
      // child's weight record is not decided to belong there. The pg suite
      // (shadowEventAthleteScope.pg.test.ts) proves the flag holds end to end.
      shadow_mirror: false,
    });
    expect(JSON.stringify(event)).not.toMatch(/kilogram|lb|\d+\.\d/);
  });
});
