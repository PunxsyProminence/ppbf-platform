/**
 * Golden vectors for the setting standing (improvementRawFacts.ts settingStanding; design section 3.1;
 * App Overwatch 8191315834 on #3005, which asks for a golden case for each of the three results, and
 * 8224441495 on #3187, which makes context:session not a known setting, with a case each way).
 *
 * This suite writes the TypeScript answers for a fixed set of made-up inputs to
 * research/sim/golden/improvement_setting_standing.json and fails when the file no longer matches.
 * Same pattern as gapOutcomeGolden.test.ts. A simulation that copies the rule must match these.
 *
 * NO POLICY LIVES HERE. Every id, day and report below is made up to reach a result or a reason.
 *
 * Regenerate after a deliberate change to settingStanding:
 *   PPBF_WRITE_GOLDEN=1 npx jest src/server/pilot/improvementRawFactsGolden
 * and commit the file with the change.
 */

import fs from 'node:fs';
import path from 'node:path';

import { SETTING_REASONS, settingStanding } from './improvementRawFacts';
import type { BehaviourObservation } from './patterns/types';
import { ATTEMPT_CONTEXT_TYPES } from './trainingAttempts';

const GOLDEN_FILE = path.resolve(__dirname, '../../../../../research/sim/golden/improvement_setting_standing.json');

type Input = Parameters<typeof settingStanding>[0];
interface GoldenCase { readonly id: string; readonly covers: string; readonly input: Input }

const TRAINED = 'context:sparring_drills';
const ELSEWHERE = 'context:open_sparring';

/** One report: [observation id, session, ISO instant, setting key, shown, attempt, coach, other fields]. */
type Row = readonly [string, string, string, string, boolean, string, string?, Partial<BehaviourObservation>?];
const rows = (...list: Row[]): BehaviourObservation[] => list.map(([id, sessionId, observedAt, taskContextKey, shown, opportunityKey, coach, extra]) => ({
  observationId: id,
  organizationId: 'org-g',
  athleteId: 'athlete-g',
  behaviourKey: 'behaviour-g',
  sessionId,
  taskContextKey,
  taskConstraint: 'controlled',
  fatigueContext: 'unknown',
  observedAt,
  opportunityKey,
  source: { type: 'coach_tag', quality: 'moderate', referenceId: `ref-${id}` },
  observerAccountId: coach ?? 'coach-a',
  interpretation: 'human_observed',
  polarity: shown ? 'occurrence' : 'counterexample',
  attribution: { target: 'athlete', certainty: 'probable' },
  ...extra,
}));

/** The last delivered session is 2026-05-10, so the window is 2026-05-12 to 2026-05-16 at the gym. */
const input = (reports: BehaviourObservation[], extra: Partial<Input> = {}): Input => ({
  organizationId: 'org-g',
  athleteId: 'athlete-g',
  behaviourKey: 'behaviour-g',
  direction: 'increase',
  trainedSettingKey: TRAINED,
  lastSessionDay: '2026-05-10',
  reports,
  asOf: '2026-05-18T00:00:00.000Z',
  ...extra,
});

const CASES: readonly GoldenCase[] = [
  { id: 'shown-elsewhere', covers: 'shown_elsewhere: a wanted side in another known setting on the 3rd day',
    input: input(rows(['o1', 's1', '2026-05-12T16:00:00.000Z', TRAINED, true, 'a1'], ['o2', 's2', '2026-05-13T16:00:00.000Z', ELSEWHERE, true, 'a2'])) },
  { id: 'shown-elsewhere-agreed', covers: 'shown_elsewhere: two coaches agree on one rep in another setting, listed once with its day',
    input: input(rows(['o1', 's2', '2026-05-13T16:00:00.000Z', ELSEWHERE, true, 'ag'], ['o2', 's2', '2026-05-13T16:00:05.000Z', ELSEWHERE, true, 'ag', 'coach-b'])) },
  { id: 'shown-elsewhere-decrease', covers: 'shown_elsewhere for decrease: a chance without the behaviour, on the 6th day',
    input: input(rows(['o1', 's2', '2026-05-16T16:00:00.000Z', ELSEWHERE, false, 'a1']), { direction: 'decrease' }) },
  { id: 'practice-only', covers: 'practice_only: shown in the trained setting, not shown elsewhere, every setting known',
    input: input(rows(['o1', 's1', '2026-05-12T16:00:00.000Z', TRAINED, true, 'a1'], ['o2', 's2', '2026-05-14T16:00:00.000Z', ELSEWHERE, false, 'a2'])) },
  { id: 'practice-only-edges', covers: 'practice_only: an unknown setting on the 1st and the 7th day is outside the window',
    input: input(rows(['o1', 's1', '2026-05-12T16:00:00.000Z', TRAINED, true, 'a1'], ['o2', 's0', '2026-05-11T16:00:00.000Z', 'drill:d1', true, 'a2'], ['o3', 's9', '2026-05-17T16:00:00.000Z', 'drill:d1', true, 'a3'])) },
  { id: 'not-known-setting', covers: 'not_known: a report in the window filed under a drill',
    input: input(rows(['o1', 's1', '2026-05-12T16:00:00.000Z', TRAINED, true, 'a1'], ['o2', 's2', '2026-05-13T16:00:00.000Z', 'drill:d1', false, 'a2'])) },
  { id: 'not-known-not-shown', covers: 'not_known: no wanted side seen at all in the window',
    input: input(rows(['o1', 's1', '2026-05-12T16:00:00.000Z', TRAINED, false, 'a1'])) },
  { id: 'not-known-disputed', covers: 'not_known: the coaches disagree on the only attempt in another setting',
    input: input(rows(['o1', 's1', '2026-05-12T16:00:00.000Z', TRAINED, true, 'a1'], ['o2', 's2', '2026-05-13T16:00:00.000Z', ELSEWHERE, true, 'ax'], ['o3', 's2', '2026-05-13T16:00:05.000Z', ELSEWHERE, false, 'ax', 'coach-b'])) },
  { id: 'not-known-window-open', covers: 'not_known: 23:59 on the window\'s last gym day, so it has not ended',
    input: input(rows(['o1', 's1', '2026-05-12T16:00:00.000Z', TRAINED, true, 'a1']), { asOf: '2026-05-17T03:59:00.000Z' }) },
  { id: 'not-known-no-direction', covers: 'not_known: no stored direction',
    input: input(rows(['o1', 's2', '2026-05-13T16:00:00.000Z', ELSEWHERE, true, 'a1']), { direction: null }) },
  { id: 'not-known-trained-setting', covers: 'not_known: the trained setting is a drill, not one of the nine setting keys',
    input: input(rows(['o1', 's2', '2026-05-13T16:00:00.000Z', ELSEWHERE, true, 'a1']), { trainedSettingKey: 'drill:d1' }) },
  { id: 'not-known-last-session', covers: 'not_known: no last delivered session day',
    input: input(rows(['o1', 's2', '2026-05-13T16:00:00.000Z', ELSEWHERE, true, 'a1']), { lastSessionDay: null }) },
  { id: 'not-known-unreadable-day', covers: 'not_known: a report time with no zone that could fall in the window',
    input: input(rows(['o1', 's1', '2026-05-12T16:00:00.000Z', TRAINED, true, 'a1'], ['o2', 's3', '2026-05-14T16:00:00', TRAINED, false, 'a2'])) },
  { id: 'practice-only-far-unreadable', covers: 'practice_only: a report time with no zone a year before the window is not in doubt',
    input: input(rows(['o1', 's1', '2026-05-12T16:00:00.000Z', TRAINED, true, 'a1'], ['o2', 's3', '2025-05-13T16:00:00', ELSEWHERE, true, 'a2'])) },
  { id: 'not-known-two-days', covers: 'not_known: a session in the window with a report on the 1st day gives no sighting',
    input: input(rows(['o1', 's1', '2026-05-12T16:00:00.000Z', TRAINED, true, 'a1'], ['o2', 's2', '2026-05-12T16:00:00.000Z', ELSEWHERE, true, 'a2'], ['o3', 's2', '2026-05-11T16:00:00.000Z', ELSEWHERE, true, 'a3'])) },
  { id: 'edge-first-day-late', covers: 'practice_only: a sighting at 03:30Z on 05-12 is 23:30 on 05-11 at the gym, outside the window',
    input: input(rows(['o1', 's1', '2026-05-13T16:00:00.000Z', TRAINED, true, 'a1'], ['o2', 's2', '2026-05-12T03:30:00.000Z', ELSEWHERE, true, 'a2'])) },
  { id: 'edge-last-day-late', covers: 'shown_elsewhere: a sighting at 03:30Z on 05-17 is 23:30 on 05-16 at the gym, inside the window',
    input: input(rows(['o1', 's2', '2026-05-17T03:30:00.000Z', ELSEWHERE, true, 'a1'])) },
  { id: 'replaced-sighting', covers: 'practice_only: the coach replaced the only sighting with "not shown"',
    input: input(rows(['o1', 's1', '2026-05-12T16:00:00.000Z', TRAINED, true, 'a1'], ['o2', 's2', '2026-05-13T16:00:00.000Z', ELSEWHERE, true, 'a2'], ['o3', 's2', '2026-05-13T16:10:00.000Z', ELSEWHERE, false, 'a2', 'coach-a', { supersedesObservationId: 'o2' }])) },
  { id: 'another-athlete', covers: 'practice_only: another athlete\'s sighting is not this athlete\'s',
    input: input(rows(['o1', 's1', '2026-05-12T16:00:00.000Z', TRAINED, true, 'a1'], ['o2', 's2', '2026-05-13T16:00:00.000Z', ELSEWHERE, true, 'a2', 'coach-a', { athleteId: 'athlete-other' }])) },
  { id: 'after-as-of', covers: 'not_known: a sighting made after asOf is not counted, and the window is still open',
    input: input(rows(['o1', 's2', '2026-05-15T16:00:00.000Z', ELSEWHERE, true, 'a1']), { asOf: '2026-05-14T16:00:00.000Z' }) },
  { id: 'practice-only-decrease', covers: 'practice_only for decrease: a chance without the behaviour in the trained setting, the behaviour elsewhere',
    input: input(rows(['o1', 's1', '2026-05-12T16:00:00.000Z', TRAINED, false, 'a1'], ['o2', 's2', '2026-05-14T16:00:00.000Z', ELSEWHERE, true, 'a2']), { direction: 'decrease' }) },
  { id: 'context-session-report', covers: 'not_known: a wanted side filed under context:session is no sighting, and that setting is not known',
    input: input(rows(['o1', 's1', '2026-05-12T16:00:00.000Z', TRAINED, true, 'a1'], ['o2', 's2', '2026-05-13T16:00:00.000Z', 'context:session', true, 'a2'])) },
  { id: 'context-session-trained', covers: 'not_known: the trained setting is context:session, which names the whole session',
    input: input(rows(['o1', 's2', '2026-05-13T16:00:00.000Z', ELSEWHERE, true, 'a1']), { trainedSettingKey: 'context:session' }) },
  { id: 'day-key-other-day', covers: 'not_known: a session keyed day:2026-05-10 whose report is dated 05-12 is not on one day, so no sighting',
    input: input(rows(['o1', 's1', '2026-05-13T16:00:00.000Z', TRAINED, true, 'a1'], ['o2', 'day:2026-05-10', '2026-05-12T16:00:00.000Z', ELSEWHERE, true, 'a2'])) },
  { id: 'day-key-same-day', covers: 'shown_elsewhere: a session keyed day:2026-05-14 whose report is 23:30 on 05-14 at the gym',
    input: input(rows(['o1', 'day:2026-05-14', '2026-05-15T03:30:00.000Z', ELSEWHERE, true, 'a1'])) },
  { id: 'not-a-person', covers: 'practice_only: a sighting no person made does not count, and is listed in leftOut',
    input: input(rows(['o1', 's1', '2026-05-12T16:00:00.000Z', TRAINED, true, 'a1'], ['o2', 's2', '2026-05-13T16:00:00.000Z', ELSEWHERE, true, 'a2', 'coach-a', { interpretation: 'ai_proposed' }])) },
];

const OUTCOMES = CASES.map((c) => ({ ...c, expected: settingStanding(c.input) }));

function buildGolden(): string {
  const head = JSON.stringify({
    schema: 1,
    sources: ['apps/web/src/server/pilot/improvementRawFacts.ts'],
    generatedBy: 'apps/web/src/server/pilot/improvementRawFactsGolden.test.ts',
    note: 'Synthetic parity fixtures: made-up reports and days. The window is the 2nd to the 6th gym day '
      + '(America/New_York) after lastSessionDay. A setting is known only as one of knownSettingKeys: '
      + 'context:<one of the nine attempt context words> but context:session. A day:<D> session key puts its '
      + 'session on D as well. Only human_observed reports count. Reports pass the evidence rules '
      + '(patterns/evidence.ts) and are collapsed into attempts (patterns/episodes.ts) first. Parity proves '
      + 'equivalence on these inputs, not validity.',
    knownSettingKeys: ATTEMPT_CONTEXT_TYPES.filter((word) => word !== 'session').map((word) => `context:${word}`),
    reasons: SETTING_REASONS,
  }).slice(0, -1);
  return `${head},\n"cases": [\n${OUTCOMES.map((c) => JSON.stringify(c)).join(',\n')}\n]}\n`;
}

describe('setting standing golden vectors', () => {
  const text = buildGolden();

  it('the committed golden file matches what the TypeScript computes', () => {
    const committed = fs.existsSync(GOLDEN_FILE) ? fs.readFileSync(GOLDEN_FILE, 'utf8').replace(/\r\n/g, '\n') : '';
    // Read before anything is written, and never written in CI (readersGolden.test.ts).
    if (process.env.PPBF_WRITE_GOLDEN === '1' && !process.env.CI) {
      fs.writeFileSync(GOLDEN_FILE, text);
      return;
    }
    expect(committed).toBe(text);
  });

  it('case ids are unique', () => {
    expect(new Set(CASES.map((c) => c.id)).size).toBe(CASES.length);
  });

  it('the cases reach each of the three results and every reason', () => {
    expect([...new Set(OUTCOMES.map((c) => c.expected.standing))].sort()).toEqual(['not_known', 'practice_only', 'shown_elsewhere']);
    const reasons = OUTCOMES.flatMap((c) => (c.expected.standing === 'not_known' ? c.expected.reasons : []));
    expect([...new Set(reasons)].sort()).toEqual([...SETTING_REASONS].sort());
  });
});
