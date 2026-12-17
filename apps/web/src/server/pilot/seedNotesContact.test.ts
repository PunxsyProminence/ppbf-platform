// SEEDNOTES-1: four corrections to the committed workout and drill seed rows,
// read here from the committed CSVs through the content-import core's own
// parser (the same parse the importer and the issue sweep use).
//
// 1. No committed workout step states less contact than its drill, except
//    one the owner ruled on: step 8 of wtp_bc964fe230d8f3 ("vs. pressure
//    fighter"), the LR-061 corner escape. D-OQ61 links that line to
//    drl_d54f831b93ec55 (Corner Escape) and D-OQ63 gives the corner escape
//    none (D-PK23, drill by drill); the drill row reads light_technical, the
//    careful way round (App Overwatch on #2753, 2026-12-14). The exception list
//    is exact: a second step below its drill fails, and so does an exception
//    that is no longer needed.
//    App Overwatch, 2026-12-17, CAMP-1, refined #2753's rule: a step that names
//    a scale level and states that level's own contact_level (read from
//    seed_drill_scale_levels.csv) states the truth, so it may sit below its
//    drill. A step with no scale level is held to its drill's contact, and
//    the owner-ruled list stays the corner escape alone.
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
const scaleLevels = committedFile('drill-library', 'seed_drill_scale_levels.csv').rows.map(({ values }) => values);
/** Each drill's scale level -> that level's own contact_level. */
const levelContact = new Map(scaleLevels.map((level) => [`${level.drill_id} ${level.scale_level}`, level.contact_level]));
/** A step that names a scale level and states that level's own contact (App Overwatch, 2026-12-17, CAMP-1). */
const statesItsLevel = (step: Record<string, string>) => step.scale_level !== '' && levelContact.get(`${step.drill_id} ${step.scale_level}`) === step.contact_level;

type Label = { basis?: string; draft?: string; sources?: string[]; status?: string };
const labels = (raw: string): Record<string, Label> => (raw ? JSON.parse(raw) : {});

/** Steps below their drill that the owner ruled on: item id -> the rulings. */
const BELOW_DRILL_BY_RULING: Record<string, string> = {
  wti_8c6000f09b2bae: 'D-OQ61 (the LR-061 corner escape is drl_d54f831b93ec55); D-OQ63 (the corner escape: none)',
};

function belowDrill(steps: readonly Record<string, string>[]) {
  return steps
    .filter((step) => step.drill_id)
    .filter((step) => LADDER.indexOf(step.contact_level) < LADDER.indexOf(drillById.get(step.drill_id)!.contact_level))
    .filter((step) => !statesItsLevel(step))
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

  it('holds exactly the one owner-ruled step below its drill', () => {
    expect(belowDrill(items)).toEqual(Object.keys(BELOW_DRILL_BY_RULING));
    const step = items.find((candidate) => candidate.item_id === 'wti_8c6000f09b2bae')!;
    expect({ template: step.template_id, ordinal: step.ordinal, drill: step.drill_id, level: step.contact_level })
      .toEqual({ template: 'wtp_bc964fe230d8f3', ordinal: '8', drill: 'drl_d54f831b93ec55', level: 'none' });
    const label = labels(templates.find((row) => row.template_id === 'wtp_bc964fe230d8f3')!.field_labels)['items.contact_level'];
    expect(label.sources).toEqual(expect.arrayContaining(['Jason 2026-10-31 (D-OQ63)']));
  });

  it('would name a second step put below its drill, and an exception no longer needed (negative controls)', () => {
    const other = items.find((step) => step.item_id !== 'wti_8c6000f09b2bae' && step.drill_id && step.contact_level !== 'none'
      && step.contact_level === drillById.get(step.drill_id)!.contact_level)!;
    // With no scale level, so the level rule cannot excuse it (App Overwatch's condition 3c, 2026-12-17).
    const lowered = items.map((step) => (step.item_id === other.item_id ? { ...step, contact_level: 'none', scale_level: '' } : step));
    expect(belowDrill(lowered)).not.toEqual(Object.keys(BELOW_DRILL_BY_RULING));
    expect(belowDrill(lowered)).toContain(other.item_id);
    const raised = items.map((step) => (step.item_id === 'wti_8c6000f09b2bae' ? { ...step, contact_level: 'light_technical' } : step));
    expect(belowDrill(raised)).toEqual([]);
  });

  it('lets a step sit below its drill only at its own scale level\'s contact, and names it once that no longer holds (App Overwatch, 2026-12-17, CAMP-1)', () => {
    // Lane CAMP-1's weigh-in day, 2 days out: step 1 runs the Phase 1 warm-up at level A, whose own row is contact none
    // (levels B and C are light_technical, the drill's own level).
    const weighIn = items.find((step) => step.template_id === 'wtp_b60f8ac7591265' && step.ordinal === '1')!;
    expect({ drill: weighIn.drill_id, level: weighIn.scale_level, contact: weighIn.contact_level, drillContact: drillById.get(weighIn.drill_id)!.contact_level })
      .toEqual({ drill: 'drl_6d21ac893974ec', level: 'A', contact: 'none', drillContact: 'light_technical' });
    expect(['A', 'B', 'C'].map((level) => levelContact.get(`drl_6d21ac893974ec ${level}`))).toEqual(['none', 'light_technical', 'light_technical']);
    expect(belowDrill(items)).not.toContain(weighIn.item_id);
    // Negative controls (App Overwatch's conditions 3a and 3b): the same step claiming level B at none, and the same step
    // with no scale level, are each named below their drill.
    const asLevelB = items.map((step) => (step.item_id === weighIn.item_id ? { ...step, scale_level: 'B' } : step));
    expect(belowDrill(asLevelB)).toEqual([...Object.keys(BELOW_DRILL_BY_RULING), weighIn.item_id]);
    const noLevel = items.map((step) => (step.item_id === weighIn.item_id ? { ...step, scale_level: '' } : step));
    expect(belowDrill(noLevel)).toEqual([...Object.keys(BELOW_DRILL_BY_RULING), weighIn.item_id]);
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
