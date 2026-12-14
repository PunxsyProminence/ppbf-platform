// The reads of one issue plan (lane TPLSPEED-1): planTemplateIssue in
// workoutTemplates.ts reads each drill once, however many parts of the plan
// ask for it (the steps resolved to their head, the untested list, the
// verdicts), at most PLAN_DRILL_READS_AT_ONCE drills at a time, and a failed
// read rejects the plan once and leaves nothing unhandled (Overwatch point 2).
//
// The drill library is faked; adoptionReadiness and requiresFloorValidation
// are the real ones. The answers themselves are proven unchanged by
// workoutTemplateIssue.test.ts and the pg suites, which this lane does not edit.

jest.mock('./db', () => ({
  query: jest.fn(async () => []),
  queryOne: jest.fn(async () => null),
  withTransaction: jest.fn(),
}));

jest.mock('./drillLibraryV3', () => ({
  ...jest.requireActual('./drillLibraryV3'),
  getDrillWithDetail: jest.fn(),
  getOtherVersionAdoption: jest.fn(async () => null),
  listReferenceLifecycles: jest.fn(),
}));

jest.mock('./drillFloorValidations', () => ({
  listFloorValidations: jest.fn(async () => ({})),
}));

import { getDrillWithDetail, listReferenceLifecycles } from './drillLibraryV3';
import { listUntestedTemplateDrills, PLAN_DRILL_READS_AT_ONCE, planTemplateIssue } from './workoutTemplates';

const mockDrill = getDrillWithDetail as jest.Mock;
const mockLifecycles = listReferenceLifecycles as jest.Mock;

const ORG = 'org-1';
const DRAFT = 'LITERATURE-GROUNDED DRAFT — generated from cited registry claims; REQUIRES FLOOR VALIDATION';
const IDS = ['ref-1', 'ref-2', 'ref-3', 'ref-4', 'ref-5', 'ref-6'];

function item(ordinal: number, drillId: string) {
  return {
    organization_id: ORG,
    item_id: `wti_${ordinal}`,
    template_id: 'wtp_1',
    ordinal,
    block: 'technical',
    drill_id: drillId,
    free_text_drill: null,
    scale_level: 'B',
    duration_minutes: 6,
    rep_count: null,
    contact_level: 'none',
    coach_note: null,
  };
}

// A READY reference drill, every second one a draft so the untested list has entries.
function reference(drillId: string) {
  return {
    organization_id: ORG,
    drill_id: drillId,
    superseded_at: null,
    name: `Drill ${drillId}`,
    discipline: 'boxing',
    category: 'technical',
    difficulty: 'intermediate',
    purpose: 'Return the rear hand to guard.',
    standard_setup: 'Partners at technical distance.',
    execution: 'Throw the cross and bring the rear hand home.',
    what_good_looks_like: 'The rear hand is back before the next punch leaves.',
    field_provenance: Number(drillId.slice(-1)) % 2 === 0 ? DRAFT : 'PPBF source manual v3',
    active: true,
    cues: [{ cue_text: 'Hand home first' }],
    scale_levels: [
      { scale_level: 'A', is_starting_point: false },
      { scale_level: 'B', is_starting_point: true },
      { scale_level: 'C', is_starting_point: false },
    ],
    stop_rules: [{ ordinal: 1, condition_text: 'Stop on any head contact' }],
  };
}

// Six steps on six drills, the first drill named again by a seventh step.
const ITEMS = [...IDS.map((id, index) => item(index + 1, id)), item(7, 'ref-1')];

let inFlight = 0;
let mostAtOnce = 0;

/** The library read, counting how many drill reads are open at once; `fail` names drills whose read fails. */
function library(fail: string[] = []) {
  mockLifecycles.mockResolvedValue(Object.fromEntries(IDS.map((id) => [id, { state: 'available', operational_drill_id: null }])));
  mockDrill.mockImplementation(async (_org: string, id: string) => {
    inFlight += 1;
    mostAtOnce = Math.max(mostAtOnce, inFlight);
    await new Promise((resolve) => setTimeout(resolve, 5));
    inFlight -= 1;
    if (fail.includes(id)) throw Object.assign(new Error(`read of ${id} failed`), { code: 'ECONNRESET' });
    return reference(id);
  });
}

const unhandled: unknown[] = [];
const onUnhandled = (reason: unknown) => unhandled.push(reason);

beforeEach(() => {
  jest.clearAllMocks();
  inFlight = 0;
  mostAtOnce = 0;
  unhandled.length = 0;
  process.on('unhandledRejection', onUnhandled);
});

afterEach(() => {
  process.off('unhandledRejection', onUnhandled);
});

/** Lets every timer and microtask still pending finish, so a stray rejection would surface. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

test('a plan reads each drill once and its lifecycles once, at most two drills at a time', async () => {
  library();

  const plan = await planTemplateIssue(ORG, ITEMS as never);

  expect(PLAN_DRILL_READS_AT_ONCE).toBe(2);
  expect(mockDrill.mock.calls.map((call) => call[1]).sort()).toEqual(IDS);
  expect(mockLifecycles).toHaveBeenCalledTimes(1);
  expect(mostAtOnce).toBe(2);
  // The answer the plan gives for this template (the issue's tests prove it unchanged).
  expect(plan.refused).toEqual([]);
  expect(plan.adoptions.map((drill) => drill.drill_id)).toEqual(IDS);
  expect(plan.untested).toEqual([
    { reference_drill_id: 'ref-2', name: 'Drill ref-2', steps: [2] },
    { reference_drill_id: 'ref-4', name: 'Drill ref-4', steps: [4] },
    { reference_drill_id: 'ref-6', name: 'Drill ref-6', steps: [6] },
  ]);
});

test('listUntestedTemplateDrills reads each drill once too, and gives the plan\'s untested list', async () => {
  library();

  const untested = await listUntestedTemplateDrills(ORG, ITEMS);

  expect(mockDrill.mock.calls.map((call) => call[1]).sort()).toEqual(IDS);
  expect(mostAtOnce).toBeLessThanOrEqual(2);
  expect(untested.map((drill) => drill.reference_drill_id)).toEqual(['ref-2', 'ref-4', 'ref-6']);
});

test('two drills whose reads fail: the plan rejects once, no read starts after the failure, and nothing is left unhandled', async () => {
  library(['ref-1', 'ref-2']);

  await expect(planTemplateIssue(ORG, ITEMS as never)).rejects.toThrow(/read of ref-[12] failed/);
  await settle();

  // The first two were running together when they failed; the other four never started.
  expect(mockDrill.mock.calls.map((call) => call[1]).sort()).toEqual(['ref-1', 'ref-2']);
  expect(unhandled).toEqual([]);
});

test('a later drill failing while an earlier one is awaited still rejects the plan, and leaves nothing unhandled', async () => {
  library(['ref-4', 'ref-6']);

  await expect(planTemplateIssue(ORG, ITEMS as never)).rejects.toThrow(/read of ref-4 failed/);
  await settle();

  // ref-6 waited for ref-4's turn, and ref-4 had failed: it never started.
  expect(mockDrill.mock.calls.map((call) => call[1])).not.toContain('ref-6');
  expect(unhandled).toEqual([]);
});
