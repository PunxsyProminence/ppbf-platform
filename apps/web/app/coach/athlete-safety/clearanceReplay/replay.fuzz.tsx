/**
 * @jest-environment jsdom
 *
 * The full clearance replay: a measurement of several versions side by side, not a test. It asserts nothing, takes
 * minutes, and needs the versions ./run-replay.sh writes, so its name keeps it out of jest's testMatch
 * (*.test.tsx) and the unit job. The cases it found run in CI, in ../clearanceTimelines.test.tsx.
 */
import { generate, run, truth, untrueCleared } from './timelines';

jest.mock('@/src/server/pilot/db', () => ({}));
jest.mock('@/components/RoleStandaloneView', () => ({ __esModule: true, default: () => null }));
jest.mock('@/components/MedicalRestrictionsPanel', () => ({ __esModule: true, default: () => null }));
jest.mock('@/components/FamilyNotesPosted', () => ({ __esModule: true, default: () => null }));

const MODE = process.env.MODE as 'healT' | 'fail';
const FROM = Number(process.env.FROM);
const N = Number(process.env.N);
const VERSIONS = (process.env.VERSIONS ?? '').split(',');

test('replay', async () => {
  const errors = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  const totals: Record<string, Record<string, number>> = {};
  const seeds: Record<string, Record<string, number>> = {};
  for (const version of VERSIONS) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- the versions are written by run-replay.sh
    const { TrainingHoldSection } = require(`./versions/${version}`);
    const total: Record<string, number> = { seeds: 0 };
    const add = (key: string, n: number) => { total[key] = (total[key] ?? 0) + n; };
    for (let seed = FROM; seed < FROM + N; seed += 1) {
      const env = generate(seed, MODE);
      const { log, reqs, after } = await run(TrainingHoldSection, env);
      const live = reqs.filter((r) => !r.aborted);
      add('seeds', 1);
      add('requests', reqs.length);
      add('requestsAfterUnmount', after);
      add('changes', log.length);
      const untrue = untrueCleared(log, env);
      add('untrueCleared', untrue);
      (seeds[seed] ??= {})[version] = untrue / 1000;
      log.forEach((shown, i) => {
        for (let t = shown.t; t < (log[i + 1]?.t ?? env.dur); t += 500) {
          const st = truth(env.tl, t).st;
          if (shown.s === 'unavailable') add('unavailable', 500);
          if (!['cleared', 'unavailable', 'blank'].includes(shown.s) && st === 'cleared') add('notClearedWhileCleared', 500);
          if (shown.s !== 'cleared' || !shown.id) continue;
          const id = shown.id;
          if (live.some((r) => r.id > id && r.land !== null && r.land + 500 < t && r.ans !== 'cleared' && r.ans !== 'unavailable')) add('keptOverNewerNotCleared', 500);
          const silent = live.filter((r) => r.id > id && r.sent + 15500 < t && (r.land === null || r.land > t));
          if (silent.length) {
            const key = silent.every((r) => r.sent + 15000 <= shown.t + 500) ? 'paintedLateOverSilent' : 'keptPastSilence';
            add(key, 500);
            if (st !== 'cleared') add(`${key}Untrue`, 500);
          }
        }
      });
    }
    totals[version] = total;
  }
  process.stdout.write(`REPLAY ${JSON.stringify({ mode: MODE, totals, seeds, errors: errors.mock.calls.length })}\n`);
}, 3_600_000);
