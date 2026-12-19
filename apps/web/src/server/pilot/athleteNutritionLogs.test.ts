import fs from 'node:fs';
import path from 'node:path';

import { parseIntakeBody, parseSupplementBody } from './athleteNutritionLogs';

// The pure parts of the food and supplements log (NUTRI-1 PR 7), and the source guards that keep it a
// words-only, append-only log. The database behaviour is athleteNutritionLogRoutes.pg.test.ts.

const TODAY = '2026-12-18';

describe('parseSupplementBody', () => {
  test('trims, turns blank optional text into null, and defaults the start to today', () => {
    expect(parseSupplementBody({ product: '  creatine ', batch_number: '  ', dose_text: ' as on the label ', note: '' }, TODAY))
      .toEqual({
        ok: true,
        correctsUseId: null,
        values: {
          product: 'creatine', batch_number: null, started_on: TODAY, ended_on: null, dose_text: 'as on the label',
          timing: null, note: null, long_road_pick: null,
        },
      });
  });

  test('a blank or whitespace-only product is refused, as is a missing or non-text one', () => {
    for (const product of ['', '   ', '\n\t ', undefined, null, 5, {}]) {
      expect(parseSupplementBody({ product }, TODAY).ok).toBe(false);
    }
  });

  test('counts characters, not UTF-16 units, at the limits', () => {
    expect(parseSupplementBody({ product: '🏋'.repeat(120) }, TODAY).ok).toBe(true);
    expect(parseSupplementBody({ product: '🏋'.repeat(121) }, TODAY).ok).toBe(false);
    expect(parseSupplementBody({ product: 'a', batch_number: 'b'.repeat(80) }, TODAY).ok).toBe(true);
    expect(parseSupplementBody({ product: 'a', batch_number: 'b'.repeat(81) }, TODAY).ok).toBe(false);
  });

  test('keeps a dose as the words it was written in: nothing is parsed, summed or compared', () => {
    const parsed = parseSupplementBody({ product: 'a', dose_text: '5 g per kg, 3 x daily' }, TODAY);
    expect(parsed.ok && parsed.values.dose_text).toBe('5 g per kg, 3 x daily');
    expect(parseSupplementBody({ product: 'a', dose_text: 5 }, TODAY).ok).toBe(false);
  });

  test('dates must be real days and the end may not be before the start; timing is one of four words', () => {
    expect(parseSupplementBody({ product: 'a', started_on: '2026-02-30' }, TODAY).ok).toBe(false);
    expect(parseSupplementBody({ product: 'a', started_on: '12/01/2026' }, TODAY).ok).toBe(false);
    expect(parseSupplementBody({ product: 'a', started_on: '2026-12-05', ended_on: '2026-12-04' }, TODAY).ok).toBe(false);
    expect(parseSupplementBody({ product: 'a', started_on: '2026-12-05', ended_on: '2026-12-05' }, TODAY).ok).toBe(true);
    // Only an end is sent: it is checked against today's default start.
    expect(parseSupplementBody({ product: 'a', ended_on: '2026-12-17' }, TODAY).ok).toBe(false);
    for (const timing of ['before', 'during', 'after', 'other']) {
      expect(parseSupplementBody({ product: 'a', timing }, TODAY).ok).toBe(true);
    }
    expect(parseSupplementBody({ product: 'a', timing: 'with lunch' }, TODAY).ok).toBe(false);
  });

  test('a correction names the entry it replaces; an id that is not text is refused; athlete and gym keys are ignored', () => {
    const parsed = parseSupplementBody({ product: 'a', corrects_use_id: ' u1 ', athlete_id: 'x', organization_id: 'y' }, TODAY);
    expect(parsed.ok && parsed.correctsUseId).toBe('u1');
    expect(parsed.ok && Object.keys(parsed.values).sort()).toEqual([
      'batch_number', 'dose_text', 'ended_on', 'long_road_pick', 'note', 'product', 'started_on', 'timing',
    ]);
    expect(parseSupplementBody({ product: 'a', corrects_use_id: 7 }, TODAY).ok).toBe(false);
    expect(parseSupplementBody({ product: 'a', corrects_use_id: '' }, TODAY).ok).toBe(false);
  });

  test('refuses a body that is not an object, and a null character anywhere', () => {
    for (const body of [null, [], 'text', 7, undefined]) expect(parseSupplementBody(body, TODAY).ok).toBe(false);
    expect(parseSupplementBody({ product: 'a', note: 'x\u0000y' }, TODAY).ok).toBe(false);
  });
});

describe('parseIntakeBody', () => {
  test('trims and turns blank text into null; the coach note keeps its own longer limit', () => {
    const parsed = parseIntakeBody({ intake_before: ' oats ', intake_during: '  ', body_mass_coach_note: ` ${'n'.repeat(300)} ` });
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.values).toEqual({
        intake_before: 'oats', intake_during: null, intake_after: null, hydration_note: null, tolerance_note: null,
        body_mass_coach_note: 'n'.repeat(300),
      });
      expect(parsed.correctsIntakeId).toBeNull();
    }
    expect(parseIntakeBody({ intake_before: 'x'.repeat(201) }).ok).toBe(false);
    expect(parseIntakeBody({ body_mass_coach_note: 'x'.repeat(301) }).ok).toBe(false);
  });

  test('a first row with nothing in it is refused; a correction may clear every field', () => {
    expect(parseIntakeBody({}).ok).toBe(false);
    expect(parseIntakeBody({ intake_before: '   ', hydration_note: '' }).ok).toBe(false);
    const cleared = parseIntakeBody({ corrects_intake_id: 'i1' });
    expect(cleared.ok && cleared.correctsIntakeId).toBe('i1');
  });

  test('the day is never taken from the body, and neither are the athlete or the gym', () => {
    const parsed = parseIntakeBody({ intake_before: 'a', logged_on: '2000-01-01', athlete_id: 'x', organization_id: 'y' });
    expect(parsed.ok && Object.keys(parsed.values).sort()).toEqual([
      'body_mass_coach_note', 'hydration_note', 'intake_after', 'intake_before', 'intake_during', 'tolerance_note',
    ]);
  });

  test('refuses a body that is not an object, a non-text note, and a null character', () => {
    for (const body of [null, [], 'text', 7, undefined]) expect(parseIntakeBody(body).ok).toBe(false);
    expect(parseIntakeBody({ intake_before: 5 }).ok).toBe(false);
    expect(parseIntakeBody({ intake_before: 'a\u0000' }).ok).toBe(false);
  });
});

describe('the module is a words-only, append-only log', () => {
  const source = fs.readFileSync(path.join(__dirname, 'athleteNutritionLogs.ts'), 'utf8');
  const code = source
    .split('\n')
    .filter((line) => !line.trim().startsWith('*') && !line.trim().startsWith('//') && !line.trim().startsWith('/**'))
    .join('\n');

  test('no UPDATE of a log row and no DELETE in the source: a correction is a new row', () => {
    expect(code).not.toMatch(/\bupdate\s+pilot\.athlete_(supplement_uses|intake_logs)\b/i);
    expect(code).not.toMatch(/\bdelete\s+from\b/i);
    expect(code).not.toMatch(/\btruncate\b/i);
    expect(code).not.toMatch(/\bon\s+conflict\b/i);
  });

  test('it imports no library, dose, calculation, readiness or formula code and reads no Long Road table', () => {
    const imports = code.split('\n').filter((line) => /^\s*(import|export)\b.*from\b/.test(line) || /^\s*from\s+'/.test(line));
    for (const line of imports) {
      expect(line).not.toMatch(/pathway|longRoad|long_road|formula|readiness|hold|calculat|engine|dose/i);
    }
    expect(code).not.toMatch(/pathway_stage_defaults|supplement_evidence_information|supplement_anti_doping/);
    expect(code).not.toMatch(/\b(Math\.(round|floor|ceil)|parseFloat\(|parseInt\(|Number\()/);
  });

  test('every write is audited with ids only and kept off the SHADOW feed', () => {
    expect((code.match(/writePilotAuditEvent\(/g) ?? []).length).toBe(2);
    expect((code.match(/shadow_mirror: false/g) ?? []).length).toBe(2);
    expect(code).not.toMatch(/details:\s*\{[^}]*(product|intake_before|note|dose|batch)/);
  });
});
