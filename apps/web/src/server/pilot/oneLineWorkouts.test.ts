// Lane WORKOUTS (2026-12-28): one-line workout pages rewritten in place, read from the committed CSVs.
//
// - Every step links a library drill at that drill's contact level and carries the five note parts a coach reads.
// - A live step carries no minutes (OD-2026-11-17-002); a page without one adds up to its length, a page with one stays under it.
// - The page keeps its old one-line steps in details.replaced_steps.

import fs from 'node:fs';
import path from 'node:path';

import { readCsv } from './contentImport/csv';

type Row = Record<string, string>;
const SEED = path.resolve(__dirname, '../../../seed-data');
function rows(name: string): Row[] {
  const table = readCsv(fs.readFileSync(path.join(SEED, name), 'utf8'));
  expect(table.problems).toEqual([]);
  return table.records.map(({ cells }) => Object.fromEntries(table.header.map((column, i) => [column, cells[i] ?? ''])));
}
const templates = rows('workout-templates/seed_workout_templates.csv');
const items = rows('workout-templates/seed_workout_template_items.csv');
const drills = new Map(rows('drill-library/seed_drill_library.csv').map((row) => [row.drill_id, row]));
const LIVE = ['conditioned', 'controlled_sparring', 'open_sparring'];

/** Page id, and how many steps it has. */
const PAGES: Record<string, number> = {
  wtp_e33a4f20bca215: 9, // First 90 Days, weeks 1 to 4, Monday
  wtp_08e72f7394aefe: 8, // Tuesday
  wtp_aa6e79d35d0ec7: 2, // Wednesday
  wtp_010bb6fbf7c731: 9, // Thursday
  wtp_c90799996823b7: 8, // Friday
  wtp_1745f8a78ac098: 2, // Saturday
  wtp_5df3589b9085d2: 3, // Sunday
  wtp_650f015252583e: 8, // Phase 1, Scenario A (the short week), Monday
  wtp_66bc4949709320: 8, // Tuesday
  wtp_1e77dabdfa54f8: 3, // Wednesday
  wtp_58f38298573058: 10, // Thursday
  wtp_305c9d8653ae3c: 8, // Friday
  wtp_08589f20aec776: 10, // Saturday
  wtp_84cb2cf887a94a: 2, // Sunday
};

describe('one-line workout pages rewritten by lane WORKOUTS', () => {
  it.each(Object.entries(PAGES))('%s has %i steps, each a drill a coach can run, and its minutes fit the page', (id, count) => {
    const page = templates.find((row) => row.template_id === id) as Row;
    const steps = items.filter((row) => row.template_id === id);
    expect(steps.map((step) => Number(step.ordinal))).toEqual(Array.from({ length: count }, (_, i) => i + 1));
    for (const step of steps) {
      const at = `${id} ${step.ordinal}`;
      expect({ at, typed: step.free_text_drill, contact: step.contact_level }).toEqual({ at, typed: '', contact: drills.get(step.drill_id)?.contact_level });
      for (const part of ['Clock: ', 'Athlete: ', 'Watch: ', 'Easier: ', 'Harder: ']) expect({ at, part, found: step.coach_note.includes(part) }).toEqual({ at, part, found: true });
      expect({ at, minutes: step.duration_minutes === '' }).toEqual({ at, minutes: LIVE.includes(step.contact_level) });
    }
    const minutes = steps.reduce((sum, step) => sum + Number(step.duration_minutes || 0), 0);
    if (steps.some((step) => LIVE.includes(step.contact_level))) expect(minutes).toBeLessThan(Number(page.duration_minutes));
    else expect(minutes).toBe(Number(page.duration_minutes));
    const details = JSON.parse(page.details) as { contact_structure: string; replaced_steps: { line: string }[] };
    expect(details.replaced_steps.length).toBeGreaterThan(0);
    expect(details.contact_structure).toBe(steps.every((step) => step.contact_level === 'none') ? 'non_contact' : 'contact');
  });
});
