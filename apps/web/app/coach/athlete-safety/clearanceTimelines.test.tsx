/**
 * @jest-environment jsdom
 *
 * Athlete Safety's clearance over whole timelines (REREAD-6c): slow, silent and overlapping reads, a clearance that
 * changes on the server meanwhile, and a server clock set back. The driver is the replay's (clearanceReplay/).
 *
 * Each case reads as the badge's changes, "<second> <badge> #<read>": which read's answer is on screen, where the
 * screen can tell (see `look` in the driver). The end date is at 60 seconds unless a case says otherwise.
 */
import { act, fireEvent, screen } from '@testing-library/react';
import type { ReactNode } from 'react';

import AthleteSafetyPage from './page';
import { generate, type Phase, type Reply, run, serverTime, type Timeline, untrueCleared } from './clearanceReplay/timelines';

jest.mock('@/src/server/pilot/db', () => ({}));
jest.mock('@/components/RoleStandaloneView', () => ({ __esModule: true, default: ({ children }: { readonly children: ReactNode }) => <div>{children}</div> }));
jest.mock('@/components/MedicalRestrictionsPanel', () => ({ __esModule: true, default: () => null }));
jest.mock('@/components/FamilyNotesPosted', () => ({ __esModule: true, default: () => null }));

const json = (body: unknown) => Promise.resolve({ ok: true, status: 200, json: async () => body });
const page: Pick<Timeline, 'other' | 'open'> = {
  other: (url, init) => {
    if (url.includes('/athletes/list')) return json({ items: [{ athlete_id: 'a', full_name: 'Test Athlete' }] });
    if (init?.method === 'POST') return json({ ok: true, athlete_ids: ['a'] });
    if (url.includes('/coach/injuries')) return json({ ok: true, injuries: [] });
    return json({ ok: true, plans: [] });
  },
  open: async () => {
    await act(async () => { await jest.advanceTimersByTimeAsync(0); });
    await act(async () => { fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'a' } }); });
  },
};
const play = async (env: Timeline) => {
  const played = await run(AthleteSafetyPage, { ...env, ...page });
  const sent = played.reqs.map((r) => `${r.kind}${r.sent / 1000}`).join(' ');
  return { ...played, sent, text: played.log.slice(1).map((l) => `${l.t / 1000} ${l.s}${l.id ? ` #${l.id}` : ''}`), untrue: untrueCleared(played.log, env) / 1000 };
};
const at = (from: number, status: string, end: number | null = null): Phase => ({ from: from * 1000, status, end: end === null ? null : end * 1000 });
const START = at(-1e6, 'cleared', 60);
/** A reply that takes `seconds` (null: never), evaluated that many seconds after it was asked. */
const reply = (seconds: number | null, evaluated = 0, more: Partial<Reply> = {}): Reply => (
  { l: seconds === null ? null : seconds * 1000, up: seconds ? evaluated / seconds : 0, ...more });
const QUICK = reply(0.5, 0.25);
const SILENT = reply(null);
/** The replies to the reads after the first, in the order they are sent; past the list, `rest`. */
const replies = (list: Reply[], rest: Reply = QUICK): Timeline['lat'] => (_kind, _sent, n) => (n === 1 ? QUICK : list[n - 2] ?? rest);

describe('the limits #3028 listed, and Claude R1 on it', () => {
  // Limit 1: end dates at 60 and 72.5. The read of 62.5 was evaluated while the server said "cleared" (61 to 70), and
  // answers at 75, after the "not cleared" of 69.
  const overlap = generate(3017, 'healT');
  test.each([
    ['the server is "cleared" again at 110', overlap.tl, '200.5 cleared #6'],
    ['the server stays "not cleared"', overlap.tl.slice(0, -1), '200.5 not_cleared #6'],
  ])('limit 1, two end dates seconds apart: no "cleared" after the "not cleared", when %s', async (_what, tl, last) => {
    const { text, sent } = await play({ ...overlap, tl });
    // 75 is the confirming read; this seed fails it, so the reading is unread until the return at 200.
    expect(text).toEqual(['0.5 cleared #1', '62 cleared #2', '69 not_cleared #3', '76 unavailable', last]);
    expect(sent).toBe('R0 R54.5 E60 R62.5 E74.637 R200');
  });

  test('limit 1 with the confirming read answered: "not cleared" stays up throughout', async () => {
    const { text } = await play({ ...overlap, tl: overlap.tl.slice(0, -1), returns: overlap.returns.slice(0, 2), lat: (k, s, n) => (n === 5 ? QUICK : overlap.lat(k, s, n)) });
    expect(text).toEqual(['0.5 cleared #1', '62 cleared #2', '69 not_cleared #3', '75.5 not_cleared #5']);
  });

  test('limit 2, a late return read after the older date was put back: "cleared" is not shown', async () => {
    const { text } = await play({
      dur: 300e3, returns: [58e3, 65e3], lat: replies([reply(4), reply(50), reply(60)], SILENT),
      tl: [START, at(30, 'cleared', 100), at(59.9, 'not_cleared'), at(64, 'cleared'), at(90, 'not_cleared')],
    });
    // 125: the "cleared" lands and is asked about once more; that read is silent.
    expect(text).toEqual(['0.5 cleared #1', '62 cleared #2', '75 unavailable', '110 not_cleared #3', '140 unavailable']);
  });

  test('limit 3, a return read answering late over a silent end-date read: "cleared" is not shown, and the page asks again', async () => {
    const { text } = await play({
      dur: 330e3, returns: [70e3, 300e3], lat: replies([SILENT, reply(47), SILENT]),
      tl: [START, at(66, 'cleared'), at(80, 'not_cleared')],
    });
    expect(text).toEqual(['0.5 cleared #1', '75 unavailable', '150.5 not_cleared #5', '300.5 not_cleared #6']);
  });

  test('R1 of 8068182138: the late "cleared, ends 200" is never shown, so none is left up after 130', async () => {
    const { text, untrue } = await play({
      dur: 260e3, returns: [61e3], lat: replies([SILENT, reply(75), reply(50)], SILENT),
      tl: [START, at(60.5, 'cleared', 200), at(89, 'cleared', 130)],
    });
    expect(text).toEqual(['0.5 cleared #1', '75 unavailable']);
    expect(untrue).toBe(0.5); // at the first end date itself, until the clearance of 60.5
  });

  // Limit 5: a clearance renewed for good, and every reply slower than the 30 second repeat and the 15 second wait.
  test.each([
    ['46 seconds, nobody returning', 46, [], '136 cleared #3', 'R0 E60 E90'],
    ['50 seconds, nobody returning', 50, [], '140 cleared #3', 'R0 E60 E90'],
    ['50 seconds, a return at 130', 50, [130e3], '180 cleared #4', 'R0 E60 E90 R130'],
    ['75 seconds, nobody returning', 75, [], '195 cleared #4', 'R0 E60 E90 E120'],
    ['119 seconds, nobody returning', 119, [], '269 cleared #5', 'R0 E60 E90 E120 E150'],
  ])('limit 5, every reply takes %s: "cleared" shows, stays, and nothing more is sent', async (_what, seconds, returns, shown, reads) => {
    const { text, sent } = await play({ dur: 600e3, returns, tl: [START, at(59, 'cleared')], lat: replies([], reply(seconds)) });
    expect(text).toEqual(['0.5 cleared #1', '75 unavailable', shown]);
    expect(sent).toBe(reads);
  });
});

describe('asking again at the end date', () => {
  test('known limit: replies slower than two minutes are not waited for, so a renewed clearance stays unread', async () => {
    const { text, sent } = await play({ dur: 600e3, returns: [], tl: [START, at(59, 'cleared')], lat: replies([], reply(130)) });
    expect(text).toEqual(['0.5 cleared #1', '75 unavailable']);
    expect(sent).toBe('R0 E60 E90 E120 E150 E180 E300 E420 E540');
  });

  test('a newer read that has already failed is not waited for: the page asks at the next half minute', async () => {
    const failed = reply(1, 0, { fail: true });
    const { text, sent } = await play({
      dur: 260e3, returns: [], tl: [START, at(59, 'cleared'), at(170, 'not_cleared')], lat: replies([reply(115), failed, failed, failed]),
    });
    expect(text).toEqual(['0.5 cleared #1', '75 unavailable', '180.5 not_cleared #6']);
    expect(sent).toBe('R0 E60 E90 E120 E150 E180');
  });

  test('an older read\'s "cleared" does not put off the end date on screen while a newer one is overdue (OVERWATCH 8066276959)', async () => {
    // The read of 60, evaluated at 108, says "ends 250"; the read of 90 is silent; the return of 106 says "ends 130".
    const { text, untrue } = await play({
      dur: 260e3, returns: [106e3], lat: replies([reply(50, 48), SILENT, QUICK]),
      tl: [START, at(59, 'cleared', 130), at(107, 'cleared', 250), at(120, 'not_cleared')],
    });
    expect(text).toEqual(['0.5 cleared #1', '75 unavailable', '106.5 cleared #4', '130.5 not_cleared #5']);
    expect(untrue).toBe(10.5);
  });
});

describe('the confirming read', () => {
  // "Not cleared" from the return at 10; cleared again at 20; the return at 30 lands on it.
  const back = (lat: Reply[], more: Partial<Timeline> = {}): Timeline => ({
    dur: 600e3, returns: [10e3, 30e3], tl: [at(-1e6, 'cleared'), at(5, 'not_cleared'), at(20, 'cleared')], lat: replies([QUICK, ...lat]), ...more,
  });

  test('"not cleared" stays up until it answers, then "cleared" shows; it is sent once', async () => {
    const { text, sent } = await play(back([QUICK, reply(10)]));
    expect(text).toEqual(['0.5 cleared #1', '10.5 not_cleared #2', '40.5 cleared #4']);
    expect(sent).toBe('R0 R10 R30 E30.5');
  });

  test.each([
    ['fails', reply(3, 0, { fail: true }), '33.5 unavailable'],
    ['has no answer after 15 seconds', SILENT, '45.5 unavailable'],
  ])('when it %s the clearance is said as unread, and it is not sent again', async (_what, confirming, unread) => {
    const { text, sent } = await play(back([QUICK, confirming]));
    expect(text).toEqual(['0.5 cleared #1', '10.5 not_cleared #2', unread]);
    expect(sent).toBe('R0 R10 R30 E30.5');
  });

  test('its own late "cleared" still shows', async () => {
    const { text } = await play(back([QUICK, reply(20)]));
    expect(text).toEqual(['0.5 cleared #1', '10.5 not_cleared #2', '45.5 unavailable', '50.5 cleared #4']);
  });

  test('when it answers "not cleared", that is what stays, and nothing more is sent', async () => {
    const { text, sent } = await play(back([QUICK, QUICK], { tl: [at(-1e6, 'cleared'), at(5, 'not_cleared'), at(20, 'cleared'), at(30.6, 'not_cleared')] }));
    expect(text).toEqual(['0.5 cleared #1', '10.5 not_cleared #2', '31 not_cleared #4']);
    expect(sent).toBe('R0 R10 R30 E30.5');
  });

  test('two "cleared" answers over one "not cleared" ask for one confirming read, not two', async () => {
    // Two end-date reads are out (60 and 90) when "expired" lands at 95 from the first. The second and a return read
    // then both say "cleared".
    const { sent, text } = await play({
      dur: 600e3, returns: [96e3], tl: [START, at(80, 'cleared')],
      lat: replies([reply(35), reply(10), reply(4), reply(20)]),
    });
    expect(text).toEqual(['0.5 cleared #1', '75 unavailable', '95 cleared_expired', '115 unavailable', '120 cleared #5']);
    expect(sent).toBe('R0 E60 E90 R96 E100');
  });

  test('every "not cleared" gets its own: the second one is asked about too', async () => {
    const { text, sent } = await play({
      dur: 60e3, returns: [10e3, 20e3, 30e3, 40e3], lat: replies([]),
      tl: [at(-1e6, 'cleared'), at(5, 'not_cleared'), at(15, 'cleared'), at(25, 'not_cleared'), at(35, 'cleared')],
    });
    expect(text).toEqual(['0.5 cleared #1', '10.5 not_cleared #2', '21 cleared #4', '30.5 not_cleared #5', '41 cleared #7']);
    expect(sent).toBe('R0 R10 R20 E20.5 R30 R40 E40.5');
  });

  test('a section that has gone sends none, and its answer lands nowhere', async () => {
    const errors = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    // An end-date read of 60 is out when the return of 61 lands "not cleared"; it says "cleared" at 70, after the page closed.
    const endDate = await play({
      dur: 66e3, returns: [61e3], tl: [START, at(59, 'not_cleared'), at(65, 'cleared')], lat: replies([reply(10, 9), QUICK]),
    });
    expect([endDate.sent, endDate.text.at(-1), endDate.after]).toEqual(['R0 E60 R61', '61.5 not_cleared #3', 0]);
    // Unmounted at 32: once before the "cleared" that would ask lands, once with the confirming read out.
    const before = await play(back([reply(5)], { dur: 32e3 }));
    expect([before.sent, before.after]).toEqual(['R0 R10 R30', 0]);
    const during = await play(back([QUICK, reply(5)], { dur: 32e3 }));
    expect([during.sent, during.after]).toEqual(['R0 R10 R30 E30.5', 0]);
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });

  test('"pending" is not "cleared" either: a clearance set meanwhile is confirmed before it shows', async () => {
    const { text } = await play({ dur: 60e3, returns: [30e3], tl: [at(-1e6, 'pending'), at(20, 'cleared')], lat: replies([QUICK, reply(10)]) });
    expect(text).toEqual(['0.5 pending #1', '40.5 cleared #3']);
  });
});

describe('answers are ordered by the server\'s time, not by when they were sent', () => {
  test('a read sent first and evaluated last moves the end date on screen nearer', async () => {
    // The return read of 61 is evaluated at once ("ends 200") and shown at 65; the end-date read of 60 is evaluated at
    // 75 ("ends 130") and lands at 80. By sending order it would be dropped and "cleared" would stay up to 200.
    const { text, untrue } = await play({
      dur: 260e3, returns: [61e3], lat: replies([reply(20, 15), reply(4)]),
      tl: [START, at(60.5, 'cleared', 200), at(70, 'cleared', 130)],
    });
    expect(text).toEqual(['0.5 cleared #1', '65 cleared #3', '80 cleared #2', '130.5 cleared_expired']);
    expect(untrue).toBe(1); // half a second at each end date, while it is asked about
  });

  test('an earlier evaluated "not cleared", sent before the "cleared" on screen, is dropped', async () => {
    const { text } = await play({
      dur: 200e3, returns: [61e3], lat: replies([reply(20), reply(4)]), tl: [at(-1e6, 'cleared', 60), at(59, 'not_cleared'), at(60.5, 'cleared')],
    });
    expect(text).toEqual(['0.5 cleared #1', '65 cleared #3']);
  });

  test('an earlier evaluated "cleared", sent before the one on screen, does not cut it short', async () => {
    // The read of 60 says "ends 70" and lands at 80; the return of 73 has shown a renewed clearance by then.
    const { text } = await play({
      dur: 120e3, returns: [73e3], lat: replies([reply(20)]), tl: [START, at(59, 'cleared', 70), at(72, 'cleared')],
    });
    expect(text).toEqual(['0.5 cleared #1', '73.5 cleared #3']);
  });

  test('sent after it, it is shown even so, until the next return: the safe side of a slow request (OVERWATCH 8064555824)', async () => {
    // The end-date read of 60 is evaluated at 68 ("cleared"), and shown at 69. The return read of 61 was evaluated at
    // once ("not cleared"), and lands at 70 with the earlier time.
    const { text } = await play({
      dur: 200e3, returns: [61e3, 150e3], lat: replies([reply(9, 8), reply(9)]), tl: [START, at(59, 'not_cleared'), at(65, 'cleared')],
    });
    expect(text).toEqual(['0.5 cleared #1', '69 cleared #2', '70 not_cleared #3', '151 cleared #5']);
  });

  // One state change apart by less than a millisecond, which a Date cannot tell apart.
  const instant = (first: unknown, second: unknown) => play({
    dur: 100e3, returns: [61e3], tl: [START, at(59, 'not_cleared'), at(60.5, 'cleared')],
    lat: replies([reply(9, 0, { stamp: first }), reply(4, 0, { stamp: second }), reply(10)]),
  });
  test('in one millisecond, the microseconds decide', async () => {
    // The return read's "cleared" shows at 65 over a "cleared"; the "not cleared" of 60 lands at 69.
    expect((await instant(serverTime(61_000.002), serverTime(61_000.001))).text).toEqual(['0.5 cleared #1', '65 cleared #3', '69 not_cleared #2']);
    expect((await instant(serverTime(61_000.001), serverTime(61_000.002))).text).toEqual(['0.5 cleared #1', '65 cleared #3']);
  });
  test('at exactly the same time, the answer that is not "cleared" wins', async () => {
    expect((await instant(serverTime(61_000.001), serverTime(61_000.001))).text).toEqual(['0.5 cleared #1', '65 cleared #3', '69 not_cleared #2']);
  });
  test('and a "cleared" at exactly that time does not replace it, nor is it asked about', async () => {
    const same = serverTime(70_000);
    const { text, sent } = await play({
      dur: 200e3, returns: [70e3, 90e3], tl: [at(-1e6, 'cleared'), at(65, 'not_cleared'), at(80, 'cleared')],
      lat: replies([reply(1, 0, { stamp: same }), reply(1, 0, { stamp: same })]),
    });
    expect(text).toEqual(['0.5 cleared #1', '71 not_cleared #2']);
    expect(sent).toBe('R0 R70 R90');
  });
});

describe('a sooner end date the page has received is not undone by an answer that does not know it', () => {
  test('one that cut the "cleared" on screen short', async () => {
    // "Ends 130" (the read of 60, evaluated at 105) lands at 108; the read of 90, evaluated at 95, at 112.
    const { text, untrue } = await play({
      dur: 300e3, returns: [92e3], tl: [START, at(59, 'cleared'), at(100, 'cleared', 130)],
      lat: replies([reply(48, 45), reply(22, 5), reply(1, 0.25)]),
    });
    expect(text.at(-1)).toBe('130.5 cleared_expired');
    expect(untrue).toBe(0.5);
  });
  test('one that was held back for a newer read', async () => {
    const { text, untrue } = await play({
      dur: 300e3, returns: [], tl: [START, at(59, 'cleared'), at(93, 'cleared', 130)], lat: replies([reply(40, 35), reply(15, 1)]),
    });
    expect(text).toEqual(['0.5 cleared #1', '75 unavailable', '105 cleared #3', '130.5 cleared_expired']);
    expect(untrue).toBe(0.5);
  });
  test('one that has passed when that answer lands: the clearance is unread, and asked about', async () => {
    const { text } = await play({
      dur: 200e3, returns: [], tl: [START, at(59, 'cleared'), at(93, 'cleared', 103)], lat: replies([reply(40, 35), reply(15, 1)]),
    });
    expect(text).toEqual(['0.5 cleared #1', '75 unavailable', '135.5 cleared_expired']);
  });
  test('one on opening the page', async () => {
    const { untrue } = await play({
      dur: 200e3, returns: [2e3], tl: [at(-1e6, 'cleared'), at(5, 'cleared', 40)], lat: (_k, _s, n) => [reply(12, 10), reply(12, 1)][n - 1] ?? QUICK,
    });
    expect(untrue).toBe(0.5);
  });
});

describe('a return read that a newer return has overtaken (CHATGPT R3, 8073849420)', () => {
  test('its "not cleared", evaluated last, replaces the newer return\'s "cleared"', async () => {
    const { text } = await play({
      dur: 100e3, returns: [10e3, 20e3], tl: [at(-1e6, 'cleared'), at(24, 'not_cleared')], lat: replies([reply(20, 15), reply(1, 0.5)]),
    });
    expect(text).toEqual(['0.5 cleared #1', '21 cleared #3', '30 not_cleared #2']);
  });
  test('its "cleared", evaluated first, does not replace the newer return\'s "not cleared", nor is it asked about', async () => {
    const { text, sent } = await play({
      dur: 100e3, returns: [10e3, 20e3], tl: [at(-1e6, 'cleared'), at(15, 'not_cleared')], lat: replies([reply(20, 1), QUICK]),
    });
    expect(text).toEqual(['0.5 cleared #1', '20.5 not_cleared #3']);
    expect(sent).toBe('R0 R10 R20');
  });
  test.each([['silence', SILENT], ['failure', reply(6, 1, { fail: true })]])(
    'and the %s of the newer one, already out then, does not take that "not cleared" down', async (_what, newer) => {
      const { text } = await play({
        dur: 60e3, returns: [10e3, 12e3], tl: [at(-1e6, 'cleared'), at(5, 'not_cleared')], lat: replies([reply(4, 3), newer]),
      });
      expect(text).toEqual(['0.5 cleared #1', '14 not_cleared #2']);
    });
  test('its failure after the newer return has answered changes nothing', async () => {
    const { text } = await play({
      dur: 100e3, returns: [10e3, 20e3], tl: [at(-1e6, 'cleared')], lat: replies([reply(20, 1, { fail: true }), QUICK]),
    });
    expect(text).toEqual(['0.5 cleared #1', '20.5 cleared #3']);
  });
  test('after the page has closed it lands nowhere and asks for nothing', async () => {
    const { sent, after } = await play({
      dur: 25e3, returns: [10e3, 20e3], tl: [at(-1e6, 'cleared'), at(15, 'not_cleared'), at(24, 'cleared')], lat: replies([reply(20, 18), QUICK]),
    });
    expect([sent, after]).toEqual(['R0 R10 R20', 0]);
  });
});

describe('an answer with no usable time', () => {
  test.each([
    ['none', undefined], ['cut short', '2026-10-01T17:00'], ['milliseconds only', '2026-10-01T17:00:10.000Z'], ['a number', 1790874010000],
    // Dates and times of day that do not exist (CHATGPT D1, 8078639910).
    ['all nines', '2026-99-99T99:99:99.000000Z'], ['month 0', '2026-00-10T17:00:10.000000Z'], ['month 13', '2026-13-10T17:00:10.000000Z'],
    ['day 0', '2026-10-00T17:00:10.000000Z'], ['30 February', '2026-02-30T17:00:10.000000Z'], ['31 April', '2026-04-31T17:00:10.000000Z'],
    ['29 February in 2026', '2026-02-29T17:00:10.000000Z'], ['29 February in 2100', '2100-02-29T17:00:10.000000Z'],
    ['24:00', '2026-10-01T24:00:00.000000Z'], ['minute 60', '2026-10-01T17:60:10.000000Z'], ['second 60', '2026-10-01T17:00:60.000000Z'],
  ])(
    'a "cleared" is unread: %s', async (_what, stamp) => {
      const { text } = await play({ dur: 60e3, returns: [], tl: [at(-1e6, 'cleared')], lat: () => reply(0.5, 0, { stamp }) });
      expect(text).toEqual(['0.5 unavailable']);
    });

  test.each([
    ['29 February in 2028', '2028-02-29T17:00:10.123456Z'], ['the last microsecond of a year', '2026-12-31T23:59:59.999999Z'],
  ])('a real one is taken: %s', async (_what, stamp) => {
    const { text } = await play({ dur: 20e3, returns: [], tl: [at(-1e6, 'cleared')], lat: () => reply(0.5, 0, { stamp }) });
    expect(text).toEqual(['0.5 cleared #1']);
  });

  test.each([['all nines', '2026-99-99T99:99:99.000000Z'], ['30 February 2027', '2027-02-30T17:00:00.000000Z']])(
    'a "cleared" timed %s never outranks the "not cleared" evaluated after it', async (_what, stamp) => {
      const { text } = await play({
        dur: 60e3, returns: [10e3, 20e3], tl: [at(-1e6, 'cleared'), at(15, 'not_cleared')], lat: replies([reply(0.5, 0, { stamp })]),
      });
      expect(text).toEqual(['0.5 cleared #1', '10.5 unavailable', '20.5 not_cleared #3']);
    });

  test('a "not cleared" sent before the "cleared" on screen still replaces it: nothing says it is older', async () => {
    const { text } = await play({
      dur: 100e3, returns: [61e3], tl: [START, at(60.5, 'cleared'), at(70, 'not_cleared')],
      lat: replies([reply(20, 15, { stamp: undefined }), reply(4)]),
    });
    expect(text).toEqual(['0.5 cleared #1', '65 cleared #3', '80 not_cleared #2']);
  });

  test('a "not cleared" still shows, and a later "cleared" with a time needs its confirming read', async () => {
    const { text, sent } = await play({
      dur: 100e3, returns: [10e3, 30e3], tl: [at(-1e6, 'cleared'), at(5, 'not_cleared'), at(20, 'cleared')],
      lat: replies([reply(0.5, 0, { stamp: undefined })]),
    });
    expect(text).toEqual(['0.5 cleared #1', '10.5 not_cleared #2', '31 cleared #4']);
    expect(sent).toBe('R0 R10 R30 E30.5');
  });
});

describe('a refused clearance read (CHATGPT D2, 8078639910; OVERWATCH 8078640842)', () => {
  const refused = (seconds: number, status: 401 | 403) => reply(seconds, 0, { fail: status });
  /** The words on screen when the last read is sent. */
  const wordsAtLastRead = async (env: Timeline) => {
    let words = '';
    await play({ ...env, lat: (...read) => { words = document.querySelector('[data-clearance]')?.textContent ?? ''; return env.lat(...read); } });
    return words;
  };

  test.each([[403], [401]] as const)('%i: an earlier read that then answers "not cleared" is not shown', async (status) => {
    const { text } = await play({
      dur: 100e3, returns: [10e3, 20e3], tl: [at(-1e6, 'cleared'), at(12, 'not_cleared')], lat: replies([reply(20, 5), refused(1, status)]),
    });
    expect(text).toEqual(['0.5 cleared #1', '21 unavailable']);
  });

  test('nor is an earlier "cleared", and an earlier silence or failure does not change what is said', async () => {
    const cleared = await play({ dur: 100e3, returns: [10e3, 20e3], tl: [at(-1e6, 'cleared')], lat: replies([reply(20, 19), refused(1, 403)]) });
    expect(cleared.text).toEqual(['0.5 cleared #1', '21 unavailable']);
    for (const earlier of [SILENT, reply(20, 5, { fail: true })]) {
      const words = await wordsAtLastRead({ dur: 41e3, returns: [10e3, 20e3, 40e3], tl: [at(-1e6, 'cleared')], lat: replies([earlier, refused(1, 403), SILENT]) });
      expect(words).toContain('Your account cannot read this athlete’s clearance right now. Unknown is not cleared.');
      expect(words).not.toMatch(/could not be read|not checked since|since /);
    }
  });

  test('a read already out when the refusal comes back is not shown either; one sent after it is', async () => {
    // The read of 12 is refused at 20. The read of 15 was sent before that; the read of 40 after it.
    const { text } = await play({
      dur: 60e3, returns: [12e3, 15e3, 40e3], tl: [at(-1e6, 'cleared'), at(5, 'not_cleared')], lat: replies([refused(8, 403), reply(10, 9)]),
    });
    expect(text).toEqual(['0.5 cleared #1', '20 unavailable', '40.5 not_cleared #4']);
  });

  test('it takes down an answer from a newer read too: it has no server time that says it is older', async () => {
    const { text } = await play({
      dur: 60e3, returns: [10e3, 12e3], tl: [at(-1e6, 'cleared'), at(5, 'not_cleared')], lat: replies([refused(8, 403)]),
    });
    expect(text).toEqual(['0.5 cleared #1', '12.5 not_cleared #3', '18 unavailable']);
  });

  test('a second refusal counts too, though its read was sent before the first one came back', async () => {
    const { text } = await play({
      dur: 60e3, returns: [8e3, 10e3, 20e3], tl: [at(-1e6, 'cleared'), at(5, 'not_cleared')], lat: replies([refused(4, 403), refused(20, 403)]),
    });
    expect(text).toEqual(['0.5 cleared #1', '12 unavailable', '20.5 not_cleared #4', '30 unavailable']);
  });

  test.each<[string, Phase[], Reply, string[]]>([
    ['a "not cleared" evaluated after it', [at(23, 'not_cleared')], reply(16, 15), ['26 unavailable', '26.5 not_cleared #5']],
    ['one that has no time', [at(23, 'not_cleared')], reply(16, 15, { stamp: undefined }), ['26 unavailable', '26.5 not_cleared #5']],
    ['a sooner end date', [at(23, 'cleared', 50)], reply(16, 15), ['26 unavailable', '26.5 cleared #5', '50.5 cleared_expired']],
    ['a "not cleared" evaluated before it', [at(14, 'not_cleared'), at(16, 'cleared')], reply(16, 5), []],
    ['an end date evaluated before it', [at(14, 'cleared', 50), at(16, 'cleared')], reply(16, 5), []],
    ['a "cleared" that agrees with it', [], reply(16, 15), []],
    ['one with the same end date', [at(5, 'cleared', 100)], reply(16, 15), []],
    ['a failure', [at(23, 'not_cleared')], reply(16, 15, { fail: true }), []],
  ])('a "cleared" shown again after it, and an answer from before it that is dropped: %s', async (_what, phases, dropped, more) => {
    // The read of 12 is refused at 13; that of 20 is let in. That of 10 answers at 26: not shown, but asked about.
    const { text } = await play({
      dur: 60e3, returns: [10e3, 12e3, 20e3], tl: [at(-1e6, 'cleared'), ...phases], lat: replies([dropped, refused(1, 403)]),
    });
    expect(text).toEqual(['0.5 cleared #1', '13 unavailable', '20.5 cleared #4', ...more]);
  });

  test.each<[string, Phase[], Reply, string[]]>([
    ['a "not cleared"', [at(23, 'not_cleared')], reply(16, 15), ['30.5 not_cleared #5']],
    ['one that has no time', [at(23, 'not_cleared')], reply(16, 15, { stamp: undefined }), ['30.5 not_cleared #5']],
    ['a sooner end date', [at(23, 'cleared', 50)], reply(16, 15), ['30 cleared #4', '50.5 cleared_expired']],
    ['a "not cleared" evaluated before it', [at(14, 'not_cleared'), at(16, 'cleared')], reply(16, 5), ['30 cleared #4']],
  ])('an answer from before it, dropped while the clearance is unread, then a "cleared" evaluated earlier: %s', async (_what, phases, dropped, more) => {
    // As above, but the read of 20, evaluated at 22, only answers at 30: after the read of 10 has been dropped at 26.
    const { text } = await play({
      dur: 60e3, returns: [10e3, 12e3, 20e3], tl: [at(-1e6, 'cleared'), ...phases], lat: replies([dropped, refused(1, 403), reply(10, 2)]),
    });
    expect(text).toEqual(['0.5 cleared #1', '13 unavailable', ...more]);
  });

  test('and one dropped while the page is asking once more counts against that answer too', async () => {
    // Dropped at 25: the read of 10, "ends 100". Dropped at 28: the read of 8, "not cleared", evaluated at 27.5. The
    // read of 25, evaluated at 25.5, answers "cleared" at 30.
    const { text } = await play({
      dur: 60e3, returns: [8e3, 10e3, 12e3, 20e3], tl: [at(-1e6, 'cleared'), at(23, 'cleared', 100), at(27, 'not_cleared')],
      lat: replies([reply(20, 19.5), reply(15, 14.5), refused(1, 403), QUICK, reply(5, 0.5)]),
    });
    expect(text).toEqual(['0.5 cleared #1', '13 unavailable', '20.5 cleared #5', '25 unavailable', '30.5 not_cleared #7']);
  });

  test('it does not count against a "cleared" from a read sent after it landed, also when it has no time', async () => {
    const { text, sent } = await play({
      dur: 60e3, returns: [10e3, 12e3, 40e3], tl: [at(-1e6, 'cleared'), at(14, 'not_cleared'), at(16, 'cleared')],
      lat: replies([reply(16, 5, { stamp: undefined }), refused(1, 403)]),
    });
    expect(text).toEqual(['0.5 cleared #1', '13 unavailable', '40.5 cleared #4']);
    expect(sent).toBe('R0 R10 R12 R40');
  });

  test('two "cleared" answers evaluated before it: the page asks once', async () => {
    // Dropped at 26. The reads of 20 and 21, evaluated at 22, answer at 30 and 31; the read of 30 answers at 35.
    const { text, sent } = await play({
      dur: 60e3, returns: [10e3, 12e3, 20e3, 21e3], tl: [at(-1e6, 'cleared'), at(23, 'not_cleared')],
      lat: replies([reply(16, 15), refused(1, 403), reply(10, 2), reply(10, 1), reply(5, 1)]),
    });
    expect(text).toEqual(['0.5 cleared #1', '13 unavailable', '35 not_cleared #6']);
    expect(sent).toBe('R0 R10 R12 R20 R21 E30');
  });

  test('of two answers dropped like that, the one evaluated last counts', async () => {
    // The reads of 10 and 11 answer "not cleared" at 27 (evaluated at 25) and at 28 (evaluated at 15).
    const { text } = await play({
      dur: 60e3, returns: [10e3, 11e3, 12e3, 20e3],
      tl: [at(-1e6, 'cleared'), at(14, 'not_cleared'), at(16, 'cleared'), at(23, 'not_cleared')],
      lat: replies([reply(17, 15), reply(17, 4), refused(1, 403), reply(10, 2)]),
    });
    expect(text).toEqual(['0.5 cleared #1', '13 unavailable', '30.5 not_cleared #6']);
  });

  test('a failed read after it brings back no "not checked since" from before it', async () => {
    const words = await wordsAtLastRead({
      dur: 41e3, returns: [10e3, 20e3, 40e3], tl: [at(-1e6, 'cleared')], lat: replies([refused(1, 403), reply(1, 0, { fail: true })]),
    });
    expect(words).toContain('Clearance could not be read just now.');
    expect(words).not.toContain('not checked since');
  });

  test('refused at the end date, it is asked about again, and comes back when a later read is let in', async () => {
    const { text, sent } = await play({
      dur: 150e3, returns: [], tl: [START, at(59, 'cleared')], lat: replies([refused(1, 401), refused(1, 401)]),
    });
    expect(text).toEqual(['0.5 cleared #1', '61 unavailable', '120.5 cleared #4']);
    expect(sent).toBe('R0 E60 E90 E120');
  });

  test('the page does not wait for a read that can no longer count: it asks at the next half minute', async () => {
    // The "cleared" of 110 is held back for the newer reads. The read of 90 is refused at 112; that of 95 stays silent.
    const { text, sent } = await play({
      dur: 160e3, returns: [95e3], tl: [START, at(59, 'cleared')], lat: replies([reply(50, 1), refused(22, 403), SILENT]),
    });
    expect(sent).toBe('R0 E60 E90 R95 E120');
    expect(text).toEqual(['0.5 cleared #1', '75 unavailable', '120.5 cleared #5']);
  });

  test('refused while a "cleared" is being confirmed: neither "cleared" is shown', async () => {
    const { text, sent } = await play({
      dur: 60e3, returns: [10e3, 20e3], tl: [at(-1e6, 'cleared'), at(5, 'not_cleared'), at(15, 'cleared')], lat: replies([QUICK, QUICK, refused(1, 403)]),
    });
    expect(sent).toBe('R0 R10 R20 E20.5');
    expect(text).toEqual(['0.5 cleared #1', '10.5 not_cleared #2', '21.5 unavailable']);
  });

  test('signed out, it says so', async () => {
    const words = await wordsAtLastRead({ dur: 41e3, returns: [10e3, 40e3], tl: [at(-1e6, 'cleared')], lat: replies([refused(1, 401), SILENT]) });
    expect(words).toContain('Your session has ended. Sign in again to see this clearance. Unknown is not cleared.');
  });
});

describe('the server\'s clock set back an hour (OVERWATCH 8064555824)', () => {
  const HOUR = 3600e3;
  /** Set back at `from`; `until`, if given, is when it is put right. */
  const setBack = (from: number, until = Infinity) => (t: number) => (t >= from * 1000 && t < until * 1000 ? -HOUR : 0);

  test('a "not cleared" sent after the shown "cleared" replaces it, whatever its time', async () => {
    const { text } = await play({ dur: 60e3, returns: [30e3], tl: [at(-1e6, 'cleared'), at(20, 'not_cleared')], lat: replies([]), serverClock: setBack(10) });
    expect(text).toEqual(['0.5 cleared #1', '30.5 not_cleared #2']);
  });

  test('so does an "expired", and a read that fails', async () => {
    // "Expired" goes by the server's clock, so this end date is one that has passed on the clock set back too.
    const tl = [at(-1e6, 'cleared'), at(20, 'cleared', -4000)];
    expect((await play({ dur: 60e3, returns: [30e3], tl, lat: replies([]), serverClock: setBack(10) })).text).toEqual(['0.5 cleared #1', '30.5 cleared_expired']);
    expect((await play({ dur: 60e3, returns: [30e3], tl, lat: replies([reply(1, 0, { fail: true })]), serverClock: setBack(10) })).text).toEqual(['0.5 cleared #1', '31 unavailable']);
  });

  test('"cleared" comes back only once the server\'s time is past every time already seen, and then confirmed', async () => {
    // 30: "not cleared" at an earlier time than the "cleared" of 0. 60: "cleared", later than that one but not than the
    // first, so it is not shown and not asked about. 90: the clock is right again.
    const { text, sent } = await play({
      dur: 120e3, returns: [30e3, 60e3, 90e3], tl: [at(-1e6, 'cleared'), at(20, 'not_cleared'), at(50, 'cleared')], lat: replies([]), serverClock: setBack(10, 80),
    });
    expect(text).toEqual(['0.5 cleared #1', '30.5 not_cleared #2', '91 cleared #5']);
    expect(sent).toBe('R0 R30 R60 R90 E90.5');
  });

  test('a "cleared" on an older time does not bring "cleared" back over unread either', async () => {
    const { text } = await play({ dur: 90e3, returns: [20e3, 60e3], tl: [at(-1e6, 'cleared')], lat: replies([SILENT]), serverClock: setBack(10) });
    expect(text).toEqual(['0.5 cleared #1', '35 unavailable']);
  });

  test('a "cleared" still up takes the sooner end date of a newer answer, so it is asked about then', async () => {
    const { text, untrue } = await play({
      dur: 90e3, returns: [30e3], tl: [at(-1e6, 'cleared'), at(20, 'cleared', 60)], lat: replies([]), serverClock: setBack(10),
    });
    // At 60 the server, an hour behind, still says "cleared, ends 60": unread, until its clock passes the times seen.
    expect(text).toEqual(['0.5 cleared #1', '60.5 unavailable']);
    expect(untrue).toBe(0.5);
  });

  test.each([
    ['has passed by the time it lands, so the clearance is unread at once', [30e3], [reply(14)], [at(-1e6, 'cleared'), at(20, 'cleared', 40)],
      ['0.5 cleared #1', '44 unavailable']],
    ['is later than one that has passed on screen: never kept up on an older time', [], [], [START, at(50, 'cleared', 63)],
      ['0.5 cleared #1', '60.5 unavailable']],
  ])('a newer "cleared" whose end date %s', async (_what, returns, list, tl, shown) => {
    const { text } = await play({ dur: 120e3, returns, tl, lat: replies(list), serverClock: setBack(10) });
    expect(text).toEqual(shown);
  });

  test('a "not cleared" sent after a "pending" replaces it, whatever its time', async () => {
    const { text } = await play({ dur: 60e3, returns: [30e3], tl: [at(-1e6, 'pending'), at(20, 'not_cleared')], lat: replies([]), serverClock: setBack(10) });
    expect(text).toEqual(['0.5 pending #1', '30.5 not_cleared #2']);
  });

  test('a "not cleared" is shown where the screen has no reading, whatever its time', async () => {
    const { text } = await play({
      // The return of 73 fails; the one of 61, evaluated at 81 on the clock set back, lands at 101.
      dur: 120e3, returns: [61e3, 73e3], tl: [START, at(59, 'not_cleared')],
      lat: replies([reply(12), reply(40, 20), reply(1, 0, { fail: true })]), serverClock: setBack(75),
    });
    expect(text).toEqual(['0.5 cleared #1', '72 not_cleared #2', '74 unavailable', '101 not_cleared #3']);
  });

  test('a "not cleared" sent after the "cleared" on screen replaces it also when a newer read was answered before', async () => {
    // The return of 92 shows at 95, then the read of 60, evaluated later, at 98. The read of 90 is evaluated at 104.
    const { text } = await play({
      dur: 150e3, returns: [92e3], tl: [START, at(59, 'cleared'), at(100, 'not_cleared')],
      lat: replies([reply(38, 36), reply(20, 14), reply(3)]), serverClock: setBack(99),
    });
    expect(text).toEqual(['0.5 cleared #1', '75 unavailable', '95 cleared #4', '98 cleared #2', '105 unavailable', '110 not_cleared #3']);
  });

  // CHATGPT R1 and R2 on 420ec873 (8073849420). The return of 92 shows "cleared" at 95; the read of 60, evaluated later,
  // replaces it at 98. So the read of 90 was sent after the answer on screen, and before the newest one answered.
  const overlapping = (third: Reply, more: Partial<Timeline>): Timeline => ({
    dur: 150e3, returns: [92e3], tl: [START, at(59, 'cleared')], lat: replies([reply(38, 36), third, reply(3)]), ...more,
  });
  test.each([
    ['fails', reply(20, 14, { fail: true })],
    ['is silent', SILENT],
  ])('a read sent after the "cleared" on screen that %s takes it down, and the page asks again, also when a newer read was answered before', async (_what, third) => {
    const { text } = await play(overlapping(third, { tl: [START, at(59, 'cleared'), at(100, 'not_cleared')] }));
    expect(text).toEqual(['0.5 cleared #1', '75 unavailable', '95 cleared #4', '98 cleared #2', '105 unavailable', '135.5 not_cleared #5']);
  });
  test('its sooner end date counts too, on a clock set back meanwhile', async () => {
    const { text } = await play(overlapping(reply(20, 14), { tl: [START, at(59, 'cleared'), at(100, 'cleared', 109)], serverClock: setBack(99, 108) }));
    expect(text).toEqual(['0.5 cleared #1', '75 unavailable', '95 cleared #4', '98 cleared #2', '105 unavailable', '135.5 cleared_expired']);
    const soon = await play(overlapping(reply(14, 12), { tl: [START, at(59, 'cleared'), at(100, 'cleared', 109)], serverClock: setBack(99, 108) }));
    expect(soon.text).toEqual(['0.5 cleared #1', '75 unavailable', '95 cleared #4', '98 cleared #2', '109.5 cleared_expired']);
  });

  test.each([
    // The return of 10, evaluated at 12, lands at 22 with no end date. The one sent after it said "ends 60" at 21, on
    // an older time than the "cleared" of 0, or (set back ten seconds) on one between the two.
    ['an hour', 3600e3, ['0.5 cleared #1', '22 cleared #2', '60.5 unavailable']],
    // At 60 this server still says "cleared" itself, and is asked again half a minute later.
    ['ten seconds', 10e3, ['0.5 cleared #1', '21 cleared #3', '22 cleared #2', '60.5 cleared #4', '90.5 cleared_expired']],
  ])('a sooner end date is not undone by a "cleared" sent before it, the clock set back %s', async (_what, by, shown) => {
    const { text } = await play({
      dur: 200e3, returns: [10e3, 20e3], tl: [at(-1e6, 'cleared'), at(15, 'cleared', 60)],
      lat: replies([reply(12, 2), reply(1, 0.5)]), serverClock: (t) => (t >= 13e3 ? -by : 0),
    });
    expect(text).toEqual(shown);
  });

  test('known limit: while the server\'s clock is behind, a fresh open says "cleared" past the end date, until that clock passes it', async () => {
    // The end date passed ten seconds before the page opened, and the server's clock is a minute behind.
    const { text } = await play({ dur: 120e3, returns: [], tl: [at(-1e6, 'cleared', -10)], lat: replies([]), serverClock: () => -60e3 });
    expect(text.at(0)).toBe('0.5 cleared #1');
    expect(text.at(-1)).toBe('61 cleared_expired');
  });

  // The case no rule on the page can see: OVERWATCH asked for it to be stated.
  test('known limit: a "not cleared" sent before the shown "cleared" and evaluated after it, on a clock set back between the two, is dropped until the next return', async () => {
    const { text } = await play({
      dur: 150e3, returns: [61e3, 120e3], tl: [START, at(60.5, 'cleared'), at(70, 'not_cleared')],
      lat: replies([reply(20, 15), reply(4)]), serverClock: setBack(68),
    });
    expect(text).toEqual(['0.5 cleared #1', '65 cleared #3', '120.5 not_cleared #4']);
  });
});
