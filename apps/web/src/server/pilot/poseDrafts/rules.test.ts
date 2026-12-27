import { BODY_POINTS_0_4 } from '../calibration/ontology';
import { REAR_GLOVE_CHIN_RULE, readRearGloveChin } from './rules';
import type { PoseChance, PosePoint } from './runFile';

const V05 = 'boxing-ontology-0.5';

/** Made-up positions. y is 0 at the top of the picture, so a smaller y is higher. */
function chance(
  options: {
    punchType?: PoseChance['punchType'];
    leadSide?: PoseChance['leadSide'];
    chinY?: number | null;
    leftGloveY?: number | null;
    rightGloveY?: number | null;
  } = {},
): PoseChance {
  const { punchType = 'lead_straight', leadSide = 'orthodox', chinY = 0.3, leftGloveY = 0.9, rightGloveY = 0.3 } = options;
  const given: Record<string, number | null> = { chin: chinY, left_glove: leftGloveY, right_glove: rightGloveY };
  const points: PosePoint[] = BODY_POINTS_0_4.map((point) => {
    const y = point in given ? given[point] : 0.5;
    return y === null
      ? { point, state: 'not_visible', x: null, y: null, pVisible: 0.1 }
      : { point, state: 'placed', x: 0.5, y, pVisible: 0.9 };
  });
  const moment = { cropCx: 320, cropCy: 240, cropSide: 200, framePtsMs: 1100, points };
  const other = { ...moment, points: points.map((p) => ({ ...p })) };
  return {
    startMs: 1000,
    middleMs: 1100,
    endMs: 1200,
    punchType,
    leadSide,
    moments: { start: other, middle: moment, end: other },
  };
}

describe('rear-glove-chin-1', () => {
  test('is named', () => {
    expect(REAR_GLOVE_CHIN_RULE).toBe('rear-glove-chin-1');
  });

  test.each([
    ['above the chin', 0.29, 'shown'],
    ['level with the chin', 0.3, 'shown'],
    ['just below the chin', 0.3000001, 'not_shown'],
    ['well below the chin', 0.8, 'not_shown'],
  ])('orthodox reads the right glove: %s', (_name, rightGloveY, expected) => {
    expect(readRearGloveChin(V05, chance({ rightGloveY }))).toBe(expected);
  });

  test.each([
    ['above the chin', 0.29, 'shown'],
    ['level with the chin', 0.3, 'shown'],
    ['just below the chin', 0.3000001, 'not_shown'],
  ])('southpaw reads the left glove: %s', (_name, leftGloveY, expected) => {
    // The right glove says the opposite, so reading the wrong hand fails.
    const rightGloveY = expected === 'shown' ? 0.9 : 0.1;
    expect(readRearGloveChin(V05, chance({ leadSide: 'southpaw', leftGloveY, rightGloveY }))).toBe(expected);
  });

  test('the edges of the picture', () => {
    expect(readRearGloveChin(V05, chance({ chinY: 0, rightGloveY: 0 }))).toBe('shown');
    expect(readRearGloveChin(V05, chance({ chinY: 1, rightGloveY: 1 }))).toBe('shown');
    expect(readRearGloveChin(V05, chance({ chinY: 0, rightGloveY: 1 }))).toBe('not_shown');
  });

  test.each(['neutral', 'transition', 'unknown'] as const)('%s has no rear side: cannot_tell', (leadSide) => {
    expect(readRearGloveChin(V05, chance({ leadSide }))).toBe('cannot_tell');
  });

  test.each([
    'rear_straight',
    'lead_hook',
    'rear_hook',
    'lead_uppercut',
    'rear_uppercut',
    'other_punch',
    'unclassifiable_punch',
  ] as const)('%s is not a lead straight: cannot_tell', (punchType) => {
    expect(readRearGloveChin(V05, chance({ punchType }))).toBe('cannot_tell');
  });

  test('either point not visible: cannot_tell', () => {
    expect(readRearGloveChin(V05, chance({ chinY: null }))).toBe('cannot_tell');
    expect(readRearGloveChin(V05, chance({ rightGloveY: null }))).toBe('cannot_tell');
    expect(readRearGloveChin(V05, chance({ leadSide: 'southpaw', leftGloveY: null }))).toBe('cannot_tell');
  });

  test('the lead glove not being visible does not matter', () => {
    expect(readRearGloveChin(V05, chance({ leftGloveY: null }))).toBe('shown');
  });

  test('reads the middle moment only', () => {
    const c = chance({ rightGloveY: 0.2 });
    for (const moment of [c.moments.start, c.moments.end]) {
      const glove = moment.points.find((p) => p.point === 'right_glove')!;
      glove.y = 0.9;
    }
    expect(readRearGloveChin(V05, c)).toBe('shown');
  });

  test('accepts 0.4, which holds the same points', () => {
    expect(readRearGloveChin('boxing-ontology-0.4', chance())).toBe('shown');
  });

  test.each(['boxing-ontology-0.1', 'boxing-ontology-0.2', 'boxing-ontology-0.3', 'boxing-ontology-0.6', ''])(
    'refuses version "%s"',
    (version) => {
      expect(() => readRearGloveChin(version, chance())).toThrow('POSE_RULE_VERSION_NOT_ACCEPTED');
    },
  );
});
