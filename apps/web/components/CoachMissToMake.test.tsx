/**
 * @jest-environment jsdom
 */

// CHANGED-1 named test (docs/current/CHANGED1_PLAN.md section 6): the "Missed,
// then made" section on the coach attempt log. What these pin: a miss later
// made is shown beside its make, each line "same" or "recorded differently";
// interventions and holds come from the two existing GETs for the athlete on
// screen only; a failed read says so and never "None recorded"; nothing
// claims a cause.

import { act, render, screen } from '@testing-library/react';

import CoachMissToMake from './CoachMissToMake';
import type { MissToMakeAttemptRow } from '@/src/lib/missToMake';

const D1 = '2026-12-01T22:00:00.000Z';
const D2 = '2026-12-02T22:00:00.000Z';
const D3 = '2026-12-03T22:00:00.000Z';

function attempt(id: string, achieved: number, at: string, extra: Partial<MissToMakeAttemptRow> = {}): MissToMakeAttemptRow {
  return {
    attempt_id: id, athlete_id: 'ath-1', context_type: 'open_floor', context_id: null, metric_kind: 'reps',
    direction: 'at_least', attempted_at: at, review_state: null, effective_target_value: '10',
    effective_achieved_value: String(achieved), effective_made: achieved >= 10, partial_held: null,
    partial_did_not_hold: null, note: '', recorded_by_role: 'athlete', ...extra,
  };
}

const MISS = attempt('att-1', 8, D1);
const MAKE = attempt('att-2', 10, D3, { recorded_by_role: 'coach', review_state: 'confirmed' });

const EXECUTIONS = [
  { execution_id: 'ex-1', athlete_id: 'ath-1', protocol_title: 'Footwork reset', version: 1, status: 'completed', actual_start: D2, actual_end: D2, created_at: D2 },
  { execution_id: 'ex-2', athlete_id: 'ath-2', protocol_title: 'Someone else', version: 1, status: 'completed', actual_start: D2, actual_end: D2, created_at: D2 },
  // A correction: a new row whose created_at is the correction's time, after the make.
  { execution_id: 'ex-3', athlete_id: 'ath-1', protocol_title: 'Guard drill', version: 2, status: 'completed', actual_start: null, actual_end: D2, created_at: '2027-01-15T22:00:00.000Z' },
];
const HOLDS = [
  { hold_id: 'h-1', athlete_id: 'ath-1', scope: 'contact_only', status: 'lifted', placed_at: D1, lifted_at: D2, expires_at: null },
];

function mockFetch(answers: { executions?: unknown; holds?: unknown; fail?: boolean }) {
  return jest.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (answers.fail) return { ok: false, json: async () => ({}) } as Response;
    if (url.includes('/intervention-executions')) return { ok: true, json: async () => answers.executions } as Response;
    if (url.includes('/training-holds')) return { ok: true, json: async () => answers.holds } as Response;
    throw new Error(`unexpected ${url}`);
  }) as unknown as typeof fetch;
}

async function show(attempts: MissToMakeAttemptRow[]) {
  await act(async () => {
    render(<CoachMissToMake athleteId="ath-1" attempts={attempts} />);
  });
}

afterEach(() => jest.restoreAllMocks());

test('a miss later made is shown beside the make, line by line, with what was recorded in between', async () => {
  const fetchMock = mockFetch({ executions: { items: EXECUTIONS }, holds: { ok: true, holds: HOLDS } });
  global.fetch = fetchMock;
  await show([MAKE, MISS]);

  const urls = (fetchMock as unknown as jest.Mock).mock.calls.map(([url]) => String(url));
  expect(urls).toEqual(expect.arrayContaining([
    expect.stringContaining('/api/pilot/coach/intervention-executions?athlete_id=ath-1'),
    expect.stringContaining('/api/pilot/training-holds?athlete_id=ath-1'),
  ]));
  expect(urls).toHaveLength(2);

  const rowText = (label: string) => screen.getByRole('rowheader', { name: label }).closest('tr')!.textContent;
  expect(rowText('Target')).toBe('Target10 reps10 repssame');
  expect(rowText('Result')).toBe('Result8 reps10 repsrecorded differently');
  expect(rowText('Coach review')).toBe('Coach reviewNot reviewedConfirmedrecorded differently');
  expect(rowText('Recorded by')).toBe('Recorded byathletecoachrecorded differently');
  expect(rowText('Note')).toBe('NoteNo noteNo notesame');

  expect(screen.getByText(/Between them: 2 days · At this measure: no other attempts · 0 attempts read separately/)).toBeTruthy();
  expect(screen.getByText(/^Footwork reset · completed · /)).toBeTruthy();
  expect(screen.queryByText(/Someone else/)).toBeNull();
  expect(screen.getByText(/^Guard drill · completed · start not on this corrected record to /)).toBeTruthy();
  expect(screen.getByText(/^No contact · placed .* · lifted /)).toBeTruthy();
  expect(screen.getByText(/from the training holds record/)).toBeTruthy();
  expect(screen.getByRole('heading').parentElement?.textContent).toContain(
    'When no assignment was recorded, attempts at the same metric and place are read together, whatever the drill; a recorded session id is its own place. Drill and scale level are not compared here.',
  );

  const text = document.body.textContent ?? '';
  for (const word of [/because/i, /fixed/i, /caused/i, /improv/i, /score/i]) expect(text).not.toMatch(word);
});

// ATTREAD-1d: the count is every attempt not read with the pair, the same metric in another session included.
test('a same-metric attempt from another session is counted as read separately', async () => {
  global.fetch = mockFetch({ executions: { items: [] }, holds: { ok: true, holds: [] } });
  const inSession = (id: string) => ({ context_type: 'session', context_id: id });
  await show([
    attempt('att-1', 8, D1, inSession('ses-1')),
    attempt('att-6', 9, D2, inSession('ses-2')),
    attempt('att-2', 10, D3, inSession('ses-1')),
  ]);
  expect(screen.getByText(/At this measure: no other attempts · 1 attempt read separately$/)).toBeTruthy();
});

test('a read that fails says so, never "None recorded"', async () => {
  global.fetch = mockFetch({ fail: true });
  await show([MISS, MAKE]);
  expect(screen.getByText('Interventions could not be read')).toBeTruthy();
  expect(screen.getByText('Holds could not be read')).toBeTruthy();
  expect(screen.queryByText('None recorded')).toBeNull();
});

test('a holds answer that does not say ok is not read as no holds', async () => {
  global.fetch = mockFetch({ executions: { items: [] }, holds: { holds: [] } });
  await show([MISS, MAKE]);
  expect(screen.getByText('Holds could not be read')).toBeTruthy();
  expect(screen.getByText('None recorded')).toBeTruthy(); // the interventions list, read and empty
});

test('with no miss made again, nothing is fetched and the section says so', async () => {
  const fetchMock = mockFetch({});
  global.fetch = fetchMock;
  await show([MISS, attempt('att-3', 9, D3)]);
  expect(screen.getByText('No missed attempt in the 2 attempts read for this athlete was made again at the same or a harder target.')).toBeTruthy();
  expect(document.body.textContent).not.toMatch(/newest 50/);
  expect(fetchMock).not.toHaveBeenCalled();
});

test('rows without their reviewed result are not read, and nothing is fetched', async () => {
  const fetchMock = mockFetch({});
  global.fetch = fetchMock;
  const unreviewed = [{ ...MISS }, { ...MAKE }];
  for (const row of unreviewed) delete row.effective_made;
  await show(unreviewed);
  expect(screen.getByText('Not shown: these attempts came without their reviewed result.')).toBeTruthy();
  expect(fetchMock).not.toHaveBeenCalled();
});

// CLASSRUN-1 (R2 B-F10): interventions and holds are read with each set of comparisons. The page keys
// the panel on the athlete, so the same athlete with new attempts is the same panel: a new pair must not
// say "None recorded" from the read made before it.
describe('a new comparison for the same athlete reads again', () => {
  const D4 = '2026-12-04T22:00:00.000Z';
  const D6 = '2026-12-06T22:00:00.000Z';
  const MISS2 = attempt('att-4', 7, D4);
  const MAKE2 = attempt('att-5', 11, D6);
  const LATER = { execution_id: 'ex-9', athlete_id: 'ath-1', protocol_title: 'Late footwork', version: 1, status: 'completed', actual_start: '2026-12-05T22:00:00.000Z', actual_end: '2026-12-05T22:00:00.000Z', created_at: '2026-12-05T22:00:00.000Z' };

  function sequenced(answers: Array<() => Promise<Response>>) {
    let index = 0;
    return jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/training-holds')) return { ok: true, json: async () => ({ ok: true, holds: [] }) } as Response;
      if (!url.includes('/intervention-executions')) throw new Error(`unexpected ${url}`);
      const answer = answers[Math.min(index, answers.length - 1)];
      index += 1;
      return answer();
    }) as unknown as typeof fetch;
  }

  it('a new pair triggers a new read, shows "Reading…" until it answers, then the new record', async () => {
    let releaseSecond: (() => void) | null = null;
    const fetchMock = sequenced([
      async () => ({ ok: true, json: async () => ({ items: [] }) }) as Response,
      () => new Promise<Response>((resolve) => { releaseSecond = () => resolve({ ok: true, json: async () => ({ items: [LATER] }) } as Response); }),
    ]);
    global.fetch = fetchMock;
    let view: ReturnType<typeof render> | undefined;
    await act(async () => {
      view = render(<CoachMissToMake athleteId="ath-1" attempts={[MAKE, MISS]} />);
    });
    expect(screen.getAllByText('None recorded').length).toBeGreaterThan(0);
    await act(async () => {
      view!.rerender(<CoachMissToMake athleteId="ath-1" attempts={[MAKE2, MISS2, MAKE, MISS]} />);
    });
    const executionCalls = () => (fetchMock as unknown as jest.Mock).mock.calls.filter(([url]) => String(url).includes('/intervention-executions'));
    expect(executionCalls()).toHaveLength(2);
    expect(screen.queryByText(/Late footwork/)).toBeNull();
    expect(screen.getAllByText('Reading…').length).toBeGreaterThan(0);
    await act(async () => {
      releaseSecond!();
    });
    expect(screen.getByText(/^Late footwork · completed · /)).toBeTruthy();
    expect(screen.queryByText('Reading…')).toBeNull();
  });

  it('a failed new read says the interventions could not be read, not "None recorded"', async () => {
    global.fetch = sequenced([
      async () => ({ ok: true, json: async () => ({ items: [] }) }) as Response,
      async () => ({ ok: false, json: async () => ({}) }) as Response,
    ]);
    let view: ReturnType<typeof render> | undefined;
    await act(async () => {
      view = render(<CoachMissToMake athleteId="ath-1" attempts={[MAKE, MISS]} />);
    });
    await act(async () => {
      view!.rerender(<CoachMissToMake athleteId="ath-1" attempts={[MAKE2, MISS2, MAKE, MISS]} />);
    });
    expect(screen.getAllByText('Interventions could not be read').length).toBe(2);
    expect(screen.getAllByText('None recorded').length).toBe(2); // the holds, read and empty, for each pair
  });
});

