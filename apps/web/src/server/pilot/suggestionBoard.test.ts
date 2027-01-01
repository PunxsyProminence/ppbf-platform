/**
 * The Suggested Gaps board (build item 18, D7 + D22): what is blocked, what
 * only warns, the order, the Waiting-on-data cards and the confirm re-check.
 * The rules themselves run for real; the reads and gate reads are mocked.
 */
import { gymDayIso } from '../../lib/gymTime';
import { readCapForEntry } from './athleteContactCaps';
import { readAthleteMinorLimits } from './athleteMinorLimits';
import { readOnClient } from './db';
import { findBlockingMedicalRestriction } from './medicalRestrictions';
import { deriveFromInputs, readSuggestionInputs, type SuggestionInputs } from './progressionSuggestions';
import { assertSuggestionStillConfirmable, getSuggestionBoard, sortBoard, type BoardSuggestion } from './suggestionBoard';
import { getTrainingHoldAsOf, readBoardInstant } from './trainingHolds';
import { readLoadWaiting, type WeeklyCoverageRow, type WeeklyLoadRow } from './weeklySessionLoad';

jest.mock('./db', () => ({
  query: jest.fn(), queryOne: jest.fn(),
  readOnClient: jest.fn((_client: unknown, fn: () => Promise<unknown>) => fn()),
}));
jest.mock('./progressionSuggestions', () => {
  const actual = jest.requireActual('./progressionSuggestions');
  return { ...actual, readSuggestionInputs: jest.fn() };
});
jest.mock('./trainingHolds', () => ({ getTrainingHoldAsOf: jest.fn(), readBoardInstant: jest.fn() }));
jest.mock('./medicalRestrictions', () => ({ findBlockingMedicalRestriction: jest.fn() }));
jest.mock('./athleteContactCaps', () => ({ readCapForEntry: jest.fn() }));
jest.mock('./athleteMinorLimits', () => ({
  ...jest.requireActual('./athleteMinorLimits'),
  readAthleteMinorLimits: jest.fn(),
}));

const inputsRead = readSuggestionInputs as jest.Mock;
const holdRead = getTrainingHoldAsOf as jest.Mock;
const restrictionRead = findBlockingMedicalRestriction as jest.Mock;
const capRead = readCapForEntry as jest.Mock;
const limitsRead = readAthleteMinorLimits as jest.Mock;

const actor = { accountId: 'acct-1', role: 'coach', organizationId: 'org-1' } as never;
const adult = {
  athlete_is_minor: false,
  limits: { heat_exposure_minutes_per_session: null, weight_cut_max_percent_body_weight: null, supervision: null },
  history: [],
};

beforeEach(() => {
  jest.resetAllMocks();
  // No database here: its clock reads what this process's (faked) clock reads.
  (readBoardInstant as jest.Mock).mockImplementation(async () => ({ asOf: new Date(), holds: new Map() }));
  holdRead.mockResolvedValue(null);
  restrictionRead.mockResolvedValue(null);
  capRead.mockResolvedValue({ state: 'none', cap: null });
  limitsRead.mockResolvedValue(adult);
});

function inputs(over: Partial<SuggestionInputs> = {}): SuggestionInputs {
  return {
    rollup: [], stalled: [], openGaps: new Map(), transferFailures: [], competitionLosses: [],
    weeklyLoads: [], wellnessWindows: [], loadCoverage: [], closedGapDays: new Map(), ...over,
  };
}

/** Five weeks of coverage, newest first, as [attended, rated]. */
const coverage = (athlete_id: string, weeks: [number, number][]): WeeklyCoverageRow[] =>
  weeks.map(([attended, rated], week_index) => ({ athlete_id, week_index, attended, rated, marked_days: 0 }));
const load = (athlete_id: string, week_index: number, week_load = 300): WeeklyLoadRow =>
  ({ athlete_id, week_index, week_load, session_count: 2, week_minutes: 60 });
const FULL: [number, number] = [4, 4];
const PARTLY: [number, number] = [5, 2];
const NONE: [number, number] = [0, 0];

const stalled = (athlete_id: string, newest: string) =>
  ({ athlete_id, stalled_count: 1, oldest_due_date: '2026-10-01', newest_due_date: newest });
const waitingInputs = () => inputs({
  weeklyLoads: [load('w', 0), load('w', 1)],
  loadCoverage: coverage('w', [PARTLY, FULL, PARTLY, FULL, FULL]),
});

describe('readLoadWaiting', () => {
  const read = (weeks: [number, number][], rows = [load('a', 1)]) => readLoadWaiting(rows, coverage('a', weeks));

  it('names this week when it is partly rated', () => {
    expect(read([PARTLY, FULL, FULL, FULL, FULL])[0].missing).toEqual([
      'Ratings for this week: 2 of 5 attended sessions have a rating and minutes.',
    ]);
  });

  it('names the partly rated usual weeks', () => {
    expect(read([FULL, PARTLY, FULL, FULL, NONE])[0].missing).toEqual([
      'Ratings for the usual week: 1 of the 4 weeks before is partly rated (2 of 5 sessions rated).',
    ]);
  });

  it('stays silent with complete weeks, nothing this week, too little history, or no ratings at all', () => {
    expect(read([FULL, FULL, FULL, FULL, FULL])).toEqual([]);
    expect(read([NONE, PARTLY, FULL, FULL, FULL])).toEqual([]);
    expect(read([PARTLY, FULL, FULL, NONE, NONE])).toEqual([]);
    expect(read([PARTLY, FULL, FULL, FULL, FULL], [])).toEqual([]);
  });
});

describe('getSuggestionBoard', () => {
  it('hands the warning readers the instant the board was read at', async () => {
    const start = '2026-03-11T17:00:00Z';
    jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'], now: new Date(start) });
    try {
      inputsRead.mockImplementation(async () => {
        jest.setSystemTime(new Date('2026-03-12T17:00:00Z'));
        return waitingInputs();
      });
      await getSuggestionBoard(actor, ['w']);
      expect(holdRead).toHaveBeenCalledWith('org-1', 'w', new Date(start));
      expect(limitsRead).toHaveBeenCalledWith(actor, 'w', new Date(start));
      expect(restrictionRead).toHaveBeenCalledWith('org-1', 'w', '2026-03-11');
    } finally {
      jest.useRealTimers();
    }
  });

  it('judges the rules by the instant it read at, not the clock after the reads', async () => {
    // A skill gap closed 2026-01-10 keeps the transfer rule quiet while its
    // 60-day window reaches back to that day: still on 2026-03-11, not on 03-12.
    jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'], now: new Date('2026-03-11T17:00:00Z') });
    try {
      inputsRead.mockImplementation(async () => {
        jest.setSystemTime(new Date('2026-03-12T17:00:00Z'));
        return inputs({
          closedGapDays: new Map([['a', new Map([['skill', '2026-01-10']])]]),
          transferFailures: [{
            athlete_id: 'a', metric_kind: 'jab', controlled_makes: 9, controlled_misses: 1, live_makes: 1, live_misses: 9,
          }],
        });
      });
      expect(await getSuggestionBoard(actor, ['a'])).toEqual([]);
    } finally {
      jest.useRealTimers();
    }
  });

  it('shows a load comparison that is waiting on ratings as blocked, with what is missing and no number', async () => {
    inputsRead.mockResolvedValue(waitingInputs());
    const [card] = await getSuggestionBoard(actor, ['w']);
    expect(card).toMatchObject({ athlete_id: 'w', rule: 'load_jumped', tier: 3 });
    expect(card.evidence).toEqual({});
    expect(card.warnings).toEqual([]);
    expect(card.blocked).toHaveLength(2);
    expect(card.suggested_description).not.toMatch(/\d/);
  });

  it.each(['endurance', 'recovery'])('keeps the waiting card silent under an open %s gap', async (gapType) => {
    inputsRead.mockResolvedValue({ ...waitingInputs(), openGaps: new Map([['w', new Set([gapType])]]) });
    expect(await getSuggestionBoard(actor, ['w'])).toEqual([]);
  });

  it.each(['endurance', 'recovery'])('keeps the waiting card silent after a %s gap closed inside the window', async (gapType) => {
    inputsRead.mockResolvedValue({
      ...waitingInputs(), closedGapDays: new Map([['w', new Map([[gapType, gymDayIso()!]])]]),
    });
    expect(await getSuggestionBoard(actor, ['w'])).toEqual([]);
  });

  // Low energy this week against before: Rule 7 has its other half already.
  const declined = {
    athlete_id: 'w', energy_recent_avg: 2, energy_recent_count: 3, energy_prior_avg: 4, energy_prior_count: 3,
    soreness_recent_avg: null, soreness_recent_count: 0, soreness_prior_avg: null, soreness_prior_count: 0,
  };
  const openGap = (gapType: string) => new Map([['w', new Set([gapType])]]);

  it('shows the Rule 7 waiting card despite an open endurance gap when wellness has declined', async () => {
    inputsRead.mockResolvedValue({ ...waitingInputs(), wellnessWindows: [declined], openGaps: openGap('endurance') });
    const [card] = await getSuggestionBoard(actor, ['w']);
    expect(card).toMatchObject({ rule: 'load_up_wellness_down', gap_type: 'recovery' });
    expect(card.blocked).toHaveLength(2);
  });

  it('keeps the Rule 7 waiting card silent under an open recovery gap', async () => {
    inputsRead.mockResolvedValue({ ...waitingInputs(), wellnessWindows: [declined], openGaps: openGap('recovery') });
    expect(await getSuggestionBoard(actor, ['w'])).toEqual([]);
  });

  it('counts a readiness drop as Rule 7\'s other half, beside the Rule 1 card', async () => {
    inputsRead.mockResolvedValue({
      ...waitingInputs(),
      rollup: [{
        athlete_id: 'w', readiness_early_avg: 4, readiness_late_avg: 2, readiness_early_count: 3, readiness_late_count: 3,
        training_days_early: 0, training_days_late: 0, training_days_recorded_late: 0,
      }] as never,
    });
    const board = await getSuggestionBoard(actor, ['w']);
    expect(board.map((card) => card.rule)).toEqual(['readiness_falling', 'load_up_wellness_down']);
  });

  it('orders across rules and athletes by the newest record each rule used', async () => {
    inputsRead.mockResolvedValue(inputs({
      stalled: [stalled('yesterday', '2026-12-21')],
      transferFailures: [{
        athlete_id: 'weeks-old', metric_kind: 'jab', controlled_makes: 9, controlled_misses: 1, live_makes: 1,
        live_misses: 9, newest_day: '2026-11-28',
      }],
      competitionLosses: [{
        athlete_id: 'loss', loss_count: 1, most_recent_lesson_note: 'guard', most_recent_competition_name: 'Open',
        most_recent_competition_date: '2026-12-01', last_entered_day: '2026-12-10',
      }],
      rollup: [{
        athlete_id: 'attend', readiness_early_avg: null, readiness_late_avg: null, readiness_early_count: 0,
        readiness_late_count: 0, training_days_early: 4, training_days_late: 1, training_days_recorded_late: 3,
        training_newest_day: '2026-12-15',
      }] as never,
    }));
    const board = await getSuggestionBoard(actor, ['weeks-old', 'yesterday', 'loss', 'attend']);
    expect(board.map((card) => [card.athlete_id, card.evidence_day])).toEqual([
      ['yesterday', '2026-12-21'], ['attend', '2026-12-15'], ['loss', '2026-12-10'], ['weeks-old', '2026-11-28'],
    ]);
  });

  it('dates load, wellness and readiness cards from their own records', async () => {
    const weeks = ['r7', 'jump'].flatMap((id) => [
      { ...load(id, 0, 900), newest_day: id === 'r7' ? '2026-12-18' : '2026-12-12' },
      load(id, 1), load(id, 2), load(id, 3),
    ]);
    inputsRead.mockResolvedValue(inputs({
      weeklyLoads: weeks,
      loadCoverage: [...coverage('r7', [FULL, FULL, FULL, FULL, FULL]), ...coverage('jump', [FULL, FULL, FULL, FULL, FULL])],
      wellnessWindows: [{ ...declined, athlete_id: 'r7', energy_newest_day: '2026-12-20' }],
    }));
    const board = await getSuggestionBoard(actor, ['r7', 'jump']);
    expect(board.map((card) => [card.rule, card.evidence_day])).toEqual([
      ['load_up_wellness_down', '2026-12-20'], ['load_jumped', '2026-12-12'],
    ]);
  });

  // Rule 7 from the readiness drop alone, from wellness alone, or both: only those dates count.
  const drop = {
    athlete_id: 'w', readiness_early_avg: 4, readiness_late_avg: 2, readiness_early_count: 3, readiness_late_count: 3,
    training_days_early: 0, training_days_late: 0, training_days_recorded_late: 0, readiness_newest_day: '2026-12-10',
  };
  const jumped = {
    weeklyLoads: [{ ...load('w', 0, 900), newest_day: '2026-12-05' }, load('w', 1), load('w', 2), load('w', 3)],
    loadCoverage: coverage('w', [FULL, FULL, FULL, FULL, FULL]),
  };
  const steady = { ...declined, energy_recent_avg: 4, energy_newest_day: '2026-12-20', soreness_newest_day: '2026-12-21' };
  const ruleSevenDay = async (over: Partial<SuggestionInputs>) => {
    inputsRead.mockResolvedValue(inputs({ ...jumped, ...over }));
    return (await getSuggestionBoard(actor, ['w'])).find((c) => c.rule === 'load_up_wellness_down')!.evidence_day;
  };

  it('ignores newer wellness dates on a readiness-only Rule 7 card', async () => {
    expect(await ruleSevenDay({ rollup: [drop] as never, wellnessWindows: [steady] })).toBe('2026-12-10');
  });

  it('ignores a newer readiness date on a wellness-only Rule 7 card', async () => {
    const level = { ...drop, readiness_late_avg: 4, readiness_newest_day: '2026-12-21' };
    const tired = { ...declined, energy_newest_day: '2026-12-12' };
    expect(await ruleSevenDay({ rollup: [level] as never, wellnessWindows: [tired] })).toBe('2026-12-12');
  });

  it('counts only the wellness item that fell, beside the readiness drop', async () => {
    const tired = { ...declined, energy_newest_day: '2026-12-12', soreness_newest_day: '2026-12-21' };
    expect(await ruleSevenDay({ rollup: [drop] as never, wellnessWindows: [tired] })).toBe('2026-12-12');
  });

  it('dates each failed transfer metric from its own attempts', async () => {
    const failed = (metric_kind: string, newest_day: string) => ({
      athlete_id: 'a', metric_kind, controlled_makes: 9, controlled_misses: 1, live_makes: 1, live_misses: 9, newest_day,
    });
    inputsRead.mockResolvedValue(inputs({ transferFailures: [failed('jab', '2026-11-01'), failed('kick', '2026-12-01')] }));
    const board = await getSuggestionBoard(actor, ['a']);
    expect(board.map((c) => [c.evidence.metric_kind, c.evidence_day])).toEqual([
      ['kick', '2026-12-01'], ['jab', '2026-11-01'],
    ]);
  });

  it('warns for a hold, restriction, contact cap and missing minor limits, and blocks none of them', async () => {
    inputsRead.mockResolvedValue(inputs({ stalled: [stalled('a', '2026-12-01')] }));
    holdRead.mockResolvedValue({ scope: 'all_training' });
    restrictionRead.mockResolvedValue({ restriction_id: 'r' });
    capRead.mockResolvedValue({ state: 'set', cap: {} });
    limitsRead.mockResolvedValue({
      athlete_is_minor: true,
      limits: { heat_exposure_minutes_per_session: null, weight_cut_max_percent_body_weight: {}, supervision: null },
      history: [],
    });
    const [card] = await getSuggestionBoard(actor, ['a']);
    expect(card.blocked).toEqual([]);
    expect(card.tier).toBe(1);
    expect(card.warnings).toHaveLength(4);
    expect(card.warnings.join(' ')).toContain('Training hold on file (all training)');
    expect(card.warnings.join(' ')).toContain('USA Boxing medical restriction on file');
    expect(card.warnings.join(' ')).toContain('contact cap is in force');
    expect(card.warnings.join(' ')).toContain('No coach-set limit recorded for heat minutes per session, supervision.');
  });

  it('says a gate that could not be read is unread, never clear', async () => {
    inputsRead.mockResolvedValue(inputs({ stalled: [stalled('a', '2026-12-01')] }));
    holdRead.mockRejectedValue(new Error('down'));
    restrictionRead.mockRejectedValue(new Error('down'));
    capRead.mockResolvedValue({ state: 'unknown', cap: null });
    limitsRead.mockRejectedValue(new Error('down'));
    const [card] = await getSuggestionBoard(actor, ['a']);
    expect(card.blocked).toEqual([]);
    expect(card.warnings).toHaveLength(4);
    for (const warning of card.warnings) expect(warning).toContain('could not be read');
  });

  it('says on every card that holds could not be read when the instant came without them', async () => {
    inputsRead.mockResolvedValue(inputs({ stalled: [stalled('a', '2026-12-01'), stalled('b', '2026-12-01')] }));
    (readBoardInstant as jest.Mock).mockResolvedValue({ asOf: new Date('2026-12-24T12:00:00Z'), holds: null });
    // The later read finds nothing, which must not read as "no hold".
    holdRead.mockResolvedValue(null);
    const board = await getSuggestionBoard(actor, ['a', 'b']);
    expect(board).toHaveLength(2);
    for (const card of board) {
      expect(card.warnings).toEqual(['Training hold could not be read. Do not read this as none.']);
    }
  });

  it('puts gate-related first, then newest evidence, and waiting cards last', async () => {
    inputsRead.mockResolvedValue({
      ...waitingInputs(),
      stalled: [stalled('old', '2026-11-01'), stalled('new', '2026-12-01'), stalled('held', '2026-10-02')],
    });
    holdRead.mockImplementation(async (_org: string, id: string) =>
      (id === 'held' || id === 'w' ? { scope: 'contact_only' } : null));
    const board = await getSuggestionBoard(actor, ['old', 'new', 'held', 'w']);
    expect(board.map((card) => card.athlete_id)).toEqual(['held', 'new', 'old', 'w']);
  });
});

describe('sortBoard tie-breaks', () => {
  const card = (athlete_id: string, rule: BoardSuggestion['rule'], metric?: string): BoardSuggestion => ({
    athlete_id, rule, gap_type: 'skill', suggested_description: '', evidence: metric ? { metric_kind: metric } : {},
    blocked: [], warnings: [], tier: 3, evidence_day: '2026-12-20',
  });

  it('orders ties by rule, athlete id, then metric, whatever order they arrive in', () => {
    const cards = [
      card('a', 'load_jumped'), card('b', 'transfer_check_failed', 'jab'), card('a', 'transfer_check_failed', 'kick'),
      card('a', 'transfer_check_failed', 'jab'), card('z', 'readiness_falling'),
    ];
    const keys = (items: BoardSuggestion[]) => items.map((i) => `${i.rule}:${i.athlete_id}:${i.evidence.metric_kind ?? ''}`);
    const expected = [
      'readiness_falling:z:', 'transfer_check_failed:a:jab', 'transfer_check_failed:a:kick',
      'transfer_check_failed:b:jab', 'load_jumped:a:',
    ];
    expect(keys(sortBoard(cards))).toEqual(expected);
    expect(keys(sortBoard([...cards].reverse()))).toEqual(expected);
  });
});

describe('assertSuggestionStillConfirmable', () => {
  // The transaction's client; the reads are mocked, so it is only handed on.
  const client = {};
  // Set per test: the file's beforeEach resets every mock.
  beforeEach(() => {
    (readOnClient as jest.Mock).mockImplementation((_client: unknown, fn: () => Promise<unknown>) => fn());
  });
  // What the page would send: the card as derived from `shown` (default: the records at confirm).
  const check = async (
    rule: string, gapType: string, detectionData?: Record<string, unknown>, shown?: SuggestionInputs,
  ) => {
    const current: SuggestionInputs = await inputsRead();
    const card = deriveFromInputs('org-1', shown ?? current).find((s) => s.rule === rule
      && (rule !== 'transfer_check_failed' || s.evidence.metric_kind === detectionData?.metric_kind));
    return assertSuggestionStillConfirmable({
      organizationId: 'org-1', athleteId: 'a', detectedFrom: `deterministic_rule:${rule}`, gapType,
      gapDescription: card?.suggested_description ?? '', detectionData: card?.evidence ?? detectionData,
    }, client as never);
  };

  it('refuses when the numbers changed since the page was loaded, and asks for a reload', async () => {
    const three = inputs({ stalled: [{ ...stalled('a', '2026-12-01'), stalled_count: 3 }] });
    inputsRead.mockResolvedValue(inputs({ stalled: [stalled('a', '2026-12-01')] }));
    await expect(check('assignments_stalled', 'mental', undefined, three)).rejects.toThrow(/changed since.*Reload/);
  });

  it('refuses a description or evidence that is not the current card\'s', async () => {
    const now = inputs({ stalled: [stalled('a', '2026-12-01')] });
    const [card] = deriveFromInputs('org-1', now);
    inputsRead.mockResolvedValue(now);
    const send = (gapDescription: string, detectionData?: Record<string, unknown>) => assertSuggestionStillConfirmable({
      organizationId: 'org-1', athleteId: 'a', detectedFrom: 'deterministic_rule:assignments_stalled', gapType: 'mental',
      gapDescription, detectionData,
    }, client as never);
    await expect(send(card.suggested_description, { ...card.evidence })).resolves.toBeUndefined();
    await expect(send(`${card.suggested_description} `, card.evidence)).rejects.toMatchObject({ status: 409 });
    await expect(send(card.suggested_description, { ...card.evidence, stalled_count: 3 })).rejects.toMatchObject({ status: 409 });
    await expect(send(card.suggested_description, { ...card.evidence, extra: 1 })).rejects.toMatchObject({ status: 409 });
    await expect(send(card.suggested_description)).rejects.toMatchObject({ status: 409 });
  });

  it('reads this athlete\'s evidence on the transaction client', async () => {
    inputsRead.mockResolvedValue(inputs({ stalled: [stalled('a', '2026-12-01')] }));
    await check('assignments_stalled', 'mental');
    expect(readOnClient).toHaveBeenCalledWith(client, expect.any(Function));
    expect(inputsRead).toHaveBeenLastCalledWith('org-1', ['a'], undefined);
  });

  it('judges a closed gap by the asOf it is given, not the clock', async () => {
    // A skill gap closed 2026-01-10 keeps the transfer rule quiet while its
    // 60-day window reaches back to that gym day. The clocks moved on Mar 8, so
    // the cutoff leaves Jan 10 at 1am on Mar 12, not at midnight.
    const failing = inputs({
      transferFailures: [{
        athlete_id: 'a', metric_kind: 'jab', controlled_makes: 9, controlled_misses: 1, live_makes: 1, live_misses: 9,
      }],
    });
    const [card] = deriveFromInputs('org-1', failing);
    inputsRead.mockResolvedValue({ ...failing, closedGapDays: new Map([['a', new Map([['skill', '2026-01-10']])]]) });
    const confirm = (asOf: string) => assertSuggestionStillConfirmable({
      organizationId: 'org-1', athleteId: 'a', detectedFrom: `deterministic_rule:${card.rule}`, gapType: card.gap_type,
      gapDescription: card.suggested_description, detectionData: card.evidence, asOf: new Date(asOf),
    }, client as never);
    await expect(confirm('2026-03-12T04:59:59Z')).rejects.toMatchObject({ status: 409 });
    await expect(confirm('2026-03-12T05:00:00Z')).resolves.toBeUndefined();
  });

  it('passes while the rule still speaks, without reading any gate', async () => {
    inputsRead.mockResolvedValue(inputs({ stalled: [stalled('a', '2026-12-01')] }));
    await expect(check('assignments_stalled', 'mental')).resolves.toBeUndefined();
    expect(holdRead).not.toHaveBeenCalled();
    expect(restrictionRead).not.toHaveBeenCalled();
  });

  it('refuses a stale confirm with a 409', async () => {
    inputsRead.mockResolvedValue(inputs());
    await expect(check('assignments_stalled', 'mental')).rejects.toMatchObject({
      status: 409, code: 'SUGGESTION_NOT_CURRENT',
    });
  });

  it('refuses an unknown rule, a changed gap type and a metric that now transfers', async () => {
    inputsRead.mockResolvedValue(inputs({
      stalled: [stalled('a', '2026-12-01')],
      transferFailures: [{ athlete_id: 'a', metric_kind: 'jab', controlled_makes: 9, controlled_misses: 1, live_makes: 1, live_misses: 9 }],
    }));
    await expect(check('made_up', 'mental')).rejects.toMatchObject({ status: 409 });
    await expect(check('assignments_stalled', 'skill')).rejects.toMatchObject({ status: 409 });
    await expect(check('transfer_check_failed', 'skill', { metric_kind: 'kick' })).rejects.toMatchObject({ status: 409 });
    await expect(check('transfer_check_failed', 'skill', { metric_kind: 'jab' })).resolves.toBeUndefined();
  });

  it('names what is missing when a load suggestion is now waiting on ratings', async () => {
    inputsRead.mockResolvedValue(waitingInputs());
    await expect(check('load_jumped', 'endurance')).rejects.toThrow(/waiting on data\. Ratings for this week: 2 of 5/);
  });
});
