import fs from 'node:fs';
import path from 'node:path';

import { readCsv } from './contentImport/csv';

// Lane WORKOUTS-5 (2026-12-29): the First 90 Days plan now has a page for every day of its 12 weeks. Form only: no test
// here says the coaching is right, and no coach has read the weeks 5 to 12 drafts.

const SEED = path.resolve(__dirname, '../../../seed-data');
type Row = Record<string, string>;
const rows = (file: string): Row[] => {
  const table = readCsv(fs.readFileSync(path.join(SEED, file), 'utf8'));
  return table.records.map(({ cells }) => Object.fromEntries(table.header.map((name, i) => [name, cells[i] ?? ''])));
};
const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const plan = rows('training-tracks/seed_track_block_sessions.csv').filter((row) => row.track_id === 'trk_2e224d9fc9f63c');
const pages = new Map(rows('workout-templates/seed_workout_templates.csv').map((row) => [row.template_id, row]));
const items = rows('workout-templates/seed_workout_template_items.csv');
const drills = new Map(rows('drill-library/seed_drill_library.csv').map((row) => [row.drill_id, row]));

describe('the First 90 Days plan', () => {
  it.each([[1, 1, '1–4'], [2, 5, '5–8'], [3, 9, '9–12']])('block %i opens the right page on all seven days of its four weeks', (block, first, weeks) => {
    const own = plan.filter((row) => row.block_order === String(block));
    expect(own.map((row) => [Number(row.ordinal), Number(row.week), row.day])).toEqual(
      Array.from({ length: 28 }, (_, i) => [i + 1, first + Math.floor(i / 7), DAYS[i % 7]]),
    );
    for (const row of own) expect(pages.get(row.template_lineage_id)?.name).toBe(`The First 90 Days — A Concrete Start — Weeks ${weeks} ${row.day}`);
  });

  it.each([['5–8', 420], ['9–12', 505]])('weeks %s: every step is a drill at its own contact level, no live work, and the week adds up', (weeks, minutes) => {
    const own = [...pages.values()].filter((row) => row.name.startsWith(`The First 90 Days — A Concrete Start — Weeks ${weeks} `));
    expect(own).toHaveLength(7);
    let week = 0;
    for (const page of own) {
      const steps = items.filter((row) => row.template_id === page.template_id);
      const contact = steps.map((step) => drills.get(step.drill_id)?.contact_level);
      expect(steps.map((step) => step.contact_level)).toEqual(contact);
      expect(contact.every((level) => level === 'none' || level === 'light_technical')).toBe(true);
      expect(JSON.parse(page.details)).toEqual({ contact_structure: contact.includes('light_technical') ? 'contact' : 'non_contact' });
      for (const step of steps) for (const part of ['Clock: ', 'Athlete: ', 'Watch: ', 'Easier: ', 'Harder: ']) expect(step.coach_note).toContain(part);
      expect(steps.reduce((sum, step) => sum + Number(step.duration_minutes), 0)).toBe(Number(page.duration_minutes));
      expect(page.coach_notes.startsWith('AI draft — coach to edit. ')).toBe(true);
      week += Number(page.duration_minutes);
    }
    expect(week).toBe(minutes);
  });
});
