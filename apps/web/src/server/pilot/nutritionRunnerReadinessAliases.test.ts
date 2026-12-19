import fs from 'node:fs';
import path from 'node:path';

// The readiness query of each NUTRI migration runner returns one column per check, and the runner reads the result as an object keyed by
// the column alias. PostgreSQL truncates an alias to 63 characters, and the result object keeps one value per key, so two checks whose
// aliases share their first 63 characters silently become ONE check (the later one wins): a weakened constraint can then be accepted.
// This is the trap NUTRI-2 N2-2a found with its own refusal test. Every NUTRI runner is held to short, unique aliases.

const SCRIPTS = path.resolve(__dirname, '../../../scripts');
const RUNNERS = fs.readdirSync(SCRIPTS).filter((name) => (
  /^pilot-apply-(athlete-nutrition|nutrition-recovery|athlete-session-logs).*-migration\.mjs$/.test(name)
));

function aliasesOf(file: string): string[] {
  const source = fs.readFileSync(path.join(SCRIPTS, file), 'utf8');
  const query = /const READINESS_QUERY = `([\s\S]*?)`;/.exec(source);
  if (!query) return [];
  return [...query[1].matchAll(/\bas ([a-z][a-z0-9_]*),?\s*$/gm)].map((match) => match[1]);
}

describe('NUTRI migration runners: readiness aliases', () => {
  test('the scan finds the runners and their aliases (a scan of nothing would pass)', () => {
    expect(RUNNERS.length).toBeGreaterThanOrEqual(3);
    for (const file of RUNNERS) expect({ file, aliases: aliasesOf(file).length > 5 }).toEqual({ file, aliases: true });
  });

  test.each(RUNNERS)('%s: every alias is at most 63 characters and none collides after truncation', (file) => {
    const aliases = aliasesOf(file);
    expect({ file, tooLong: aliases.filter((alias) => alias.length > 63) }).toEqual({ file, tooLong: [] });
    const truncated = aliases.map((alias) => alias.slice(0, 63));
    const collisions = truncated.filter((alias, index) => truncated.indexOf(alias) !== index);
    expect({ file, collisions }).toEqual({ file, collisions: [] });
  });

  test('negative control: the check does see two aliases that would collide', () => {
    const long = 'a'.repeat(70);
    const pair = [`${long}x`, `${long}y`].map((alias) => alias.slice(0, 63));
    expect(new Set(pair).size).toBe(1);
  });
});
