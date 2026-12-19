// A saved day or entry never comes back as an error because the athlete-version read after the commit broke (NUTRI-2 plan 2.7; same rule as withDoseChecksSoft:
// a 500 on a saved row makes the client re-send it and write a second correction). './db' is made to throw, as an outage or a broken query would.
jest.mock('./db', () => ({
  query: jest.fn(async () => { throw new Error('boom: secret words 4321'); }),
  withTransaction: jest.fn(),
}));

import { withAthleteVersionSoft } from './athleteNutritionLogs';

const staffDay = { intake_id: 'd1', written_by: 'staff' as const, written_at: '2026-12-19T00:00:00Z', intake_before: 'coach words' };

describe('withAthleteVersionSoft', () => {
  it('returns the saved row with athlete_version null when the read throws, and logs ids and the error name only', async () => {
    const log = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const day = await withAthleteVersionSoft<typeof staffDay & { athlete_version: unknown }>('intake', 'org-1', 'ath-1', staffDay);
    expect(day).toMatchObject({ intake_id: 'd1', intake_before: 'coach words', written_by: 'staff', athlete_version: null });
    const entry = await withAthleteVersionSoft<{ athlete_version: unknown }>('supplement', 'org-1', 'ath-1', { written_by: 'staff' });
    expect(entry.athlete_version).toBeNull();
    expect(log).toHaveBeenCalledTimes(2);
    const logged = JSON.stringify(log.mock.calls);
    expect(logged).toContain('ath-1');
    expect(logged).not.toMatch(/boom|secret|4321|coach words/);
    log.mockRestore();
  });

  it('an athlete-written row issues no query at all, so it cannot fail', async () => {
    const day = await withAthleteVersionSoft<{ athlete_version: unknown }>('intake', 'org-1', 'ath-1', { written_by: 'athlete' });
    expect(day.athlete_version).toBeNull();
  });
});
