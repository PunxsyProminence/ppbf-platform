/**
 * Loads made-up athletes' history on the TEST SITE, so a lesson can be judged there (GO 8298879324 on issue 3005, PLAN
 * 8298843458). Each athlete's reports are enough for the knowledge ladder save to store their standing as "established", which a
 * lesson has to start after; on the test site that save runs only when it is dispatched by hand. .github/workflows/load-made-up-lesson-history.yml runs this; App Overwatch dispatches it.
 *
 *   TWO PARTS     `history` is those reports. `after-lesson` is the five sessions after the lesson that a person then records for each
 *                 athlete on the app's own screens, none showing the fault: what a lesson is judged on (PLAN 8305579587 and 8305649698).
 *                 It runs from the last report of the fifth day on, 18:05, and refuses a lesson or a record that would leave it without
 *                 its label. What the coach's review says is not asked, because it can still change.
 *   TWO GUARDS    Both before any connection. (1) The connection string is the database the caller declared
 *                 (lib/postgres-write-target.mjs), which a declared production target would pass. (2) It is the test site: its
 *                 app name, its database host and its database name, all three (isStagingRuntime, devSignIn.ts).
 *   DRY RUN       Default. Does the same work, writing included, and rolls it back. PPBF_MADE_UP_HISTORY_APPLY=true keeps the rows.
 *   NO WAY BACK   Reports cannot be changed or deleted on their own (learning_loop migration). So a history is kept only when the
 *                 app's own engine answers "established" from the rows just written; else that athlete is rolled back whole.
 *   ONLY ITS OWN  It inserts two made-up coaches nobody can sign in as (no email, PIN or password), one made-up behaviour and
 *                 the made-up athletes, all adults, one transaction per athlete. It never updates or deletes. What is already
 *                 there is left alone; the same id with other content is refused.
 *   NOT ITS JOB   No bar is put in force (the gym's admin does that in the app), no standing and no lesson is saved. No audit
 *                 event is written either: its record is the workflow's run. It does not ask the app's judging about a lesson.
 *   WHAT IT SAYS  One JSON line per athlete, by number, and one for the run: counts, fixed codes and the days of made-up sessions,
 *                 never an id.
 *
 * Usage: npm run pilot:load-made-up-lesson-history, with PPBF_MADE_UP_HISTORY_ORGANIZATION_ID, PPBF_MADE_UP_HISTORY_ATHLETES and, for
 * the second part, PPBF_MADE_UP_HISTORY_PART.
 */

import { closePool } from '../src/server/pilot/db';
import { isStagingRuntime } from '../src/server/pilot/devSignIn';
import { failureCode } from '../src/server/pilot/knowledgeLadderSweep';
import { assertDeclaredWriteTargetFromEnv } from './lib/postgres-write-target.mjs';
import { type AthleteLine, loadMadeUpLessonHistory, MAX_ATHLETES, PARTS, REPORTS_PER_ATHLETE } from './pilot-made-up-lesson-history-rows';

/** Why this process may not write, or null. Reads the environment only. */
function targetRefusal(env: Record<string, string | undefined>): string | null {
  try {
    assertDeclaredWriteTargetFromEnv(env.AZURE_POSTGRES_CONNECTION_STRING ?? '', env);
  } catch (error) {
    return failureCode(error);
  }
  return isStagingRuntime(env) ? null : 'NOT_THE_TEST_SITE';
}

const emit = (event: string, rest: object, stream: NodeJS.WriteStream = process.stdout) => {
  stream.write(`${JSON.stringify({ event: `made_up_lesson_history.${event}`, ...rest })}\n`);
};

async function main(): Promise<void> {
  const stop = (event: string, reason: string) => { emit(event, { reason }, process.stderr); process.exitCode = 1; };
  const wrongTarget = targetRefusal(process.env);
  if (wrongTarget) return stop('refused', wrongTarget);
  const organizationId = process.env.PPBF_MADE_UP_HISTORY_ORGANIZATION_ID ?? '';
  const asked = process.env.PPBF_MADE_UP_HISTORY_ATHLETES ?? '';
  const athletes = /^[1-9]$/.test(asked) ? Number(asked) : 0;
  if (!organizationId) return stop('refused', 'NO_GYM_NAMED');
  if (athletes < 1 || athletes > MAX_ATHLETES) return stop('refused', 'ATHLETES_IS_1_TO_5');
  const wanted = process.env.PPBF_MADE_UP_HISTORY_PART ?? 'history';
  const part = PARTS.find((each) => each === wanted);
  if (!part) return stop('refused', 'PART_IS_HISTORY_OR_AFTER_LESSON');
  const apply = process.env.PPBF_MADE_UP_HISTORY_APPLY === 'true';
  try {
    const { refused, lines } = await loadMadeUpLessonHistory({ organizationId, athletes, apply, part }, (line) => emit('athlete', line));
    if (refused) return stop('refused', refused);
    const count = (result: AthleteLine['result']) => lines.filter((line) => line.result === result).length;
    emit(apply ? 'applied' : 'dry_run', {
      part, loaded: count('loaded'), would_load: count('would_load'), already_there: count('already_there'), refused: count('refused'),
      reports_kept: count('loaded') * REPORTS_PER_ATHLETE[part],
    });
    if (count('refused') > 0) process.exitCode = 1;
  } catch (error) {
    stop('failed', failureCode(error));
  } finally {
    await closePool().catch(() => undefined);
  }
}

// A connection lost outside a query is an 'error' event nothing hears; node would print the error itself.
process.on('uncaughtException', () => { emit('failed', { reason: 'CONNECTION_LOST_OR_UNCAUGHT' }, process.stderr); process.exit(1); });
void main();
