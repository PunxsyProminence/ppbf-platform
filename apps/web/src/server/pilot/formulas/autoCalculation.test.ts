jest.mock('../db', () => ({
  query: jest.fn(),
  withTransaction: jest.fn(),
}));

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

import { query, withTransaction } from '../db';
import {
  autoCalculateForObservationContext,
  canTriggerStoredCalculation,
  detectSatisfiedFormulaInputs,
  FOCUS_ATTAINMENT_WINDOW_DAYS,
  focusAttainmentWindow,
  STORED_CALCULATION_TRIGGER_ROLES,
} from './autoCalculation';
import { FORMULA_INPUT_REQUIREMENTS } from './runner';
import { SESSION_TOTAL_DIMENSIONS } from './types';
import type {
  FormulaUnit,
  MvpFormulaId,
  NumericObservation,
  ObservationKind,
} from './types';

const mockQuery = jest.mocked(query);
const mockWithTransaction = jest.mocked(withTransaction);

function observation(input: {
  id: string;
  kind: ObservationKind;
  unit: FormulaUnit;
  value: number | null;
  contextId?: string;
  dimensions?: Readonly<Record<string, string | number | boolean | null>>;
  observedAt?: string;
}): NumericObservation {
  return {
    observationId: input.id,
    organizationId: 'org-1',
    athleteId: 'athlete-1',
    contextId: input.contextId ?? 'sparring_1',
    kind: input.kind,
    value: input.value,
    unit: input.unit,
    dimensions: input.dimensions ?? {},
    observedAt: input.observedAt ?? '2026-08-26T18:00:00.000Z',
    source: {
      type: 'manual',
      quality: 'moderate',
      referenceId: `${input.id}-source`,
    },
  };
}

/**
 * Exactly what app/athlete/dashboard/sparring/page.tsx:71-88 posts for one
 * submission: one of each kind, one contextId, punchType only on the
 * attempted/landed pair.
 */
function sparringContext(contextId = 'sparring_1'): NumericObservation[] {
  return [
    observation({
      id: `${contextId}-attempted`,
      kind: 'punch_attempted',
      unit: 'count',
      value: 40,
      contextId,
      dimensions: { punchType: 'Jab' },
    }),
    observation({
      id: `${contextId}-landed`,
      kind: 'punch_landed',
      unit: 'count',
      value: 18,
      contextId,
      dimensions: { punchType: 'Jab' },
    }),
    observation({
      id: `${contextId}-absorbed`,
      kind: 'punch_absorbed',
      unit: 'count',
      value: 11,
      contextId,
      dimensions: { opponentStance: 'Orthodox' },
    }),
    observation({
      id: `${contextId}-focus`,
      kind: 'focus_achieved',
      unit: 'boolean_0_1',
      value: 1,
      contextId,
    }),
    observation({
      id: `${contextId}-contact-level`,
      kind: 'contact_level',
      unit: 'level_0_3',
      value: 2,
      contextId,
      dimensions: { opponentStance: 'Orthodox' },
    }),
    observation({
      id: `${contextId}-contact-rounds`,
      kind: 'contact_rounds',
      unit: 'count',
      value: 6,
      contextId,
      dimensions: { opponentStance: 'Orthodox' },
    }),
    observation({
      id: `${contextId}-weight`,
      kind: 'body_weight',
      unit: 'kilograms',
      value: 63.5,
      contextId,
    }),
    observation({
      id: `${contextId}-notes`,
      kind: 'recovery_notes',
      unit: 'text_present_0_1',
      value: 1,
      contextId,
      dimensions: { notes: 'Left shoulder tight' },
    }),
  ];
}

/** The sparring page's "Whole session" boxes as it sends them: always all
 *  three, tagged with their fieldKey; `blank` ones carry null. */
function wholeSession(contextId = 'sparring_1', blank: readonly string[] = []): NumericObservation[] {
  const box = (fieldKey: string) => ({ ...SESSION_TOTAL_DIMENSIONS, fieldKey });
  const value = (fieldKey: string, filled: number) => (blank.includes(fieldKey) ? null : filled);
  return [
    observation({ id: `${contextId}-all-thrown`, kind: 'punch_count', unit: 'count', value: value('all_thrown', 90), contextId, dimensions: box('all_thrown') }),
    ...(blank.includes('all_thrown')
      ? []
      : [observation({ id: `${contextId}-rounds`, kind: 'round_count', unit: 'count', value: 6, contextId, dimensions: { ...SESSION_TOTAL_DIMENSIONS } })]),
    observation({ id: `${contextId}-all-landed`, kind: 'punch_landed', unit: 'count', value: value('all_landed', 30), contextId, dimensions: box('all_landed') }),
    observation({ id: `${contextId}-minutes`, kind: 'active_time', unit: 'minutes', value: value('minutes_worked', 12), contextId, dimensions: box('minutes_worked') }),
  ];
}

describe('satisfied formula input detection', () => {
  test('a sparring context without the whole-session boxes yields MVP-03 only', () => {
    // MVP-04 reads the whole-session landed total and runs only when it is
    // filled in (Overwatch 2026-10-17, "A, all punches landed only").
    expect(detectSatisfiedFormulaInputs(sparringContext())).toEqual([
      {
        formulaId: 'MVP-03',
        observationIds: ['sparring_1-attempted', 'sparring_1-landed'],
      },
    ]);
  });

  test('with the whole-session boxes filled it yields MVP-02, MVP-03, MVP-04, MVP-05 and MVP-10', () => {
    expect(detectSatisfiedFormulaInputs([...sparringContext(), ...wholeSession()])).toEqual([
      { formulaId: 'MVP-02', observationIds: ['sparring_1-all-thrown', 'sparring_1-minutes', 'sparring_1-rounds'] },
      // The per-type pair, never the whole-session landed count.
      { formulaId: 'MVP-03', observationIds: ['sparring_1-attempted', 'sparring_1-landed'] },
      { formulaId: 'MVP-04', observationIds: ['sparring_1-absorbed', 'sparring_1-all-landed'] },
      { formulaId: 'MVP-05', observationIds: ['sparring_1-all-landed', 'sparring_1-minutes'] },
      {
        formulaId: 'MVP-10',
        observationIds: ['sparring_1-all-landed', 'sparring_1-all-thrown', 'sparring_1-minutes'],
        policy: {
          parameters: {
            expectedFieldKeys: ['all_thrown', 'all_landed', 'minutes_worked'],
            highAt: 0.8,
            moderateAt: 0.5,
            lowAt: 0,
          },
          policyVersion: 'sparring-log-completeness-2026-10-17',
        },
      },
    ]);
  });

  test('blank boxes (null) still complete MVP-10, and never run MVP-02/04/05', () => {
    const detected = detectSatisfiedFormulaInputs([
      ...sparringContext(),
      ...wholeSession('sparring_1', ['all_thrown', 'all_landed', 'minutes_worked']),
    ]);
    expect(detected.map((item) => item.formulaId)).toEqual(['MVP-03', 'MVP-10']);
  });

  test('one blank box: MVP-10 runs, and only the formulas whose boxes were filled', () => {
    const detected = detectSatisfiedFormulaInputs([...sparringContext(), ...wholeSession('sparring_1', ['minutes_worked'])]);
    // MVP-02 and MVP-05 need minutes; MVP-04 needs only all landed.
    expect(detected.map((item) => item.formulaId)).toEqual(['MVP-03', 'MVP-04', 'MVP-10']);
  });

  test('MVP-10 waits for all three boxes: a submission still arriving computes nothing early', () => {
    const partial = wholeSession().filter((item) => item.kind !== 'active_time');
    expect(detectSatisfiedFormulaInputs(partial).map((item) => item.formulaId)).not.toContain('MVP-10');
  });

  test('two whole-session landed counts in one context run neither MVP-04 nor MVP-05', () => {
    const detected = detectSatisfiedFormulaInputs([
      ...sparringContext(),
      ...wholeSession(),
      observation({
        id: 'sparring_1-all-landed-again',
        kind: 'punch_landed',
        unit: 'count',
        value: 31,
        dimensions: { ...SESSION_TOTAL_DIMENSIONS },
      }),
    ]);
    // MVP-10 still runs: it reads the boxes by fieldKey, and the extra count
    // carries none.
    expect(detected.map((item) => item.formulaId)).toEqual(['MVP-02', 'MVP-03', 'MVP-10']);
  });

  test('MVP-10 runs with its policy; the executor passes it through', async () => {
    const repository = await import('./repository');
    const runner = await import('./runner');
    jest.spyOn(repository, 'getActiveObservationsForContext').mockResolvedValue(wholeSession('sparring_1', ['all_thrown', 'all_landed', 'minutes_worked']));
    const run = jest.spyOn(runner, 'runStoredMvpFormula').mockResolvedValue({ results: [] });

    await autoCalculateForObservationContext({ organizationId: 'org-1', athleteId: 'athlete-1', contextId: 'sparring_1' });

    expect(run.mock.calls.map(([input]) => input)).toEqual([{
      organizationId: 'org-1',
      athleteId: 'athlete-1',
      formulaId: 'MVP-10',
      observationIds: ['sparring_1-all-landed', 'sparring_1-all-thrown', 'sparring_1-minutes'],
      parameters: {
        expectedFieldKeys: ['all_thrown', 'all_landed', 'minutes_worked'],
        highAt: 0.8,
        moderateAt: 0.5,
        lowAt: 0,
      },
      policyVersion: 'sparring-log-completeness-2026-10-17',
    }]);
    jest.restoreAllMocks();
  });

  test('returns nothing until the last observation of the set has landed', () => {
    // The sparring page posts every observation concurrently through
    // Promise.allSettled, so this runs once per POST against whatever has
    // committed so far. No debounce and no settling timer: an exact-match
    // detector produces nothing from a partial set by construction, and the
    // repeat run that the last POST triggers is a no-op because
    // calculationKey excludes computedAt.
    const full = sparringContext();
    for (let size = 0; size < full.length; size += 1) {
      const partial = full.slice(0, size).filter((item) => (
        item.kind !== 'punch_landed'
      ));
      expect(detectSatisfiedFormulaInputs(partial)).toEqual([]);
    }
    expect(detectSatisfiedFormulaInputs(full)).toHaveLength(1);
  });

  test('an extra observation of a required kind means NOT satisfied, never "pick one"', () => {
    // Two punch types logged against one contextId. MVP-03 groups by
    // (contextId, punchType) so it fires twice; MVP-04 does not group by
    // punch type, sees two punch_landed in the context, and must refuse
    // rather than choose one of them.
    const twoPunchTypes = [
      ...sparringContext(),
      observation({
        id: 'sparring_1-attempted-cross',
        kind: 'punch_attempted',
        unit: 'count',
        value: 20,
        dimensions: { punchType: 'Cross' },
      }),
      observation({
        id: 'sparring_1-landed-cross',
        kind: 'punch_landed',
        unit: 'count',
        value: 7,
        dimensions: { punchType: 'Cross' },
      }),
    ];

    expect(detectSatisfiedFormulaInputs(twoPunchTypes)).toEqual([
      {
        formulaId: 'MVP-03',
        observationIds: ['sparring_1-attempted-cross', 'sparring_1-landed-cross'],
      },
      {
        formulaId: 'MVP-03',
        observationIds: ['sparring_1-attempted', 'sparring_1-landed'],
      },
    ]);
  });

  test('separates contexts and never pairs across them', () => {
    const detected = detectSatisfiedFormulaInputs([
      ...sparringContext('sparring_1'),
      ...wholeSession('sparring_1'),
      ...sparringContext('sparring_2'),
      ...wholeSession('sparring_2'),
    ]);

    expect(detected.filter((item) => item.formulaId === 'MVP-03' || item.formulaId === 'MVP-04')).toEqual([
      { formulaId: 'MVP-03', observationIds: ['sparring_1-attempted', 'sparring_1-landed'] },
      { formulaId: 'MVP-03', observationIds: ['sparring_2-attempted', 'sparring_2-landed'] },
      { formulaId: 'MVP-04', observationIds: ['sparring_1-absorbed', 'sparring_1-all-landed'] },
      { formulaId: 'MVP-04', observationIds: ['sparring_2-absorbed', 'sparring_2-all-landed'] },
    ]);
  });

  test('a punch type on one half of the MVP-03 pair and not the other is not a pair', () => {
    const detected = detectSatisfiedFormulaInputs(sparringContext().map((item) => (
      item.kind === 'punch_landed' ? { ...item, dimensions: {} } : item
    )));

    // MVP-03 requires punchType on both halves -- it is the grouping key, and
    // without it calculateAccuracyByPunchType cannot even name its output
    // (`accuracy_unknown`). An unlabelled landed count is not the
    // whole-session total either, so MVP-04 does not take it.
    expect(detected).toEqual([]);
  });

  test('a pair carrying no punch type at all is not an MVP-03 input set', () => {
    // Both halves unlabelled is the case the group key alone cannot catch:
    // they land in the same group and the counts are right. The requirement is
    // what refuses it. calculateAccuracyByPunchType would hard-block
    // INVALID_DIMENSION and file the result under `accuracy_unknown` -- an
    // accuracy "by punch type" with no punch type, published automatically,
    // for a set nobody asked to compute. A coach who wants it anyway still has
    // the manual /results path; auto-orchestration does not volunteer it.
    const detected = detectSatisfiedFormulaInputs(sparringContext().map((item) => (
      item.kind === 'punch_landed' || item.kind === 'punch_attempted'
        ? { ...item, dimensions: {} }
        : item
    )));

    expect(detected.map((item) => item.formulaId)).toEqual([]);
  });

  test('a mismatched punch type across the pair is not a pair', () => {
    const detected = detectSatisfiedFormulaInputs(sparringContext().map((item) => (
      item.kind === 'punch_attempted'
        ? { ...item, dimensions: { punchType: 'Cross' } }
        : item
    )));

    expect(detected.filter((item) => item.formulaId === 'MVP-03')).toEqual([]);
  });

  test('an observation carrying the wrong unit for its kind is not detected', () => {
    const detected = detectSatisfiedFormulaInputs(sparringContext().map((item) => (
      item.kind === 'punch_absorbed' ? { ...item, unit: 'minutes' as FormulaUnit } : item
    )));

    expect(detected.map((item) => item.formulaId)).toEqual(['MVP-03']);
  });

  // OD-2026-12-02-005 item 7: the sparring page now sends a blank "Punches you
  // took" and blank per-type counts as null, never as 0. Like a blank "Whole
  // session" box, a blank is not counted, so MVP-03 and MVP-04 run only on
  // numbers that were filled in (Overwatch Q1 A on #2307). This replaces the
  // earlier pin that a null punch_absorbed still ran MVP-04 into an
  // `insufficient` row. A null on a kind no formula lists still passes
  // through (MVP-10 above counts blank boxes).
  test('a blank "Punches you took" (null) does not run MVP-04; a 0 does', () => {
    const withAbsorbed = (value: number | null) => detectSatisfiedFormulaInputs(
      [...sparringContext(), ...wholeSession()].map((item) => (
        item.kind === 'punch_absorbed' ? { ...item, value } : item
      )),
    ).map((item) => item.formulaId);

    expect(withAbsorbed(null)).not.toContain('MVP-04');
    expect(withAbsorbed(null)).toEqual(['MVP-02', 'MVP-03', 'MVP-05', 'MVP-10']);
    expect(withAbsorbed(0)).toContain('MVP-04');
  });

  test('blank per-type counts (null) do not run MVP-03; 0s do', () => {
    const withPerType = (attempted: number | null, landed: number | null) => detectSatisfiedFormulaInputs(
      sparringContext().map((item) => (
        item.kind === 'punch_attempted' ? { ...item, value: attempted }
          : item.kind === 'punch_landed' ? { ...item, value: landed }
            : item
      )),
    ).map((item) => item.formulaId);

    expect(withPerType(null, null)).toEqual([]);
    expect(withPerType(40, null)).toEqual([]);
    expect(withPerType(null, 18)).toEqual([]);
    expect(withPerType(0, 0)).toEqual(['MVP-03']);
  });

  test('is deterministic regardless of the order observations arrive in', () => {
    const forwards = detectSatisfiedFormulaInputs([
      ...sparringContext('sparring_2'),
      ...sparringContext('sparring_1'),
    ]);
    const backwards = detectSatisfiedFormulaInputs([
      ...sparringContext('sparring_1'),
      ...sparringContext('sparring_2'),
    ].reverse());

    expect(forwards).toEqual(backwards);
  });

  test('produces nothing from an empty set', () => {
    expect(detectSatisfiedFormulaInputs([])).toEqual([]);
  });

  test('performs no I/O', () => {
    detectSatisfiedFormulaInputs(sparringContext());
    expect(mockQuery).not.toHaveBeenCalled();
    expect(mockWithTransaction).not.toHaveBeenCalled();
  });
});

describe('declared input requirements match the executable contract', () => {
  test('covers MVP-02, MVP-03, MVP-04, MVP-05 and MVP-10 and nothing else', () => {
    expect(FORMULA_INPUT_REQUIREMENTS.map((item) => item.formulaId)).toEqual([
      'MVP-02',
      'MVP-03',
      'MVP-04',
      'MVP-05',
      'MVP-10',
    ]);
  });

  test.each(FORMULA_INPUT_REQUIREMENTS.map((requirement) => [
    requirement.formulaId,
    requirement,
  ] as const))(
    '%s: an input set built from the declared requirement runs without INVALID_INPUT_SET',
    async (formulaId, requirement) => {
      // The const and the calculateStoredFormula switch are two statements of
      // the same contract. This is the test that goes red if they drift: it
      // builds a set from the const ALONE and hands it to the runner.
      const built: NumericObservation[] = [];
      for (const [kind, count] of Object.entries(requirement.kinds)) {
        for (let index = 0; index < (count as number); index += 1) {
          built.push(observation({
            id: `${formulaId}-${kind}-${index}`,
            kind: kind as ObservationKind,
            unit: requirement.units[kind as ObservationKind] as FormulaUnit,
            value: 1,
            dimensions: {
              ...Object.fromEntries(requirement.requiredDimensionKeys.map((key) => [key, 'Jab'])),
              ...requirement.dimensionValues[kind as ObservationKind],
            },
          }));
        }
      }

      mockQuery.mockResolvedValue([] as never);
      mockWithTransaction.mockImplementation(async (callback) => callback({
        query: jest.fn().mockResolvedValue({ rows: [] }),
      } as never));

      const { runStoredMvpFormula } = await import('./runner');
      const repository = await import('./repository');
      jest
        .spyOn(repository, 'getActiveFormulaObservationsByIds')
        .mockResolvedValue(built);
      jest
        .spyOn(repository, 'saveFormulaResultsWithClient')
        .mockImplementation(async (_client, results) => [...results]);

      const output = await runStoredMvpFormula({
        organizationId: 'org-1',
        athleteId: 'athlete-1',
        formulaId: formulaId as MvpFormulaId,
        observationIds: built.map((item) => item.observationId),
        ...(requirement.policy
          ? { parameters: requirement.policy.parameters, policyVersion: requirement.policy.policyVersion }
          : {}),
      });

      // Not throwing is only half of it. A wrong unit or a dropped dimension
      // key in the const does not raise INVALID_INPUT_SET -- the switch waves
      // it through and the ENGINE hard-blocks it, producing a permanently
      // invalid result instead of a calculation. These four reason codes are
      // exactly "the input did not match the contract", so a set built from
      // the const must produce none of them.
      expect(output.results.length).toBeGreaterThan(0);
      for (const result of output.results) {
        // Asserted one code at a time on purpose: `not.arrayContaining` is an
        // ALL-of matcher, so a single list of four would only fail when all
        // four were present at once and would wave through the realistic case
        // of exactly one being wrong.
        for (const code of [
          'OBSERVATION_KIND_MISMATCH',
          'UNIT_MISMATCH',
          'INVALID_DIMENSION',
          'DIMENSION_MISMATCH',
        ]) {
          expect(result.validation.hardBlocks).not.toContain(code);
        }
      }

      jest.restoreAllMocks();
    },
  );
});

describe('roles permitted to trigger a stored calculation', () => {
  test('admits the athlete whose own submission completed the set', () => {
    // OWNER DECISION, 2026-08-27. Both real producers of the MVP-03/MVP-04
    // inputs are athlete surfaces, so under the previous list this module was
    // reachable by almost nothing.
    expect([...STORED_CALCULATION_TRIGGER_ROLES]).toEqual([
      'athlete',
      'coach',
      'organization_admin',
      'admin',
    ]);
    expect(canTriggerStoredCalculation('athlete')).toBe(true);
    expect(canTriggerStoredCalculation('coach')).toBe(true);
    expect(canTriggerStoredCalculation('organization_admin')).toBe(true);
    expect(canTriggerStoredCalculation('admin')).toBe(true);
  });

  test('DELIBERATELY diverges from the manual route, which still refuses athletes', () => {
    // This asserts the DIFFERENCE, where the previous version of this test
    // asserted the agreement. That inversion is the point: with the two lists
    // no longer equal, somebody will eventually read the mismatch as a bug and
    // re-narrow this one to "fix" it. The test has to say the divergence is
    // intended, or the owner's decision gets quietly reverted by a tidy-up.
    //
    // The distinction is not WHO but WHAT. POST /results lets a caller NAME an
    // arbitrary formula and arbitrary observation ids -- a capability, and one
    // athletes still do not have. Auto-calculation runs only what the stored
    // context deterministically satisfies; the caller selects nothing.
    const manualRoute = readFileSync(
      resolve(__dirname, '../../../../app/api/pilot/shadow/formulas/results/route.ts'),
      'utf8',
    );

    // Scoped to the POST handler specifically. That file has TWO role gates
    // and they are not the same question: GET admits athlete and parent to
    // READ results, POST decides who may RUN one. A regex that takes the first
    // match reads the reader's gate and concludes athletes are admitted -- it
    // did exactly that on the first run of this test, which is why the
    // extraction is anchored rather than convenient.
    const postHandler = manualRoute.slice(manualRoute.indexOf('export async function POST'));
    const gate = /requireRole\(principal, \[([^\]]+)\]\)/.exec(postHandler);
    expect(gate).not.toBeNull();
    const manualRoles = [...(gate as RegExpExecArray)[1].matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);

    // Guards the slice above: if POST were ever removed or renamed, the slice
    // would silently fall back to the whole file and read GET's gate again.
    expect(manualRoute).toContain('export async function POST');
    expect(manualRoles.length).toBeGreaterThan(0);

    expect(manualRoles).not.toContain('athlete');
    expect(STORED_CALCULATION_TRIGGER_ROLES).toContain('athlete');

    // Everything the manual route admits, this admits too. The divergence runs
    // one way only -- auto-calculation is never NARROWER than the manual path,
    // which would be a different and unintended asymmetry.
    for (const role of manualRoles) {
      expect(STORED_CALCULATION_TRIGGER_ROLES).toContain(role);
    }
  });

  test('still refuses every role that was never admitted', () => {
    // The decision widened the list by exactly one role. These are the ones it
    // did not touch, asserted so a future widening has to be deliberate.
    expect(canTriggerStoredCalculation('parent')).toBe(false);
    expect(canTriggerStoredCalculation('platform_owner')).toBe(false);
    expect(canTriggerStoredCalculation('board')).toBe(false);
    expect(canTriggerStoredCalculation('volunteer')).toBe(false);
    expect(canTriggerStoredCalculation('staff')).toBe(false);
  });
});

describe('the executor', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.restoreAllMocks();
  });

  test('reads the context, runs every detected calculation, and persists nothing itself', async () => {
    const repository = await import('./repository');
    const runner = await import('./runner');
    const contextRead = jest
      .spyOn(repository, 'getActiveObservationsForContext')
      .mockResolvedValue(sparringContext());
    const windowRead = jest
      .spyOn(repository, 'getActiveObservationsOfKindInWindow')
      .mockResolvedValue([
        observation({ id: 'earlier-focus', kind: 'focus_achieved', unit: 'boolean_0_1', value: 0, contextId: 'sparring_0' }),
        sparringContext().find((item) => item.kind === 'focus_achieved')!,
      ]);
    const run = jest
      .spyOn(runner, 'runStoredMvpFormula')
      .mockResolvedValue({ results: [] });

    await autoCalculateForObservationContext({
      organizationId: 'org-1',
      athleteId: 'athlete-1',
      contextId: 'sparring_1',
    });

    expect(contextRead).toHaveBeenCalledWith({
      organizationId: 'org-1',
      athleteId: 'athlete-1',
      contextId: 'sparring_1',
    });
    expect(run.mock.calls.map(([input]) => input)).toEqual([
      {
        organizationId: 'org-1',
        athleteId: 'athlete-1',
        formulaId: 'MVP-03',
        observationIds: ['sparring_1-attempted', 'sparring_1-landed'],
      },
      // MVP-11 spans contexts: every session in the 28 days up to this one.
      {
        organizationId: 'org-1',
        athleteId: 'athlete-1',
        formulaId: 'MVP-11',
        observationIds: ['earlier-focus', 'sparring_1-focus'],
      },
    ]);
    expect(windowRead).toHaveBeenCalledWith({
      organizationId: 'org-1',
      athleteId: 'athlete-1',
      kind: 'focus_achieved',
      observedAfter: '2026-07-29T18:00:00.000Z',
      observedAtOrBefore: '2026-08-26T18:00:00.000Z',
    });
    // No parameters and no policyVersion: neither MVP-03 nor MVP-11 is
    // a policy formula, and runStoredMvpFormula rejects the pair outright for
    // formulas that are not.
    expect(run.mock.calls.every(([input]) => (
      !('parameters' in input) && !('policyVersion' in input)
    ))).toBe(true);
  });

  test('runs nothing when the context holds no satisfied set and no focus session', async () => {
    const repository = await import('./repository');
    const runner = await import('./runner');
    jest
      .spyOn(repository, 'getActiveObservationsForContext')
      .mockResolvedValue([observation({
        id: 'only-landed',
        kind: 'punch_landed',
        unit: 'count',
        value: 3,
        dimensions: { punchType: 'Jab' },
      })]);
    const windowRead = jest.spyOn(repository, 'getActiveObservationsOfKindInWindow');
    const run = jest.spyOn(runner, 'runStoredMvpFormula');

    await expect(autoCalculateForObservationContext({
      organizationId: 'org-1',
      athleteId: 'athlete-1',
      contextId: 'sparring_1',
    })).resolves.toEqual([]);
    expect(windowRead).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  // Jason 2026-10-17: focus rate over the last 28 days. Before this, a focus
  // session completed no input set and MVP-11 never ran from the product.
  test('a focus session alone runs MVP-11 over the 28 days up to it', async () => {
    const repository = await import('./repository');
    const runner = await import('./runner');
    const focus = observation({ id: 'only-focus', kind: 'focus_achieved', unit: 'boolean_0_1', value: 1 });
    jest.spyOn(repository, 'getActiveObservationsForContext').mockResolvedValue([focus]);
    jest.spyOn(repository, 'getActiveObservationsOfKindInWindow').mockResolvedValue([focus]);
    const run = jest.spyOn(runner, 'runStoredMvpFormula').mockResolvedValue({ results: [] });

    await autoCalculateForObservationContext({
      organizationId: 'org-1',
      athleteId: 'athlete-1',
      contextId: 'sparring_1',
    });

    expect(run.mock.calls.map(([input]) => input)).toEqual([{
      organizationId: 'org-1',
      athleteId: 'athlete-1',
      formulaId: 'MVP-11',
      observationIds: ['only-focus'],
    }]);
  });
});

describe('focusAttainmentWindow', () => {
  const focus = (id: string, unit: FormulaUnit = 'boolean_0_1') => observation({
    id,
    kind: 'focus_achieved',
    unit,
    value: 1,
    observedAt: '2026-10-17T15:00:00.000Z',
  });

  test('ends at the session and reaches back exactly 28 days', () => {
    expect(FOCUS_ATTAINMENT_WINDOW_DAYS).toBe(28);
    expect(focusAttainmentWindow([focus('f1')])).toEqual({
      observedAfter: '2026-09-19T15:00:00.000Z',
      observedAtOrBefore: '2026-10-17T15:00:00.000Z',
    });
  });

  test('no window without exactly one focus session in the formula unit', () => {
    expect(focusAttainmentWindow([])).toBeNull();
    expect(focusAttainmentWindow([focus('f1'), focus('f2')])).toBeNull();
    expect(focusAttainmentWindow([focus('f1', 'count')])).toBeNull();
  });
});

/**
 * WHY SOME FORMULAS ARE NOT ORCHESTRATED.
 *
 * Not a judgement about which formulas matter. MVP-01, MVP-07 and MVP-08
 * cannot fire here because nothing in this application produces the
 * observation kinds they consume, and orchestrating them would be
 * orchestrating nothing.
 * That is a claim about the current source tree, so it is measured here rather
 * than asserted in a comment: this suite finds every file that posts to the
 * observations endpoint and reads back the kinds it sends.
 *
 * If a producer for one of those kinds is ever added, this suite goes red and
 * names the kind -- which is the point. The gap stops being silent.
 */
describe('observation kinds this application actually produces', () => {
  const WEB_ROOT = resolve(__dirname, '../../../..');
  const OBSERVATION_ENDPOINT = 'api/pilot/shadow/formulas/observations';

  function sourceFiles(directory: string): string[] {
    const found: string[] = [];
    for (const entry of readdirSync(directory)) {
      if (entry === 'node_modules' || entry === '.next' || entry.startsWith('.')) continue;
      const path = join(directory, entry);
      if (statSync(path).isDirectory()) {
        found.push(...sourceFiles(path));
        continue;
      }
      if (!/\.tsx?$/.test(entry) || /\.test\.tsx?$/.test(entry)) continue;
      found.push(path);
    }
    return found;
  }

  /**
   * POSTING to the endpoint, not MENTIONING it.
   *
   * This used to be `contents.includes(OBSERVATION_ENDPOINT)`, which asks
   * whether the endpoint path appears anywhere in the file's text -- prose
   * included. blockerMap.ts tripped it with an owner note whose whole job is
   * to cite the real producer by name: "'punch_absorbed' ... is POSTed to
   * /api/pilot/shadow/formulas/observations by app/athlete/dashboard/
   * sparring/page.tsx". A file that documents who posts is not a file that
   * posts, and main went red on the difference.
   *
   * Allowlisting blockerMap.ts would have been the wrong repair twice over:
   * it would assert in this suite's own vocabulary that a documentation
   * constant produces observations, and it would then swallow a genuine
   * producer if one were ever added to that same file.
   *
   * So the reference has to sit in a call rather than in a sentence. Both
   * real producers write it the same way, and a prose mention never can:
   *
   *     await fetch(`${apiBase()}/api/pilot/shadow/formulas/observations`, {
   *       method: 'POST',
   *
   * The lookbehind window is generous enough to survive a reformat that puts
   * the URL on its own line, and still cannot reach out of the call and into
   * surrounding prose.
   */
  const FETCH_LOOKBEHIND = 200;

  function postsObservations(contents: string): boolean {
    let at = contents.indexOf(OBSERVATION_ENDPOINT);
    while (at !== -1) {
      const window = contents.slice(Math.max(0, at - FETCH_LOOKBEHIND), at);
      const opensAt = window.lastIndexOf('fetch(');
      if (opensAt !== -1) {
        // Everything between that `fetch(` and this occurrence. A statement
        // terminator in there means the call already closed and the mention
        // belongs to whatever followed -- the case that made the first draft
        // of this fix count `fetch(...definitions); // see /...observations`
        // as a producer. The real call sites hold only `` `${apiBase()}/ ``
        // in that span, which has no semicolon.
        if (!window.slice(opensAt + 'fetch('.length).includes(';')) return true;
      }
      at = contents.indexOf(OBSERVATION_ENDPOINT, at + 1);
    }
    return false;
  }

  const producerFiles = ['app', 'components', 'src', 'lib']
    .map((directory) => join(WEB_ROOT, directory))
    .flatMap((directory) => sourceFiles(directory))
    .filter((path) => (
      postsObservations(readFileSync(path, 'utf8'))
      && !path.includes(join('app', 'api', 'pilot', 'shadow', 'formulas', 'observations'))
    ))
    .map((path) => relative(WEB_ROOT, path))
    .sort();

  test('every producer of formula observations is one of the two known ones', () => {
    expect(producerFiles).toEqual([
      join('app', 'athlete', 'dashboard', 'sparring', 'page.tsx'),
      join('components', 'AthleteWorkspace.tsx'),
    ]);
  });

  // The detector is now the load-bearing part, so it is pinned directly.
  // Without these, narrowing it to nothing at all would still pass the
  // assertion above -- an empty producer list can never gain a member.
  describe('the producer detector itself', () => {
    test('counts a fetch to the endpoint', () => {
      expect(postsObservations(
        'await fetch(`${apiBase()}/' + OBSERVATION_ENDPOINT + '`, { method: \'POST\' })',
      )).toBe(true);
    });

    test('counts it when a reformat puts the URL on its own line', () => {
      expect(postsObservations(
        'await fetch(\n  `${apiBase()}/' + OBSERVATION_ENDPOINT + '`,\n  { method: \'POST\' },\n)',
      )).toBe(true);
    });

    test('does not count prose that names the endpoint', () => {
      expect(postsObservations(
        "'punch_absorbed' is POSTed to /" + OBSERVATION_ENDPOINT + ' by the sparring page.',
      )).toBe(false);
    });

    test('does not count a fetch to some other endpoint in the same file', () => {
      expect(postsObservations(
        'await fetch(`${apiBase()}/api/pilot/shadow/formulas/definitions`);\n'
        + '// see /' + OBSERVATION_ENDPOINT + ' for where these come from',
      )).toBe(false);
    });
  });

  test('MVP-01, MVP-07 and MVP-08 have no producer for their inputs at all', () => {
    const produced = new Set<string>();
    for (const file of producerFiles) {
      const source = readFileSync(join(WEB_ROOT, file), 'utf8');
      for (const match of source.matchAll(/\bkind:\s*'([a-z_]+)'/g)) {
        produced.add(match[1]);
      }
    }

    // MVP-01 needs session_rpe/duration; MVP-07 and MVP-08 need round_output.
    // The session_rpe and duration producers were removed on purpose: check-in
    // was posting a pre-session readiness slider as session RPE and a PLANNED
    // duration as an observed one. Session load is now computed from the
    // check-out answers on pilot.sessions where it is read. punch_count,
    // round_count and active_time come from the sparring page's "Whole
    // session" boxes (Jason 2026-10-17, "B: Longer sparring form").
    expect([...produced].sort()).toEqual([
      'active_time',
      'body_weight',
      'contact_level',
      'contact_rounds',
      'focus_achieved',
      'pain_report',
      'punch_absorbed',
      'punch_attempted',
      'punch_count',
      'punch_landed',
      'recovery_notes',
      'round_count',
      // SPAR-3 PR b: the adult's own partner note; no formula reads it.
      'sparring_partner_note',
    ]);

    // MVP-01's session load is computed from pilot.sessions where it is read
    // (weeklySessionLoad.ts); MVP-07/08 need per-round output nobody logs.
    for (const kind of [
      'session_rpe',
      'duration',
      'round_output',
    ]) {
      expect(produced.has(kind)).toBe(false);
    }
  });
});
