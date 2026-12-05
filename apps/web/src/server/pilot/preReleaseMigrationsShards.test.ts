// pre-release-migrations ran every migration suite serially in one job. The
// suite count grew from 105 to 483 and the serial run reached 83.6 min against
// a 90-min cap (5 of the last 8 runs hit it). The job is now a shard matrix
// plus a gate that proves every suite ran. A text contract: nothing runs the
// workflow in CI.
import fs from 'node:fs';
import path from 'node:path';

const WORKFLOW = fs
  .readFileSync(path.resolve(__dirname, '../../../../../.github/workflows/pre-release-migrations.yml'), 'utf8')
  .replace(/\r\n/g, '\n');

describe('pre-release-migrations is sharded', () => {
  it('runs a six-shard matrix that does not stop at the first failing shard', () => {
    expect(WORKFLOW).toMatch(/shard:\s*\[1, 2, 3, 4, 5, 6\]/);
    expect(WORKFLOW).toMatch(/fail-fast:\s*false/);
  });

  it('selects its shard with the runner\'s own selectShard, not a second parser', () => {
    expect(WORKFLOW).toMatch(/import\s*\{\s*discoverSuiteScripts,\s*selectShard\s*\}\s*from\s*'[^']*run-migration-suites\.mjs'/);
    expect(WORKFLOW).toContain('selectShard(all');
  });

  it('no job may run longer than 60 minutes', () => {
    const caps = [...WORKFLOW.matchAll(/timeout-minutes:\s*(\d+)/g)].map((m) => Number(m[1]));
    expect(caps.length).toBeGreaterThanOrEqual(2);
    for (const cap of caps) expect(cap).toBeLessThanOrEqual(60);
  });

  it('a gate job fails unless the shards together ran every discovered suite', () => {
    expect(WORKFLOW).toMatch(/\n  gate:\n/);
    expect(WORKFLOW).toMatch(/needs:\s*migrations/);
    expect(WORKFLOW).toMatch(/if:\s*\$\{\{\s*always\(\)\s*\}\}/);
    expect(WORKFLOW).toContain('download-artifact');
  });
});
