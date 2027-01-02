import fs from 'node:fs';
import path from 'node:path';

import { adoptionReadiness } from '../../lib/drillAdoptionReadiness';
import { breaksCueRule, isConditioningLabel } from '../../lib/drillCueRule';
import { readCsv } from './contentImport/csv';
import { MINT } from './contentImport/ids';
import { drillFieldDrafts } from './drillLibraryV3';

// Lane DRILLCUES-5 (App build lane brief, 2026-12-14; OD-2026-12-14-007 item 1, an AI decision for
// the owner's end review under OD-2026-12-11-005). Five boxing drills had no coaching cue, so the cue
// rule (OD-2026-10-06-026 ruling 2, src/lib/drillCueRule.ts) kept every workout that uses them from
// being issued. Pinned here, from the committed CSVs alone:
//
//   1. Each of the five carries exactly the brief's cues, word for word and in its order, with the
//      importer's own ids (contentImport/ids.ts MINT.cue), and passes the cue rule and adoption
//      readiness with the floor test taken as met (the inputs issuing uses).
//   2. Every cue says what it is in its own source_ref: an AI draft or PPBF's own coaching standard,
//      and in every case "not tested on the floor". Nothing reads as approved or floor-tested
//      (OD-2026-10-06-026 ruling 3: only a coach marks floor-tested). The drill's field_labels mark
//      the cues field as an AI draft, so the drill screen shows the mark (drillLibraryV3.ts
//      drillFieldDrafts), never "not a draft".
//   3. Technique Hold Under Volume takes the owner's own pick (OD-2026-12-03-019 ruling 3): two cues
//      and the stop rule, as ordinal 2 after its re-warm rule.
//   4. The two drills a coach writes for (Single-Arm Adaptation, Sensory-Adapted Cue Drill) still have
//      no cue: this lane does not write theirs.

const LIBRARY_DIR = path.resolve(__dirname, '../../../seed-data/drill-library');

type Row = Record<string, string>;

function rows(file: string): Row[] {
  const table = readCsv(fs.readFileSync(path.join(LIBRARY_DIR, file), 'utf8'));
  expect(table.problems).toEqual([]);
  return table.records.map(({ cells }) => Object.fromEntries(table.header.map((name, i) => [name, cells[i] ?? ''])));
}

const library = rows('seed_drill_library.csv');
const scales = rows('seed_drill_scale_levels.csv');
const stops = rows('seed_drill_stop_rules.csv');
const cues = rows('seed_drill_cues.csv');
// The gym's stored-once rules, as the issue sweep reads them (committedTemplateIssueSweep.test.ts universalFor).
const universal = rows('seed_universal_stop_rules.csv');
const universalFor = (contactLevel: string) => universal
  .map((rule) => ({ applies_to_contact_levels: rule.applies_to_contact_levels.split('|').filter(Boolean) }))
  .filter((rule) => rule.applies_to_contact_levels.length === 0 || rule.applies_to_contact_levels.includes(contactLevel));
const of = (table: Row[], drillId: string) => table.filter((row) => row.drill_id === drillId);

const HOLD = 'drl_b755caac79e37e';
const STANDARD = 'Guard returns after every punch.';

/** The brief's table, word for word, in its order. */
const CUES: Record<string, string[]> = {
  drl_3c2aad1eb8baa9: ['Say the purpose first', 'Throw what you said', 'Fist and wrist in line', 'Yes or no: did you do it?'],
  drl_111f0a8ae15fc3: ['Hands up, loose, wait', 'Go on the call, not before', 'Load, strike, bring it back', 'Reset the guard'],
  drl_0ffe13585e6bdc: ['Opposite stance: lead foot outside theirs', 'Hands back before feet', 'Jab to stop the walk-in', 'Angle off, not straight back'],
  [HOLD]: [STANDARD, 'Land the last one like the first.'],
  drl_c11293701ebdec: ['Same steps, hand on the support', 'Weight over the base foot', 'Use the support you need', 'Keep the rhythm'],
};
const NAMES: Record<string, string> = {
  drl_3c2aad1eb8baa9: 'Bag Work With Stated Purpose',
  drl_111f0a8ae15fc3: 'Pad Round With Called Sequences',
  drl_0ffe13585e6bdc: 'Outside Control',
  [HOLD]: 'Technique Hold Under Volume',
  drl_c11293701ebdec: 'Support-Assisted Footwork',
};
const FIVE = Object.keys(CUES);
const COACH_WRITES = ['drl_47df49e2316ef0', 'drl_06673587c434a7'];

const NOT_ON_FLOOR = 'not tested on the floor';
const AI_DRAFT = /^AI draft, lane DRILLCUES-5, no source passage; /;
const LAND_EVIDENCE = 'Cue wording is coaching craft. Evidence attaches to the cue CLASS; external focus is CONTESTED (CT-01). '
  + 'Boxing and kickboxing, 15 competitive athletes: external-focus instructions gave faster, harder maximal punches in one '
  + 'acute study. Retention and form late in the work were not reported (PMID 27088370).';

describe('lane DRILLCUES-5: five drills get their first cues', () => {
  it('names the five drills the brief names, each a non-conditioning boxing drill', () => {
    for (const id of FIVE) {
      const drill = library.find((row) => row.drill_id === id);
      expect({ id, name: drill?.name, discipline: drill?.discipline, conditioning: isConditioningLabel(drill?.discipline) })
        .toEqual({ id, name: NAMES[id], discipline: 'boxing', conditioning: false });
    }
  });

  it("carries the brief's cues word for word, in order, under the importer's own ids", () => {
    for (const id of FIVE) {
      expect({ id, cues: of(cues, id).map((cue) => cue.cue_text) }).toEqual({ id, cues: CUES[id] });
      for (const cue of of(cues, id)) expect({ text: cue.cue_text, id: cue.cue_id }).toEqual({ text: cue.cue_text, id: MINT.cue(id, cue.cue_text) });
    }
  });

  it('passes the cue rule and adoption readiness with the floor test taken as met (a contact-none drill may rest on a universal stop rule)', () => {
    for (const id of FIVE) {
      const row = library.find((candidate) => candidate.drill_id === id) as Row;
      expect({ id, breaks: breaksCueRule({ conditioning: false, cues: of(cues, id).map((cue) => cue.cue_text) }) }).toEqual({ id, breaks: false });
      const readiness = adoptionReadiness({
        active: row.active.toLowerCase() === 'true',
        superseded_at: row.superseded_at || null,
        name: row.name,
        purpose: row.purpose,
        discipline: row.discipline,
        category: row.category,
        difficulty: row.difficulty,
        standard_setup: row.standard_setup,
        execution: row.execution,
        what_good_looks_like: row.what_good_looks_like,
        scale_levels: of(scales, id).map((level) => ({
          scale_level: level.scale_level,
          is_starting_point: level.is_starting_point.toLowerCase() === 'true',
        })),
        stop_rules: of(stops, id),
        contact_level: row.contact_level,
        universal_stop_rules: universalFor(row.contact_level),
        cues: of(cues, id).map((cue) => ({ cue_text: cue.cue_text })),
        field_provenance: row.field_provenance,
        floor_tested_by_this_gym: true,
      });
      expect({ id, missing: readiness.missing }).toEqual({ id, missing: [] });
    }
  });

  it('labels every cue as an AI draft or as the PPBF standard, never as approved or floor-tested', () => {
    for (const id of FIVE) {
      for (const cue of of(cues, id)) {
        const where = `${id} "${cue.cue_text}"`;
        expect({ where, notOnFloor: cue.source_ref.endsWith(NOT_ON_FLOOR) }).toEqual({ where, notOnFloor: true });
        expect({ where, approved: /approved|floor-tested|validated|Jason \d{4}/i.test(cue.source_ref) }).toEqual({ where, approved: false });
        expect({ where, family: cue.cue_family }).toEqual({ where, family: '' });
        if (id === HOLD && cue.cue_text === STANDARD) {
          // PPBF's own standard, already on 19 drills; the source 12 of them carry, plus where it was picked.
          expect(cue).toMatchObject({ focus_type: 'unspecified', evidence_note: '' });
          expect(cue.source_ref).toBe('DOC-151 Technical Block coaching standard (all 48 sessions); picked for this drill under OD-2026-12-03-019, not tested on the floor');
        } else if (id === HOLD) {
          expect(cue).toMatchObject({ focus_type: 'external', evidence_note: LAND_EVIDENCE });
          expect(cue.source_ref).toMatch(AI_DRAFT);
        } else {
          expect(cue).toMatchObject({ focus_type: 'unspecified', evidence_note: '' });
          expect(cue.source_ref).toMatch(AI_DRAFT);
        }
      }
    }
  });

  it("marks the cues field as an AI draft on each drill's own labels, so the drill screen shows the mark", () => {
    for (const id of FIVE) {
      const row = library.find((candidate) => candidate.drill_id === id) as Row;
      const labels = JSON.parse(row.field_labels) as Record<string, Record<string, unknown>>;
      expect({ id, cues: drillFieldDrafts(labels).cues }).toEqual({ id, cues: true });
      // One label per cue the drill has, and none for a cue it does not have.
      const parts = Object.keys(labels.cues).filter((key) => key.startsWith('cue_')).sort();
      expect({ id, parts }).toEqual({ id, parts: of(cues, id).map((cue) => cue.cue_id).sort() });
      for (const part of parts) {
        const label = labels.cues[part] as { status: string; draft?: string };
        const standard = id === HOLD && of(cues, id).find((cue) => cue.cue_id === part)?.cue_text === STANDARD;
        // The PPBF standard is quoted from DOC-151, as on the drills that already carry it; every other cue is UNVERIFIED.
        expect({ id, part, status: label.status }).toEqual({ id, part, status: standard ? 'OBSERVED' : 'UNVERIFIED' });
        if (standard) expect(label.draft).toBeUndefined();
      }
    }
  });

  it("gives Technique Hold Under Volume the owner's stop rule as ordinal 2, after its re-warm rule, cited by its own text", () => {
    const own = of(stops, HOLD);
    expect(own.map((rule) => [rule.ordinal, rule.scope, rule.rule_kind])).toEqual([
      ['1', 'universal', 'warmup_decay'],
      ['2', 'drill_specific', 'technique_degradation'],
    ]);
    expect(own[1]).toMatchObject({
      stop_rule_id: MINT.stopRule(HOLD, '2'),
      condition_text: 'Stop the drill when form breaks sooner each bout and the rest between bouts no longer brings it back; go back to level A.',
    });
    const drill = library.find((row) => row.drill_id === HOLD) as Row;
    expect(drill.correction_path.split('\n')[0]).toContain('go back to level A (stop rule 2).');
    expect(drillFieldDrafts(JSON.parse(drill.field_labels)).stop_rules).toBe(true);
  });

  it('leaves the two drills a coach writes for without a cue', () => {
    for (const id of COACH_WRITES) expect({ id, cues: of(cues, id).length }).toEqual({ id, cues: 0 });
  });
});
