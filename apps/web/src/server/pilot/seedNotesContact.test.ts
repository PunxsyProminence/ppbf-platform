// SEEDNOTES-1: four corrections to the committed workout and drill seed rows,
// read here from the committed CSVs through the content-import core's own
// parser (the same parse the importer and the issue sweep use).
//
// 1. No committed workout step states less contact than its drill. Step 8 of
//    wtp_bc964fe230d8f3 ("vs. pressure fighter", Corner Escape) was the one
//    step of the committed set below its drill; it now holds the drill's
//    level. The workout already holds controlled sparring at step 6, so the
//    issue's contact checks read the same before and after: the medical
//    restriction gate (workoutIssues.ts recordWorkoutIssue, isGatedContactLevel)
//    and the session-level contact label (sessionScriptAuthoring.ts
//    contactStructure).
// 2. "not create more of it": every drill holding it notes in its label that
//    the source reads "not create more it".
// 3. drl_f9bd51a246ea63 what_good_looks_like is no longer marked as read word
//    for word from LR-046.
// 4. The CONTENT-1 pilot workouts' draft mark names OD-2026-12-11-005.

import fs from 'node:fs';
import path from 'node:path';

import { committedPath, datasetSpec } from './contentImport/specs';
import type { ParsedFile } from './contentImport/types';
import { parseFile } from './contentImport/validate';
import { VOCABULARIES } from './contentImport/vocabularies';
import { isGatedContactLevel } from './medicalRestrictions';
import { contactStructure } from './sessionScriptAuthoring';

const SEED_DATA = path.join(__dirname, '..', '..', '..', 'seed-data');

function committedFile(dataset: 'drill-library' | 'workout-templates', file: string): ParsedFile {
  const spec = datasetSpec(dataset).files.find((candidate) => candidate.file === file);
  if (!spec) throw new Error(`no spec for ${file}`);
  const relative = committedPath(spec);
  const { file: parsed, findings } = parseFile(relative, spec, fs.readFileSync(path.join(SEED_DATA, relative), 'utf8'));
  if (findings.length > 0) throw new Error(`${relative} did not parse: ${findings[0].message}`);
  return parsed;
}

const drills = committedFile('drill-library', 'seed_drill_library.csv').rows.map(({ values }) => values);
const templates = committedFile('workout-templates', 'seed_workout_templates.csv').rows.map(({ values }) => values);
const items = committedFile('workout-templates', 'seed_workout_template_items.csv').rows.map(({ values }) => values);
const drillById = new Map(drills.map((drill) => [drill.drill_id, drill]));
const LADDER: readonly string[] = VOCABULARIES.contact_level.values;

type Label = { basis?: string; draft?: string; sources?: string[]; status?: string };
const labels = (raw: string): Record<string, Label> => (raw ? JSON.parse(raw) : {});

function belowDrill(steps: readonly Record<string, string>[]) {
  return steps
    .filter((step) => step.drill_id)
    .filter((step) => LADDER.indexOf(step.contact_level) < LADDER.indexOf(drillById.get(step.drill_id)!.contact_level))
    .map((step) => step.item_id);
}

describe('no committed step states less contact than its drill', () => {
  it('reads every step level and every linked drill level from the contact ladder', () => {
    // Every step that names a drill names one in the committed library, so the
    // check below skips none of them.
    const linked = items.filter((step) => step.drill_id);
    expect(linked.filter((step) => !drillById.has(step.drill_id))).toEqual([]);
    expect(linked.length).toBeGreaterThan(400);
    for (const step of linked) {
      expect(LADDER).toContain(step.contact_level);
      expect(LADDER).toContain(drillById.get(step.drill_id)!.contact_level);
    }
  });

  it('holds no step below its drill', () => {
    expect(belowDrill(items)).toEqual([]);
  });

  it('would name a step put back below its drill (negative control)', () => {
    const lowered = items.map((step) => (step.item_id === 'wti_8c6000f09b2bae' ? { ...step, contact_level: 'none' } : step));
    expect(belowDrill(lowered)).toEqual(['wti_8c6000f09b2bae']);
  });
});

describe('wtp_bc964fe230d8f3 step 8 (Corner Escape) at its drill level', () => {
  const steps = items
    .filter((step) => step.template_id === 'wtp_bc964fe230d8f3')
    .sort((a, b) => Number(a.ordinal) - Number(b.ordinal));
  const asBefore = steps.map((step) => (step.item_id === 'wti_8c6000f09b2bae' ? { ...step, contact_level: 'none' } : step));

  it('holds light_technical at step 8, as drl_d54f831b93ec55 does, and controlled sparring at step 6', () => {
    const step8 = steps.find((step) => step.ordinal === '8')!;
    expect({ item: step8.item_id, drill: step8.drill_id, level: step8.contact_level })
      .toEqual({ item: 'wti_8c6000f09b2bae', drill: 'drl_d54f831b93ec55', level: 'light_technical' });
    expect(drillById.get('drl_d54f831b93ec55')!.contact_level).toBe('light_technical');
    expect(steps.find((step) => step.ordinal === '6')!.contact_level).toBe('controlled_sparring');
  });

  it('meets the medical restriction gate the same way as before', () => {
    expect(isGatedContactLevel('light_technical')).toBe(false);
    expect(asBefore.some((step) => isGatedContactLevel(step.contact_level))).toBe(true);
    expect(steps.some((step) => isGatedContactLevel(step.contact_level))).toBe(true);
  });

  it('reads the same session-level contact label as before', () => {
    const levels = (rows: readonly Record<string, string>[]) => rows.map((step) => ({ contact_level: step.contact_level }));
    expect(contactStructure(levels(asBefore))).toBe('contact');
    expect(contactStructure(levels(steps))).toBe('contact');
  });

  it('says in its label why step 8 is not the level D-OQ63 signed', () => {
    const template = templates.find((row) => row.template_id === 'wtp_bc964fe230d8f3')!;
    const label = labels(template.field_labels)['items.contact_level'];
    expect(label.status).toBe('INFERRED');
    expect(label.sources).toContain('Jason 2026-10-31 (D-OQ63)');
    expect(label.basis).toMatch(/^step 8 \(Corner Escape, drl_d54f831b93ec55\) raised from none to light_technical/);
  });
});

describe('drill text corrections are noted in their labels', () => {
  it('holds "not create more it" in no drill, and notes the added "of" in all 29 that read "not create more of it"', () => {
    expect(drills.filter((drill) => drill.what_good_looks_like.includes('not create more it'))).toEqual([]);
    const corrected = drills.filter((drill) => drill.what_good_looks_like.includes('not create more of it'));
    expect(corrected.map((drill) => drill.drill_id)).toContain('drl_b0963dc04e4e4b');
    expect(corrected).toHaveLength(29);
    for (const drill of corrected) {
      const label = labels(drill.field_labels).what_good_looks_like;
      expect({ id: drill.drill_id, status: label.status, sources: label.sources, basis: label.basis }).toEqual({
        id: drill.drill_id,
        status: 'OBSERVED',
        sources: ['DOC-027 (Punxsy Master Source Manual v1, Breathing and Composure Standard)'],
        basis: expect.stringMatching(/^the source reads "not create more it"; "of" added/),
      });
    }
  });

  it('marks the shortened uppercut sentence of drl_f9bd51a246ea63 as INFERRED from LR-046, saying what was taken out', () => {
    const drill = drillById.get('drl_f9bd51a246ea63')!;
    expect(drill.what_good_looks_like).not.toMatch(/through the target/);
    const label = labels(drill.field_labels).what_good_looks_like;
    expect(label.status).toBe('INFERRED');
    expect(label.sources).toEqual(['LR-046 (The Long Road, Part 3, 1.3 Technical priorities, Months 3-9)']);
    expect(label.basis).toMatch(/"through the target" taken out because this drill has no target/);
  });
});

describe('the CONTENT-1 pilot workouts name who approves their drafts', () => {
  const content1 = templates.filter((template) =>
    Object.values(labels(template.field_labels)).some((label) => label.draft?.startsWith('AI draft, lane CONTENT-1, 2026-12-11')));

  it('holds 32 workouts with the CONTENT-1 draft mark, each naming OD-2026-12-11-005 and none saying Jason approves first', () => {
    expect(content1).toHaveLength(32);
    for (const template of content1) {
      for (const label of Object.values(labels(template.field_labels))) {
        if (!label.draft?.includes('CONTENT-1')) continue;
        expect(label.draft).toBe(
          'AI draft, lane CONTENT-1, 2026-12-11 (OD-2026-12-11-005: AI approves it before it loads, and Jason reviews at the end of the build; OD-2026-11-15-011)',
        );
        expect(label.basis).toMatch(/not yet read by Jason/);
      }
    }
    expect(templates.filter((template) => template.field_labels.includes('Jason approves before it loads'))).toEqual([]);
  });
});
