/**
 * @jest-environment jsdom
 */

/*
 * The coach's between-two-tests panel (lane ADAPT-1b, CAP-D-009). Pinned: it reads ONE athlete and
 * draws nothing for an answer about another; the standing line about what a difference may claim
 * is always shown; differences are "more"/"less"/"the same", never better, worse or improved;
 * another method is not compared, a missing or blank method reads as not recorded, and the shuttle gets no difference; an empty register reads "No
 * register marks", never "absent on 0"; a part that could not be read says so, never zero; a coach
 * outside the athlete's roster is told why no rest marks show; a failed read says it failed.
 */

import { act, render, screen } from '@testing-library/react';
import type { ReactElement } from 'react';

import RetestTrainingPanel from './RetestTrainingPanel';

const read = <T,>(value: T) => ({ status: 'read' as const, value });
const between = (over: Record<string, unknown> = {}) => ({
  first_day: '2026-10-02', last_day: '2026-10-09', days: 8,
  register: read({ present: 3, absent: 1, excused: 0 }),
  attempts: read({ total: 7, by_measure: [{ metric_kind: 'reps', count: 4 }, { metric_kind: 'time_seconds', count: 3 }] }),
  holds: read([
    { scope: 'contact_only', first_day: '2026-10-03', last_day: '2026-10-04' },
    { scope: 'all_training', first_day: '2026-10-08', last_day: null },
    { scope: 'conditioning_only', first_day: '2026-09-20', last_day: '2026-10-02' },
  ]),
  rest_marks: read([{ kind: 'away', first_day: '2026-10-09', last_day: '2026-10-09' }]),
  ...over,
});
const result = (administered_on: string, value: number, extra: Record<string, unknown> = {}) =>
  ({ administered_on, value, shuttle: null, method: null, ...extra });

const PAYLOAD = {
  ok: true,
  athlete_id: 'ath-1',
  truncated: false,
  groups: [
    {
      protocol_id: 'ppbf-jump-cmj-height', test_name: 'Countermovement jump height', kind: 'jump', side: 'none', unit: 'cm', results: 2,
      pairs: [{ earlier: result('2026-10-01', 29), later: result('2026-10-10', 31), difference: { kind: 'more', amount: 2 }, between: between() }],
    },
    {
      protocol_id: 'ppbf-sprint-10m', test_name: '10-m sprint', kind: 'timed', side: 'none', unit: 's', results: 3,
      pairs: [{
        earlier: result('2026-10-01', 2.0, { method: 'timing_gates' }), later: result('2026-10-02', 2.04, { method: 'timing_gates' }),
        difference: { kind: 'more', amount: 0.04 }, between: null,
      }, {
        earlier: result('2026-10-01', 2.1, { method: 'stopwatch' }), later: result('2026-10-01', 2.0, { method: 'timing_gates' }),
        difference: { kind: 'not_compared' }, between: null,
      }],
    },
    {
      protocol_id: 'ppbf-shuttle-20m', test_name: '20-m shuttle run', kind: 'shuttle', side: 'none', unit: 'level', results: 2,
      pairs: [{
        earlier: result('2026-10-01', 7, { shuttle: 3 }), later: result('2026-11-01', 8, { shuttle: 1 }), difference: { kind: 'not_computed' },
        between: between({
          first_day: '2026-10-02', last_day: '2026-10-31', days: 30,
          register: read({ present: 0, absent: 0, excused: 0 }),
          attempts: { status: 'unavailable' },
          holds: read([]),
          rest_marks: { status: 'not_on_roster' },
        }),
      }],
    },
    {
      protocol_id: 'ppbf-mobility-hip-ir', test_name: 'Hip internal rotation', kind: 'mobility', side: 'left', unit: 'deg', results: 2,
      pairs: [{
        earlier: result('2026-10-01', 30, { method: 'goniometer' }), later: result('2026-10-15', 30, { method: 'goniometer' }),
        difference: { kind: 'same' },
        between: between({ register: { status: 'unavailable' }, holds: { status: 'unavailable' }, rest_marks: { status: 'unavailable' } }),
      }],
    },
    { protocol_id: 'ppbf-cod-505-5m', test_name: '505 out-and-back (5 m)', kind: 'timed', side: 'right', unit: 's', results: 1, pairs: [] },
  ],
};

let fetchMock: jest.Mock;
const respond = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body }) as Response;

async function show(body: unknown, status = 200) {
  fetchMock = jest.fn(async () => respond(status, body));
  global.fetch = fetchMock as unknown as typeof fetch;
  await act(async () => {
    render(<RetestTrainingPanel athleteId="ath-1" athleteName="Ana Boxer" />);
  });
}

const text = () => document.body.textContent ?? '';

test('reads one athlete, from the retest-training route', async () => {
  await show(PAYLOAD);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(String(fetchMock.mock.calls[0][0])).toMatch(/\/api\/pilot\/coach\/retest-training\?athlete_id=ath-1$/);
  expect(screen.getByRole('heading', { name: 'Between two tests for Ana Boxer' })).toBeTruthy();
});

test('the line about what a difference may claim is always shown, even when the read fails', async () => {
  await show(PAYLOAD);
  expect(text()).toContain('No reliability, smallest real change or retest interval is established for these tests here');
  expect(text()).toContain('Nothing here says the training caused it.');
  document.body.innerHTML = '';
  await show({ error: 'boom' }, 500);
  expect(text()).toContain('No reliability, smallest real change or retest interval is established for these tests here');
  expect(screen.getByRole('alert').textContent).toContain('could not be read');
});

test('differences are as recorded, with no better, worse or improved word', async () => {
  await show(PAYLOAD);
  expect(text()).toContain('2 cm more than on');
  expect(text()).toContain('0.04 s more than on October 1, 2026.');
  expect(text()).toContain('Taken another way on October 1, 2026 (stopwatch), so not compared.');
  expect(text()).toContain('level 8, shuttle 1');
  expect(text()).toContain('level 7, shuttle 3');
  expect(text()).toContain('No difference is worked out for this test');
  expect(text()).toContain('The same as on');
  // The standing line names "improvement" only to say a difference is not called one; the pairs never use such a word.
  const pairs = screen.getAllByTestId('retest-group').map((el) => el.textContent ?? '').join(' ');
  expect(pairs).not.toMatch(/better|worse|improv|declin|faster|slower|responder|score|rank/i);
});

test.each([
  [null, 'stopwatch', 'the earlier result'],
  ['   ', 'stopwatch', 'the earlier result'],
  ['stopwatch', null, 'the later result'],
  ['stopwatch', '   ', 'the later result'],
  [null, null, 'either result'],
  ['', '  ', 'either result'],
])('a method of %j then %j reads as not recorded, not as taken another way', async (first, second, which) => {
  const sprint = PAYLOAD.groups[1];
  await show({
    ...PAYLOAD,
    groups: [{
      ...sprint,
      pairs: [{
        earlier: result('2026-10-01', 2.1, { method: first }), later: result('2026-10-10', 2.0, { method: second }),
        difference: { kind: 'not_compared' }, between: null,
      }],
    }],
  });
  expect(text()).toContain(`No method recorded for ${which}, so not compared.`);
  expect(text()).not.toContain('Taken another way');
  expect(text()).not.toMatch(/\(\s*\)/);
});

test('the days between are shown with each record as recorded', async () => {
  await show(PAYLOAD);
  expect(text()).toContain('(8 days)');
  expect(text()).toContain('Register: present on 3 days, absent on 1, excused on 0.');
  expect(text()).toContain('7 attempts logged (reps 4, time 3).');
  expect(text()).toContain('Hold on contact work,');
  expect(text()).toMatch(/Hold on all training, from October 8, 2026, still on\./);
  expect(text()).toContain('Away, ');
  expect(text()).toContain('Same day, no days between.');
  expect(text()).toContain('Next day, no days between.');
  // The 505's side is the turning foot; mobility keeps left / right.
  expect(text()).toContain('Done once so far: 505 out-and-back (5 m), turning off the right foot.');
  expect(text()).toContain('Hip internal rotation, left');
  // An older hold type the app never acted on is not shown as if conditioning had been paused.
  expect(text()).toContain('Hold, conditioning only (recorded; the app does not act on this hold type), September 20, 2026 to October 2, 2026.');
  expect(text()).not.toContain('Hold on conditioning');
});

test('an empty register is "no marks", never "absent on 0"; an unread part says so, never zero', async () => {
  await show(PAYLOAD);
  expect(text()).toContain('No register marks in these days.');
  expect(text()).not.toContain('present on 0 days');
  expect(text()).toContain('Attempts: Could not be read.');
  expect(text()).toContain('Register: Could not be read.');
  expect(text()).toContain('Holds: Could not be read.');
  expect(text()).toContain('Rest and away marks: Could not be read.');
  expect(text()).toContain("Rest and away marks are not shown for an athlete who is no longer on the gym's roster.");
  expect(text()).toContain('No holds in these days.');
});

test('an answer about another athlete is not drawn', async () => {
  await show({ ...PAYLOAD, athlete_id: 'ath-2' });
  expect(screen.queryAllByTestId('retest-group')).toHaveLength(0);
  expect(screen.getByRole('alert').textContent).toContain('could not be read');
});

test('nothing repeated yet, and a cut history, are said plainly', async () => {
  await show({ ...PAYLOAD, truncated: true, groups: [PAYLOAD.groups[4]] });
  expect(text()).toContain('No physical test repeated yet.');
  expect(text()).toContain('Older results exist and are not shown here.');
});

test('a late answer for an earlier athlete is never drawn after switching', async () => {
  let releaseAna!: (r: Response) => void;
  fetchMock = jest.fn((input: RequestInfo | URL) => (String(input).endsWith('ath-1')
    ? new Promise<Response>((resolve) => { releaseAna = resolve; })
    : Promise.resolve(respond(200, { ...PAYLOAD, athlete_id: 'ath-2', groups: [PAYLOAD.groups[4]] }))));
  global.fetch = fetchMock as unknown as typeof fetch;
  let rerender!: (ui: ReactElement) => void;
  await act(async () => {
    ({ rerender } = render(<RetestTrainingPanel athleteId="ath-1" athleteName="Ana Boxer" />));
  });
  // Same component instance (no key), as the guard must hold without the page's key.
  await act(async () => {
    rerender(<RetestTrainingPanel athleteId="ath-2" athleteName="Ben Boxer" />);
  });
  await act(async () => {
    releaseAna(respond(200, PAYLOAD));
  });
  expect(text()).toContain('Between two tests for Ben Boxer');
  expect(text()).toContain('No physical test repeated yet.');
  expect(text()).not.toContain('Countermovement jump height');
});

test('an athlete\'s drawn record leaves the screen as soon as another athlete is chosen', async () => {
  fetchMock = jest.fn((input: RequestInfo | URL) => (String(input).endsWith('ath-1')
    ? Promise.resolve(respond(200, PAYLOAD))
    : new Promise<Response>(() => {})));
  global.fetch = fetchMock as unknown as typeof fetch;
  let rerender!: (ui: ReactElement) => void;
  await act(async () => {
    ({ rerender } = render(<RetestTrainingPanel athleteId="ath-1" athleteName="Ana Boxer" />));
  });
  expect(text()).toContain('Countermovement jump height');
  await act(async () => {
    rerender(<RetestTrainingPanel athleteId="ath-2" athleteName="Ben Boxer" />);
  });
  expect(text()).toContain('Loading tests and training...');
  expect(text()).not.toContain('Countermovement jump height');
});
