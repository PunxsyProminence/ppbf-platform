// The athlete's own choices on their Locker (lane FLOORCARD, FC-2b; plan
// docs/current/FLOORCARD_PLAN.md section 3, App Overwatch comment 7896013464 on
// PR 2408). This file holds the parts that need no database: the request's
// strict shape (change 2), ladder A, which finish shows, and that a write
// audits once per change with field names only (change 1). The statements
// themselves are proved against the real schema in earnedChoices.pg.test.ts.

import { writePilotAuditEvent } from './audit';
import { withTransaction } from './db';
import {
  ITEM_DEFAULT_OUT,
  LOCKER_FINISHES,
  finishShown,
  isOut,
  parseChoiceWrite,
  pinnedGoalOf,
  unlockedFinishes,
  writeEarnedChoice,
  type ChoiceWrite,
  type StoredChoices,
} from './earnedChoices';
import { NotFoundError, ValidationError } from './errors';
import type { PersonalGoal } from './achievements';

jest.mock('./db', () => ({ query: jest.fn(), queryOne: jest.fn(), withTransaction: jest.fn() }));
jest.mock('./audit', () => ({ writePilotAuditEvent: jest.fn() }));

const mockWithTransaction = withTransaction as jest.Mock;
const mockAudit = writePilotAuditEvent as jest.Mock;
const clientQuery = jest.fn();

beforeEach(() => {
  jest.clearAllMocks();
  mockWithTransaction.mockImplementation(async (fn: (client: unknown) => unknown) => fn({ query: clientQuery }));
});

function refused(body: unknown): unknown {
  try {
    parseChoiceWrite(body);
  } catch (error) {
    return error;
  }
  return null;
}

describe('parseChoiceWrite: one field per request, nothing unknown (changes 1 and 2)', () => {
  test('each of the three writes is read exactly', () => {
    expect(parseChoiceWrite({ item: { kind: 'milestone', key: 'craft.wraps_own_hands', out: false } }))
      .toEqual({ field: 'item', kind: 'milestone', key: 'craft.wraps_own_hands', out: false });
    expect(parseChoiceWrite({ item: { kind: 'session_seal', key: '13', out: true } }))
      .toEqual({ field: 'item', kind: 'session_seal', key: '13', out: true });
    expect(parseChoiceWrite({ finish: 'canvas' })).toEqual({ field: 'finish', finish: 'canvas' });
    expect(parseChoiceWrite({ pinned_goal_id: 'goal_1_abc' })).toEqual({ field: 'pinned_goal_id', goalId: 'goal_1_abc' });
    expect(parseChoiceWrite({ pinned_goal_id: null })).toEqual({ field: 'pinned_goal_id', goalId: null });
  });

  test.each([
    ['no body', undefined],
    ['null', null],
    ['an array', [{ finish: 'plank' }]],
    ['a string', 'finish=plank'],
    ['no field', {}],
    ['two fields at once', { finish: 'canvas', pinned_goal_id: null }],
    ['an item and a finish', { item: { kind: 'goal', key: 'g', out: true }, finish: 'plank' }],
    ['an athlete id (the session names the athlete)', { athlete_id: 'ath-1', finish: 'plank' }],
    ['an unknown field alone', { display: true }],
    ['a whole set of items (the cap is one)', { item: [{ kind: 'goal', key: 'g', out: true }] }],
    ['items under another name', { items: [{ kind: 'goal', key: 'g', out: true }] }],
    ['an item with no out', { item: { kind: 'goal', key: 'g' } }],
    ['an item with out as a string', { item: { kind: 'goal', key: 'g', out: 'false' } }],
    ['an item with out as a number', { item: { kind: 'goal', key: 'g', out: 0 } }],
    ['an item with an extra field', { item: { kind: 'goal', key: 'g', out: true, athlete_id: 'ath-2' } }],
    ['an item of an unknown kind', { item: { kind: 'mentorship', key: 'm', out: true } }],
    ['an item with an empty key', { item: { kind: 'goal', key: '', out: true } }],
    ['an item with a key over 200 characters', { item: { kind: 'goal', key: 'g'.repeat(201), out: true } }],
    ['an item with a numeric key', { item: { kind: 'session_seal', key: 13, out: true } }],
    ['a seal key with a leading zero', { item: { kind: 'session_seal', key: '05', out: true } }],
    ['a seal key that is not a number', { item: { kind: 'session_seal', key: '5a', out: true } }],
    ['an item that is null', { item: null }],
    ['a finish not on the list', { finish: 'gold' }],
    ['a finish in other letters', { finish: 'Canvas' }],
    ['a finish of null', { finish: null }],
    ['an empty pin', { pinned_goal_id: '' }],
    ['a pin that is not text', { pinned_goal_id: 7 }],
    ['a pin over 200 characters', { pinned_goal_id: 'g'.repeat(201) }],
  ])('%s is a 400', (_label, body) => {
    const error = refused(body);
    expect(error).toBeInstanceOf(ValidationError);
    expect((error as ValidationError).status).toBe(400);
  });

  test('a body carrying __proto__ is refused, not merged', () => {
    const error = refused(JSON.parse('{"__proto__": {"finish": "brass"}}'));
    expect(error).toBeInstanceOf(ValidationError);
  });
});

describe('ladder A: one kind of item per finish, no counts (decided 2026-12-20)', () => {
  test('plank from the start; canvas, hide and brass each with the first of their kind', () => {
    expect(unlockedFinishes({ milestones: 0, recognitions: 0, memberships: 0 })).toEqual(['plank']);
    expect(unlockedFinishes({ milestones: 1, recognitions: 0, memberships: 0 })).toEqual(['plank', 'canvas']);
    expect(unlockedFinishes({ milestones: 0, recognitions: 1, memberships: 0 })).toEqual(['plank', 'hide']);
    expect(unlockedFinishes({ milestones: 0, recognitions: 0, memberships: 1 })).toEqual(['plank', 'brass']);
    expect(unlockedFinishes({ milestones: 3, recognitions: 2, memberships: 1 })).toEqual([...LOCKER_FINISHES]);
  });

  test('no count to chase: one of a kind unlocks what fifty do', () => {
    expect(unlockedFinishes({ milestones: 50, recognitions: 50, memberships: 50 }))
      .toEqual(unlockedFinishes({ milestones: 1, recognitions: 1, memberships: 1 }));
  });

  test('the finish shown is the stored one while it is unlocked, and plank otherwise', () => {
    expect(finishShown(null, ['plank'])).toBe('plank');
    expect(finishShown('hide', ['plank', 'hide'])).toBe('hide');
    expect(finishShown('hide', ['plank', 'canvas'])).toBe('plank');
    expect(finishShown('gold', [...LOCKER_FINISHES])).toBe('plank');
  });
});

describe('out or in the bag, and the pin, as the read applies them', () => {
  const stored: StoredChoices = {
    finish: null,
    pinnedGoalId: null,
    display: new Map([[JSON.stringify(['milestone', 'craft.wraps_own_hands']), false]]),
  };

  test('an item with no stored choice is out (call (b)); a stored choice is applied to its own kind and key only', () => {
    expect(ITEM_DEFAULT_OUT).toBe(true);
    expect(isOut(stored, 'milestone', 'craft.wraps_own_hands')).toBe(false);
    expect(isOut(stored, 'milestone', 'conditioning.mile_unbroken')).toBe(true);
    // The same key under another kind is another item.
    expect(isOut(stored, 'goal', 'craft.wraps_own_hands')).toBe(true);
  });

  function goal(overrides: Partial<PersonalGoal>): PersonalGoal {
    return {
      goal_id: 'goal-1', athlete_id: 'ath-1', title: 'Skip for five minutes', why_it_matters: 'Because I quit last time',
      target_date: null, set_by_role: 'athlete', reached_at: null,
      created_at: '2026-11-01T12:00:00.000Z', updated_at: '2026-11-01T12:00:00.000Z',
      ...overrides,
    } as PersonalGoal;
  }

  test('the pin names a goal of the list by id, with its words and whether it is reached, never why it matters', () => {
    const goals = [goal({}), goal({ goal_id: 'goal-2', title: 'Run a mile', reached_at: '2026-11-20T12:00:00.000Z' })];
    expect(pinnedGoalOf(goals, 'goal-1')).toEqual({ goal_id: 'goal-1', title: 'Skip for five minutes', reached: false });
    expect(pinnedGoalOf(goals, 'goal-2')).toEqual({ goal_id: 'goal-2', title: 'Run a mile', reached: true });
    expect(pinnedGoalOf(goals, 'goal-gone')).toBeNull();
    expect(pinnedGoalOf(goals, null)).toBeNull();
  });
});

describe('writeEarnedChoice: one statement, one audit event per change, field names only', () => {
  const base = { organizationId: 'org-a', athleteId: 'ath-1', actorAccountId: 'acct-ath-1', actorRole: 'athlete' as const };

  function answer(eligible: number, changed: number) {
    clientQuery.mockImplementation(async () => ({ rows: [{ eligible, changed }] }));
  }

  test('a change writes one audit event naming the field, never the key or the value', async () => {
    answer(1, 1);
    const write: ChoiceWrite = { field: 'item', kind: 'recognition', key: 'recog_1_abc', out: false };
    await expect(writeEarnedChoice({ ...base, write })).resolves.toEqual({ changed: true });

    expect(mockAudit).toHaveBeenCalledTimes(1);
    const [event, onClient] = mockAudit.mock.calls[0];
    expect(event).toEqual({
      event_type: 'update',
      actor_account_id: 'acct-ath-1',
      actor_role: 'athlete',
      organization_id: 'org-a',
      entity_type: 'athlete_earned_choices',
      entity_id: 'ath-1',
      details: { athlete_id: 'ath-1', fields: ['on_display'] },
    });
    // On the write's own transaction.
    expect(onClient).toEqual({ query: clientQuery });
    expect(JSON.stringify(event)).not.toContain('recog_1_abc');
  });

  test('the finish and the pin each audit their own field', async () => {
    answer(1, 1);
    await writeEarnedChoice({ ...base, write: { field: 'finish', finish: 'hide' } });
    await writeEarnedChoice({ ...base, write: { field: 'pinned_goal_id', goalId: 'goal_1_abc' } });
    expect(mockAudit.mock.calls.map(([event]) => event.details)).toEqual([
      { athlete_id: 'ath-1', fields: ['finish'] },
      { athlete_id: 'ath-1', fields: ['pinned_goal_id'] },
    ]);
    expect(JSON.stringify(mockAudit.mock.calls)).not.toMatch(/hide|goal_1_abc/);
  });

  test('an identical retry changes nothing and writes no audit event', async () => {
    answer(1, 0);
    await expect(writeEarnedChoice({ ...base, write: { field: 'finish', finish: 'plank' } }))
      .resolves.toEqual({ changed: false });
    expect(mockAudit).not.toHaveBeenCalled();
  });

  test('nothing live to write for is one plain 404, with no audit event', async () => {
    answer(0, 0);
    const error = await writeEarnedChoice({ ...base, write: { field: 'item', kind: 'goal', key: 'goal_x', out: true } })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(NotFoundError);
    expect((error as NotFoundError).message).toBe('Not found');
    expect(mockAudit).not.toHaveBeenCalled();
  });

  test('a seal key that is no rung of the ladder is the same 404, and asks the database nothing', async () => {
    const error = await writeEarnedChoice({ ...base, write: { field: 'item', kind: 'session_seal', key: '6', out: true } })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(NotFoundError);
    expect((error as NotFoundError).message).toBe('Not found');
    expect(clientQuery).not.toHaveBeenCalled();
  });

  test('the check and the write are one statement (change 4)', async () => {
    answer(1, 1);
    await writeEarnedChoice({ ...base, write: { field: 'item', kind: 'milestone', key: 'craft.wraps_own_hands', out: false } });
    expect(clientQuery).toHaveBeenCalledTimes(1);
    const [sql, params] = clientQuery.mock.calls[0];
    expect(sql).toContain('insert into pilot.athlete_earned_item_display');
    expect(sql).toContain('pilot.athlete_milestones');
    expect(sql).toContain('undone_at is null');
    expect(params).toEqual(['org-a', 'ath-1', 'milestone', 'craft.wraps_own_hands', false]);
  });
});
