import fs from 'node:fs';
import path from 'node:path';

import { readCsv } from './contentImport/csv';

// DRILLTEXT (Jason 2026-12-03 "A" = strip it and leave blanks; PLAN docs/content-review/drilltext/PLAN.md).
// The generic text that was copied across the reference drills stays out of the committed files:
//   1. the five generic stop lines (scope 'universal' on 119 drills);
//   2. the one common_errors / corrections text shared by the 131 DOC-123 drills;
//   3. any correction_path that quotes a removed line or cites a stop rule that no longer exists.
// A drill left with no stop rule of its own is named in seed_drill_empty_children.csv, so a load
// writes it with zero rows instead of copying the stored ones back (specs/drills.ts).

const DIR = path.resolve(__dirname, '../../../seed-data/drill-library');
type Row = Record<string, string>;

function load(file: string): Row[] {
  const table = readCsv(fs.readFileSync(path.join(DIR, file), 'utf8'));
  expect(table.problems).toEqual([]);
  return table.records.map(({ cells }) => Object.fromEntries(table.header.map((name, i) => [name, cells[i] ?? ''])));
}

const GENERIC = [
  'Stop when fatigue breaks decision quality and the room is no longer learning the right lesson.',
  'Stop when chasing replaces positioning.',
  'Stop when the athlete is practicing the exact failure pattern the drill was meant to remove.',
  'Stop when coaching language becomes too long to be usable.',
  'Stop when assistant coaches cannot identify what the drill is for.',
];
const SHARED_COMMON_ERRORS = 'Sacrifice position for speed; Skip the set-check sequence; Demonstrate inconsistent breathing patterns';
const SHARED_CORRECTIONS = 'Coaches should intervene before poor patterns become habitual, using brief verbal cues rather than extended explanations during active drilling.';

const library = load('seed_drill_library.csv');
const stops = load('seed_drill_stop_rules.csv');
const manifest = load('seed_drill_empty_children.csv');
const stopsOf = new Map<string, Row[]>();
for (const rule of stops) stopsOf.set(rule.drill_id, [...(stopsOf.get(rule.drill_id) ?? []), rule]);

describe('the copied generic drill text is stripped (DRILLTEXT)', () => {
  it('no stop rule row carries one of the five generic lines as a legacy universal rule', () => {
    expect(stops.filter((rule) => GENERIC.includes(rule.condition_text) && rule.scope === 'universal')).toEqual([]);
  });

  it('the one drill-specific copy of the fatigue line stays (a drill\'s own rule, kept by Overwatch ruling)', () => {
    const left = stops.filter((rule) => GENERIC.includes(rule.condition_text));
    expect(left.map((rule) => [rule.scope, rule.ordinal])).toEqual([['drill_specific', '2']]);
  });

  it('no drill still has the DOC-123 shared common_errors or corrections text', () => {
    expect(library.filter((drill) => drill.common_errors === SHARED_COMMON_ERRORS).map((drill) => drill.name)).toEqual([]);
    expect(library.filter((drill) => drill.corrections === SHARED_CORRECTIONS).map((drill) => drill.name)).toEqual([]);
    // + 68: lane N72 batch 3's drills (2026-12-17).
    // + 77: lane N72 batch 2's drills (2026-12-17).
    // + 12: lane BT-1's drills (2026-12-17; App Overwatch's answer A on BT-1).
    // + 28: lane CAMP-1's drills (2026-12-17; App Overwatch's answer A on CAMP-1).
    expect(library).toHaveLength(583 + 68 + 77 + 12 + 28);
  });

  it('each drill\'s stop rule ordinals are 1..n', () => {
    for (const [drill, rules] of stopsOf) {
      const ordinals = rules.map((rule) => Number(rule.ordinal)).sort((a, b) => a - b);
      expect({ drill, ordinals }).toEqual({ drill, ordinals: ordinals.map((_, i) => i + 1) });
    }
  });

  it('no correction_path quotes a removed line, and every "stop rule N" it cites is a rule the drill has', () => {
    for (const drill of library) {
      const own = stopsOf.get(drill.drill_id) ?? [];
      const ordinals = new Set(own.map((rule) => rule.ordinal));
      for (const line of GENERIC) {
        const quoted = drill.correction_path.includes(line.replace(/\.$/, ''));
        const stillHas = own.some((rule) => rule.condition_text === line);
        expect({ drill: drill.name, line, ok: !quoted || stillHas }).toEqual({ drill: drill.name, line, ok: true });
      }
      for (const [, number] of drill.correction_path.matchAll(/stop rule (\d+)/g)) {
        expect({ drill: drill.name, number, exists: ordinals.has(number) }).toEqual({ drill: drill.name, number, exists: true });
      }
    }
  });

  it('a cited number belongs to the rule whose words precede it, and the row counts are what the strip leaves', () => {
    // + 1: lane DRILLCUES-5's stop rule 2 on Technique Hold Under Volume (OD-2026-12-03-019 ruling 3).
    // + 68: lane N72 batch 3 (2026-12-17), one stop rule for each of its 68 drills.
    // + 77: lane N72 batch 2 (2026-12-17), one stop rule for each of its 77 drills.
    // + 12: lane BT-1 (2026-12-17; App Overwatch's answer A on BT-1), one stop rule for each of its 12 drills.
    // + 28: lane CAMP-1 (2026-12-17; App Overwatch's answer A on CAMP-1), the stop rules of its 28 drills.
    expect(stops).toHaveLength(1680 - 595 + 1 + 68 + 77 + 12 + 28);
    for (const drill of library) {
      const own = stopsOf.get(drill.drill_id) ?? [];
      for (const [, text, number] of drill.correction_path.matchAll(/(?:^|[:.] )([^.\n]*?) \(stop rule (\d+)\)\./g)) {
        const rule = own.find((candidate) => candidate.condition_text.replace(/\.$/, '') === text);
        if (rule) expect({ drill: drill.name, text, number }).toEqual({ drill: drill.name, text, number: rule.ordinal });
      }
      expect({ drill: drill.name, emptyStopLine: /^\d+\. (Stop first|Still not fixed): ?$/m.test(drill.correction_path) }).toEqual({ drill: drill.name, emptyStopLine: false });
    }
  });

  it('a drill with no stop rule row is named empty in seed_drill_empty_children.csv, and only those are', () => {
    const empty = library.filter((drill) => (stopsOf.get(drill.drill_id) ?? []).length === 0).map((drill) => drill.drill_id).sort();
    const named = manifest.filter((row) => row.child_file === 'seed_drill_stop_rules.csv').map((row) => row.drill_id).sort();
    expect(named).toEqual(empty);
    expect(empty).toHaveLength(56);
    expect(manifest).toHaveLength(56);
  });

  it('the universal rules are the approved injury stop and the approved contact line, exactly', () => {
    const universal = load('seed_universal_stop_rules.csv');
    expect(universal.map((row) => [row.ordinal, row.condition_text, row.rule_kind, row.applies_to_contact_levels])).toEqual([
      ['1', 'Stop the drill for any injury.', 'safety', ''],
      // Jason, 2026-12-26: approved wording, shown once for contact work instead of on every card.
      ['2', 'Contact: a registered coach supervises. Anyone can call stop, and everyone stops at once. Any sign of a head injury ends training for the day.', 'safety', 'light_technical|conditioned|controlled_sparring|open_sparring'],
    ]);
  });
});
