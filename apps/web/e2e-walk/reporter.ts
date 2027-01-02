import fs from 'node:fs';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import type { Reporter, TestCase, TestResult, TestStep } from '@playwright/test/reporter';
import { CANNOT, IS_ONE_OF_THE_37, JOBS, NOTE, SHOT } from './jobs';
import { OUT_DIR } from './offlineCopy';
import { gymDay } from './people';

/* Prints the walk list: one line per job, the failures on top, and writes the same list as Markdown for the
   nightly run's summary. */

type Result = 'FAIL' | 'DID NOT RUN' | 'CANNOT TEST HERE' | 'PASS';
const ORDER: readonly Result[] = ['FAIL', 'DID NOT RUN', 'CANNOT TEST HERE', 'PASS'];

interface Line {
  readonly id: string;
  readonly title: string;
  readonly first: boolean;
  readonly result: Result;
  readonly why: string;
  readonly shots: readonly string[];
}

const plain = (text: string) => stripVTControlCharacters(text).replace(/\s+/g, ' ').trim();

/** The deepest named step that failed, so the line says where the person was stopped. */
function failedStep(steps: readonly TestStep[]): string | null {
  for (const one of steps) {
    if (!one.error) continue;
    return failedStep(one.steps) ?? (one.category === 'test.step' ? one.title : null);
  }
  return null;
}

function reason(result: TestResult): string {
  const where = failedStep(result.steps);
  const message = plain(result.error?.message ?? 'no reason was given').slice(0, 300);
  return where ? `stopped at "${where}": ${message}` : message;
}

export default class WalkList implements Reporter {
  private readonly lines = new Map<string, Line>();
  private readonly outside: string[] = [];

  onTestEnd(test: TestCase, result: TestResult): void {
    const [id] = test.title.split(' ');
    const entry = JOBS.find((one) => one.id === id);
    if (!entry) return;
    const said = (type: string) => result.annotations.filter((a) => a.type === type).map((a) => a.description ?? '');
    const passed = result.status === 'passed';
    const cannot = said(CANNOT);
    const why = [
      passed ? '' : reason(result),
      ...cannot,
      passed && result.retry > 0 ? `only on try ${result.retry + 1}; the first try ${reason(test.results[0])}` : '',
      ...said(NOTE).map((note) => `note: ${note}`),
    ].filter(Boolean).join(' | ');
    this.lines.set(id, {
      id, title: entry.title, first: entry.first === true, why, shots: said(SHOT),
      result: !passed ? 'FAIL' : cannot.length > 0 ? 'CANNOT TEST HERE' : 'PASS',
    });
    console.log(`  ${this.lines.get(id)?.result} ${id} (${Math.round(result.duration / 1000)} s)`);
  }

  onError(error: { message?: string }): void {
    this.outside.push(plain(error.message ?? 'unknown error').slice(0, 400));
  }

  async onEnd(): Promise<{ status: 'passed' | 'failed' }> {
    const asked = (process.env.WALK_JOBS ?? '').split(',').filter(Boolean);
    const list: Line[] = JOBS.filter((one) => asked.length === 0 || asked.includes(one.id)).map((one) => this.lines.get(one.id) ?? {
      id: one.id, title: one.title, first: one.first === true, result: 'DID NOT RUN', why: '', shots: [],
    });
    list.sort((a, b) => ORDER.indexOf(a.result) - ORDER.indexOf(b.result) || Number(b.first) - Number(a.first));
    const walked = list.filter((line) => line.result !== 'DID NOT RUN' && IS_ONE_OF_THE_37(line.id)).length;
    const count = (result: Result) => list.filter((line) => line.result === result).length;
    const heading = `WALK LIST ${gymDay()}: ${walked} of 37`;
    const totals = ORDER.map((result) => `${count(result)} ${result}`).join(', ');

    console.log(`\n${heading}\n${totals}\n`);
    for (const line of list) {
      console.log(`${line.result}  ${line.id}${line.first ? '*' : ''}  ${line.title}${line.why ? `\n      ${line.why}` : ''}${line.shots.length ? `\n      screenshots: ${line.shots.join(', ')}` : ''}`);
    }
    console.log('\n* is one of the twelve that must pass before the gym opens.');
    for (const problem of this.outside) console.log(`OUTSIDE ANY JOB: ${problem}`);

    const cell = (text: string) => text.replace(/\|/g, '\\|').replace(/[<>]/g, (c) => (c === '<' ? '&lt;' : '&gt;'));
    fs.mkdirSync(OUT_DIR, { recursive: true });
    fs.writeFileSync(path.join(OUT_DIR, 'WALK_LIST.md'), [
      `## ${heading}`, '', `${totals}. A star marks the twelve that must pass before the gym opens.`, '',
      '| Result | Job | What | Why, and what was seen | Screenshots |', '| --- | --- | --- | --- | --- |',
      ...list.map((line) => `| ${line.result} | ${line.id}${line.first ? ' *' : ''} | ${cell(line.title)} | ${cell(line.why)} | ${line.shots.join('<br>')} |`),
      ...this.outside.map((problem) => `\nOutside any job: ${cell(problem)}`), '',
    ].join('\n'));
    return { status: count('FAIL') + count('DID NOT RUN') + this.outside.length > 0 ? 'failed' : 'passed' };
  }
}
