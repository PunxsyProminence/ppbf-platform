/**
 * NUTRI-2 N2-5: the Long Road dose rule, pinned to the seed text (docs/current/NUTRI2_PLAN.md section 2.5). The Long Road is PPBF's own
 * text, so this test parses the real supplement table out of the seed file instead of retyping its cells: if a Dosing cell changes, the
 * parse changes and these expectations fail loudly.
 */

import fs from 'node:fs';
import path from 'node:path';

import {
  checkAgainstCoachRange,
  checkLongRoadDose,
  daysSpanInclusive,
  LONG_ROAD_INSIDE_LINE,
  matchLongRoadPick,
  parseLongRoadDosing,
  parseLongRoadTable,
  type DoseEntry,
  type LongRoadCell,
  type LongRoadRule,
} from './longRoadDoseRule';

const SEED = path.resolve(__dirname, '../../../seed-data/training-tracks/seed_training_tracks.csv');

/** A small RFC 4180 record reader (quotes, doubled quotes, newlines inside quotes). The seed is plain CSV. */
function csvRecords(text: string): string[][] {
  const records: string[][] = [];
  let record: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 1; } else quoted = false;
      } else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { record.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      record.push(field); field = '';
      if (record.length > 1 || record[0] !== '') records.push(record);
      record = [];
    } else field += ch;
  }
  if (field !== '' || record.length) { record.push(field); records.push(record); }
  return records;
}

/** The LR-160 supplement table's Supplement and Dosing cells, as the seed has them. */
function seedCells(): LongRoadCell[] {
  const records = csvRecords(fs.readFileSync(SEED, 'utf8'));
  const header = records[0];
  const detailsAt = header.indexOf('details');
  const found: LongRoadCell[][] = [];
  for (const record of records.slice(1)) {
    const raw = record[detailsAt] ?? '';
    if (!raw.startsWith('{')) continue;
    const details = JSON.parse(raw) as { groups?: Array<{ blocks?: Array<{ type?: string; rows?: Array<Record<string, string>> }> }> };
    for (const group of details.groups ?? []) {
      for (const block of group.blocks ?? []) {
        if (block.type === 'table' && block.rows?.some((row) => 'Dosing' in row && 'Supplement' in row)) {
          found.push(block.rows.map((row) => ({ supplement: row.Supplement, dosing: row.Dosing })));
        }
      }
    }
  }
  expect(found).toHaveLength(1); // exactly one supplement table in the seed
  return found[0];
}

const rules = (): Map<string, LongRoadRule> => new Map(parseLongRoadTable(seedCells()).map((rule) => [rule.supplement, rule]));
const ADULT = { isAdult: true } as const;
const entry = (over: Partial<DoseEntry>): DoseEntry => ({ amount: 1, unit: 'g', per: 'day', split: false, ...over });

describe('the Long Road dose rule is parsed from the seed text', () => {
  it('finds exactly the five numeric rows, in the table\'s own words', () => {
    const cells = seedCells();
    expect(cells.map((cell) => cell.supplement)).toEqual([
      'Creatine monohydrate', 'Caffeine', 'Sodium bicarbonate', 'β-alanine', 'Dietary nitrate (beetroot)', 'Protein powder', 'Vitamin D', 'Iron',
      'Everything else — fat burners, testosterone boosters, BCAAs in a protein-sufficient diet, “nootropic” blends, most pre-workouts, collagen for punch power, exotic creatine forms',
    ]);
    expect([...rules().keys()]).toEqual(['Creatine monohydrate', 'Caffeine', 'Sodium bicarbonate', 'β-alanine', 'Dietary nitrate (beetroot)']);
  });

  it('parses each numeric cell to the range the plan lists (section 2.5)', () => {
    const r = rules();
    expect(r.get('Creatine monohydrate')).toEqual({
      supplement: 'Creatine monohydrate', range: { low: 3, high: 5, unit: 'g', per: 'day' }, loading: { amountPerDay: 20, maxDays: 7 }, splitNotChecked: false,
    });
    expect(r.get('Caffeine')).toEqual({ supplement: 'Caffeine', range: { low: 3, high: 6, unit: 'mg_per_kg', per: 'dose' }, splitNotChecked: false });
    expect(r.get('Sodium bicarbonate')).toEqual({ supplement: 'Sodium bicarbonate', range: { low: 0.2, high: 0.3, unit: 'g_per_kg', per: 'dose' }, splitNotChecked: true });
    expect(r.get('β-alanine')).toEqual({ supplement: 'β-alanine', range: { low: 3.2, high: 6.4, unit: 'g', per: 'day' }, splitNotChecked: false });
    expect(r.get('Dietary nitrate (beetroot)')).toEqual({ supplement: 'Dietary nitrate (beetroot)', range: { low: 6, high: 8, unit: 'mmol', per: 'dose' }, splitNotChecked: false });
  });

  it('gives rows with no number no rule, and refuses a number it cannot read', () => {
    for (const dosing of ['Per blood results', 'Per blood results and medical guidance', 'To meet daily protein targets when whole food is impractical', '—']) {
      expect(parseLongRoadDosing({ supplement: 'x', dosing })).toBeNull();
    }
    expect(() => parseLongRoadDosing({ supplement: 'x', dosing: 'about 5 pills' })).toThrow(/cannot read/);
    expect(() => parseLongRoadDosing({ supplement: 'x', dosing: '6–3 g/day' })).toThrow(/low above its high/);
    expect(() => parseLongRoadDosing({ supplement: 'x', dosing: '1–2 mmol/kg' })).toThrow(/mmol per kg/);
    expect(() => parseLongRoadDosing({ supplement: 'x', dosing: '3–5 g/day, optional 4 g/day loading × 5–7 days' })).toThrow(/loading clause/);
  });
});

describe('matching a pick to a row', () => {
  const names = ['Creatine monohydrate', 'Caffeine', 'β-alanine'];
  it('matches the whole name, ignoring case, spacing and Unicode form, and nothing else', () => {
    expect(matchLongRoadPick('  caffeine ', names)).toBe('Caffeine');
    expect(matchLongRoadPick('CREATINE   MONOHYDRATE', names)).toBe('Creatine monohydrate');
    expect(matchLongRoadPick('β-alanine', names)).toBe('β-alanine');
    expect(matchLongRoadPick('creatine', names)).toBeNull();
    expect(matchLongRoadPick('', names)).toBeNull();
    expect(matchLongRoadPick(null, names)).toBeNull();
    expect(matchLongRoadPick(undefined, names)).toBeNull();
  });
});

describe('comparing an entry with the range', () => {
  const r = rules();
  const creatine = r.get('Creatine monohydrate');
  const caffeine = r.get('Caffeine');
  const bicarb = r.get('Sodium bicarbonate');
  const beta = r.get('β-alanine');
  const nitrate = r.get('Dietary nitrate (beetroot)');

  it('creatine: 3 to 5 g a day is inside; below 3 is below; above 5 needs a closed entry of 7 days or fewer, up to 20 g', () => {
    expect(checkLongRoadDose(creatine, entry({ amount: 3 }), null, ADULT).status).toBe('inside');
    expect(checkLongRoadDose(creatine, entry({ amount: 5 }), null, ADULT).status).toBe('inside');
    expect(checkLongRoadDose(creatine, entry({ amount: 2.9 }), null, ADULT)).toMatchObject({ status: 'outside', direction: 'below' });
    // 20 g a day: inside only when started_on to ended_on spans 7 days or fewer, both ends counted.
    expect(checkLongRoadDose(creatine, entry({ amount: 20, startedOn: '2026-12-01', endedOn: '2026-12-07' }), null, ADULT).status).toBe('inside');
    expect(checkLongRoadDose(creatine, entry({ amount: 20, startedOn: '2026-12-01', endedOn: '2026-12-08' }), null, ADULT)).toMatchObject({ status: 'outside', direction: 'above' });
    expect(checkLongRoadDose(creatine, entry({ amount: 20, startedOn: '2026-12-01', endedOn: null }), null, ADULT)).toMatchObject({ status: 'outside', direction: 'above' });
    expect(checkLongRoadDose(creatine, entry({ amount: 20 }), null, ADULT)).toMatchObject({ status: 'outside', direction: 'above' });
    expect(checkLongRoadDose(creatine, entry({ amount: 6, startedOn: '2026-12-01', endedOn: null }), null, ADULT)).toMatchObject({ status: 'outside', direction: 'above' });
    expect(checkLongRoadDose(creatine, entry({ amount: 20.1, startedOn: '2026-12-01', endedOn: '2026-12-03' }), null, ADULT)).toMatchObject({ status: 'outside', direction: 'above' });
    // Milligrams are converted: 4000 mg a day is 4 g.
    expect(checkLongRoadDose(creatine, entry({ amount: 4000, unit: 'mg' }), null, ADULT).status).toBe('inside');
    // A per-dose amount cannot be compared with a daily range.
    expect(checkLongRoadDose(creatine, entry({ amount: 4, per: 'dose' }), null, ADULT)).toEqual({ status: 'not_checked', reason: 'per_not_comparable' });
  });

  it('caffeine: mg per kg per dose, and a per-kg entry needs no weigh-in; an absolute entry does', () => {
    expect(checkLongRoadDose(caffeine, entry({ amount: 4, unit: 'mg_per_kg', per: 'dose' }), null, ADULT).status).toBe('inside');
    expect(checkLongRoadDose(caffeine, entry({ amount: 6.01, unit: 'mg_per_kg', per: 'dose' }), null, ADULT)).toMatchObject({ status: 'outside', direction: 'above' });
    expect(checkLongRoadDose(caffeine, entry({ amount: 300, unit: 'mg', per: 'dose' }), null, ADULT)).toEqual({ status: 'not_checked', reason: 'no_recent_weighin' });
    // 300 mg at 100 kg is 3 mg/kg: inside, at the bound. At 50 kg it is 6 mg/kg: inside, at the bound. At 49 kg it is above.
    expect(checkLongRoadDose(caffeine, entry({ amount: 300, unit: 'mg', per: 'dose' }), 100, ADULT)).toMatchObject({ status: 'inside', compared: { value: 3, bodyMassKg: 100 } });
    expect(checkLongRoadDose(caffeine, entry({ amount: 300, unit: 'mg', per: 'dose' }), 50, ADULT).status).toBe('inside');
    expect(checkLongRoadDose(caffeine, entry({ amount: 300, unit: 'mg', per: 'dose' }), 49, ADULT)).toMatchObject({ status: 'outside', direction: 'above' });
    // Grams are converted before the per-kg switch.
    expect(checkLongRoadDose(caffeine, entry({ amount: 0.3, unit: 'g', per: 'dose' }), 100, ADULT).status).toBe('inside');
    for (const bad of [0, -5, Number.NaN]) {
      expect(checkLongRoadDose(caffeine, entry({ amount: 300, unit: 'mg', per: 'dose' }), bad, ADULT)).toEqual({ status: 'not_checked', reason: 'no_recent_weighin' });
    }
  });

  it('bicarbonate: a single dose in g per kg is checked; a split entry is not', () => {
    expect(checkLongRoadDose(bicarb, entry({ amount: 0.25, unit: 'g_per_kg', per: 'dose' }), null, ADULT).status).toBe('inside');
    expect(checkLongRoadDose(bicarb, entry({ amount: 0.4, unit: 'g_per_kg', per: 'dose' }), null, ADULT)).toMatchObject({ status: 'outside', direction: 'above' });
    expect(checkLongRoadDose(bicarb, entry({ amount: 0.4, unit: 'g_per_kg', per: 'dose', split: true }), null, ADULT)).toEqual({ status: 'not_checked', reason: 'split_not_checked' });
  });

  it('beta-alanine: the daily total in g; a per-kg entry needs a weigh-in; "divided" is not checked', () => {
    expect(checkLongRoadDose(beta, entry({ amount: 3.2 }), null, ADULT).status).toBe('inside');
    expect(checkLongRoadDose(beta, entry({ amount: 6.4, split: true }), null, ADULT).status).toBe('inside');
    expect(checkLongRoadDose(beta, entry({ amount: 6.5 }), null, ADULT)).toMatchObject({ status: 'outside', direction: 'above' });
    expect(checkLongRoadDose(beta, entry({ amount: 65, unit: 'mg_per_kg' }), null, ADULT)).toEqual({ status: 'not_checked', reason: 'no_recent_weighin' });
    expect(checkLongRoadDose(beta, entry({ amount: 65, unit: 'mg_per_kg' }), 80, ADULT)).toMatchObject({ status: 'inside', compared: { unit: 'g', per: 'day', bodyMassKg: 80 } });
  });

  it('nitrate: a single dose in mmol; another unit is not comparable', () => {
    expect(checkLongRoadDose(nitrate, entry({ amount: 7, unit: 'mmol', per: 'dose' }), null, ADULT).status).toBe('inside');
    expect(checkLongRoadDose(nitrate, entry({ amount: 9, unit: 'mmol', per: 'dose' }), null, ADULT)).toMatchObject({ status: 'outside', direction: 'above' });
    expect(checkLongRoadDose(nitrate, entry({ amount: 500, unit: 'mg', per: 'dose' }), null, ADULT)).toEqual({ status: 'not_checked', reason: 'unit_not_comparable' });
  });

  it('refuses nonsense amounts, and a row with no rule is not checked', () => {
    for (const amount of [-1, Number.NaN, Number.POSITIVE_INFINITY]) expect(checkLongRoadDose(creatine, entry({ amount }), null, ADULT)).toEqual({ status: 'not_checked', reason: 'bad_amount' });
    expect(checkLongRoadDose(undefined, entry({}), null, ADULT)).toEqual({ status: 'not_checked', reason: 'no_rule_for_row' });
  });

  it('a coach\'s range for a minor is compared as set: no Long Road loading and no split exemption leak into it', () => {
    const coachRange = { low: 2, high: 3, unit: 'g' as const, per: 'day' as const };
    expect(checkAgainstCoachRange(entry({ amount: 2.5 }), coachRange, null).status).toBe('inside');
    expect(checkAgainstCoachRange(entry({ amount: 4 }), coachRange, null)).toMatchObject({ status: 'outside', direction: 'above' });
    // Creatine loading (20 g for a short closed entry) is the Long Road's, not the coach's range.
    expect(checkAgainstCoachRange(entry({ amount: 20, startedOn: '2026-12-01', endedOn: '2026-12-03' }), coachRange, null)).toMatchObject({ status: 'outside', direction: 'above' });
    // A split entry is checked against a coach's range (the bicarbonate exemption is the Long Road cell's).
    const perKg = { low: 0.1, high: 0.2, unit: 'g_per_kg' as const, per: 'dose' as const };
    expect(checkAgainstCoachRange(entry({ amount: 0.4, unit: 'g_per_kg', per: 'dose', split: true }), perKg, null)).toMatchObject({ status: 'outside', direction: 'above' });
  });

  it('a minor, or an athlete of unknown age, is never compared with a Long Road number', () => {
    for (const audience of [{ isAdult: false }, { isAdult: undefined as unknown as boolean }, {} as unknown as { isAdult: boolean }]) {
      for (const rule of [creatine, caffeine, bicarb, beta, nitrate, undefined]) {
        expect(checkLongRoadDose(rule, entry({ amount: 4 }), 70, audience)).toEqual({ status: 'not_checked', reason: 'minor_no_long_road' });
      }
    }
    // A caller that omits the audience altogether (plain JS, or typed any) is treated as not adult, not as a crash.
    expect(checkLongRoadDose(creatine, entry({ amount: 4 }), 70, undefined as unknown as { isAdult: boolean })).toEqual({ status: 'not_checked', reason: 'minor_no_long_road' });
    // Only an explicit adult gets a result at all.
    expect(checkLongRoadDose(creatine, entry({ amount: 4 }), null, ADULT).status).toBe('inside');
  });

  it('counts both end days of a span, and reads no bad date', () => {
    expect(daysSpanInclusive('2026-12-01', '2026-12-01')).toBe(1);
    expect(daysSpanInclusive('2026-12-01', '2026-12-07')).toBe(7);
    expect(daysSpanInclusive('2026-12-07', '2026-12-01')).toBeNull();
    expect(daysSpanInclusive('2026-12-01', null)).toBeNull();
    expect(daysSpanInclusive('nope', '2026-12-01')).toBeNull();
  });

  it('the inside line compares and never approves', () => {
    expect(LONG_ROAD_INSIDE_LINE).toBe('Inside the Long Road range. This compares numbers; it is not advice to take it.');
    expect(LONG_ROAD_INSIDE_LINE).not.toMatch(/\b(ok|safe|good|green|approved)\b/i);
  });
});
