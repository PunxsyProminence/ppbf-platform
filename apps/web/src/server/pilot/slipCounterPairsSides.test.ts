import fs from 'node:fs';
import path from 'node:path';

import { readCsv } from './contentImport/csv';

// Slip-and-counter pairs (drl_b97ad47142a90d), step 3: Jason corrected the sides on 2026-12-14
// (workout question 1, A; OD-2026-12-14-010). Against a jab, the slip outside the jab goes to the
// rear-hand side and is answered with the cross; the slip inside goes to the lead-hand side and is
// answered with a lead hook to the body. The Long Road, Part 6, table 4.3 ("Slip outside (to your
// lead side) | Cross") is right against a cross, not against a jab, so the step no longer follows it;
// the book's lines stay in the label as sources. Pinned from the committed CSV alone.

const LIBRARY = path.resolve(__dirname, '../../../seed-data/drill-library/seed_drill_library.csv');
const STEP_3 =
  'Boxer returns within 1 s: off the slip to the rear-hand side (outside the jab) a cross; off the slip to the lead-hand side (inside) a lead hook to the body.';

function drill(): Record<string, string> {
  const table = readCsv(fs.readFileSync(LIBRARY, 'utf8'));
  expect(table.problems).toEqual([]);
  const found = table.records
    .map(({ cells }) => Object.fromEntries(table.header.map((name, i) => [name, cells[i] ?? ''])))
    .filter((row) => row.drill_id === 'drl_b97ad47142a90d');
  expect(found).toHaveLength(1);
  return found[0];
}

describe('Slip-and-counter pairs: the sides of step 3 (OD-2026-12-14-010)', () => {
  test('step 3 is the approved sentence; the other steps are as before', () => {
    const steps = drill().execution.split('\n\n');
    expect(steps).toHaveLength(5);
    expect(steps[2]).toBe(STEP_3);
    expect(steps[1]).toBe('Boxer slips inside or outside the jab with small head movement.');
    expect(drill().execution).not.toContain('lead-hand side (outside)');
  });

  test('the execution label keeps its sources and names the correction', () => {
    const label = (JSON.parse(drill().field_labels) as Record<string, { sources: string[]; status: string }>).execution;
    expect(label.status).toBe('INFERRED');
    expect(label.sources.slice(0, 4)).toEqual([
      'LR-213 (The Long Road, Part 9, 5. Defensive Drills)',
      'LR-113 (The Long Road, Part 6, 2.1 The coupling ladder)',
      'DOC-152 (Youth Sparring Drill Manual, 4. Slip & Return Drill)',
      'The Long Road (DOC-001), Part 6, 4.3 The defense-to-counter table',
    ]);
    expect(label.sources).toHaveLength(5);
    expect(label.sources[4]).toContain('OD-2026-12-14-010');
    expect(label.sources[4]).toContain('"Slip outside (to your lead side) | Cross"');
  });
});
