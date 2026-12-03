import fs from 'node:fs';
import path from 'node:path';

// Every pilot-apply-*-migration.mjs runner must bound its lock wait
// (docs/current/MIGRATION_RUNNER_LOCK_TIMEOUT_MEASUREMENT_2026-12-03.md,
// Recommendation C). No database: this only reads the runner files.
const runners = fs
  .readdirSync(__dirname)
  .filter((name) => /^pilot-apply-.+-migration\.mjs$/.test(name))
  .sort();

describe('migration runners set lock_timeout', () => {
  it('finds the runners', () => {
    expect(runners.length).toBeGreaterThan(0);
  });

  it('has no runner without lock_timeout', () => {
    const missing = runners.filter(
      (name) => !fs.readFileSync(path.join(__dirname, name), 'utf8').includes('lock_timeout'),
    );
    expect(missing).toEqual([]);
  });
});
