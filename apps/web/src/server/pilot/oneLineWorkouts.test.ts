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

/**
 * Days with a morning and an evening part: page id, how many steps, and the minutes each part books. A part with a live
 * step stays under its minutes; any other part adds up to them.
 */
const SPLIT_DAYS: Record<string, { steps: number; parts: Record<string, number> }> = {
  wtp_2759a2e4865091: { steps: 10, parts: { AM: 45, PM: 90 } }, // Phase 3 camp-week
  wtp_7e4b1fcacf2a9b: { steps: 15, parts: { AM: 55, Midday: 20, PM: 100 } }, // Phase 3 camp-week
  wtp_10c6082f9d5089: { steps: 11, parts: { AM: 40, PM: 75 } }, // Phase 3 camp-week
  wtp_cfa42f86002f98: { steps: 11, parts: { AM: 61, PM: 90 } }, // Phase 3 camp-week
  wtp_f448464103ec0a: { steps: 13, parts: { AM: 45, Midday: 20, PM: 75 } }, // Phase 3 camp-week
  wtp_70dc2415bd2c93: { steps: 11, parts: { AM: 100, Midday: 20 } }, // Phase 3 camp-week
  wtp_1881d8b08576e5: { steps: 4, parts: { AM: 30, Midday: 30 } }, // Phase 3 camp-week
  wtp_588adc80b308df: { steps: 9, parts: { AM: 75, PM: 40 } }, // Phase 4 mid-camp
  wtp_060d401d23d474: { steps: 12, parts: { AM: 50, PM: 90 } }, // Phase 4 mid-camp
  wtp_b52e6a56afea4b: { steps: 10, parts: { AM: 45, PM: 105 } }, // Phase 4 mid-camp
  wtp_6bd117a9ae1263: { steps: 12, parts: { AM: 40, PM: 90 } }, // Phase 4 mid-camp
  wtp_06679961df65bb: { steps: 11, parts: { AM: 40, PM: 60 } }, // Phase 4 mid-camp
  wtp_15fd46693aae7e: { steps: 11, parts: { AM: 90, PM: 30 } }, // Phase 4 mid-camp
  wtp_23849b29f8592f: { steps: 2, parts: { PM: 45 } }, // Phase 4 mid-camp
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

  it.each(Object.entries(SPLIT_DAYS))('%s has its steps, each a drill a coach can run, and each part of the day fits', (id, day) => {
    const page = templates.find((row) => row.template_id === id) as Row;
    const steps = items.filter((row) => row.template_id === id);
    expect(steps.map((step) => Number(step.ordinal))).toEqual(Array.from({ length: day.steps }, (_, i) => i + 1));
    const minutes: Record<string, number> = {};
    const live = new Set<string>();
    for (const step of steps) {
      const at = `${id} ${step.ordinal}`;
      const { slot } = JSON.parse(step.details) as { slot: string };
      minutes[slot] = (minutes[slot] ?? 0) + Number(step.duration_minutes || 0);
      if (LIVE.includes(step.contact_level)) live.add(slot);
      expect({ at, typed: step.free_text_drill, contact: step.contact_level }).toEqual({ at, typed: '', contact: drills.get(step.drill_id)?.contact_level });
      for (const part of ['Clock: ', 'Athlete: ', 'Watch: ', 'Easier: ', 'Harder: ']) expect({ at, part, found: step.coach_note.includes(part) }).toEqual({ at, part, found: true });
      expect({ at, minutes: step.duration_minutes === '' }).toEqual({ at, minutes: LIVE.includes(step.contact_level) });
    }
    expect(Object.keys(minutes).sort()).toEqual(Object.keys(day.parts).sort());
    for (const [slot, booked] of Object.entries(day.parts)) {
      if (live.has(slot)) expect(minutes[slot]).toBeLessThan(booked);
      else expect({ slot, minutes: minutes[slot] }).toEqual({ slot, minutes: booked });
    }
    const details = JSON.parse(page.details) as { contact_structure: string; replaced_steps: { line: string }[] };
    expect(details.replaced_steps.length).toBeGreaterThan(0);
    expect(details.contact_structure).toBe(live.size > 0 ? 'contact' : 'non_contact');
  });
});
