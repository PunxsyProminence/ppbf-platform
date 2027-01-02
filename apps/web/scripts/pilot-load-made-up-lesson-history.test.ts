// The guards of scripts/pilot-load-made-up-lesson-history.ts and the limits of its workflow. No case reaches a database. What
// the script writes is pilot-load-made-up-lesson-history.pg.test.ts's.

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { STAGING_CONTAINER_APP_NAME, STAGING_DATABASE_NAME } from '../src/server/pilot/devSignIn';
import { MAX_ATHLETES, PARTS, REPORTS_PER_ATHLETE } from './pilot-made-up-lesson-history-rows';

const SCRIPT = path.resolve(__dirname, 'pilot-load-made-up-lesson-history.ts');
const TSX_CLI = path.resolve(__dirname, '../../../node_modules/tsx/dist/cli.mjs');
const HOST = 'ppbf-pg-staging-0.postgres.database.azure.com';
/** A target both guards pass. */
const TEST_SITE = {
  CONTAINER_APP_NAME: 'app-ppbf-staging',
  AZURE_POSTGRES_CONNECTION_STRING: `postgres://user:secret@${HOST}:5432/ppbf_staging`,
  PPBF_EXPECTED_POSTGRES_HOSTNAME: HOST,
  PPBF_EXPECTED_POSTGRES_DATABASE: 'ppbf_staging',
};
/** The same target with the connection string, and what is declared for it, pointing elsewhere: the first guard passes. */
const declared = (host: string, database: string) => ({
  ...TEST_SITE, AZURE_POSTGRES_CONNECTION_STRING: `postgres://user:secret@${host}:5432/${database}`,
  PPBF_EXPECTED_POSTGRES_HOSTNAME: host, PPBF_EXPECTED_POSTGRES_DATABASE: database,
});
const REFUSED: Array<[string, Record<string, string | undefined>, string]> = [
  ['production, declared as such', declared('ppbf-pg-0.postgres.database.azure.com', 'postgres'), 'NOT_THE_TEST_SITE'],
  ['production, its app name too', { ...declared('ppbf-pg-0.postgres.database.azure.com', 'postgres'), CONTAINER_APP_NAME: 'app-ppbf-production' }, 'NOT_THE_TEST_SITE'],
  ['production\'s server with the test site\'s database name', declared('ppbf-pg-0.postgres.database.azure.com', 'ppbf_staging'), 'NOT_THE_TEST_SITE'],
  ['this computer', declared('localhost', 'ppbf_staging'), 'NOT_THE_TEST_SITE'],
  ['another database on the test site\'s server', declared(HOST, 'postgres'), 'NOT_THE_TEST_SITE'],
  ['a host that only starts like the test site\'s', declared(`${HOST}.example.com`, 'ppbf_staging'), 'NOT_THE_TEST_SITE'],
  ['the test site\'s database, another app\'s name', { ...TEST_SITE, CONTAINER_APP_NAME: 'app-ppbf-production' }, 'NOT_THE_TEST_SITE'],
  ['the test site\'s database, no app name', { ...TEST_SITE, CONTAINER_APP_NAME: undefined }, 'NOT_THE_TEST_SITE'],
  ['no declared host', { ...TEST_SITE, PPBF_EXPECTED_POSTGRES_HOSTNAME: undefined }, 'MISSING_PPBF_EXPECTED_POSTGRES_HOSTNAME'],
  ['another host declared', { ...TEST_SITE, PPBF_EXPECTED_POSTGRES_HOSTNAME: 'ppbf-pg-staging-1.postgres.database.azure.com' }, 'POSTGRES_TARGET_MISMATCH'],
  ['a query that names another host', { ...TEST_SITE, AZURE_POSTGRES_CONNECTION_STRING: `${TEST_SITE.AZURE_POSTGRES_CONNECTION_STRING}?host=elsewhere` }, 'POSTGRES_TARGET_MISMATCH'],
  ['no connection string', { ...TEST_SITE, AZURE_POSTGRES_CONNECTION_STRING: undefined }, 'INVALID_POSTGRES_CONNECTION_STRING'],
  // Each guard is asked for the second part too.
  ['production, for the second part', { ...declared('ppbf-pg-0.postgres.database.azure.com', 'postgres'), PPBF_MADE_UP_HISTORY_PART: 'after-lesson' }, 'NOT_THE_TEST_SITE'],
  ['no declared host, for the second part', { ...TEST_SITE, PPBF_EXPECTED_POSTGRES_HOSTNAME: undefined, PPBF_MADE_UP_HISTORY_PART: 'after-lesson' }, 'MISSING_PPBF_EXPECTED_POSTGRES_HOSTNAME'],
];

const ASKED = { PPBF_MADE_UP_HISTORY_ORGANIZATION_ID: 'org-made-up', PPBF_MADE_UP_HISTORY_ATHLETES: '1', PPBF_MADE_UP_HISTORY_APPLY: 'true' };
// Both guards come first, so these say that the target got past them; they too are refused before any connection.
const PAST_THE_GUARDS: typeof REFUSED = [
  ['the test site, and no gym', { ...TEST_SITE, PPBF_MADE_UP_HISTORY_ORGANIZATION_ID: '' }, 'NO_GYM_NAMED'],
  ['the test site, and too many athletes', { ...TEST_SITE, PPBF_MADE_UP_HISTORY_ATHLETES: String(MAX_ATHLETES + 1) }, 'ATHLETES_IS_1_TO_5'],
  ['the test site, and no number of athletes', { ...TEST_SITE, PPBF_MADE_UP_HISTORY_ATHLETES: '1; x' }, 'ATHLETES_IS_1_TO_5'],
  ['the test site, and a part that is not one', { ...TEST_SITE, PPBF_MADE_UP_HISTORY_PART: 'lesson' }, 'PART_IS_HISTORY_OR_AFTER_LESSON'],
  ['the test site, and an empty part', { ...TEST_SITE, PPBF_MADE_UP_HISTORY_PART: '' }, 'PART_IS_HISTORY_OR_AFTER_LESSON'],
];

const run = (env: Record<string, string | undefined>) => new Promise((resolve) => {
  execFile(process.execPath, [TSX_CLI, SCRIPT], {
    // Only what node needs, plus the case's own variables, so nothing from this shell can satisfy a guard.
    env: { NODE_ENV: 'test', PATH: process.env.PATH ?? '', SYSTEMROOT: process.env.SYSTEMROOT ?? '', ...ASKED, ...env } as NodeJS.ProcessEnv,
    timeout: 100_000,
  }, (error, stdout, stderr) => resolve({ status: error ? error.code : 0, stdout: stdout.trim(), stderr: stderr.trim() }));
});

// A target the script had connected to would end in `failed` with a network code, never in `refused`.
test('the target is the test site or nothing: each is red, one line, a code and nothing else', async () => {
  const cases = [...REFUSED, ...PAST_THE_GUARDS];
  const said: unknown[] = [];
  // Four at a time: each is a real process.
  for (let from = 0; from < cases.length; from += 4) {
    said.push(...await Promise.all(cases.slice(from, from + 4).map(async ([name, env]) => [name, await run(env)])));
  }
  expect(said).toEqual(cases.map(([name, , reason]) => [
    name, { status: 1, stdout: '', stderr: JSON.stringify({ event: 'made_up_lesson_history.refused', reason }) },
  ]));
}, 120_000);

// The command's own file, run here and not as a process: a target past its guards is the real one, so what reaches the database is replaced.
// So are the guards, whose file jest cannot load: the cases above are of the real ones.
/** One run in this process, up to the line that ends it: what it printed, each line parsed, and its exit status. */
async function inProcess(given: Record<string, string | undefined>, load: jest.Mock, done: string): Promise<{ lines: unknown[]; status: unknown }> {
  const [env, heard, status] = [process.env, process.listeners('uncaughtException'), process.exitCode];
  process.env = { ...env, ...TEST_SITE, ...ASKED, ...given };
  process.exitCode = undefined;
  const lines: { event: string }[] = [];
  const streams = [jest.spyOn(process.stdout, 'write'), jest.spyOn(process.stderr, 'write')];
  try {
    await new Promise<void>((resolve) => {
      for (const write of streams) write.mockImplementation((text) => { lines.push(JSON.parse(String(text))); if (lines.at(-1)!.event === `made_up_lesson_history.${done}`) resolve(); return true; });
      jest.isolateModules(() => {
        jest.doMock('./lib/postgres-write-target.mjs', () => ({ assertDeclaredWriteTargetFromEnv: () => undefined }));
        jest.doMock('./pilot-made-up-lesson-history-rows', () => ({ MAX_ATHLETES, PARTS, REPORTS_PER_ATHLETE, loadMadeUpLessonHistory: load }));
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        require('./pilot-load-made-up-lesson-history');
      });
    });
    await new Promise((resolve) => { setImmediate(resolve); });
    return { lines, status: process.exitCode };
  } finally {
    for (const write of streams) write.mockRestore();
    process.env = env;
    process.exitCode = status;
    for (const each of process.listeners('uncaughtException')) if (!heard.includes(each)) process.removeListener('uncaughtException', each);
  }
}

test.each<[string, string | undefined, boolean, (typeof PARTS)[number] | undefined]>([
  ['not set', undefined, false, undefined], ['empty', '', false, undefined], ['"false"', 'false', false, undefined], ['"TRUE"', 'TRUE', false, undefined], ['"APPLY", the second part', 'APPLY', false, 'after-lesson'],
  ['"1"', '1', false, 'history'], ['"true"', 'true', true, undefined], ['"true", the second part', 'true', true, 'after-lesson'],
])('APPLY %s: only the word the workflow sends for APPLY keeps the rows, anything else is a dry run; and the part is the one asked for', async (_name, value, apply, part) => {
  const athletes = [{ athlete: 1, result: apply ? 'loaded' : 'would_load' }, { athlete: 2, result: 'already_there' }, { athlete: 3, result: 'loaded' }];
  const load = jest.fn(async (_asked, say) => { athletes.forEach(say); return { refused: null, lines: athletes }; });
  const given = { PPBF_MADE_UP_HISTORY_APPLY: value, ...(part && { PPBF_MADE_UP_HISTORY_PART: part }) };
  const event = (name: string) => `made_up_lesson_history.${name}`;
  const loaded = apply ? 2 : 1;
  expect(await inProcess(given, load, apply ? 'applied' : 'dry_run')).toEqual({ status: undefined, lines: [
    ...athletes.map((line) => ({ event: event('athlete'), ...line })),
    { event: event(apply ? 'applied' : 'dry_run'), part: part ?? 'history', loaded, would_load: 2 - loaded, already_there: 1, refused: 0, reports_kept: loaded * (part === 'after-lesson' ? 60 : 120) },
  ] });
  expect(load.mock.calls.map(([asked]) => asked)).toEqual([{ organizationId: 'org-made-up', athletes: 1, apply, part: part ?? 'history' }]);
});

test('a refused athlete turns the run red, and so does an error, of which only the code is printed', async () => {
  const refused = jest.fn().mockResolvedValue({ refused: null, lines: [{ athlete: 1, result: 'refused' }] });
  expect(await inProcess({}, refused, 'applied')).toMatchObject({ status: 1, lines: [{ refused: 1 }] });
  const failed = jest.fn().mockRejectedValue(Object.assign(new Error('org-made-up made-up-athlete-1 postgres://user:secret'), { code: '57014' }));
  expect(await inProcess({}, failed, 'failed')).toEqual({ status: 1, lines: [{ event: 'made_up_lesson_history.failed', reason: '57014' }] });
});

describe('the workflow', () => {
  const text = fs.readFileSync(path.resolve(__dirname, '../../../.github/workflows/load-made-up-lesson-history.yml'), 'utf8');
  const code = text.split('\n').filter((line) => !line.trim().startsWith('#')).join('\n');

  test('is started by hand only, and asks for a gym, a part, a number and APPLY: no input names a target', () => {
    expect([...code.slice(0, code.indexOf('\npermissions:')).matchAll(/^ {2}([a-z_]+):$/gm)].map((match) => match[1])).toEqual(['workflow_dispatch']);
    expect([...code.matchAll(/^ {6}([a-z_]+):\n {8}description:/gm)].map((match) => match[1])).toEqual(['organization_id', 'part', 'athletes', 'apply']);
    expect(code).toContain(`\n        default: history\n        type: choice\n        options: [${PARTS.join(', ')}]\n`);
  });

  test('has the test site fixed in it, and names production nowhere', () => {
    expect(code).toContain('\n      RESOURCE_GROUP: rg-ppbf-enterprise-staging\n');
    expect(code).toContain(`\n      CONTAINER_APP_NAME: ${STAGING_CONTAINER_APP_NAME}\n`);
    expect(code).toContain(`\n      PPBF_EXPECTED_POSTGRES_DATABASE: ${STAGING_DATABASE_NAME}\n`);
    for (const name of ['RESOURCE_GROUP', 'CONTAINER_APP_NAME', 'PPBF_EXPECTED_POSTGRES_DATABASE']) {
      expect(code.match(new RegExp(`\\b${name}(:|=)`, 'g'))).toHaveLength(1);
    }
    expect(text).not.toMatch(/production/i);
  });

  test('runs one at a time, from main only, as the test site\'s environment, and masks the connection string before it hands it on', () => {
    expect(code).toContain('\nconcurrency:\n  group: load-made-up-lesson-history\n  cancel-in-progress: false\n');
    expect(code).toContain('\n    environment: staging\n');
    const step = (name: string) => code.slice(code.indexOf(`      - name: ${name}\n`)).split(/\n(?=      - )/)[0].split('\n').slice(1).map((line) => line.trim()).filter(Boolean);
    expect(step('Verify Running From Main')).toEqual([
      'env:', 'REF: ${{ github.ref }}', 'run: |', 'if [ "$REF" != "refs/heads/main" ]; then',
      'echo "::error::load-made-up-lesson-history runs from main only, not $REF. Nothing was changed."', 'exit 1', 'fi',
    ]);
    expect(step('Resolve Test Site Database Connection').slice(0, 9)).toEqual([
      'run: |', 'CONN="$(az containerapp secret show \\', '--name "$CONTAINER_APP_NAME" \\', '--resource-group "$RESOURCE_GROUP" \\',
      '--secret-name azure-postgres-connection-string \\', '--query value -o tsv)"', 'test -n "$CONN"', 'echo "::add-mask::$CONN"',
      'echo "AZURE_POSTGRES_CONNECTION_STRING=$CONN" >> "$GITHUB_ENV"',
    ]);
  });

  test('hands its inputs to the script as variables, never into a shell line, and masks the gym before anything can print it', () => {
    const uses = code.split('\n').filter((line) => line.includes('${{ inputs.'));
    expect(uses.map((line) => line.trim().split(':')[0])).toEqual([
      'run-name', 'PPBF_MADE_UP_HISTORY_PART', 'PPBF_MADE_UP_HISTORY_ATHLETES', 'PPBF_MADE_UP_HISTORY_APPLY',
    ]);
    // GitHub prints a step's env: in the log, so the gym is in none: one step reads it from the event, masks it, and hands it on.
    expect(code.split('\n').filter((line) => /organization_id|ORGANIZATION_ID|GYM|GITHUB_ENV.*GYM/.test(line)).map((line) => line.trim())).toEqual([
      'organization_id:',
      `GYM="$(node -p 'JSON.parse(fs.readFileSync(process.env.GITHUB_EVENT_PATH, "utf8")).inputs.organization_id')"`,
      String.raw`case "$GYM" in *[$'\n\r%']*) echo "::error::That is not a gym's id."; exit 1 ;; esac`,
      'echo "::add-mask::$GYM"',
      'PPBF_MADE_UP_HISTORY_ORGANIZATION_ID="$GYM" npm --silent --prefix apps/web run pilot:load-made-up-lesson-history',
    ]);
    expect(code).toContain("PPBF_MADE_UP_HISTORY_APPLY: ${{ inputs.apply == 'APPLY' }}\n");
    expect(code).toContain(`\nrun-name: "load-made-up-lesson-history: test site, \${{ inputs.part }}, \${{ inputs.apply == 'APPLY' && 'APPLY' || 'dry run' }}"\n`);
    expect(code).not.toMatch(/\bset -[a-z]*x|xtrace/);
    expect(code.match(/run pilot:/g)).toHaveLength(1);
    const scripts = (JSON.parse(fs.readFileSync(path.resolve(__dirname, '../package.json'), 'utf8')) as { scripts: Record<string, string> }).scripts;
    expect(scripts['pilot:load-made-up-lesson-history']).toBe('tsx scripts/pilot-load-made-up-lesson-history.ts');
  });
});
