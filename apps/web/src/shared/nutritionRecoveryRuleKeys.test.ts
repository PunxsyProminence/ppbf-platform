import fs from 'node:fs';
import path from 'node:path';

import { isRuleKey, RULE_KEYS, RULE_NEEDS, RULE_WINDOW_DAYS } from './nutritionRecoveryRuleKeys';

describe('the nutrition and recovery rule keys', () => {
  it('are lower-case words and underscores, the shape the settings tables check, and never the bare word energy', () => {
    for (const key of RULE_KEYS) {
      expect(key).toMatch(/^[a-z][a-z0-9_]{2,59}$/);
      expect(key).not.toBe('energy');
    }
    expect(new Set(RULE_KEYS).size).toBe(RULE_KEYS.length);
    expect(RULE_KEYS).toHaveLength(13);
  });

  it('every key says what it needs, and only the intake, sleep and coach-band rules need anything', () => {
    expect(Object.keys(RULE_NEEDS).sort()).toEqual([...RULE_KEYS].sort());
    const needing = RULE_KEYS.filter((key) => RULE_NEEDS[key].threshold || RULE_NEEDS[key].minDays).sort();
    expect(needing).toEqual([
      'checkin_energy_scale_band', 'checkin_fatigue_band', 'checkin_soreness_band', 'intake_kcal_above_target', 'intake_kcal_below_target',
      'intake_protein_above_target', 'intake_protein_below_target', 'session_quality_band', 'sleep_below_target',
    ]);
    for (const key of RULE_KEYS) expect(RULE_NEEDS[key].threshold && RULE_NEEDS[key].minDays).toBe(false);
  });

  it('the window the day-count rules look at is the plan\'s proposed 7 days', () => {
    expect(RULE_WINDOW_DAYS).toBe(7);
  });

  it('no parent or athlete file names an overage key (build item 25, D16: off any parent list until Question 4 is answered)', () => {
    const root = path.resolve(__dirname, '../..');
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) { if (entry.name !== 'node_modules' && entry.name !== '.next') walk(full); }
        else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) files.push(full);
      }
    };
    for (const dir of ['app', 'components', 'src']) walk(path.join(root, dir));
    const naming = files.filter((file) => /intake_(?:kcal|protein)_above_target/.test(fs.readFileSync(file, 'utf8'))).map((file) => path.relative(root, file).split(path.sep).join('/'));
    // The key list and the engine only. A parent allowlist (parentNutritionAlerts.ts, not built yet) or any screen that names one fails here.
    expect(naming.sort()).toEqual(['src/server/pilot/nutritionRecoveryRuleEngine.ts', 'src/shared/nutritionRecoveryRuleKeys.ts']);
  });

  it('accepts only the listed keys', () => {
    expect(isRuleKey('sleep_below_target')).toBe(true);
    for (const bad of ['energy', 'Sleep_below_target', 'sleep below target', '', null, undefined, 5, 'toString']) expect(isRuleKey(bad)).toBe(false);
  });
});
