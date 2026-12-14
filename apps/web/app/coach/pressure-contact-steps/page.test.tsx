/**
 * @jest-environment jsdom
 */

/*
 * Practice to Live (lane PRESS-1b, CAP-G-009; plan docs/current/PRESS1_PLAN.md,
 * GO for 1b on #2523; Jason "A and A"). The lane's named pass/fail test. Pinned:
 * - reads are GETs for exactly the chosen athlete, measure and period; nothing
 *   is written;
 * - the two steps and every context line show counts and values as recorded,
 *   in the words of the plan, with how many attempts each step rests on;
 * - the page says the order inside a step is list order, not contact order (Q1 A);
 * - no rate, percentage, verdict or label of the athlete appears;
 * - a refused or failed read never reads as "no attempts";
 * - an answer for another athlete or measure is not drawn.
 */

import { act, fireEvent, render, screen } from '@testing-library/react';

import PressureContactStepsPage from './page';

const gateRoles: string[][] = [];
jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ allowedRoles, children }: { allowedRoles: string[]; children: React.ReactNode }) => {
    gateRoles.push([...allowedRoles]);
    return <>{children}</>;
  },
}));
jest.mock('@/components/BackHome', () => ({ __esModule: true, default: () => null }));

type Answer = { status: number; body: unknown };
let answer: (url: string) => Answer | Promise<Answer>;
let calls: Array<{ url: string; method: string }>;

const at = (day: number) => new Date(Date.UTC(2026, 11, day, 15, 0)).toISOString();

function line(context: string, overrides: Record<string, unknown> = {}) {
  return { context_type: context, attempts: 0, met: 0, missed: 0, partly_done: 0, no_target: 0, disputed: 0, shown: [], more: 0, ...overrides };
}

function readout(overrides: Record<string, unknown> = {}) {
  return {
    days: 60,
    measures: [{ metric_kind: 'reps', attempts: 9 }, { metric_kind: 'time_seconds', attempts: 2 }],
    metric_kind: 'reps',
    context_order: 'list_order',
    steps: [
      { step: 'controlled_practice', attempts: 2, contexts: [
        line('session', { attempts: 2, met: 1, missed: 1, shown: [
          { attempted_at: at(3), gym_day: '2026-12-03', achieved: 12, target: 10, direction: 'at_least', outcome: 'met' },
          { attempted_at: at(2), gym_day: '2026-12-02', achieved: 1, target: 10, direction: 'at_least', outcome: 'missed' },
        ] }),
        line('drill_assignment'),
        line('assessment', { disputed: 1 }),
      ] },
      { step: 'live_sparring', attempts: 4, contexts: [
        line('technical_sparring'),
        line('sparring_games'),
        line('sparring_drills', { attempts: 4, met: 1, missed: 1, partly_done: 1, no_target: 1, disputed: 1, more: 0, shown: [
          { attempted_at: at(4), gym_day: '2026-12-04', achieved: 12, target: 15, direction: 'at_least', outcome: 'missed' },
        ] }),
        line('open_sparring'),
      ] },
    ],
    not_placed: 2,
    not_placed_disputed: 0,
    read_limit_hit: false,
    ...overrides,
  };
}

beforeEach(() => {
  calls = [];
  answer = (url) => url.includes('/athletes/list')
    ? { status: 200, body: { items: [{ athlete_id: 'ath-1', full_name: 'First Athlete' }, { athlete_id: 'ath-2', full_name: 'Second Athlete' }] } }
    : url.includes('metric_kind=')
      ? { status: 200, body: readout() }
      : { status: 200, body: readout({ metric_kind: null, steps: null, not_placed: 0 }) };
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, method: init?.method ?? 'GET' });
    const { status, body } = await answer(url);
    return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
  }) as typeof fetch;
});

async function choose(id: string, value: string) {
  await act(async () => {
    fireEvent.change(document.getElementById(id) as HTMLSelectElement, { target: { value } });
  });
}

async function open() {
  await act(async () => {
    render(<PressureContactStepsPage />);
  });
  await choose('press-athlete', 'ath-1');
  await choose('press-measure', 'reps');
}

const stepsCalls = () => calls.filter((c) => c.url.includes('/pressure-contact-steps'));

test('reads only by GET, for exactly the athlete, measure and period chosen', async () => {
  await open();
  expect(calls.every((c) => c.method === 'GET')).toBe(true);
  expect(stepsCalls().map((c) => c.url.split('?')[1])).toEqual([
    'athlete_id=ath-1&days=60',
    'athlete_id=ath-1&days=60&metric_kind=reps',
  ]);
  await choose('press-period', '90');
  expect(stepsCalls().at(-1)?.url).toContain('athlete_id=ath-1&days=90&metric_kind=reps');
});

test('the page gate is the Transfer Check\'s: coach and admin (admin covers organization_admin), nobody else', async () => {
  await open();
  expect(gateRoles.length).toBeGreaterThan(0);
  expect(new Set(gateRoles.map((roles) => [...roles].sort().join(',')))).toEqual(new Set(['admin,coach']));
});

test('the measure picker lists the measures with their counts across all contexts', async () => {
  await open();
  expect(screen.getByRole('option', { name: 'Reps (9 attempts, all contexts)' })).toBeTruthy();
  expect(screen.getByRole('option', { name: 'Time (2 attempts, all contexts)' })).toBeTruthy();
});

test('both steps and every line show counts and values as recorded, with what each step rests on', async () => {
  await open();
  expect(screen.getByRole('heading', { name: 'Step 1 · Controlled practice' })).toBeTruthy();
  expect(screen.getByRole('heading', { name: 'Step 2 · Live sparring' })).toBeTruthy();
  expect(screen.getByText('2 attempts · with a target: 1 met, 1 missed · 0 partly done · 0 without a target', { exact: false })).toBeTruthy();
  expect(screen.getByText(/4 attempts · with a target: 1 met, 1 missed · 1 partly done · 1 without a target · 1 disputed, left out/)).toBeTruthy();
  expect(screen.getByText('12 reps, target at least 10 reps · met · 2026-12-03')).toBeTruthy();
  expect(screen.getByText('1 rep, target at least 10 reps · missed · 2026-12-02')).toBeTruthy();
  expect(screen.getByText('This step rests on 2 attempts.')).toBeTruthy();
  expect(screen.getByText('This step rests on 4 attempts.')).toBeTruthy();
  // An empty line says nothing was recorded; a line with only disputed attempts says so.
  expect(screen.getAllByText(/No attempts recorded here in this period/)).toHaveLength(4);
  expect(screen.getByText(/No attempts with a value here in this period · 1 disputed, left out/)).toBeTruthy();
  expect(screen.getByText('2 attempts in open floor or film study are not placed on a step: the Transfer Check leaves them out the same way.')).toBeTruthy();
});

test('values show as stored, unrounded; more than ten say how many more; disputed-only not-placed leads with the dispute', async () => {
  answer = (url) => url.includes('/athletes/list')
    ? { status: 200, body: { items: [{ athlete_id: 'ath-1', full_name: 'First Athlete' }] } }
    : { status: 200, body: readout({ measures: [{ metric_kind: 'hold_seconds', attempts: 12 }], metric_kind: 'hold_seconds', steps: [
      { step: 'controlled_practice', attempts: 12, contexts: [line('assessment', { attempts: 12, no_target: 12, more: 11, shown: [
        { attempted_at: at(3), gym_day: '2026-12-03', achieved: 12.345, target: null, direction: 'at_least', outcome: 'no_target' },
      ] })] },
      { step: 'live_sparring', attempts: 0, contexts: [line('open_sparring')] },
    ], not_placed: 0, not_placed_disputed: 1 }) };
  await act(async () => {
    render(<PressureContactStepsPage />);
  });
  await choose('press-athlete', 'ath-1');
  await choose('press-measure', 'hold_seconds');
  expect(screen.getByText('12.345 s · no target · 2026-12-03')).toBeTruthy();
  expect(screen.getByText('and 11 more')).toBeTruthy();
  expect(screen.getByText('1 disputed attempt in open floor or film study, left out, and not placed on a step: the Transfer Check leaves them out the same way.')).toBeTruthy();
});

test('the order inside a step is said to be list order, not contact order, in the list order itself', async () => {
  await open();
  expect(screen.getByText('Inside each step, the contexts are in the Attempt Log’s list order, not an order of contact.')).toBeTruthy();
  const names = Array.from(document.querySelectorAll('section li > p > span.font-semibold')).map((n) => n.textContent);
  expect(names).toEqual([
    'Session', 'Drill assignment', 'Assessment',
    'Technical sparring', 'Sparring games', 'Sparring drills', 'Open sparring',
  ]);
});

test('a time keeps its own direction, and nothing on the page is a rate, verdict, comparison or label', async () => {
  answer = (url) => url.includes('/athletes/list')
    ? { status: 200, body: { items: [{ athlete_id: 'ath-1', full_name: 'First Athlete' }] } }
    : { status: 200, body: readout({ measures: [{ metric_kind: 'time_seconds', attempts: 1 }], metric_kind: 'time_seconds', steps: [
      { step: 'controlled_practice', attempts: 1, contexts: [line('session', { attempts: 1, met: 1, shown: [
        { attempted_at: at(3), gym_day: '2026-12-03', achieved: 42, target: 45, direction: 'at_most', outcome: 'met' },
      ] })] },
      { step: 'live_sparring', attempts: 0, contexts: [line('open_sparring')] },
    ] }) };
  await act(async () => {
    render(<PressureContactStepsPage />);
  });
  await choose('press-athlete', 'ath-1');
  await choose('press-measure', 'time_seconds');
  expect(screen.getByText('42 s, target at most 45 s · met · 2026-12-03')).toBeTruthy();
  // The readout itself (the header's own words say it is not a score).
  const text = document.querySelector('section')?.textContent ?? '';
  expect(text).not.toBe('');
  expect(text).not.toMatch(/%|rate|score|transferring|breaks|fails|weak|strong|better|worse|than|drop|rise|pressure|under|holds up/i);
});

test('the read limit is said when hit', async () => {
  answer = (url) => url.includes('/athletes/list')
    ? { status: 200, body: { items: [{ athlete_id: 'ath-1', full_name: 'First Athlete' }] } }
    : { status: 200, body: readout({ read_limit_hit: true }) };
  await open();
  expect(screen.getByText('Only the newest 2000 attempts were read.')).toBeTruthy();
});

test('a refused or failed read never reads as no attempts', async () => {
  answer = (url) => url.includes('/athletes/list')
    ? { status: 200, body: { items: [{ athlete_id: 'ath-1', full_name: 'First Athlete' }] } }
    : { status: 403, body: { error: 'Forbidden' } };
  await act(async () => {
    render(<PressureContactStepsPage />);
  });
  await choose('press-athlete', 'ath-1');
  expect(screen.getByText('This athlete’s attempts cannot be read from this account.')).toBeTruthy();
  expect(screen.queryByText(/No attempts recorded/)).toBeNull();

  answer = (url) => url.includes('/athletes/list')
    ? { status: 200, body: { items: [] } }
    : { status: 500, body: { error: 'boom' } };
  await choose('press-period', '30');
  expect(screen.getByText(/Unable to read the attempts/)).toBeTruthy();
  expect(screen.queryByText(/No attempts recorded/)).toBeNull();
});

test('with a measure chosen, a refused or failed read shows no count in the picker, never 0 attempts', async () => {
  await open();
  for (const status of [403, 500]) {
    answer = (url) => url.includes('/athletes/list')
      ? { status: 200, body: { items: [] } }
      : { status, body: { error: 'no' } };
    await choose('press-period', status === 403 ? '30' : '90');
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(screen.getByRole('option', { name: 'Reps' })).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/0 attempts/);
  }
});

test('a failed athlete list is said, never an empty gym', async () => {
  answer = () => ({ status: 500, body: { error: 'boom' } });
  await act(async () => {
    render(<PressureContactStepsPage />);
  });
  expect(screen.getByText('The athlete list could not be read, so the athlete picker is empty.')).toBeTruthy();
});

test('a period with no attempts at all shows one empty card, not seven empty lines', async () => {
  await open();
  answer = () => ({ status: 200, body: readout({ measures: [], steps: [
    { step: 'controlled_practice', attempts: 0, contexts: [line('session')] },
    { step: 'live_sparring', attempts: 0, contexts: [line('open_sparring')] },
  ], not_placed: 0 }) });
  await choose('press-period', '30');
  expect(screen.getByText('No attempts recorded in this period')).toBeTruthy();
  expect(screen.queryByRole('heading', { name: 'Step 1 · Controlled practice' })).toBeNull();
});

test('a late answer for an earlier period or measure is not drawn', async () => {
  const pending: Array<{ url: string; resolve: (a: Answer) => void }> = [];
  await open();
  answer = (url) => new Promise<Answer>((resolve) => { pending.push({ url, resolve }); });
  await choose('press-period', '30');
  await choose('press-measure', 'time_seconds');
  const late = pending.find((p) => p.url.includes('days=30&metric_kind=reps'))!;
  await act(async () => {
    late.resolve({ status: 200, body: readout({ days: 30, read_limit_hit: true }) });
  });
  expect(screen.queryByText('Only the newest 2000 attempts were read.')).toBeNull();
  expect(screen.queryByRole('heading', { name: 'Step 1 · Controlled practice' })).toBeNull();
});

test('an answer for another athlete is not drawn, and switching athlete clears the measure', async () => {
  let release!: () => void;
  answer = (url) => {
    if (url.includes('/athletes/list')) {
      return { status: 200, body: { items: [{ athlete_id: 'ath-1', full_name: 'First Athlete' }, { athlete_id: 'ath-2', full_name: 'Second Athlete' }] } };
    }
    if (url.includes('athlete_id=ath-1') && url.includes('metric_kind=reps')) {
      return new Promise<Answer>((resolve) => { release = () => resolve({ status: 200, body: readout() }); });
    }
    // ath-1 lists its measures; ath-2 has none in the period.
    const measures = url.includes('athlete_id=ath-1') ? [{ metric_kind: 'reps', attempts: 9 }] : [];
    return { status: 200, body: readout({ metric_kind: null, steps: null, measures }) };
  };
  await open();
  expect(stepsCalls().at(-1)?.url).toContain('athlete_id=ath-1&days=60&metric_kind=reps');
  await choose('press-athlete', 'ath-2');
  await act(async () => { release(); });
  expect((document.getElementById('press-measure') as HTMLSelectElement).value).toBe('');
  expect(screen.queryByRole('heading', { name: 'Step 1 · Controlled practice' })).toBeNull();
  expect(screen.getByText('No attempts recorded in this period')).toBeTruthy();
});
