/**
 * NUTRI-2 N2-5: the pinned values of docs/current/NUTRI2_PLAN.md section 2.6, each with a source key from section 1.
 *
 * What this pins, and what it cannot. The plan's tables ARE the record of what each outside source says, by key; outside text is never
 * quoted in the repo (OD-2026-10-02-013, L2b). So this test pins the module to the plan (every row, every source key) and pins the
 * values that rest on PPBF's own text (the Long Road, the app's own body-mass constants) to that text itself. A value cannot lose its
 * source key, gain an unlisted one, drift from the plan's table, or lean on a source the plan calls a lead.
 */

import fs from 'node:fs';
import path from 'node:path';

import { NUTRITION_SOURCE_KEYS, NUTRITION_SOURCES, NUTRITION_VALUES, nutritionValue } from './nutritionRecoverySources';

const REPO_ROOT = path.resolve(__dirname, '../../../..');
const PLAN = fs.readFileSync(path.join(REPO_ROOT, 'docs/current/NUTRI2_PLAN.md'), 'utf8');
const SEED = fs.readFileSync(path.join(REPO_ROOT, 'apps/web/seed-data/training-tracks/seed_training_tracks.csv'), 'utf8');

/** The rows of a pipe table that starts after `heading` (a line of the plan), as arrays of trimmed cells. */
function planTable(heading: string, firstCell: RegExp): string[][] {
  const start = PLAN.indexOf(heading);
  expect(start).toBeGreaterThan(-1);
  const rows: string[][] = [];
  for (const line of PLAN.slice(start).split('\n').slice(1)) {
    if (line.startsWith('## ') || (line.startsWith('### ') && rows.length > 0)) break;
    if (!line.startsWith('|')) { if (rows.length > 0 && line.trim() === '') break; continue; }
    const cells = line.trim().replace(/^\||\|$/g, '').split('|').map((cell) => cell.trim());
    if (firstCell.test(cells[0])) rows.push(cells);
  }
  return rows;
}

const keysIn = (text: string) => [...text.matchAll(/\bS\d+\b/g)].map((m) => m[0]);

describe('the source list', () => {
  it('is exactly the plan\'s section 1 list, in order', () => {
    const planKeys = planTable('## 1. Sources', /^S\d+$/).map((cells) => cells[0]);
    expect(NUTRITION_SOURCES.map((source) => source.key)).toEqual(planKeys);
    expect(new Set(planKeys).size).toBe(planKeys.length);
  });

  it('marks the Long Road as repo text, the research leads as leads, and every outside source as read', () => {
    expect(NUTRITION_SOURCES.filter((s) => s.kind === 'repo').map((s) => s.key)).toEqual(['S4', 'S25']);
    expect(NUTRITION_SOURCES.filter((s) => s.kind === 'lead').map((s) => s.key)).toEqual(['S26']);
    for (const source of NUTRITION_SOURCES) {
      expect({ key: source.key, label: source.label.length > 0, cite: source.cite.length > 0 }).toEqual({ key: source.key, label: true, cite: true });
    }
  });

  it('quotes no outside text: no label or citation runs eight words inside quotation marks', () => {
    for (const source of NUTRITION_SOURCES) {
      for (const text of [source.label, source.cite]) {
        for (const quoted of text.match(/["“][^"”]+["”]/g) ?? []) expect({ key: source.key, words: quoted.split(/\s+/).length < 8 }).toEqual({ key: source.key, words: true });
      }
    }
  });
});

describe('the pinned values', () => {
  const planRows = planTable('### 2.6 Values the app uses', /^`[A-Z0-9_*]+`$/);

  it('are exactly the rows of the plan\'s section 2.6 table (LR160_* is the adult Long Road row)', () => {
    const planKeys = planRows.map((cells) => cells[0].replace(/`/g, '')).map((key) => (key === 'LR160_*' ? 'LR160_ADULT' : key));
    expect(NUTRITION_VALUES.map((v) => v.key)).toEqual(planKeys);
    expect(new Set(planKeys).size).toBe(planKeys.length);
  });

  it('carry the source keys the plan lists for each row, none unknown and none a lead', () => {
    for (const cells of planRows) {
      const key = cells[0].replace(/`/g, '').replace('LR160_*', 'LR160_ADULT');
      const value = nutritionValue(key);
      expect({ key, found: value !== undefined }).toEqual({ key, found: true });
      const planned = new Set(keysIn(cells[3]));
      const modelled = new Set([...(value?.sources ?? []), ...(value?.shownBeside ?? [])]);
      expect({ key, keys: [...modelled].sort() }).toEqual({ key, keys: [...planned].sort() });
    }
    for (const value of NUTRITION_VALUES) {
      for (const source of [...value.sources, ...(value.shownBeside ?? [])]) {
        expect({ key: value.key, source, known: NUTRITION_SOURCE_KEYS.has(source) }).toEqual({ key: value.key, source, known: true });
        expect({ key: value.key, source, lead: source === 'S26' }).toEqual({ key: value.key, source, lead: false });
      }
    }
  });

  it('give every value a source key or a named owner decision, or say plainly that it is none (coach-set or waiting on a question)', () => {
    for (const value of NUTRITION_VALUES) {
      const sourced = value.sources.length > 0 || value.basis !== undefined;
      const none = value.value === null && (value.kind === 'coach_set' || value.pendingQuestion !== undefined);
      expect({ key: value.key, ok: sourced || none }).toEqual({ key: value.key, ok: true });
      if (value.value === null) expect({ key: value.key, kind: value.kind === 'coach_set' || value.pendingQuestion === 2 }).toEqual({ key: value.key, kind: true });
      if (value.kind === 'coach_set') expect({ key: value.key, value: value.value }).toEqual({ key: value.key, value: null });
    }
  });

  it('hold the plan\'s numbers', () => {
    const v = (key: string) => nutritionValue(key)?.value;
    expect(v('SLEEP_13_17')).toEqual({ hoursPer24h: { low: 8, high: 10 } });
    expect(v('SLEEP_ADULT')).toEqual({ hoursPer24h: { low: 8, high: 10 } });
    expect(v('SLEEP_8_12')).toBeNull();
    expect(nutritionValue('SLEEP_8_12')?.pendingQuestion).toBe(2);
    expect(v('DESCENT_CEILING')).toEqual({ percentBodyMassPerWeek: 1.5 });
    expect(v('DESCENT_CEILING_YOUTH')).toMatchObject({ percentBodyMassPerWeek: 1.5, kgPerWeekGrowing: 0.45, kgPerWeekMature: 0.9 });
    expect(v('HYDRATION_TEST_YOUTH')).toEqual({
      specificGravityBelow: 1.02, retestHours: 48, acceptedMethod: 'refractometer', cutoffSource: 'S7', retestSource: 'S9',
      shownSpecificGravityNfhsPiaa: 1.025, shownSpecificGravityAapOptimal: 1.01, shownRetestHoursPiaaNataNcaa: 24,
    });
    expect(v('BODY_FAT_FLOOR_YOUTH')).toMatchObject({ percentMale: 7, percentFemale: 19, shownPercentFemaleAlt: 12, shownPercentFemaleLowestAdolescent: 14 });
    expect(v('MACRO_REF_YOUTH')).toEqual({ carbohydrateGPerKgDay: { low: 6, high: 10 }, proteinGPerKgDay: { low: 0.85, high: 1.7 }, fatGPerKgDay: 1 });
    expect(v('DESCENT_ADULT_RANGE')).toEqual({ kgPerWeek: { low: 0.5, high: 1 } });
    expect(v('UNPLANNED_LOSS')).toEqual({ percentBodyMassPerWeek: 1 });
    expect(v('ACUTE_LOSS')).toEqual({
      acsmFewDisadvantagesPercent: { low: 2, high: 3 }, acsmSubstantialAbovePercent: 3, issnSupervisedWithin24hPercent: { low: 2, high: 4 }, issnOver24To72hPercent: { low: 4.4, high: 6.7 },
    });
    expect(v('MACRO_FLOOR_ADULT')).toEqual({ carbohydrateGPerKgDay: { low: 3, high: 4 }, proteinGPerKgDay: { low: 1.2, high: 2 }, fatGPerKgDay: { low: 0.5, high: 1 } });
    expect(v('PROTEIN_GENERAL')).toEqual({ gPerKgDay: { low: 1.4, high: 2 } });
    expect(v('CAFFEINE_YOUTH_REF')).toEqual({ mgPerKgDayBelow: 2.5 });
    expect(v('CAFFEINE_ADULT_REF')).toEqual({ mgAtOneTimeAtMost: 200, mgPerDayAllSourcesAtMost: 400 });
    for (const key of ['ENERGY', 'ACUTE_LOSS_MINOR', 'LR160_MINOR', 'SLEEP_UNDER_8', 'SLEEP_NO_DOB']) expect({ key, value: v(key) }).toEqual({ key, value: null });
  });

  it('show only a number the plan names, never a condition: no label names a diagnosis', () => {
    for (const value of NUTRITION_VALUES) expect({ key: value.key, label: value.label }).not.toEqual({ key: value.key, label: expect.stringMatching(/dehydrat|REDs|eating disorder|overtrain|anorex|bulim/i) });
  });
});

describe('values that rest on PPBF\'s own text match that text', () => {
  it('sleep for adults and for 13 to 17: the Long Road LR-163 prescription is 8-10 hours (S4)', () => {
    expect(SEED).toContain('8–10 hours per night during heavy training');
    expect(SEED).toContain('Treat a downward trend as seriously as a strength decline');
    expect(nutritionValue('SLEEP_ADULT')?.sources).toContain('S4');
    expect(nutritionValue('SLEEP_13_17')?.sources).toContain('S4');
  });

  it('unplanned loss: LR-154 says more than about 1% a week is a problem (S25)', () => {
    expect(SEED).toContain('more than ~1% per week');
    expect(nutritionValue('UNPLANNED_LOSS')?.value).toEqual({ percentBodyMassPerWeek: 1 });
  });

  it('the body-mass flag is the app\'s own constants, unchanged', () => {
    const source = fs.readFileSync(path.join(REPO_ROOT, 'apps/web/src/server/pilot/athleteBodyMass.ts'), 'utf8');
    expect(source).toMatch(/export const BODY_MASS_FLAG_PERCENT = 5;/);
    expect(source).toMatch(/export const BODY_MASS_WINDOW_DAYS = 7;/);
    expect(nutritionValue('BODY_MASS_FLAG')?.value).toEqual({ percentBodyMass: 5, windowDays: 7 });
  });
});
