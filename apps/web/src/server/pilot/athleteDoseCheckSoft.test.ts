import type { DoseAmountBase } from './athleteDoseAmounts';

// The check can never fail a request that already saved a dose (NUTRI-2 N2-7 part c2; App Overwatch's rule: a saved dose must never come back as a 500, or the
// client re-sends it and makes a second row). './db' is made to throw, as a database outage or a broken query would.
jest.mock('./db', () => ({ query: jest.fn(async () => { throw new Error('boom: secret detail 4321 g'); }) }));

import { withDoseChecksSoft } from './athleteDoseCheck';

const row = (id: string): DoseAmountBase => ({
  dose_id: id, use_id: `use-${id}`, typed_for_use_id: null, amount: 4321, unit: 'g', per: 'day', split: false, supersedes_dose_id: null, written_by: 'athlete', written_at: '2026-12-19T00:00:00Z',
});

describe('withDoseChecksSoft', () => {
  it('returns the saved doses with an unavailable check, never throws, and logs ids only', async () => {
    const log = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const read = await withDoseChecksSoft('org-1', 'ath-1', [row('d1'), row('d2')]);
    expect(read.doses.map((dose) => [dose.dose_id, dose.amount, dose.check.status, dose.check.reason])).toEqual([
      ['d1', 4321, 'unavailable', 'check_failed'],
      ['d2', 4321, 'unavailable', 'check_failed'],
    ]);
    expect(read.doses[0].check).toMatchObject({ range: null, compared: null, reference: null });
    expect(read.long_road).toEqual({ available: false, reason: 'check_failed' });
    expect(log).toHaveBeenCalledTimes(1);
    const logged = JSON.stringify(log.mock.calls[0]);
    expect(logged).toContain('ath-1');
    expect(logged).toContain('d1');
    // Never the error's message or any number from the dose.
    expect(logged).not.toMatch(/boom|secret|4321/);
    log.mockRestore();
  });

  it('with nothing to check it reads nothing and cannot fail', async () => {
    expect(await withDoseChecksSoft('org-1', 'ath-1', [])).toEqual({ doses: [], long_road: null });
  });
});
