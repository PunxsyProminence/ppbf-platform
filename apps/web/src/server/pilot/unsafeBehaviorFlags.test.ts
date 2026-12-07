// Unsafe-behaviour flag types (CAP-K-007, lane SAFE-1). What these pin, on
// raiseSafetyFlag, the only writer of pilot.safety_flags in app code:
// - each listed type is written as given when a person raises it;
// - a code under the reserved prefix that is not on the list is refused;
// - a listed type is refused when anything but a person raises it (the
//   brief's "flags are entered by people, not raised by AI");
// - a free-text code without the prefix is written exactly as before.
// The database is mocked: these say what reaches the insert, not what
// Postgres stores.

import { queryOne } from './db';
import { ValidationError } from './errors';
import { raiseSafetyFlag, type RaiseSafetyFlagInput } from './safetyFlags';
import {
  UNSAFE_BEHAVIOR_TYPES,
  isUnsafeBehaviorFlagCode,
  unsafeBehaviorLabel,
} from './unsafeBehaviorFlags';

jest.mock('./db', () => ({
  query: jest.fn(),
  queryOne: jest.fn(),
}));

const mockQueryOne = queryOne as jest.Mock;

function input(overrides: Partial<RaiseSafetyFlagInput> = {}): RaiseSafetyFlagInput {
  return {
    organizationId: 'org-1',
    athleteId: 'ath-1',
    flagClass: 'system_guidance',
    flagCode: 'unsafe_behavior.contact_above_level',
    triggeredBy: 'human_entry',
    ...overrides,
  };
}

beforeEach(() => {
  mockQueryOne.mockReset();
  mockQueryOne.mockImplementation(async (_sql: string, params: unknown[]) => ({
    organization_id: params[0],
    flag_id: params[1],
    flag_code: params[5],
  }));
});

describe('the list', () => {
  test('holds exactly the four types Overwatch accepted, each under the prefix with a label', () => {
    expect(UNSAFE_BEHAVIOR_TYPES.map((type) => type.code)).toEqual([
      'unsafe_behavior.contact_above_level',
      'unsafe_behavior.uncontrolled_punching',
      'unsafe_behavior.partner_role_broken',
      'unsafe_behavior.ignored_coach_command',
    ]);
    for (const type of UNSAFE_BEHAVIOR_TYPES) {
      expect(isUnsafeBehaviorFlagCode(type.code)).toBe(true);
      expect(unsafeBehaviorLabel(type.code)).toBe(type.label);
    }
    expect(unsafeBehaviorLabel('overtraining_pattern')).toBeNull();
  });
});

describe('raiseSafetyFlag with an unsafe-behaviour code', () => {
  test.each(UNSAFE_BEHAVIOR_TYPES.map((type) => type.code))('%s raised by a person is written as given', async (code) => {
    const row = await raiseSafetyFlag(input({ flagCode: code }));
    expect(row.flag_code).toBe(code);
    expect(mockQueryOne).toHaveBeenCalledTimes(1);
    const params = mockQueryOne.mock.calls[0][1] as unknown[];
    expect(params[5]).toBe(code);
    expect(params[7]).toBe('human_entry');
  });

  test.each([
    'unsafe_behavior.',
    'unsafe_behavior.headbutt',
    'unsafe_behavior.Contact_Above_Level',
    'unsafe_behavior.contact_above_level ',
    'UNSAFE_BEHAVIOR.contact_above_level',
    ' unsafe_behavior.contact_above_level',
  ])('an unlisted code under the prefix (%j) is refused before any write', async (code) => {
    const attempt = raiseSafetyFlag(input({ flagCode: code }));
    await expect(attempt).rejects.toBeInstanceOf(ValidationError);
    await expect(raiseSafetyFlag(input({ flagCode: code }))).rejects.toMatchObject({
      status: 400,
      code: 'SAFETY_FLAG_UNKNOWN_UNSAFE_BEHAVIOR_TYPE',
    });
    expect(mockQueryOne).not.toHaveBeenCalled();
  });

  test.each(['shadow_inference', 'rule_evaluation'] as const)(
    'a listed code raised by %s is refused before any write',
    async (triggeredBy) => {
      await expect(raiseSafetyFlag(input({ triggeredBy }))).rejects.toMatchObject({
        status: 400,
        code: 'SAFETY_FLAG_UNSAFE_BEHAVIOR_REQUIRES_HUMAN_ENTRY',
      });
      expect(mockQueryOne).not.toHaveBeenCalled();
    },
  );
});

describe('raiseSafetyFlag with a code outside the prefix is unchanged', () => {
  test.each(['human_entry', 'shadow_inference', 'rule_evaluation'] as const)(
    'a free-text code raised by %s is written as before',
    async (triggeredBy) => {
      const row = await raiseSafetyFlag(input({ flagCode: 'overtraining_pattern', triggeredBy }));
      expect(row.flag_code).toBe('overtraining_pattern');
      expect(mockQueryOne).toHaveBeenCalledTimes(1);
    },
  );
});
