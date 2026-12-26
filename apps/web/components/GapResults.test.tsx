/** @jest-environment jsdom */

// "Readings before and after" (SHADOW U5 design sections 3 to 5 and 8): every state in the design's words, and
// that a result is never shown while a start-day change is open, after a failed read, or about an older day.

import '@testing-library/jest-dom';
import { createHash } from 'node:crypto';
import { TextEncoder } from 'node:util';

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import { GAP_OUTCOME_REASONS, type GapOutcomeReason } from '@/src/server/pilot/gapOutcome';
import type { GapOutcomeItem } from '@/src/server/pilot/gapOutcomeResults';
import { APPROVED_ATHLETE_LESSON_V1 } from '@/src/server/pilot/learningPolicyApprovedV1';
import { WELLNESS_RECENT_DAYS } from '@/src/server/pilot/wellnessTrend';

import { GapResults, gapResultWords, useGapResults } from './GapResults';
import { GapStartDayControl, useGapStartDays } from './GapStartDay';

// The engine's own reason and point lists are read below; its database client does not load in jsdom.
jest.mock('@/src/server/pilot/db', () => ({}));

type Body = Record<string, unknown>;
type Reply = { status: number; body: unknown } | 'dropped' | 'hangs' | Promise<{ status: number; body: unknown }>;

const CHECKS: NonNullable<GapOutcomeItem['checks']> = {
  singleCase: { verdict: 'effect_supported', improvedPairs: 24.5, totalPairs: 25, needed: 24 },
  dualCriterion: { verdict: 'effect', pointsBeyondBothLines: 5, afterPoints: 5, pointsNeeded: 5, immediacy: true },
};
const NEITHER: typeof CHECKS = {
  singleCase: { verdict: 'no_effect_detected', improvedPairs: 12.5, totalPairs: 25, needed: 24 },
  dualCriterion: { verdict: 'no_effect', pointsBeyondBothLines: 1, afterPoints: 5, pointsNeeded: 5, immediacy: false },
};
const result = (over: Partial<GapOutcomeItem> = {}): GapOutcomeItem => ({
  gap_id: 'gap-1', outcome: 'improvement_supported', reasons: [], measure: 'energy',
  baseline: [2, 3, 2, 3, 2], after: [4, 4, 3, 4, 4], evaluation_day: '2026-12-01', start_day: '2026-12-05',
  start_day_version: 1, start_day_changed: false, can_record_start_day: true, change_pending: false, checks: CHECKS, ...over,
});
const unassessed = (reasons: GapOutcomeReason[], over: Partial<GapOutcomeItem> = {}) => (
  result({ outcome: 'unassessed', reasons, checks: null, ...over })
);
const withheld = (over: Partial<GapOutcomeItem> = {}) => result({
  outcome: null, reasons: [], measure: null, baseline: null, after: null, start_day: null, checks: null, change_pending: true, ...over,
});
const day = (over: Body = {}): Body => ({
  gap_id: 'gap-1', evaluation_day: '2026-12-01', start_day: '2026-12-05', start_day_version: 1,
  start_day_changed: false, can_record_start_day: true, change_pending: false, ...over,
});
const items = (...list: unknown[]): Reply => ({ status: 200, body: { items: list, read_by_account_id: 'acct-made-up-1' } });
const fails = (status: number): Reply => ({ status, body: { error: 'words' } });
function later() {
  let answer!: (reply: { status: number; body: unknown }) => void;
  const reply = new Promise<{ status: number; body: unknown }>((resolve) => { answer = resolve; });
  return { reply, answer: (value: Reply) => answer(value as { status: number; body: unknown }) };
}

let days: Reply[];
let results: Reply[];
let writes: Reply[];
/** The order the reads and saves were asked for in. */
let asked: string[];
/** The last reply given is repeated once the list runs out. */
const next = (list: Reply[]) => (list.length > 1 ? list.shift()! : list[0]);

beforeEach(() => {
  jest.useFakeTimers();
  days = [items(day())];
  results = [items(result())];
  writes = [];
  asked = [];
  window.sessionStorage.clear();
  globalThis.TextEncoder ??= TextEncoder as typeof globalThis.TextEncoder;
  Object.defineProperty(globalThis.crypto, 'subtle', { configurable: true, value: {
    digest: async (_name: string, data: Uint8Array) => new Uint8Array(createHash('sha256').update(data).digest()).buffer,
  } });
  Object.defineProperty(globalThis.crypto, 'randomUUID', { configurable: true, value: () => 'request-1' });
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const isResults = url.includes('/progression/gap-outcomes?');
    const kind = init?.method === 'POST' ? 'save' : isResults ? 'results' : 'days';
    asked.push(`${kind}${/athlete_id=([^&]*)/.exec(url)?.[1] === 'ath-2' ? ' ath-2' : ''}`);
    const reply = next(kind === 'save' ? writes : isResults ? results : days);
    if (reply === 'hangs') {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      });
    }
    const answer = await reply;
    if (answer === 'dropped') throw new TypeError('network');
    return { ok: answer.status < 400, status: answer.status, json: async () => answer.body } as Response;
  }) as unknown as typeof fetch;
});

afterEach(() => {
  cleanup();
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
  jest.useRealTimers();
});

const GAPS = [{}];
function Page({ athleteId = 'ath-1', gaps = GAPS }: { athleteId?: string; gaps?: unknown[] }) {
  const startDays = useGapStartDays(athleteId, gaps);
  const gapResults = useGapResults(athleteId, gaps, startDays);
  return (
    <>
      <p role="status" data-testid="notice">{gapResults.notice}</p>
      {['gap-1', 'gap-2'].map((id) => (
        <div key={`${athleteId}-${id}`} data-testid={`card-${id}`}>
          <GapResults gapId={id} gapName={`Name ${id}`} results={gapResults} />
          <GapStartDayControl gapId={id} gapName={`Name ${id}`} startDays={startDays} />
        </div>
      ))}
    </>
  );
}

const pass = (ms = 0) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
/** The card's section, or null when it says nothing at all (its status line is there from the start, empty). */
const section = (id = 'gap-1') => {
  const found = screen.getByTestId(`gap-results-${id}`);
  return found.textContent === '' ? null : found;
};
const notice = () => screen.getByTestId('notice').textContent;
const HIGHER = 'Energy check-ins were higher after. Both checks met their bar.';
const FAILED = 'The before and after readings could not be read.';
const count = (kind: string) => asked.filter((entry) => entry === kind).length;

async function show(props: { athleteId?: string; gaps?: unknown[] } = {}) {
  const view = render(<Page {...props} />);
  await pass();
  return view;
}
/** What the card says with its detail open. */
async function opened(item: GapOutcomeItem): Promise<string[]> {
  results = [items(item)];
  days = [items()];
  await show();
  fireEvent.click(screen.getByRole('button', { name: 'Show the readings check: Name gap-1' }));
  return [...section()!.querySelectorAll('p')].map((line) => line.textContent ?? '').filter(Boolean);
}

const CHOSEN = 'Before: the last 5 energy check-ins before the start day, leaving out the 7 days that raised the gap. After: the first 5 after the start day. The start day itself is left out.';
const READINGS = [CHOSEN, 'Before: 2, 3, 2, 3, 2', 'After: 4, 4, 3, 4, 4'];
const CHECK_1 = 'Compares every before reading with every after reading. To be met, enough of those pairs must favor the after reading, and an exact chance test must say a split that uneven is unlikely to be luck. It is not judged if the earlier readings were already moving steadily.';
const CHECK_2 = 'Carries the earlier average and the earlier trend forward, each raised by a small margin based on how much the earlier readings varied. To be met, enough after readings must be above both lines for that to be unlikely by chance, and the first three after readings must average higher than the last three before. It is not judged if the earlier readings were already improving.';
const NO_STEP = 'The first three after-readings did not average higher than the last three before-readings.';
const ONE_MET = [
  'Check 1: reading against reading', 'Met its bar', CHECK_1,
  '24.5 of 25 before/after pairs favor the after reading (ties count half). Needs at least 24.',
];
const TWO_NOT_MET = [
  'Check 2: against the earlier pattern', 'Did not meet its bar', CHECK_2,
  '1 of 5 after readings are above both the earlier average and the earlier trend, each with a small margin. Needs 5, and a step up straight away.',
  NO_STEP,
];

describe('a judged result (design 4.1, 4.2 and 5)', () => {
  test('improvement supported', async () => {
    expect(await opened(result())).toEqual([
      HIGHER,
      'This compares 5 check-ins before the start day with 5 after. It does not show why the readings changed, or that the change will last.',
      ...ONE_MET,
      'Check 2: against the earlier pattern', 'Met its bar', CHECK_2,
      '5 of 5 after readings are above both the earlier average and the earlier trend, each with a small margin. Needs 5, and a step up straight away.',
      ...READINGS,
    ]);
  });

  test('no improvement shown: neither check met its bar', async () => {
    expect(await opened(result({ outcome: 'no_improvement_shown', checks: NEITHER }))).toEqual([
      'No improvement shown by these readings.',
      'In simulations with this few readings, even meaningful improvements were often missed. This result does not establish that the athlete got worse. It is not a finding against the drill.',
      'Check 1: reading against reading', 'Did not meet its bar', CHECK_1,
      '12.5 of 25 before/after pairs favor the after reading (ties count half). Needs at least 24.',
      ...TWO_NOT_MET,
      ...READINGS,
    ]);
  });

  test('the two checks disagree: no improvement claimed, with both answers', async () => {
    const checks = { singleCase: CHECKS.singleCase, dualCriterion: NEITHER.dualCriterion };
    expect(await opened(result({ outcome: 'no_improvement_shown', reasons: ['SCD_TESTS_DISAGREE'], checks }))).toEqual([
      'No improvement claimed. The two checks disagree.',
      'One check met its bar and the other did not, so the app claims nothing. In simulations with this few readings, even meaningful improvements were often missed. This result does not establish that the athlete got worse.',
      ...ONE_MET,
      ...TWO_NOT_MET,
      ...READINGS,
    ]);
  });

  test('a check no count of points could meet says no "Needs"', () => {
    const words = gapResultWords(result({ checks: { ...CHECKS, dualCriterion: { ...CHECKS.dualCriterion, pointsNeeded: null, immediacy: null } } }));
    expect(words?.checks[1].lines).toHaveLength(2);
    expect(words?.checks[1].lines[1]).toBe('5 of 5 after readings are above both the earlier average and the earlier trend, each with a small margin.');
  });

  test('the figures are the server’s, whatever they are', () => {
    const words = gapResultWords(result({ checks: {
      singleCase: { ...CHECKS.singleCase, needed: 20.5 }, dualCriterion: { ...CHECKS.dualCriterion, pointsNeeded: 4 },
    } }));
    expect(words?.checks.map((check) => check.lines[1])).toEqual([expect.stringContaining('Needs at least 20.5.'), expect.stringContaining('Needs 4, and')]);
  });
});

const NOT_RUN = 'Neither check was run.';
const NOTHING = 'Nothing is claimed either way.';
const NOT_COVERED = ['Not assessed. This kind of gap is not covered.', 'Only "Load up, wellness down" gaps that were raised on energy can be checked today.', NOT_RUN];
const UNREADABLE = ['Not assessed. Some check-ins could not be read cleanly.', 'A reading has a day or value that cannot be used, or one day has two. Nothing was picked between them.', NOT_RUN];
const MOVING = ['Not assessed. The earlier readings were already moving.', 'When the readings before the start day are already on the move, a later change cannot be told apart from it.', ...READINGS];
const COULD_NOT_JUDGE = ['Not assessed. The checks could not judge these readings.', NOTHING, ...READINGS];
const NONE = { baseline: [], after: [] };

describe('not assessed (design 4.3)', () => {
  const states: [string, GapOutcomeItem, string[]][] = [
    ['no v2 bar in force', unassessed(['NO_RATIFIED_V2_BAR']),
      ['Not assessed. The standard for judging this is not switched on.', 'An organization admin has to approve it.', NOT_RUN, ...READINGS]],
    ['a bar that does not apply', unassessed(['V2_BAR_REFUSED']),
      ['Not assessed. The approved standard does not apply here.', NOTHING, NOT_RUN, ...READINGS]],
    ['no start day', unassessed(['NOT_DELIVERED'], NONE),
      ['Not assessed. No coach-recorded start day yet.', 'The comparison starts from the first day the work was actually done.', NOT_RUN]],
    ['too few earlier readings', unassessed(['TOO_FEW_BASELINE_POINTS'], { baseline: [2, 3, 2] }),
      ['Not assessed. Too few earlier check-ins.', 'Needs 5 before the start day; there are 3. The week that raised the gap and the start day are not counted. Waiting will not add more.',
        NOT_RUN, CHOSEN, 'Before: 2, 3, 2', READINGS[2]]],
    ['one earlier reading', unassessed(['TOO_FEW_BASELINE_POINTS'], { baseline: [2] }),
      ['Not assessed. Too few earlier check-ins.', 'Needs 5 before the start day; there is 1. The week that raised the gap and the start day are not counted. Waiting will not add more.',
        NOT_RUN, CHOSEN, 'Before: 2', READINGS[2]]],
    ['too few later readings', unassessed(['TOO_FEW_AFTER_POINTS'], { after: [] }),
      ['Not assessed. Not enough check-ins after the start day yet.', '0 of 5 so far.', NOT_RUN, CHOSEN, READINGS[1], 'After: none.']],
    ['too few on both sides: the earlier ones are said', unassessed(['TOO_FEW_AFTER_POINTS', 'TOO_FEW_BASELINE_POINTS'], { baseline: [], after: [4] }),
      ['Not assessed. Too few earlier check-ins.', 'Needs 5 before the start day; there are 0. The week that raised the gap and the start day are not counted. Waiting will not add more.',
        NOT_RUN, CHOSEN, 'Before: none.', 'After: 4']],
    ['a falling baseline', unassessed(['RULING_C_ABSTAINED', 'SCD_BASELINE_UNSTABLE']), MOVING],
    ['a rising baseline', unassessed(['RULING_C_ABSTAINED', 'CDC_BASELINE_ALREADY_IMPROVING']), MOVING],
    ['checks that abstained with no reason', unassessed(['RULING_C_ABSTAINED']), COULD_NOT_JUDGE],
    ['a phase too short', unassessed(['RULING_C_ABSTAINED', 'SCD_PHASE_TOO_SHORT']), COULD_NOT_JUDGE],
    ['too few points for check 2', unassessed(['RULING_C_ABSTAINED', 'CDC_TOO_FEW_POINTS']), COULD_NOT_JUDGE],
    ['a start day before the gap was checked', unassessed(['DELIVERY_BEFORE_EVALUATION'], NONE),
      ['Not assessed. The start day is before the gap was checked.', 'Before and after cannot be separated.', NOT_RUN]],
    ['a gap with no evaluation day', unassessed(['EVALUATION_DAY_UNKNOWN'], NONE),
      ['Not assessed. The day this gap was checked was not kept.', 'This applies to gaps filed before the app kept that day.', NOT_RUN]],
    ['unreadable data', unassessed(['UNREADABLE_DATA'], NONE), UNREADABLE],
    ['two readings on one day', unassessed(['DUPLICATE_DAY'], NONE), UNREADABLE],
    ...(['NO_SUPPORTED_BASELINE_VARIANT', 'TARGET_MEASURE_NOT_IN_TRIGGER', 'EVENT_TRIGGERED', 'NO_REPEATED_MEASURE', 'NO_FIXED_DIRECTION'] as const)
      .map((reason): [string, GapOutcomeItem, string[]] => [reason, unassessed([reason], NONE), NOT_COVERED]),
  ];

  test.each(states)('%s', async (_name, item, said) => {
    expect(await opened(item)).toEqual(said);
  });

  test('every reason the engine has is in a state above, or only adds to one', () => {
    const covered = new Set(states.flatMap(([, item]) => item.reasons));
    expect(GAP_OUTCOME_REASONS.filter((reason) => !covered.has(reason)))
      .toEqual(['NOT_A_RULE_GAP', 'STRADDLING_POINT_EXCLUDED', 'SCD_TESTS_DISAGREE']);
  });

  test('a check-in from the start day adds its note, and is never the summary', async () => {
    const said = await opened(unassessed(['STRADDLING_POINT_EXCLUDED', 'NO_RATIFIED_V2_BAR']));
    expect(said[0]).toBe('Not assessed. The standard for judging this is not switched on.');
    expect(said).toContain('A check-in from the start day is left out.');
    expect(gapResultWords(result({ reasons: ['STRADDLING_POINT_EXCLUDED'] }))?.detail).toContain('A check-in from the start day is left out.');
  });

  test.each([
    ['a reason it does not know', unassessed(['SOMETHING_NEW' as GapOutcomeReason, 'NOT_DELIVERED'])],
    ['an inherited name', unassessed(['toString' as GapOutcomeReason])],
    ['an outcome it does not know', result({ outcome: 'something_new' as GapOutcomeItem['outcome'] })],
    ['no reason', unassessed([])],
    ['a judged result with no checks', result({ checks: null })],
    ['an inherited name as Check 1’s answer', result({ checks: { ...CHECKS, singleCase: { ...CHECKS.singleCase, verdict: 'constructor' as 'effect_supported' } } })],
    ['an inherited name as Check 2’s answer', result({ checks: { ...CHECKS, dualCriterion: { ...CHECKS.dualCriterion, verdict: 'constructor' as 'effect' } } })],
    ['a check answer it does not know', result({ checks: { ...CHECKS, singleCase: { ...CHECKS.singleCase, verdict: 'baseline_unstable' } } })],
  ])('%s: "Not assessed." and nothing else', async (_name, item) => {
    results = [items(item)];
    days = [items()];
    await show();
    expect(section()).toHaveTextContent(/^Readings before and afterNot assessed\.$/);
    expect(screen.queryByRole('button')).toBeNull();
  });

  test('the numbers written in the words are the ones the engine uses', () => {
    expect([APPROVED_ATHLETE_LESSON_V1.baselinePoints, APPROVED_ATHLETE_LESSON_V1.afterPoints, WELLNESS_RECENT_DAYS]).toEqual([5, 5, 7]);
  });

  test('no string uses a word the design bars (4.5)', async () => {
    const all = [...states.map(([, item]) => item), result(), result({ outcome: 'no_improvement_shown', checks: NEITHER }),
      result({ outcome: 'no_improvement_shown', reasons: ['SCD_TESTS_DISAGREE', 'STRADDLING_POINT_EXCLUDED'], checks: NEITHER })];
    const said = [JSON.stringify(all.map(gapResultWords)), FAILED, await opened(result())].join(' ');
    expect(said).not.toMatch(/\b(worked|didn.t work|failed|regressed|declined|no effect|ineffective|proved|caused)\b/i);
  });
});

describe('the read', () => {
  test('it follows the start-day read, says it is reading, and shows nothing for a gap filed by hand', async () => {
    const readDays = later();
    const first = later();
    days = [readDays.reply];
    results = [first.reply];
    const view = render(<Page athleteId="" />);
    // Both lines a screen reader listens to are on the page before anything is written into them (design 8.5).
    const line = screen.getByTestId('notice');
    expect(line).toHaveAttribute('role', 'status');
    expect(line).toBeEmptyDOMElement();
    view.rerender(<Page />);
    await pass();
    expect(asked).toEqual(['days']);
    expect(notice()).toBe('Reading...');
    readDays.answer(items(day()));
    await pass();
    expect(asked).toEqual(['days', 'results']);
    expect(notice()).toBe('Reading...');
    expect(section()).toBeNull();
    first.answer(items(result()));
    await pass();
    expect(notice()).toBe('');
    expect(screen.getByTestId('notice')).toBe(line);
    expect(section()).toHaveTextContent(HIGHER);
    expect(section('gap-2')).toBeNull();
    view.unmount();
  });

  test('with no gaps nothing is read or said', async () => {
    await show({ gaps: [] });
    expect(asked).toEqual([]);
    expect(notice()).toBe('');
  });

  test.each([['a 500', fails(500)], ['no connection', 'dropped' as Reply], ['an answer with no items', { status: 200, body: {} } as Reply]])(
    '%s says the readings could not be read, shows no result, and is tried again after 3, 6 and 12 seconds', async (_name, reply) => {
      results = [reply];
      await show();
      const line = screen.getByTestId('notice');
      expect(notice()).toBe(FAILED);
      expect(section()).toBeNull();
      for (const [wait, reads] of [[2_999, 1], [1, 2], [5_999, 2], [1, 3], [11_999, 3], [1, 4]] as const) {
        await pass(wait);
        expect(count('results')).toBe(reads);
      }
      results = [items(result())];
      await pass(24_000);
      expect(notice()).toBe('');
      expect(screen.getByTestId('notice')).toBe(line);
      expect(section()).toHaveTextContent(HIGHER);
      await pass(120_000);
      expect(count('results')).toBe(5);
    },
  );

  test('the wait never passes 30 seconds', async () => {
    results = [fails(500)];
    await show();
    for (const wait of [3_000, 6_000, 12_000, 24_000]) await pass(wait);
    expect(count('results')).toBe(5);
    await pass(30_000);
    expect(count('results')).toBe(6);
    await pass(30_000);
    expect(count('results')).toBe(7);
  });

  test('the wait starts again at 3 seconds after a read that worked, and for another athlete', async () => {
    results = [fails(500), fails(500), items(result()), fails(500)];
    const view = await show();
    await pass(3_000);
    await pass(6_000);
    expect(section()).toHaveTextContent(HIGHER);
    view.rerender(<Page gaps={[{}]} />);
    await pass();
    expect([notice(), count('results')]).toEqual([FAILED, 4]);
    await pass(3_000);
    await pass(6_000);
    expect(count('results')).toBe(6);
    view.rerender(<Page athleteId="ath-2" />);
    await pass();
    expect(count('results ath-2')).toBe(1);
    await pass(3_000);
    expect(count('results ath-2')).toBe(2);
  });

  test('a read that hangs is given up on, and said', async () => {
    results = ['hangs'];
    await show();
    await pass(15_000);
    expect(notice()).toBe(FAILED);
  });

  test.each([401, 403, 404])('a %s shows no result and is not tried again', async (status) => {
    results = [fails(status)];
    await show();
    expect(notice()).toBe(FAILED);
    expect(section()).toBeNull();
    await pass(120_000);
    expect(count('results')).toBe(1);
  });

  test.each([401, 403])('a %s on the start days stops the results as well', async (status) => {
    days = [fails(status)];
    await show();
    await pass(60_000);
    expect(asked).toEqual(['days']);
    expect(section()).toBeNull();
    expect(notice()).toBe('');
  });

  test('start days that could not be read do not hide the results', async () => {
    days = [fails(500)];
    await show();
    expect(section()).toHaveTextContent(HIGHER);
  });

  test('a result on screen goes when a later read cannot be made', async () => {
    const view = await show();
    results = [fails(500)];
    view.rerender(<Page gaps={[{}]} />);
    await pass();
    expect(notice()).toBe(FAILED);
    expect(document.body).not.toHaveTextContent(HIGHER);
  });

  test('another athlete: the last one’s result is gone at once, its late answer is ignored, and the detail is closed on return', async () => {
    const view = await show();
    fireEvent.click(screen.getByRole('button', { name: /^Show the readings check/ }));
    const late = later();
    const second = later();
    results = [late.reply, second.reply];
    view.rerender(<Page gaps={[{}]} />);
    await pass();
    view.rerender(<Page athleteId="ath-2" />);
    expect(document.body).not.toHaveTextContent(HIGHER);
    await pass();
    expect(asked.at(-1)).toBe('results ath-2');
    late.answer(items(result()));
    await pass();
    expect(section()).toBeNull();
    second.answer(items(unassessed(['NOT_DELIVERED'], NONE)));
    await pass();
    expect(section()).toHaveTextContent('No coach-recorded start day yet.');

    results = [later().reply];
    view.rerender(<Page />);
    await pass();
    expect(section()).toBeNull();
    results = [items(result())];
    view.rerender(<Page gaps={[{}]} />);
    await pass();
    expect(screen.getByRole('button', { name: /^Show the readings check/ })).toHaveAttribute('aria-expanded', 'false');
  });

  test('left and come back before the other athlete was read: nothing shows until a new read of this one', async () => {
    const view = await show();
    days = [items(day())];
    results = [later().reply];
    view.rerender(<Page athleteId="ath-2" />);
    view.rerender(<Page />);
    await pass();
    expect(notice()).toBe('Reading...');
    expect(section()).toBeNull();
  });

  test('two reads that answer in the wrong order: only the newest is shown', async () => {
    const older = later();
    const newer = later();
    results = [older.reply, newer.reply];
    const view = await show();
    view.rerender(<Page gaps={[{}]} />);
    await pass();
    newer.answer(items(unassessed(['NOT_DELIVERED'], NONE)));
    await pass();
    older.answer(items(result()));
    await pass();
    expect(section()).toHaveTextContent('No coach-recorded start day yet.');
  });

  test('nothing is read after the page is left', async () => {
    results = [fails(500)];
    const view = await show();
    view.unmount();
    await pass(60_000);
    expect(count('results')).toBe(1);
  });
});

describe('a start-day change', () => {
  const dateField = () => screen.getByLabelText('First day the work was done: Name gap-1');
  const said = (id = 'gap-1') => [...screen.getByTestId(`card-${id}`).querySelectorAll('[role="status"]')].map((line) => line.textContent).filter(Boolean);
  async function save() {
    fireEvent.change(dateField(), { target: { value: '2026-12-08' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save start day: Name gap-1' }));
    await pass();
  }

  test('the result goes when the save begins, and only one about the new day comes back', async () => {
    const write = later();
    const after = later();
    writes = [write.reply];
    results = [items(result(), result({ gap_id: 'gap-2' })), after.reply];
    days = [items(day(), day({ gap_id: 'gap-2' }))];
    await show();
    const statusLines = [...screen.getByTestId('card-gap-1').querySelectorAll('[role="status"]')];
    await save();
    expect(section()).toHaveTextContent(/^Readings before and after$/);
    expect(said()).toEqual(['Reading...']);
    expect(section('gap-2')).toHaveTextContent(HIGHER);

    days = [items(day({ start_day: '2026-12-08', start_day_version: 2 }), day({ gap_id: 'gap-2' }))];
    write.answer({ status: 200, body: { status: 'applied', start_day: '2026-12-08', start_day_version: 2 } });
    await pass();
    // The day is back; the result on hand is about the old one. Both lines were on the page before the save (design 8.5).
    expect(said()).toEqual(['Reading...', 'Start day: December 8, 2026.']);
    expect([...screen.getByTestId('card-gap-1').querySelectorAll('[role="status"]')]).toEqual(statusLines);
    expect(statusLines).toHaveLength(2);
    expect(section()).not.toHaveTextContent(HIGHER);
    expect(section('gap-2')).toHaveTextContent(HIGHER);
    after.answer(items(unassessed(['TOO_FEW_AFTER_POINTS'], { after: [4], start_day_version: 2 }), result({ gap_id: 'gap-2' })));
    await pass();
    expect(section()).toHaveTextContent('Not assessed. Not enough check-ins after the start day yet.');
  });

  test.each([
    ['refused', { status: 400, body: { error: 'words' } }],
    ['a version conflict', { status: 409, body: { code: 'START_DAY_VERSION_CONFLICT', error: 'words' } }],
    ['already applied', { status: 200, body: { status: 'already_applied', start_day: '2026-12-05', start_day_version: 1 } }],
  ])('%s, and the day is the same as before: "Reading..." until a results read begun after that answer', async (_name, answer) => {
    const after = later();
    writes = [answer];
    results = [items(result(), result({ gap_id: 'gap-2' })), after.reply];
    days = [items(day(), day({ gap_id: 'gap-2' }))];
    await show();
    expect(section()).toHaveTextContent(HIGHER);
    await save();
    expect(asked.filter((entry) => ['days', 'results', 'save'].includes(entry))).toEqual(['days', 'results', 'save', 'days', 'results']);
    expect(section()).toHaveTextContent(WAITING);
    await pass(10_000);
    expect(section()).toHaveTextContent(WAITING);
    expect(section('gap-2')).toHaveTextContent(HIGHER);
    after.answer(items(unassessed(['TOO_FEW_AFTER_POINTS'], { after: [4] }), result({ gap_id: 'gap-2' })));
    await pass();
    expect(section()).toHaveTextContent('Not assessed. Not enough check-ins after the start day yet.');
  });

  test('refused, and another change is found pending: the result stays away until a read after that one ends too', async () => {
    const after = later();
    writes = [{ status: 400, body: { error: 'words' } }];
    await show();
    days = [items(day({ start_day: null, change_pending: true })), items(day())];
    // The first results read may have begun before that change ended, whatever it answers.
    results = [items(result()), after.reply];
    await save();
    expect(section()).toHaveTextContent(/^Readings before and after$/);
    await pass(3_000);
    expect(section()).toHaveTextContent(WAITING);
    after.answer(items(result()));
    await pass();
    expect(section()).toHaveTextContent(HIGHER);
  });

  test('"Check the stored day" finds the day unchanged: the result from before the change does not come back', async () => {
    const after = later();
    writes = ['dropped'];
    await show();
    await save();
    await pass(120_000);
    results = [after.reply];
    fireEvent.click(screen.getByRole('button', { name: 'Check the stored day: Name gap-1' }));
    await pass();
    expect(section()).toHaveTextContent(WAITING);
    after.answer(items(result()));
    await pass();
    expect(section()).toHaveTextContent(HIGHER);
  });

  test('a pending change that ends with the day unchanged: the result from before it does not come back', async () => {
    const after = later();
    const view = await show();
    results = ['hangs', after.reply];
    days = [items(day({ start_day: null, change_pending: true })), items(day())];
    view.rerender(<Page gaps={[{}]} />);
    await pass();
    expect(said()).toEqual(['A start-day change is pending confirmation.']);
    await pass(3_000);
    expect(count('results')).toBe(3);
    expect(section()).toHaveTextContent(WAITING);
    after.answer(items(result()));
    await pass();
    expect(section()).toHaveTextContent(HIGHER);
  });

  test('a save with no answer keeps the result hidden', async () => {
    writes = ['dropped'];
    await show();
    await save();
    await pass(120_000);
    expect(said()).toEqual(['Couldn’t confirm the change. Reload to check.']);
    expect(section()).toHaveTextContent(/^Readings before and after$/);
  });

  test('pending on both reads: said once, and the start days’ own re-reads bring the result back', async () => {
    days = [items(day({ start_day: null, change_pending: true }))];
    results = [items(withheld())];
    await show();
    expect(said()).toEqual(['A start-day change is pending confirmation.']);
    expect(section()).toHaveTextContent(/^Readings before and after$/);
    await pass(3_000);
    expect(asked).toEqual(['days', 'results', 'days', 'results']);
    days = [items(day())];
    results = [items(result())];
    await pass(6_000);
    expect(section()).toHaveTextContent(HIGHER);
  });

  test('a failed read while a change is pending is made again with the start days’ own re-reads, not beside them', async () => {
    days = [items(day({ start_day: null, change_pending: true }))];
    results = [fails(500)];
    await show();
    for (const [wait, reads] of [[3_000, 2], [6_000, 3], [12_000, 4]] as const) {
      await pass(wait);
      expect([count('days'), count('results')]).toEqual([reads, reads]);
    }
  });

  test('pending on a gap with no control: the section says so, and reads again after 3 and 6 seconds until it clears', async () => {
    days = [items()];
    results = [items(withheld({ can_record_start_day: false }))];
    await show();
    expect(section()).toHaveTextContent(/^Readings before and afterA start-day change is pending confirmation\.$/);
    await pass(3_000);
    expect(count('results')).toBe(2);
    await pass(5_999);
    expect(count('results')).toBe(2);
    results = [items(result({ can_record_start_day: false }))];
    await pass(1);
    expect(section()).toHaveTextContent(HIGHER);
    await pass(60_000);
    expect(count('results')).toBe(3);
  });

  test('while the page is hidden those reads pause, and start again at 3 seconds on return', async () => {
    days = [items()];
    results = [items(withheld({ can_record_start_day: false }))];
    await show();
    await pass(3_000);
    const visible = async (state: string) => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: state });
      await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    };
    await visible('hidden');
    await pass(60_000);
    expect(count('results')).toBe(2);
    await visible('visible');
    await pass(3_000);
    expect(count('results')).toBe(3);
  });

  const NEWER = { start_day: '2026-12-09', start_day_version: 2 };
  const WAITING = /^Readings before and afterReading\.\.\.$/;

  test('a day changed by someone else since the control read it: both are read again before the result shows', async () => {
    days = [items(day()), items(day(NEWER))];
    results = [items(result(NEWER))];
    render(<Page />);
    const line = screen.getByTestId('gap-results-gap-1').querySelector('[role="status"]');
    expect(line).toBeEmptyDOMElement();
    await pass();
    expect(section()).toHaveTextContent(WAITING);
    // Even on the first read, "Reading..." is written into a line that was already there (design 8.5).
    expect(line).toHaveTextContent('Reading...');
    await pass(3_000);
    expect(section()).toHaveTextContent(HIGHER);
    await pass(120_000);
    expect(asked).toEqual(['days', 'results', 'days', 'results']);
  });

  test('that re-read failing keeps the control, and is made again', async () => {
    days = [items(day()), fails(500), items(day(NEWER))];
    results = [items(result(NEWER))];
    await show();
    await pass(3_000);
    expect(said()).toEqual(['Reading...', 'Start day: December 5, 2026.']);
    await pass(6_000);
    expect(section()).toHaveTextContent(HIGHER);
    expect(said()).toEqual(['Start day: December 9, 2026.']);
  });

  test.each([
    ['another gap’s save on this page', false],
    ['a save left open on the athlete before', true],
  ])('%s does not leave a card waiting for ever', async (_name, leaves) => {
    writes = ['hangs'];
    days = [items(day(), day({ gap_id: 'gap-2' }))];
    const view = await show();
    await save();
    results = [items(result(), result({ gap_id: 'gap-2', ...NEWER }))];
    view.rerender(leaves ? <Page athleteId="ath-2" /> : <Page gaps={[{}]} />);
    await pass();
    expect(section('gap-2')).toHaveTextContent(WAITING);
    // While that save is out it is the one to read the days: only the results are read again.
    const before = count('days') + count('days ath-2');
    await pass(3_000);
    expect(asked.at(-1)).toMatch(/^results/);
    expect(count('days') + count('days ath-2')).toBe(before);
    days = [items(day(), day({ gap_id: 'gap-2', ...NEWER }))];
    for (let waited = 0; waited < 300; waited += 1) await pass(1_000);
    expect(section('gap-2')).toHaveTextContent(HIGHER);
  });

  test('start days unread on a return: a day newer than the one saved here is shown, not waited for', async () => {
    writes = [{ status: 200, body: { status: 'applied', start_day: '2026-12-08', start_day_version: 2 } }];
    days = [items(day()), items(day({ start_day: '2026-12-08', start_day_version: 2 }))];
    results = [items(result()), items(result({ start_day_version: 2 }))];
    const view = await show();
    await save();
    expect(section()).toHaveTextContent(HIGHER);
    view.rerender(<Page athleteId="ath-2" />);
    await pass();
    days = [fails(500)];
    results = [items(result({ start_day_version: 3 }))];
    view.rerender(<Page />);
    await pass();
    expect(section()).toHaveTextContent(HIGHER);
  });

  test('a gap with no control keeps its result, its open detail and the focus while another gap’s change is pending', async () => {
    days = [items(day({ start_day: null, change_pending: true }))];
    results = [items(withheld(), result({ gap_id: 'gap-2' })), 'hangs'];
    await show();
    const button = screen.getByRole('button', { name: 'Show the readings check: Name gap-2' });
    fireEvent.click(button);
    button.focus();
    await pass(3_000);
    expect(asked).toEqual(['days', 'results', 'days', 'results']);
    expect(section('gap-2')).toHaveTextContent('Check 1: reading against reading');
    expect(button).toHaveFocus();
  });

  test('its own pending line is not said again on each read', async () => {
    days = [items(day({ start_day: null, change_pending: true }))];
    results = [items(withheld(), withheld({ gap_id: 'gap-2' })), 'hangs'];
    await show();
    await pass(3_000);
    expect(count('results')).toBe(2);
    expect(section('gap-2')).toHaveTextContent('A start-day change is pending confirmation.');
  });

  test('start days failing while a change is pending: one set of reads, never closer than 30 seconds in the end', async () => {
    days = [items(day({ start_day: null, change_pending: true })), fails(500)];
    results = [items(withheld())];
    await show();
    for (let waited = 0; waited < 600; waited += 1) await pass(1_000);
    const before = count('days');
    for (let waited = 0; waited < 300; waited += 1) await pass(1_000);
    expect(count('days') - before).toBe(10);
    expect(count('results')).toBe(count('days'));
  });

  test('a change just confirmed is not said to be pending while its result is read', async () => {
    const after = later();
    days = [items(day({ start_day: null, change_pending: true })), items(day())];
    results = [items(withheld()), after.reply];
    await show();
    await pass(3_000);
    expect(said()).toEqual(['Reading...', 'Start day: December 5, 2026.']);
    after.answer(items(result()));
    await pass();
    expect(section()).toHaveTextContent(HIGHER);
  });

  test('a change only the results read saw pending is not said to be pending once the start days are read again', async () => {
    const after = later();
    results = [items(withheld()), after.reply];
    await show();
    expect(said()).toEqual(['A start-day change is pending confirmation.', 'Start day: December 5, 2026.']);
    await pass(3_000);
    expect(said()).toEqual(['Reading...', 'Start day: December 5, 2026.']);
    after.answer(items(result()));
    await pass();
    expect(section()).toHaveTextContent(HIGHER);
  });

  test('a result goes at once when the start days can no longer be read', async () => {
    const view = await show();
    days = [fails(404)];
    results = ['hangs'];
    view.rerender(<Page gaps={[{}]} />);
    await pass();
    expect(section()).toHaveTextContent(WAITING);
  });

  test('a retry asks for the start days first, so another account signed in since ends the page', async () => {
    results = [fails(500)];
    await show();
    days = [{ status: 200, body: { items: [day()], read_by_account_id: 'acct-made-up-2' } }];
    results = [items(result())];
    await pass(30_000);
    expect(asked).toEqual(['days', 'results', 'days']);
    expect(section()).toBeNull();
    expect(notice()).toBe('');
  });
});

test('the button names its gap and what it will do, and the heading is an h3 on a kiosk surface (design 8)', async () => {
  await show();
  expect(screen.getByRole('heading', { level: 3, name: 'Readings before and after' })).toBeInTheDocument();
  expect(section()).toHaveAttribute('data-surface', 'kiosk');
  const button = screen.getByRole('button', { name: 'Show the readings check: Name gap-1' });
  expect(button).toHaveAttribute('aria-expanded', 'false');
  expect(button).toHaveTextContent(/^Show the readings check$/);
  fireEvent.click(button);
  expect(button).toHaveAccessibleName('Hide the readings check: Name gap-1');
  expect(button).toHaveAttribute('aria-expanded', 'true');
  expect(document.getElementById(button.getAttribute('aria-controls')!)).toHaveTextContent('Check 1: reading against reading');
  fireEvent.click(button);
  expect(section()).not.toHaveTextContent('Check 1: reading against reading');
});
