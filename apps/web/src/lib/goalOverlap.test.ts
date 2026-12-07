// The goal-overlap rules at their edges (docs/current/GOAL1_PLAN.md section 2).
import {
  findGoalOverlaps,
  IGNORED_WORDS,
  keyWords,
  normalizeTitle,
  overlapReasons,
  type OverlapGoal,
} from './goalOverlap';

function goal(goalId: string, title: string, extra: Partial<OverlapGoal> = {}): OverlapGoal {
  return { source: 'athlete', goal_id: goalId, title, category: null, smart: true, set_by: 'The athlete', open: true, ...extra };
}

describe('normalizeTitle and keyWords', () => {
  test('lower-case, punctuation gone, spaces collapsed', () => {
    expect(normalizeTitle('  Make   WEIGHT!! (by May) ')).toBe('make weight by may');
  });

  test('a key word has three or more letters and is not ignored; once each, in order', () => {
    expect(keyWords('Get my jab to the next level, jab!')).toEqual(['jab', 'next', 'level']);
  });

  test('no stemming: jab and jabs are different words', () => {
    expect(keyWords('jabs')).toEqual(['jabs']);
    expect(overlapReasons(goal('a', 'jab'), goal('b', 'jabs'))).toEqual([]);
  });

  test('the ignored list, in full: plain function words and nothing else', () => {
    expect(IGNORED_WORDS).toEqual([
      'about', 'after', 'all', 'also', 'and', 'any', 'are', 'before', 'but', 'can', 'each', 'every',
      'for', 'from', 'get', 'got', 'had', 'has', 'have', 'her', 'him', 'his', 'how', 'into', 'its',
      'more', 'most', 'not', 'off', 'our', 'out', 'over', 'she', 'than', 'that', 'the', 'their',
      'them', 'then', 'they', 'this', 'too', 'until', 'very', 'was', 'were', 'what', 'when', 'who',
      'will', 'with', 'you', 'your',
    ]);
  });

  test('digits are not letters: numbers are never key words', () => {
    expect(keyWords('Deadlift 100 kg by 2027')).toEqual(['deadlift']);
    expect(overlapReasons(goal('a', 'Deadlift 100 kg by 2027'), goal('b', 'Squat 100 kg by 2027'))).toEqual([]);
    expect(keyWords('Run a 10k3 race')).toEqual(['run', 'race']);
  });

  test('the same text in either Unicode form is the same words', () => {
    const composed = 'Caf\u00e9 visits';
    const decomposed = 'Cafe\u0301 visits';
    expect(overlapReasons(goal('a', composed), goal('b', decomposed))).toEqual([
      { rule: 'same_words' },
      { rule: 'shared_words', words: ['caf\u00e9', 'visits'] },
    ]);
  });
});

describe('overlapReasons', () => {
  test('OV-1 needs a non-empty title', () => {
    expect(overlapReasons(goal('a', '!!'), goal('b', '??'))).toEqual([]);
  });

  test('OV-1 and OV-2 both fire on the same words', () => {
    expect(overlapReasons(goal('a', 'Make weight'), goal('b', 'make weight.'))).toEqual([
      { rule: 'same_words' },
      { rule: 'shared_words', words: ['make', 'weight'] },
    ]);
  });

  test('OV-2: two shared key words is enough, however long the titles', () => {
    expect(overlapReasons(goal('a', 'Improve jab speed and footwork in sparring'), goal('b', 'Footwork ladder plus jab drills daily')))
      .toEqual([{ rule: 'shared_words', words: ['jab', 'footwork'] }]);
  });

  test('OV-2: one shared key word fires only when it is all of the shorter title', () => {
    expect(overlapReasons(goal('a', 'Sparring'), goal('b', 'Sparring twice weekly'))).toEqual([{ rule: 'shared_words', words: ['sparring'] }]);
    expect(overlapReasons(goal('a', 'Sparring rounds'), goal('b', 'Sparring twice weekly'))).toEqual([]);
  });

  test('OV-2: ignored and short words never count', () => {
    expect(overlapReasons(goal('a', 'Get to the gym'), goal('b', 'Get to the ring'))).toEqual([]);
  });

  test('OV-3 needs both SMART and the same non-null category', () => {
    const fit = { category: 'Fitness' };
    expect(overlapReasons(goal('a', 'Run', fit), goal('b', 'Swim', fit))).toEqual([{ rule: 'same_area', category: 'Fitness' }]);
    expect(overlapReasons(goal('a', 'Run', fit), goal('b', 'Swim', { ...fit, smart: false }))).toEqual([]);
    expect(overlapReasons(goal('a', 'Run', { ...fit, smart: false }), goal('b', 'Swim', fit))).toEqual([]);
    expect(overlapReasons(goal('a', 'Run', fit), goal('b', 'Swim', { category: 'Boxing' }))).toEqual([]);
    expect(overlapReasons(goal('a', 'Run'), goal('b', 'Swim'))).toEqual([]);
  });
});

describe('findGoalOverlaps', () => {
  test('pairs join into one group (A-B, B-C), each pair with its reasons', () => {
    const { suggested } = findGoalOverlaps(
      [goal('a', 'Jab speed'), goal('b', 'Jab speed drills', { category: 'Fitness' }), goal('c', 'Pushups', { category: 'Fitness' })],
      [],
    );
    expect(suggested).toHaveLength(1);
    expect(suggested[0].goals.map((g) => g.goal_id)).toEqual(['a', 'b', 'c']);
    expect(suggested[0].pairs.map((p) => [p.a, p.b])).toEqual([['athlete:a', 'athlete:b'], ['athlete:b', 'athlete:c']]);
  });

  test('separate overlaps stay separate groups; a goal with no overlap is in none', () => {
    const { suggested } = findGoalOverlaps([goal('a', 'Jab'), goal('b', 'Jab'), goal('c', 'Sleep'), goal('d', 'Sleep'), goal('e', 'Read')], []);
    expect(suggested.map((g) => g.goals.map((x) => x.goal_id))).toEqual([['a', 'b'], ['c', 'd']]);
  });

  test('a closed goal is never compared', () => {
    expect(findGoalOverlaps([goal('a', 'Jab'), goal('b', 'Jab', { open: false })], []).suggested).toEqual([]);
  });

  test('the same id from the two sources is two goals', () => {
    const { suggested } = findGoalOverlaps([goal('x', 'Jab'), goal('x', 'Jab', { source: 'family', smart: false })], []);
    expect(suggested[0].pairs.map((p) => [p.a, p.b])).toEqual([['athlete:x', 'family:x']]);
  });

  test('goals in one link are not suggested again; an unlinked goal overlapping them is', () => {
    const links = [{ link_id: 'L1', members: [{ source: 'athlete' as const, goal_id: 'a', is_lead: false }, { source: 'athlete' as const, goal_id: 'b', is_lead: true }] }];
    const { suggested, linked } = findGoalOverlaps([goal('a', 'Jab'), goal('b', 'Jab'), goal('c', 'Jab')], links);
    expect(suggested[0].pairs.map((p) => [p.a, p.b])).toEqual([['athlete:a', 'athlete:c'], ['athlete:b', 'athlete:c']]);
    expect(linked[0].members.map((m) => [m.goal_id, m.is_lead])).toEqual([['b', true], ['a', false]]);
  });

  test('a group never bridges two links through an unlinked goal (linking it could only be refused)', () => {
    const member = (goalId: string) => ({ source: 'athlete' as const, goal_id: goalId, is_lead: false });
    const links = [{ link_id: 'L1', members: [member('a'), member('b')] }, { link_id: 'L2', members: [member('c'), member('d')] }];
    const goals = [goal('a', 'Jab speed'), goal('b', 'Sleep'), goal('c', 'Footwork drills'), goal('d', 'Diet'), goal('e', 'Jab speed footwork drills')];
    const { suggested } = findGoalOverlaps(goals, links);
    // e overlaps a (L1) and c (L2); it is suggested with the first, never both.
    expect(suggested.map((g) => g.goals.map((x) => x.goal_id))).toEqual([['a', 'e']]);
    expect(suggested[0].pairs.map((p) => [p.a, p.b])).toEqual([['athlete:a', 'athlete:e']]);
  });

  test('goals in two different links are not suggested together', () => {
    const links = [
      { link_id: 'L1', members: [{ source: 'athlete' as const, goal_id: 'a', is_lead: false }] },
      { link_id: 'L2', members: [{ source: 'athlete' as const, goal_id: 'b', is_lead: false }] },
    ];
    expect(findGoalOverlaps([goal('a', 'Jab'), goal('b', 'Jab')], links).suggested).toEqual([]);
  });

  test('a linked member no reader returns has no goal; a closed one is shown closed', () => {
    const links = [{ link_id: 'L1', members: [
      { source: 'family' as const, goal_id: 'gone', is_lead: true },
      { source: 'athlete' as const, goal_id: 'a', is_lead: false },
    ] }];
    const { linked } = findGoalOverlaps([goal('a', 'Jab', { open: false })], links);
    expect(linked[0].members.map((m) => [m.goal_id, m.goal?.open ?? null])).toEqual([['gone', null], ['a', false]]);
  });

  test('the same input gives the same output', () => {
    const goals = [goal('a', 'Jab speed'), goal('b', 'Jab speed'), goal('c', 'Sleep', { category: 'Recovery' }), goal('d', 'Rest', { category: 'Recovery' })];
    expect(findGoalOverlaps(goals, [])).toEqual(findGoalOverlaps(goals.map((g) => ({ ...g })), []));
  });
});
