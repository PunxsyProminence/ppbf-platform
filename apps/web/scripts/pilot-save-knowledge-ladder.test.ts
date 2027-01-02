// The guards of scripts/pilot-save-knowledge-ladder.ts, run as the workflow runs it: a real tsx child process. No case reaches a
// database; the connection string names a port nothing listens on. What the script saves is knowledgeLadderSweep.pg.test.ts's.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { failureCode } from '../src/server/pilot/knowledgeLadderSweep';

const SCRIPT = path.resolve(__dirname, 'pilot-save-knowledge-ladder.ts');
const TSX_CLI = path.resolve(__dirname, '../../../node_modules/tsx/dist/cli.mjs');
const LOOPBACK = 'postgres://user:secret@localhost:1/some_db';
const ON = { PPBF_SHADOW_KNOWLEDGE_LADDER_WRITER: 'true', PPBF_KNOWLEDGE_LADDER_SAVE_APPLY: 'true' };
const TARGET = { PPBF_EXPECTED_POSTGRES_HOSTNAME: 'localhost', PPBF_EXPECTED_POSTGRES_DATABASE: 'some_db' };

function run(env: Record<string, string>) {
  const { status, stdout, stderr } = spawnSync(process.execPath, [TSX_CLI, SCRIPT], {
    encoding: 'utf8',
    // Only what node needs, plus the case's own variables, so nothing from this shell can satisfy a guard.
    env: { NODE_ENV: 'test', PATH: process.env.PATH ?? '', SYSTEMROOT: process.env.SYSTEMROOT ?? '', PPBF_POSTGRES_DISABLE_SSL: 'true', ...env },
    timeout: 60_000,
  });
  return { status, stdout: stdout.trim(), stderr: stderr.trim() };
}
const line = (event: string, reason?: string) => JSON.stringify({ event: `knowledge_ladder.save.${event}`, reason });

jest.setTimeout(90_000);

test.each([undefined, '', 'false', 'TRUE', '1', ' true'])('switch %p: off, green, and nothing else is looked at, APPLY and a connection string included', (value) => {
  const env: Record<string, string> = { ...ON, AZURE_POSTGRES_CONNECTION_STRING: LOOPBACK };
  delete env.PPBF_SHADOW_KNOWLEDGE_LADDER_WRITER;
  if (value !== undefined) env.PPBF_SHADOW_KNOWLEDGE_LADDER_WRITER = value;
  expect(run(env)).toEqual({ status: 0, stdout: line('off'), stderr: '' });
});

test('switch off with no connection string and no declared target, as the workflow leaves them: the same', () => {
  expect(run({ PPBF_SHADOW_KNOWLEDGE_LADDER_WRITER: 'false', PPBF_KNOWLEDGE_LADDER_SAVE_APPLY: 'true' })).toEqual({ status: 0, stdout: line('off'), stderr: '' });
});

test.each([
  ['no declared target', { AZURE_POSTGRES_CONNECTION_STRING: LOOPBACK }, 'refused', 'MISSING_PPBF_EXPECTED_POSTGRES_HOSTNAME'],
  ['no connection string', TARGET, 'refused', 'INVALID_POSTGRES_CONNECTION_STRING'],
  ['another host', { ...TARGET, AZURE_POSTGRES_CONNECTION_STRING: LOOPBACK, PPBF_EXPECTED_POSTGRES_HOSTNAME: 'ppbf-pg-staging.example' }, 'refused', 'POSTGRES_TARGET_MISMATCH'],
  ['a database that does not answer', { ...TARGET, AZURE_POSTGRES_CONNECTION_STRING: LOOPBACK }, 'failed', 'ECONNREFUSED'],
] as Array<[string, Record<string, string>, string, string]>)('%s: red, one line, a code and no connection string', (_name, env, event, reason) => {
  expect(run({ ...ON, ...env })).toEqual({ status: 1, stdout: '', stderr: line(event, reason) });
});

describe('failureCode: only a known name or code reaches the public log', () => {
  const read = (file: string) => fs.readFileSync(path.resolve(__dirname, file), 'utf8');
  const found = (text: string, name: RegExp) => [...text.matchAll(name)].map((match) => match[1]);

  test('every guard of the ladder, and every refusal of the writer, the sweep and the target check, is known', () => {
    const migrations = fs.readdirSync(path.resolve(__dirname, '../../../infra/azure')).filter((file) => /knowledge_ladder.*_migration\.sql$/.test(file));
    expect(migrations.length).toBeGreaterThan(1);
    const names = [
      ...migrations.flatMap((file) => found(read(`../../../infra/azure/${file}`), /raise exception '([A-Z_]+)'/g)),
      ...['knowledgeLadderWriter', 'knowledgeLadderSweep', 'lessonEvaluator', 'lessonJudgement', 'lessonRow', 'lessonRowsHeld']
        .flatMap((file) => found(read(`../src/server/pilot/${file}.ts`), /(?:KnowledgeLadderRefusal|new Error)\('([A-Z_]+)'\)/g)),
      ...found(read('lib/postgres-write-target.mjs'), /new Error\('([A-Z_]+)'\)/g),
    ];
    expect(names.length).toBeGreaterThan(30);
    for (const name of names) expect(failureCode(Object.assign(new Error(name), { code: '23514' }))).toBe(name);
  });

  test.each(['23514', '57P01', '42P01', '55P03', 'P0001', 'ECONNREFUSED', 'ETIMEDOUT'])('code %s is kept, and its text is not', (code) => {
    expect(failureCode(Object.assign(new Error('some text'), { code }))).toBe(code);
  });

  test('anything else is UNKNOWN, a name or code of the right shape included', () => {
    for (const [message, code] of [
      ['ATHLETE_NAME_12', undefined], ['KNOWLEDGE_LADDER_SOMETHING_NEW', undefined], ['some text', 'ATH_LS_1'], ['some text', 'SMITH'], ['some text', '99999'],
      ['some text', 'a lower code'], ['KNOWLEDGE_LADDER_WRITER_OFF for ath-1', undefined],
    ]) expect(failureCode(Object.assign(new Error(message), { code }))).toBe('UNKNOWN');
    for (const nothing of [null, undefined, 'KNOWLEDGE_LADDER_WRITER_OFF', {}]) expect(failureCode(nothing)).toBe('UNKNOWN');
  });
});

// The workflow's own step, run under bash with a stand-in `az` that answers what a Container App would.
describe('knowledge-ladder-save.yml reads the switch from the target app', () => {
  const workflow = fs.readFileSync(path.resolve(__dirname, '../../../.github/workflows/knowledge-ladder-save.yml'), 'utf8');
  const [, step] = workflow.split('      - name: Read The Switch From The Target App\n');
  const script = step.split('        run: |\n')[1].split(/\n(?! {10}|$)/m)[0].replace(/^ {10}/gm, '');
  const setting = (entry: Record<string, string>) => JSON.stringify([{ name: 'PPBF_SHADOW_KNOWLEDGE_LADDER_WRITER', ...entry }]);

  function read(answer: string, exit = 0) {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ppbf-ladder-switch-'));
    try {
      fs.writeFileSync(path.join(folder, 'az'), `#!/bin/sh\nprintf '%s' "$ANSWER"\nexit ${exit}\n`, { mode: 0o755 });
      const output = path.join(folder, 'output');
      const result = spawnSync('bash', ['--noprofile', '--norc', '-e', '-c', script], {
        encoding: 'utf8',
        env: {
          NODE_ENV: 'test', PATH: `${folder}:${path.dirname(process.execPath)}:${process.env.PATH ?? ''}`, ANSWER: answer, GITHUB_OUTPUT: output,
          CONTAINER_APP_NAME: 'app-fixture', RESOURCE_GROUP: 'rg-fixture',
        },
      });
      return { status: result.status, output: fs.existsSync(output) ? fs.readFileSync(output, 'utf8').trim() : '' };
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
    }
  }

  test.each([
    ['exactly true', setting({ value: 'true' }), 'on=true'],
    ['false', setting({ value: 'false' }), 'on=false'],
    ['another case', setting({ value: 'True' }), 'on=false'],
    ['no value', setting({}), 'on=false'],
    ['not set', '[]', 'on=false'],
    ['no settings at all', 'null', 'on=false'],
  ])('%s', (_name, answer, output) => {
    expect(read(answer)).toEqual({ status: 0, output });
  });

  test('a setting held as a secret, an answer that is not JSON, or a failed query: red, never a guess', () => {
    expect(read(setting({ secretRef: 'a-secret' }))).toEqual({ status: 1, output: '' });
    expect(read('not json')).toEqual({ status: 1, output: '' });
    expect(read(setting({ value: 'true' }), 3).status).not.toBe(0);
    expect(read(setting({ value: 'true' }), 3).output).toBe('');
  });

  test('what decides a save: the nightly run saves, a dispatch only when a person typed APPLY, and only with the app\'s switch', () => {
    const apply = "${{ github.event_name == 'schedule' || inputs.apply == 'APPLY' }}";
    expect(workflow.split('PPBF_KNOWLEDGE_LADDER_SAVE_APPLY:')).toHaveLength(2);
    expect(workflow).toContain(`          PPBF_KNOWLEDGE_LADDER_SAVE_APPLY: ${apply}\n`);
    expect(workflow).toContain(`          APPLY: ${apply}\n`);
    expect(workflow.split('PPBF_SHADOW_KNOWLEDGE_LADDER_WRITER: ')).toHaveLength(2);
    expect(workflow).toContain('          PPBF_SHADOW_KNOWLEDGE_LADDER_WRITER: ${{ steps.switch.outputs.on }}\n');
    expect(workflow).toMatch(/apply:\n(?:.*\n){1,3}\s+default: DRY_RUN\n/);
    expect(workflow).not.toMatch(/^\s+environment:/m);
  });

  test('the job ends at 30 minutes, and a run in progress is never cancelled by the next', () => {
    const sweep = workflow.slice(workflow.indexOf('\n  sweep:\n'), workflow.indexOf('\n  launch:\n'));
    expect(sweep.match(/^ {4}timeout-minutes: .*$/gm)).toEqual(['    timeout-minutes: 30']);
    expect(workflow).toContain("\nconcurrency:\n  group: knowledge-ladder-save-${{ inputs.target || 'production' }}\n  cancel-in-progress: false\n");
  });

  test('a failed save fails the job (pipefail), and the connection string is masked before it is used', () => {
    expect(workflow).toMatch(/shell: bash\n\s+run: \|\n\s+npm --silent --prefix apps\/web run pilot:save-knowledge-ladder 2>&1 \| tee ladder-result\.json\n/);
    expect(workflow.indexOf('echo "::add-mask::$CONN"')).toBeGreaterThan(0);
    expect(workflow.indexOf('echo "::add-mask::$CONN"')).toBeLessThan(workflow.indexOf('AZURE_POSTGRES_CONNECTION_STRING=$CONN'));
  });

  test('switch off: no step that reaches the database runs', () => {
    for (const name of ['Resolve Database Connection', 'Check The Database Is Reachable From This Runner']) {
      expect(workflow).toContain(`      - name: ${name}\n        if: steps.switch.outputs.on == 'true'\n`);
    }
  });
});
