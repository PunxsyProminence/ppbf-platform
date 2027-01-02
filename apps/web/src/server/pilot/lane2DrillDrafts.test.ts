import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { adoptionReadiness } from '../../lib/drillAdoptionReadiness';
import { readCsv } from './contentImport/csv';

// The lane-2 drill drafts (lane L2b; OD-2026-11-15-002, as changed by Jason's cards OW25-15,
// OW25-16 A and OW25-17 A: he skips the review of AI drafts; they load once the lane's two
// adversarial reviewers pass each review sheet).
//
// The lane-2 drills are the 256 frozen Backbone drills whose stage_keys is not exactly ["FT1"]
// (backbone-export-drill-library.mjs). Their blank purpose, target behaviour, difficulty, the one
// category, setup, steps, what good looks like, A/B/C scaling, own stop rules, the rule kinds of the
// 12 DOC-023/022 stop rules, and a cue for every non-conditioning drill without one were drafted by AI
// from the Backbone sources. Pinned here, from the committed CSVs alone:
//
//   1. Every lane-2 drill passes the adoption-readiness check with the floor test taken as met --
//      the inputs issuing uses. Withdrawn/superseded are database states, so the committed row is
//      read as a current version.
//   2. Every drafted field says so in field_labels: the L2b `draft` marker, status INFERRED (with
//      the source keys it was built from) or UNVERIFIED (no source), never OBSERVED or REPORTED.
//      Scale levels, stop rules, rule kinds and cues carry a label per level, rule or cue, and each
//      drafted stop rule its evidence tier (Backbone RULES sections 1 and 10). No approval source
//      is added (OW25-16 A): a "Jason <date> (OD-...)" source on a drafted label is refused.
//   3. Contact levels and requires_coach_authorization are as frozen (OD-2026-11-15-002 ruling 3;
//      OW25-01 A: false on all 73 sparring drills).

const DRAFT_MARK = 'AI draft, lane L2b, 2026-11-16 (OD-2026-11-15-002 ruling 2)';
const R7_DRAFT_MARK = 'AI draft, lane R7, 2026-11-30 (OD-2026-11-29-002 R7 Q1; OD-2026-11-15-011)';
// Slice 5 of SHADOW_IMPROVE_DESIGN section 10 drafts a skill_id on library drills, any lane's, one category per PR, with its own marker;
// skillFamilies.test.ts pins those cells.
const S5_SKILL_MARKS: readonly unknown[] = [
  'AI draft, lane ALGO-IMPROVE-S5-SKILLCODES, 2026-12-29 (SHADOW_IMPROVE_DESIGN section 10, slice 5; OD-2026-11-15-011)',
  'AI draft, lane ALGO-IMPROVE-S5B-FOOTWORK, 2026-12-30 (SHADOW_IMPROVE_DESIGN section 10, slice 5; OD-2026-11-15-011)',
  'AI draft, lane ALGO-IMPROVE-S5C-TECHNICAL, 2026-12-30 (SHADOW_IMPROVE_DESIGN section 10, slice 5; OD-2026-11-15-011)',
  'AI draft, lane ALGO-IMPROVE-S5D-TACTICAL, 2026-12-30 (SHADOW_IMPROVE_DESIGN section 10, slice 5; OD-2026-11-15-011)',
  'AI draft, lane ALGO-IMPROVE-S5E-DEFENSE, 2026-12-30 (SHADOW_IMPROVE_DESIGN section 10, slice 5; OD-2026-11-15-011)',
  'AI draft, lane ALGO-IMPROVE-S5F-REST, 2026-12-31 (SHADOW_IMPROVE_DESIGN section 10, slice 5; OD-2026-11-15-011)',
];
// Lane N72 batches 3 and 2 (2026-12-17; App Overwatch's answer A on #2833): 68 + 77 new drills with stage keys, so
// they are lane-2 drills here and meet every L2b shape rule in full. They carry N72's own draft mark on every drafted field.
const N72_DRILL_MARK = 'AI draft, lane N72 (written by ChatGPT, applied and checked by Claude), 2026-12-16 (OD-2026-11-19-030; OD-2026-11-20-001 OW27-09; OD-2026-11-15-011)';
const N72_PROVENANCE = 'COACHING-CRAFT DRAFT — no directly relevant research retrieved; REQUIRES FLOOR VALIDATION';
// Lane BT-1 (2026-12-17; App Overwatch's answer A on BT-1 and #2833): 12 new lane-2 drills meeting every L2b shape rule.
// Their own draft mark and drafted field counts are pinned apart from the frozen drills and lane N72.
const BT_DRILL_MARK = 'AI draft, lane BT, 2026-12-16 (OD-2026-11-19-030; OD-2026-11-20-001 OW27-09; OD-2026-09-18-001; BT-RULINGS-1 R12; OD-2026-11-15-011)';
// Lane CAMP-1 (2026-12-17; App Overwatch's answer A on CAMP-1 and #2833): 28 new lane-2 drills meeting every L2b shape rule,
// pinned apart in the same way as lane BT-1's.
const CAMP_DRILL_MARK = 'AI draft, camp lane, 2026-12-16 (OD-2026-11-19-030; OD-2026-11-20-001 OW27-09; OD-2026-09-18-001; BT-RULINGS-1 R12; CAMP-RULINGS-1 round 3)';
const APPROVAL = /^Jason \d{4}-\d{2}-\d{2} \(OD-/;
const LIBRARY_DIR = path.resolve(__dirname, '../../../seed-data/drill-library');
const PER_PART = new Set(['scale_levels', 'stop_rules', 'stop_rules.rule_kind', 'cues']);

type Row = Record<string, string>;
type Label = { status?: unknown; sources?: unknown; draft?: unknown; evidence_label?: unknown; [key: string]: unknown };

function rows(file: string): Row[] {
  const table = readCsv(fs.readFileSync(path.join(LIBRARY_DIR, file), 'utf8'));
  expect(table.problems).toEqual([]);
  return table.records.map(({ cells }) => Object.fromEntries(table.header.map((name, i) => [name, cells[i] ?? ''])));
}

const library = rows('seed_drill_library.csv');
const scales = rows('seed_drill_scale_levels.csv');
const stops = rows('seed_drill_stop_rules.csv');
const cues = rows('seed_drill_cues.csv');

const lane2 = library.filter((row) => row.stage_keys !== '' && row.stage_keys !== 'FT1');
const childrenOf = (table: Row[], drillId: string) => table.filter((row) => row.drill_id === drillId);
const labelsOf = (row: Row) => JSON.parse(row.field_labels) as Record<string, Label>;
const n72Ids = new Set(
  library
    .filter((row) => row.field_labels !== '' && Object.values(labelsOf(row)).some((label) => label?.draft === N72_DRILL_MARK))
    .map((row) => row.drill_id),
);
const btIds = new Set(
  library
    .filter((row) => row.field_labels !== '' && Object.values(labelsOf(row)).some((label) => label?.draft === BT_DRILL_MARK))
    .map((row) => row.drill_id),
);
const campIds = new Set(
  library
    .filter((row) => row.field_labels !== '' && Object.values(labelsOf(row)).some((label) => label?.draft === CAMP_DRILL_MARK))
    .map((row) => row.drill_id),
);

function checkLabel(where: string, label: Label | undefined, problems: string[]): void {
  if (!label || typeof label !== 'object') {
    problems.push(`${where}: no label`);
    return;
  }
  const sources = Array.isArray(label.sources) ? (label.sources as unknown[]) : null;
  if (!sources) {
    problems.push(`${where}: sources is not a list`);
    return;
  }
  if (sources.some((source) => typeof source !== 'string' || APPROVAL.test(source))) problems.push(`${where}: an approval source or a non-text source`);
  if (label.status === 'INFERRED') {
    if (sources.length === 0) problems.push(`${where}: INFERRED with no source`);
  } else if (label.status === 'UNVERIFIED') {
    if (sources.length > 0) problems.push(`${where}: UNVERIFIED with a source`);
  } else {
    problems.push(`${where}: a drafted field is ${JSON.stringify(label.status)} (INFERRED or UNVERIFIED only)`);
  }
}

describe('lane-2 drill drafts (lane L2b)', () => {
  it('finds the 256 frozen lane-2 drills with their contact levels as frozen, lane N72\'s 145, lane BT-1\'s 12 and lane CAMP-1\'s 28 as drafted, and no coach-authorization flag', () => {
    expect(lane2).toHaveLength(256 + 68 + 77 + 12 + 28);
    const tally = (list: Row[]) => {
      const contact: Record<string, number> = {};
      for (const row of list) contact[row.contact_level] = (contact[row.contact_level] ?? 0) + 1;
      return contact;
    };
    const frozen = lane2.filter((row) => !n72Ids.has(row.drill_id) && !btIds.has(row.drill_id) && !campIds.has(row.drill_id));
    expect(frozen).toHaveLength(256);
    expect(tally(frozen)).toEqual({ none: 150, light_technical: 33, controlled_sparring: 68, open_sparring: 5 });
    expect(new Set(frozen.map((row) => row.field_provenance))).toEqual(new Set(['Long Road practice', 'PPBF owner-authored']));
    const n72 = lane2.filter((row) => n72Ids.has(row.drill_id));
    expect(n72).toHaveLength(n72Ids.size);
    expect(n72).toHaveLength(68 + 77);
    expect(crypto.createHash('sha256').update(n72.map((row) => row.drill_id).sort().join('\n')).digest('hex').slice(0, 16)).toBe('15d22da4ad191bf9');
    expect(tally(n72)).toEqual({ none: 117, light_technical: 20, controlled_sparring: 6, open_sparring: 2 });
    expect(new Set(n72.map((row) => row.field_provenance))).toEqual(new Set([N72_PROVENANCE]));
    const bt = lane2.filter((row) => btIds.has(row.drill_id));
    expect(btIds.size).toBe(12);
    expect(bt).toHaveLength(btIds.size);
    expect(crypto.createHash('sha256').update(bt.map((row) => row.drill_id).sort().join('\n')).digest('hex').slice(0, 16)).toBe('5c9683a3fb7f074f');
    expect(tally(bt)).toEqual({ none: 6, light_technical: 6 });
    expect(new Set(bt.map((row) => row.field_provenance))).toEqual(new Set(['COACHING-CRAFT DRAFT — no directly relevant research retrieved; REQUIRES FLOOR VALIDATION']));
    const camp = lane2.filter((row) => campIds.has(row.drill_id));
    expect(campIds.size).toBe(28);
    expect(camp).toHaveLength(campIds.size);
    expect(crypto.createHash('sha256').update(camp.map((row) => row.drill_id).sort().join('\n')).digest('hex').slice(0, 16)).toBe('c5e395182e9b908e');
    expect(tally(camp)).toEqual({ none: 20, light_technical: 5, controlled_sparring: 2, open_sparring: 1 });
    expect(new Set(camp.map((row) => row.field_provenance))).toEqual(new Set(['COACHING-CRAFT DRAFT — no directly relevant research retrieved; REQUIRES FLOOR VALIDATION']));
    expect(lane2.filter((row) => row.requires_coach_authorization !== 'false')).toEqual([]);
  });

  it('every lane-2 drill passes adoption readiness with the floor test taken as met', () => {
    const notReady = lane2
      .map((row) => {
        const readiness = adoptionReadiness({
          active: row.active === 'true',
          superseded_at: row.superseded_at || null,
          name: row.name,
          purpose: row.purpose,
          discipline: row.discipline,
          category: row.category,
          difficulty: row.difficulty,
          standard_setup: row.standard_setup,
          execution: row.execution,
          what_good_looks_like: row.what_good_looks_like,
          scale_levels: childrenOf(scales, row.drill_id).map((level) => ({
            scale_level: level.scale_level,
            is_starting_point: level.is_starting_point.toLowerCase() === 'true',
          })),
          stop_rules: childrenOf(stops, row.drill_id),
          cues: childrenOf(cues, row.drill_id).map((cue) => ({ cue_text: cue.cue_text })),
          field_provenance: row.field_provenance,
          floor_tested_by_this_gym: true,
        });
        return readiness.ready ? null : `${row.drill_id} ${row.name}: ${readiness.missing.join(' ')}`;
      })
      .filter((line): line is string => line !== null);
    expect(notReady).toEqual([]);
  });

  it("each lane-2 drill has A, B and C, starting at B, with the drill's own contact level", () => {
    const problems: string[] = [];
    for (const row of lane2) {
      const levels = childrenOf(scales, row.drill_id);
      const names = levels.map((level) => level.scale_level).sort().join('');
      if (names !== 'ABC') problems.push(`${row.drill_id}: levels ${names}`);
      const starts = levels.filter((level) => level.is_starting_point.toLowerCase() === 'true').map((level) => level.scale_level);
      if (starts.join('') !== 'B') problems.push(`${row.drill_id}: starts at ${starts.join(',') || 'none'}`);
      for (const level of levels) {
        if (level.contact_level !== row.contact_level) problems.push(`${row.drill_id} ${level.scale_level}: contact ${level.contact_level} vs drill ${row.contact_level}`);
      }
    }
    expect(problems).toEqual([]);
  });

  it('every drafted field has a field_labels entry marking it an AI draft, INFERRED with sources or UNVERIFIED without, and no approval source', () => {
    const problems: string[] = [];
    const drafted: Record<string, number> = {};
    const n72Drafted: Record<string, number> = {};
    const btDrafted: Record<string, number> = {};
    const campDrafted: Record<string, number> = {};
    for (const row of lane2) {
      const laneN72 = n72Ids.has(row.drill_id);
      const laneBT = btIds.has(row.drill_id);
      const laneCAMP = campIds.has(row.drill_id);
      const labels = labelsOf(row);
      for (const [field, label] of Object.entries(labels)) {
        if (!label || typeof label !== 'object' || label.draft === undefined) continue;
        // Lane R7 (OD-2026-11-29-002) drafts exit_condition and correction_path on these drills with its own marker
        // (App Overwatch's answer A on #2293); r7DrillExitCorrection.test.ts pins those cells. Every other field needs the L2b marker.
        // Lane N72's drills carry N72's mark on every drafted field, exit and correction included, and are tallied apart.
        // Lane BT-1's drills carry BT's mark on every drafted field and are tallied apart in the same way; so do lane CAMP-1's.
        if (field === 'skill_id' && S5_SKILL_MARKS.includes(label.draft)) {
          checkLabel(`${row.drill_id} ${field}`, label, problems);
          continue;
        }
        if (!laneN72 && !laneBT && !laneCAMP && (field === 'exit_condition' || field === 'correction_path') && label.draft === R7_DRAFT_MARK) {
          checkLabel(`${row.drill_id} ${field}`, label, problems);
          continue;
        }
        // Lane CONTENT-FIX-9 (2027-01-02) rewrote whole cards (contentFix9.test.ts pins which). Where this lane's draft was there before, its
        // label names that mark and the field still counts below; where there was none, the field is new and does not.
        const rewrittenByCF9 = /^AI draft, lane CONTENT-FIX-9, 2027-01-02 /.test(String(label.draft ?? ''));
        const replacedMark = laneCAMP ? CAMP_DRILL_MARK : laneBT ? BT_DRILL_MARK : laneN72 ? N72_DRILL_MARK : DRAFT_MARK;
        if (rewrittenByCF9 && !String((label as { basis?: unknown }).basis ?? '').includes(`the text it replaces was marked: ${replacedMark}`)) {
          checkLabel(`${row.drill_id} ${field}`, label, problems);
          if (!String(row[field] ?? '').trim() && field !== 'scale_levels') problems.push(`${row.drill_id} ${field}: labelled as drafted but blank`);
          continue;
        }
        // Lane CONTENT-FIX-7 (2027-01-02) filled "What to avoid" and "Corrections" where a drill had none, with its own mark.
        if ((field === 'what_bad_looks_like' || field === 'corrections') && /^AI draft, lane CONTENT-FIX-7, 2027-01-02 /.test(String(label.draft ?? ''))) {
          checkLabel(`${row.drill_id} ${field}`, label, problems);
          if (!String(row[field] ?? '').trim()) problems.push(`${row.drill_id} ${field}: labelled as drafted but blank`);
          continue;
        }
        const mark = laneCAMP ? CAMP_DRILL_MARK : laneBT ? BT_DRILL_MARK : laneN72 ? N72_DRILL_MARK : DRAFT_MARK;
        // Lane CONTENT-FIX-7 rewrote these fields of one lane N72 drill, so their mark is its own (App Overwatch on #3263, item 12).
        const rewritten = row.drill_id === 'drl_5f0863db9b8293' && ['purpose', 'standard_setup', 'execution', 'what_good_looks_like', 'correction_path', 'scale_levels'].includes(field)
          && /^AI draft, lane CONTENT-FIX-7, 2027-01-02 /.test(String(label.draft ?? ''));
        if (label.draft !== mark && !rewritten && !rewrittenByCF9) problems.push(`${row.drill_id} ${field}: draft marker ${JSON.stringify(label.draft)}`);
        const counts = laneCAMP ? campDrafted : laneBT ? btDrafted : laneN72 ? n72Drafted : drafted;
        counts[field] = (counts[field] ?? 0) + 1;
        checkLabel(`${row.drill_id} ${field}`, label, problems);
        if (field === 'scale_levels') {
          for (const level of ['A', 'B', 'C']) checkLabel(`${row.drill_id} scale ${level}`, label[level] as Label | undefined, problems);
        }
        if (field === 'stop_rules') {
          const own = childrenOf(stops, row.drill_id);
          if (own.length === 0) problems.push(`${row.drill_id}: stop rules labelled as drafted but none committed`);
          for (const rule of own) {
            const ruleLabel = label[rule.ordinal] as Label | undefined;
            checkLabel(`${row.drill_id} stop ${rule.ordinal}`, ruleLabel, problems);
            if (!['CONVENTION', 'UNTIERED'].includes(String(ruleLabel?.evidence_label))) problems.push(`${row.drill_id} stop ${rule.ordinal}: evidence tier ${JSON.stringify(ruleLabel?.evidence_label)}`);
            if (rule.scope !== 'drill_specific') problems.push(`${row.drill_id} stop ${rule.ordinal}: scope ${rule.scope}`);
          }
        }
        if (field === 'stop_rules.rule_kind') {
          for (const rule of childrenOf(stops, row.drill_id)) {
            const kindLabel = label[rule.ordinal] as Label | undefined;
            checkLabel(`${row.drill_id} rule kind ${rule.ordinal}`, kindLabel, problems);
            if (kindLabel?.rule_kind !== rule.rule_kind) problems.push(`${row.drill_id} rule kind ${rule.ordinal}: label ${JSON.stringify(kindLabel?.rule_kind)} vs row ${rule.rule_kind}`);
          }
        }
        if (field === 'cues') {
          for (const cue of childrenOf(cues, row.drill_id)) checkLabel(`${row.drill_id} cue ${cue.cue_id}`, label[cue.cue_id] as Label | undefined, problems);
        }
        if (!PER_PART.has(field) && !String(row[field] ?? '').trim()) problems.push(`${row.drill_id} ${field}: labelled as drafted but blank`);
      }
      if (labels.scale_levels?.draft === undefined) problems.push(`${row.drill_id}: scale_levels not labelled as a draft`);
      if (row.discipline !== 'conditioning' && childrenOf(cues, row.drill_id).length === 0) problems.push(`${row.drill_id}: a non-conditioning drill with no cue`);
    }
    expect(problems).toEqual([]);
    // The brief's blank counts (OBSERVED in the frozen files), plus F1 A's 12 rule kinds.
    expect(drafted).toEqual({
      purpose: 173, target_behavior: 167, difficulty: 222, category: 1, standard_setup: 125, execution: 158, what_good_looks_like: 231,
      scale_levels: 256, stop_rules: 244, 'stop_rules.rule_kind': 12, cues: 152,
    });
    // Lane N72 batches 3 and 2 drafted every field of their 68 + 77 drills.
    const N72_FIELDS = [
      'name', 'category', 'contact_level', 'difficulty', 'equipment_needed', 'purpose', 'target_behavior', 'standard_setup', 'execution',
      'what_good_looks_like', 'exit_condition', 'correction_path', 'scale_levels', 'stop_rules', 'cues',
    ];
    expect(n72Drafted).toEqual(Object.fromEntries(N72_FIELDS.map((field) => [field, 68 + 77])));
    // Lane BT-1 drafted the same fields and discipline on each of its 12 drills.
    const BT_FIELDS = [...N72_FIELDS, 'discipline'];
    expect(btDrafted).toEqual(Object.fromEntries(BT_FIELDS.map((field) => [field, 12])));
    // Lane CAMP-1 drafted the same fields and requires_coach_authorization on each of its 28 drills.
    const CAMP_FIELDS = [...BT_FIELDS, 'requires_coach_authorization'];
    expect(campDrafted).toEqual(Object.fromEntries(CAMP_FIELDS.map((field) => [field, 28])));
  });
});
