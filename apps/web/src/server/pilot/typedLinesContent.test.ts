import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { adoptionReadiness } from '../../lib/drillAdoptionReadiness';
import { readCsv } from './contentImport/csv';
import { MINT } from './contentImport/ids';
import { VOCABULARIES } from './contentImport/vocabularies';
import { normalizeName } from './contentImport/warnings';

// Lane W4-8 (OD-2026-11-19-030, OW26-05 "B: Turn typed lines into library drills"; OD-2026-11-20-001 OW27-09,
// "B: A new drill for every line"): every typed step in the 11 mixed templates becomes a library drill, AI-draft
// labelled (OD-2026-11-15-011). Plan and GO: #2162. Checks the committed rows only (no database):
//   - every lane W4-8 drill passes adoption readiness from its own seed rows (the floor test taken as met, as
//     committedTemplateIssueSweep.test.ts does), carries the draft marker on every drafted field, and is
//     version 1 of its own lineage with the id the import mints from its discipline and name;
//   - its name is not equal to, inside, or around any other drill's name (the import's near-duplicate rule);
//   - each step its source_ref names is either still a typed step holding exactly the quoted line (a drill PR
//     lands before its step PR) or links this drill, at the drill's own contact level; and no step links a
//     lane W4-8 drill that does not name it.

const SEED = path.resolve(__dirname, '../../../seed-data');
const DRILLS = 'drill-library/seed_drill_library.csv';
const SCALES = 'drill-library/seed_drill_scale_levels.csv';
const STOPS = 'drill-library/seed_drill_stop_rules.csv';
const CUES = 'drill-library/seed_drill_cues.csv';
const ITEMS = 'workout-templates/seed_workout_template_items.csv';
const CLASS = 'AI DRAFT - lane W4-8';
const MARKER = /^AI draft, lane W4-8, \d{4}-\d{2}-\d{2} \(OD-2026-11-19-030; OD-2026-11-20-001 OW27-09; OD-2026-11-15-011\)$/;
/** Least to most contact (contentImport/vocabularies.ts). */
const CONTACT: readonly string[] = VOCABULARIES.contact_level.values;
const LABELLED = [
  'category', 'contact_level', 'cues', 'difficulty', 'discipline', 'equipment_needed', 'execution', 'name', 'purpose',
  'scale_levels', 'standard_setup', 'stop_rules', 'target_behavior', 'what_good_looks_like',
];
// No 's' flag: the app targets ES2017 (tsconfig), and a typed line with a line break is matched by [^]*.
const STEP_REF = /typed line of ((?:wtp_[0-9a-f]{14} step \d+)(?:, wtp_[0-9a-f]{14} step \d+)*): '([^]*)'$/;
const PROVENANCE = 'COACHING-CRAFT DRAFT \u2014 no directly relevant research retrieved; REQUIRES FLOOR VALIDATION';

/**
 * The typed lines a step PR replaced, pinned before the PR linked them: per template, sha256 of each typed step's
 * "<ordinal>\t<line>\n" in ordinal order, where the line is the step's free_text_drill, or its block title when the
 * step held its text only in details. Taken from the committed items at the commit before each step PR (TL-1b:
 * 89d1dc81). Once a step links its drill, its typed text is gone from the template, so this is what still holds the
 * drill's quoted line to the original (reviewer B on #2174). A step PR adds its templates here.
 */
const LINKED_LINES_SHA256: Record<string, string> = {
  wtp_43c793b8f90e77: '0ce93376cfc381be8be9e73068f87136e6b238d8f235f82ef21108586c6926d9', // 48-Session Manual, Weeks 1-4 (TL-1b)
  wtp_ed57bea28de0f7: '5c1fda8d7e279462011757fdb575f8ed2b837d6e6544cc45ad5e6e51f20f0bdb', // Weeks 5-8 (TL-1b)
  wtp_d861f584584788: '0db4dd011480e5ccfd5f3fc5df45984ebb9f25803a3e26c91e55fa94bb79f2b2', // Weeks 9-12 (TL-1b)
  wtp_900c0a3fd4422a: '76781c9612b5ad2c1e003308dafa24cf78438f64140c99b5ffaa2180ff21f03e', // Scripted 60-Minute Class (TL-2; at d9514532)
  wtp_1ad3c846b03ecc: '8bfaffbfcb34d4f272ca36e03e104c4cd51954e5e1b65be5f83638c29105298d', // Friday Sparring Coach Sheet (TL-3a; at 746bc1a5)
  wtp_3557c34e022c31: 'af348054e5f79b77fdf2e644f384beb693da08be5209fbbaaa5ab961d0908fa6', // Wednesday Coach Sheet Defense Day (TL-3a; at 746bc1a5)
  wtp_9fbf7f8edf5016: '444687bba7a13750b9447cf569728336345eac5c5dbb1cedeaedc048b190eee8', // Wednesday Gold Standard Coach Script (TL-3b; at 746bc1a5)
  wtp_456e418b1741b8: '5a716e9cdff90a63a310d72e96184e1ef94c207277dbc8289291d03dbfe010b5', // Iso + Plyo 60-Minute Boxing Session (TL-4; at 746bc1a5)
  wtp_01de3f48606d4c: 'a1cc0a3d368b2e25614bd8a9e4849aee8e443c540f32c292c186f2a855c8993f', // Conditioning session A — SIT (TL-5a; at 746bc1a5)
  wtp_c2c4bec001a56b: 'eca11c360662cbeaad4cef0bc817c25497403baf86a45c8d5f9b7d461010499f', // Phase 1 boxing skill session (TL-5a; at 746bc1a5)
  wtp_bc964fe230d8f3: '45bcfa11a41f34dff804728c67734429cb6028a1da83bb0dbb88fb78b125bcb5', // Phase 2 archetype session vs. pressure fighter (TL-5b; at 746bc1a5)
};

/** The lane-linked steps that carry their own stated time as their duration (#2177); a step PR adds its templates here. */
const TIMED_STEPS: Record<string, number[]> = {
  wtp_900c0a3fd4422a: [1, 2, 8, 9, 10, 11, 12, 13, 14, 15], // Scripted 60-Minute Class (TL-2)
  wtp_1ad3c846b03ecc: [1], // Friday Sparring Coach Sheet (TL-3a; step 9's own block time is open sparring, so it stays blank)
  wtp_3557c34e022c31: [1, 6, 7, 8, 9, 10], // Wednesday Coach Sheet Defense Day (TL-3a; the minutes in each step's own title)
  wtp_9fbf7f8edf5016: [1, 2, 3, 4], // Wednesday Gold Standard Coach Script (TL-3b; steps 6 and 7 are controlled sparring)
  wtp_456e418b1741b8: [21], // Iso + Plyo 60-Minute Boxing Session (TL-4; its other linked steps share their block times)
  wtp_01de3f48606d4c: [1, 3], // Conditioning session A — SIT (TL-5a; details.time, "15 min" and "8 min")
};

/**
 * Steps of the approved 8-Week Non-Contact Boxing Pilot rewrite (Weeks 1-8, Monday to Thursday; AI-approved 2026-12-11,
 * PR 2651) that reuse a lane W4-8 warm-up drill as the step-1 warm-up, and steps of the first five rewritten Phase 1
 * workouts (lane P1CONTENT-1) that reuse a lane W4-8 drill. They name no typed line, so the "linked only
 * from the steps they name" and "typed lines it held before" checks leave them out; this list is the whole exception
 * and is asserted below (the drill, the step, and the contact level equal to the drill's).
 */
const PILOT_REWRITE_REUSE: Record<string, string> = {
  'wtp_f3044ebd171ebc 1': 'drl_40f93d01bd4b69', // Week 3 Tuesday
  'wtp_7b6f797329d91b 1': 'drl_40f93d01bd4b69', // Week 3 Thursday
  'wtp_3f6573472c50c7 1': 'drl_40f93d01bd4b69', // Week 4 Tuesday
  'wtp_17da22ddb29563 1': 'drl_6a9ba21ab70739', // Week 4 Thursday
  'wtp_ca3a759965b70e 1': 'drl_6a9ba21ab70739', // Week 5 Tuesday
  'wtp_5a7345ebcdcd9f 1': 'drl_6a9ba21ab70739', // Week 5 Thursday
  'wtp_7f86a79e132aaf 1': 'drl_40f93d01bd4b69', // Week 6 Tuesday
  'wtp_a64f28f2e6be20 1': 'drl_6a9ba21ab70739', // Week 6 Thursday
  'wtp_11b682b96a73c4 1': 'drl_6a9ba21ab70739', // Week 7 Monday
  'wtp_0e197b7b863cbc 1': 'drl_6a9ba21ab70739', // Week 7 Wednesday
  'wtp_7f959c8afe1f72 1': 'drl_6a9ba21ab70739', // Week 7 Thursday
  'wtp_2baa98806e5a72 1': 'drl_40f93d01bd4b69', // Week 8 Tuesday
  // The first five rewritten Phase 1 workouts (lane P1CONTENT-1, wave 5 brief of 2026-12-14; OD-2026-12-11-004,
  // OD-2026-12-14-001) reuse these lane W4-8 drills on steps that name no typed line. Boxing skill
  // (wtp_c2c4bec001a56b) is not listed: its linked steps are still the ones its lane drills name.
  'wtp_040289603033b6 1': 'drl_6d21ac893974ec', // Sparring: Phase 1 warm-up
  'wtp_040289603033b6 4': 'drl_13242d8acf3944', // Sparring: the live step (controlled_sparring, no minutes)
  'wtp_040289603033b6 7': 'drl_a5f52ff0aa9d2e', // Sparring: Phase 1 cool-down
  'wtp_040289603033b6 8': 'drl_4845ed05215e9b', // Sparring: evaluate and reset
  'wtp_6de6cb7607bb2b 1': 'drl_db082783ba4f15', // Conditioning (HIIT): SIT warm-up
  'wtp_6de6cb7607bb2b 2': 'drl_b7720d791b970b', // Conditioning (HIIT): fresh technical check
  'wtp_6de6cb7607bb2b 4': 'drl_e7279a0244efa5', // Conditioning (HIIT): technical check after the set
  'wtp_6de6cb7607bb2b 5': 'drl_4f85f40352957b', // Conditioning (HIIT): SIT cool-down
  'wtp_f76a229c0ca26a 1': 'drl_6d21ac893974ec', // Scenario B Friday: Phase 1 warm-up
  'wtp_f76a229c0ca26a 8': 'drl_a5f52ff0aa9d2e', // Scenario B Friday: Phase 1 cool-down
  'wtp_f76a229c0ca26a 9': 'drl_4845ed05215e9b', // Scenario B Friday: evaluate and reset
};
/**
 * The 24 Phase 1 pages of P1CONTENT-1 PR d and its follow-up (batches 2 to 5; AI drafts, App Overwatch GO 2026-12-14). Their steps reuse
 * lane W4-8 warm-up and cool-down drills as whole steps, naming no typed line, so the same checks leave them out. The
 * exception is pinned below: 66 steps, each at the drill's own contact level.
 */
const PHASE1_PAGES_D = new Set([
  'wtp_000d2b85b29bbb',
  'wtp_0ee1b32c5dfe03',
  'wtp_13859f719dd656',
  'wtp_2a46bb0b7f2b98',
  'wtp_2b55206c7f8e1d',
  'wtp_3fddf4d7eaf797',
  'wtp_42fb02a15e1899',
  'wtp_43010f10a6b0b3',
  'wtp_485b1e28f6cf9a',
  'wtp_4d757fca541c2b',
  'wtp_5303f3ce867b0c',
  'wtp_5d852e1b01bd44',
  'wtp_6664906527b540',
  'wtp_73621edf20014a',
  'wtp_9271c7076030f2',
  'wtp_98ea97d14080c3',
  'wtp_996aa8be552ed0',
  'wtp_b07ddcabcb0af1',
  'wtp_c4ce7036fc104d',
  'wtp_c4ec35325a9042',
  'wtp_d359ba85193b3b',
  'wtp_df6a83de907263',
  'wtp_ebc31b98ac5c5f',
  'wtp_f56ec03e8566f4',
]);
const PHASE1_PAGES_D_REUSE_COUNT = 66;
/**
 * The 12 weekly pages of the 48-session youth manual (lane Y48-1, wave 12 brief of 2026-12-15; OD-2026-12-11-004,
 * OD-2026-12-11-005; ids in docs/content-review/y48/Y48_IDS.md). Weeks 1, 5 and 9 are the three TL-1b templates,
 * rewritten in place; the other nine are new. Every week reuses lane W4-8 drills on steps those drills do not name, so
 * the same checks leave the pages out; the exception is pinned below: 92 steps, each at the drill's own contact level.
 * The three rewrites keep their TL-1b pins: the quoted lines are read from the steps the drills name (the drills are
 * not edited), and a step a drill names is either still linked on that page or listed in the page's
 * details.replaced_steps with the page that now does its work (now_on), which links that drill.
 */
const Y48_REWRITES = new Set(['wtp_43c793b8f90e77', 'wtp_ed57bea28de0f7', 'wtp_d861f584584788']);
const Y48_PAGES = new Set([
  ...Y48_REWRITES,
  'wtp_81f0ab5581a3b3', // week 2
  'wtp_2b7c8ac59ea433', // week 3
  'wtp_8bfa845493a84f', // week 4
  'wtp_f217d6d136229b', // week 6
  'wtp_bc55dbbcbf167d', // week 7
  'wtp_b94816e33f8881', // week 8
  'wtp_710a694c45709c', // week 10
  'wtp_fa12736d4b250c', // week 11
  'wtp_2c8a405f33ba20', // week 12
]);
const Y48_REUSE_COUNT = 92;
/**
 * The 14 Block Templates pages rewritten in place by lane BT-1 (2026-12-17; App Overwatch's answer A on BT-1).
 * As with Y48-1, the exception for reuse of lane W4-8 drills on steps they do not name is pinned below:
 * exactly 39 steps on nine of these pages, each at the drill's own contact level.
 */
const BT_PAGES = new Set([
  'wtp_4d509fa48087ab', 'wtp_52f7e4342df818', 'wtp_53b2fb2632b55b', 'wtp_66e85b0fc287ea',
  'wtp_7db7ce1a5c11d8', 'wtp_9cd67911f6c526', 'wtp_a6af9b142437ca', 'wtp_a7b1f9ac59530e',
  'wtp_b368e0355b3bbb', 'wtp_bdb23cdf150b86', 'wtp_ca384cb3b5581a', 'wtp_d6eb362e8eca13',
  'wtp_f581f36db0076e', 'wtp_fe550473f8a412',
]);
const BT_REUSE_COUNT = 39;
/**
 * The 19 eight-week camp pages of lane CAMP-1 (2026-12-17; App Overwatch's answer A on CAMP-1): the bout-day page rewritten
 * in place and 18 new pages (docs/content-review/camp/CAMP1_IDS.md). As with BT-1, the exception for reuse of lane W4-8
 * drills on steps they do not name is pinned below: exactly 48 steps on 16 of these pages, each at the drill's own contact level
 * or, for the weigh-in step, at its own scale level's (App Overwatch, 2026-12-17, CAMP-1).
 */
const CAMP_PAGES = new Set([
  'wtp_00341d6779d8a3', 'wtp_04a930e185b4b4', 'wtp_138c9303388f12', 'wtp_139e12d5ddd3c4',
  'wtp_48cc724a1f156c', 'wtp_583ad018ccd5a5', 'wtp_6ac2062d547071', 'wtp_8ba57eef012922',
  'wtp_99da235b7b650d', 'wtp_a17754a392a3b2', 'wtp_aa7a1b3eb97990', 'wtp_b60f8ac7591265',
  'wtp_bc317f14c880d9', 'wtp_c0c9286e8bc870', 'wtp_cab1866257f7c6', 'wtp_d73185e2f7d8b8',
  'wtp_d965c3e8b300a5', 'wtp_e4f283a353a62f', 'wtp_f84dd525569400',
]);
const CAMP_REUSE_COUNT = 48;
/**
 * The 7 First 90 Days pages rewritten in place by lane WORKOUTS-1 and the 7 Phase 1 Scenario A pages by WORKOUTS-2,
 * and the 7 Phase 3 camp-week pages by WORKOUTS-3,
 * and the 7 Phase 4 mid-camp pages by WORKOUTS-4 (2026-12-29). As with BT-1, the exception for reuse of
 * lane W4-8 drills on steps they do not name is pinned below: exactly 56 steps, each at the drill's own contact level.
 */
const WORKOUT_PAGES = new Set([
  'wtp_010bb6fbf7c731', 'wtp_08e72f7394aefe', 'wtp_1745f8a78ac098', 'wtp_5df3589b9085d2',
  'wtp_aa6e79d35d0ec7', 'wtp_c90799996823b7', 'wtp_e33a4f20bca215',
  'wtp_08589f20aec776', 'wtp_1e77dabdfa54f8', 'wtp_305c9d8653ae3c', 'wtp_58f38298573058',
  'wtp_650f015252583e', 'wtp_66bc4949709320', 'wtp_84cb2cf887a94a',
  'wtp_10c6082f9d5089', 'wtp_1881d8b08576e5', 'wtp_2759a2e4865091', 'wtp_70dc2415bd2c93',
  'wtp_7e4b1fcacf2a9b', 'wtp_cfa42f86002f98', 'wtp_f448464103ec0a',
  'wtp_060d401d23d474', 'wtp_06679961df65bb', 'wtp_15fd46693aae7e', 'wtp_23849b29f8592f',
  'wtp_588adc80b308df', 'wtp_6bd117a9ae1263', 'wtp_b52e6a56afea4b',
]);
const WORKOUT_REUSE_COUNT = 56;
const isPilotReuse = (item: Row) => PILOT_REWRITE_REUSE[`${item.template_id} ${item.ordinal}`] === item.drill_id
  || PHASE1_PAGES_D.has(item.template_id) || Y48_PAGES.has(item.template_id) || BT_PAGES.has(item.template_id) || CAMP_PAGES.has(item.template_id)
  || WORKOUT_PAGES.has(item.template_id);

type Row = Record<string, string>;

const parseProblems: string[] = [];
function rows(name: string): Row[] {
  const table = readCsv(fs.readFileSync(path.join(SEED, name), 'utf8'));
  parseProblems.push(...table.problems.map((problem) => `${name}: ${JSON.stringify(problem)}`));
  return table.records.map((record) => Object.fromEntries(table.header.map((column, index) => [column, record.cells[index]])));
}

const library = rows(DRILLS);
const laneDrills = library.filter((row) => row.content_class.startsWith(CLASS));
const childRows = (name: string) => {
  const out = new Map<string, Row[]>();
  for (const row of rows(name)) out.set(row.drill_id, [...(out.get(row.drill_id) ?? []), row]);
  return out;
};
const scales = childRows(SCALES);
const stops = childRows(STOPS);
const cues = childRows(CUES);
const items = rows(ITEMS);
const templateRows = rows('workout-templates/seed_workout_templates.csv');
const itemAt = new Map(items.map((item) => [`${item.template_id} ${item.ordinal}`, item]));

/** The typed text of a step: its free_text_drill, or, for a scripted class step holding none, its block title. */
function typedText(item: Row): string {
  if (item.free_text_drill) return item.free_text_drill;
  return item.details ? (JSON.parse(item.details).block_title ?? '') : '';
}

function namedSteps(drill: Row): { steps: string[]; line: string } {
  const match = STEP_REF.exec(drill.source_ref);
  if (!match) throw new Error(`${drill.drill_id}: source_ref names no typed line: ${drill.source_ref}`);
  return { steps: match[1].split(', ').map((ref) => ref.replace(' step ', ' ')), line: match[2] };
}

/**
 * The minutes a step's block time spans, read the two ways the committed sheets write it: a clock time of day
 * ('4:35–4:40', '3:30 to 3:40': hours:minutes) or a minute:second time into the session ('58:00–60:00'). The
 * clock reading is taken when it gives 1 to 90 minutes (the import's bound for an item's duration); otherwise the
 * minute:second reading when it gives whole minutes in that bound; otherwise null (e.g. '0–8 min', '15 min').
 */
function blockMinutes(blockTime: unknown): number | null {
  const match = /^(\d{1,2}):(\d{2})\s*(?:–|-|to)\s*(\d{1,2}):(\d{2})$/.exec(typeof blockTime === 'string' ? blockTime : '');
  if (!match) return null;
  const [a, b, c, d] = match.slice(1).map(Number);
  const inBound = (minutes: number) => Number.isInteger(minutes) && minutes >= 1 && minutes <= 90;
  if (a <= 23 && c <= 23 && b < 60 && d < 60 && inBound(c * 60 + d - (a * 60 + b))) return c * 60 + d - (a * 60 + b);
  if (b < 60 && d < 60 && inBound((c * 60 + d - (a * 60 + b)) / 60)) return (c * 60 + d - (a * 60 + b)) / 60;
  return null;
}

const laneById = () => new Map(laneDrills.map((drill) => [drill.drill_id, drill]));
const namedBy = (item: Row) => laneDrills.some((drill) => drill.drill_id === item.drill_id && namedSteps(drill).steps.includes(`${item.template_id} ${item.ordinal}`));

function closeNames(a: string, b: string): boolean {
  return a === b || ` ${b} `.includes(` ${a} `) || ` ${a} `.includes(` ${b} `);
}

describe('lane W4-8 drills for the typed steps of the mixed templates (committed rows)', () => {
  it('are present, in seed files that parse', () => {
    expect(parseProblems).toEqual([]);
    expect(laneDrills.length).toBeGreaterThan(0);
  });

  it('each pass adoption readiness from their own seed rows, the floor test taken as met', () => {
    for (const drill of laneDrills) {
      const readiness = adoptionReadiness({
        active: drill.active === 'true',
        superseded_at: drill.superseded_at || null,
        name: drill.name,
        purpose: drill.purpose,
        discipline: drill.discipline,
        category: drill.category,
        difficulty: drill.difficulty,
        standard_setup: drill.standard_setup,
        execution: drill.execution,
        what_good_looks_like: drill.what_good_looks_like,
        scale_levels: (scales.get(drill.drill_id) ?? []).map((level) => ({ scale_level: level.scale_level, is_starting_point: level.is_starting_point === 'true' })),
        stop_rules: stops.get(drill.drill_id) ?? [],
        cues: (cues.get(drill.drill_id) ?? []).map((cue) => ({ cue_text: cue.cue_text })),
        field_provenance: drill.field_provenance,
        floor_tested_by_this_gym: true,
      });
      expect({ drill: drill.drill_id, missing: readiness.missing }).toEqual({ drill: drill.drill_id, missing: [] });
    }
  });

  it('are version 1 of their own lineage, with the minted id, blank stage keys and no coach-authorization flag', () => {
    for (const drill of laneDrills) {
      expect([drill.drill_id, drill.lineage_id, drill.version, drill.supersedes_drill_id, drill.superseded_at, drill.stage_keys, drill.requires_coach_authorization])
        .toEqual([MINT.drill(drill.discipline, drill.name), drill.drill_id, '1', '', '', '', 'false']);
    }
  });

  it('carry the lane W4-8 draft marker on every drafted field, and unchecked, untiered evidence', () => {
    for (const drill of laneDrills) {
      const labels = JSON.parse(drill.field_labels);
      // Lane R7's R7-marked exit_condition / correction_path entries sit beside the lane W4-8 labels (App Overwatch's answer A on #2295).
      const isR7 = (field: string) => (field === 'exit_condition' || field === 'correction_path') && String(labels[field]?.draft ?? '').startsWith('AI draft, lane R7, 2026-11-30');
      // So does slice 5's skill_id label (SHADOW_IMPROVE_DESIGN section 10); skillFamilies.test.ts pins those cells.
      const isS5 = (field: string) => field === 'skill_id' && [
        'AI draft, lane ALGO-IMPROVE-S5-SKILLCODES, 2026-12-29 (SHADOW_IMPROVE_DESIGN section 10, slice 5; OD-2026-11-15-011)',
        'AI draft, lane ALGO-IMPROVE-S5B-FOOTWORK, 2026-12-30 (SHADOW_IMPROVE_DESIGN section 10, slice 5; OD-2026-11-15-011)',
        'AI draft, lane ALGO-IMPROVE-S5C-TECHNICAL, 2026-12-30 (SHADOW_IMPROVE_DESIGN section 10, slice 5; OD-2026-11-15-011)',
        'AI draft, lane ALGO-IMPROVE-S5D-TACTICAL, 2026-12-30 (SHADOW_IMPROVE_DESIGN section 10, slice 5; OD-2026-11-15-011)',
        'AI draft, lane ALGO-IMPROVE-S5E-DEFENSE, 2026-12-30 (SHADOW_IMPROVE_DESIGN section 10, slice 5; OD-2026-11-15-011)',
        'AI draft, lane ALGO-IMPROVE-S5F-REST, 2026-12-31 (SHADOW_IMPROVE_DESIGN section 10, slice 5; OD-2026-11-15-011)',
      ].includes(labels[field]?.draft);
      // And lane CONTENT-FIX-7's (2027-01-02), on the "What to avoid" and "Corrections" it filled where a drill had none.
      const isCF7 = (field: string) => (field === 'what_bad_looks_like' || field === 'corrections') && String(labels[field]?.draft ?? '').startsWith('AI draft, lane CONTENT-FIX-7, 2027-01-02 ');
      // And lane CONTENT-FIX-9's, which rewrote these drills' cards (contentFix9.test.ts pins which); a field it rewrote names the W4-8 mark it replaced.
      const isCF9 = (field: string) => String(labels[field]?.draft ?? '').startsWith('AI draft, lane CONTENT-FIX-9, 2027-01-02 ');
      const filledByCF9 = (field: string) => !LABELLED.includes(field) && isCF9(field);
      expect({ drill: drill.drill_id, fields: Object.keys(labels).filter((field) => !isR7(field) && !isS5(field) && !isCF7(field) && !filledByCF9(field)).sort() }).toEqual({ drill: drill.drill_id, fields: LABELLED });
      for (const field of LABELLED) {
        expect(labels[field].status).toBe('INFERRED');
        if (isCF9(field)) expect(labels[field].basis).toContain('the text it replaces was marked: AI draft, lane W4-8');
        else expect(labels[field].draft).toMatch(MARKER);
        expect(labels[field].basis).not.toBe('');
        expect(labels[field].sources[0]).toBe(drill.source_ref);
      }
      const evidence = JSON.parse(drill.evidence);
      expect(evidence.map((entry: Row) => [entry.evidence_label, entry.check_state, entry.source])).toEqual([['UNTIERED', 'unchecked', drill.source_ref]]);
      // A draft provenance, so a gym's coach must still floor-test it before adoption (OD-2026-10-06-026 ruling 3).
      expect({ drill: drill.drill_id, provenance: drill.field_provenance }).toEqual({ drill: drill.drill_id, provenance: PROVENANCE });
    }
  });

  it('have names that are not equal to, inside, or around any other drill\'s name', () => {
    const normalized = library.map((row) => ({ id: row.drill_id, name: normalizeName(row.name) }));
    for (const drill of laneDrills) {
      const own = normalizeName(drill.name);
      const close = normalized.filter((other) => other.id !== drill.drill_id && closeNames(own, other.name)).map((other) => other.id);
      expect({ drill: drill.drill_id, close }).toEqual({ drill: drill.drill_id, close: [] });
    }
    expect(new Set(library.map((row) => row.drill_id)).size).toBe(library.length);
  });

  it('name only real steps, each still typed with exactly the quoted line or linking this drill, at its contact level', () => {
    for (const drill of laneDrills) {
      const { steps, line } = namedSteps(drill);
      expect(steps.length).toBeGreaterThan(0);
      for (const step of steps) {
        const [templateId, ordinal] = step.split(' ');
        if (Y48_REWRITES.has(templateId) && itemAt.get(step)?.drill_id !== drill.drill_id) {
          // Rewritten in place by lane Y48-1: the step's work is on this page under another number, or on the page
          // its replaced_steps entry names; either way at the drill's own contact level.
          const onPage = items.filter((item) => item.template_id === templateId && item.drill_id === drill.drill_id);
          const replaced = (JSON.parse(templateRows.find((row) => row.template_id === templateId)?.details ?? '{}').replaced_steps ?? [])
            .filter((entry: { ordinal: number; drill_id: string }) => String(entry.ordinal) === ordinal && entry.drill_id === drill.drill_id);
          const nowOn = replaced.length === 1 ? items.filter((item) => item.template_id === replaced[0].now_on && item.drill_id === drill.drill_id) : [];
          const homes = onPage.length > 0 ? onPage : nowOn;
          expect({ step, placed: homes.length > 0, onPageOrMoved: (onPage.length > 0) !== (replaced.length === 1) })
            .toEqual({ step, placed: true, onPageOrMoved: true });
          for (const home of homes) expect({ step, contact: home.contact_level }).toEqual({ step, contact: drill.contact_level });
          continue;
        }
        const item = itemAt.get(step);
        if (!item) throw new Error(`${drill.drill_id}: no committed step ${step}`);
        if (item.drill_id === '') expect({ step, text: typedText(item) }).toEqual({ step, text: line });
        else expect({ step, drill: item.drill_id }).toEqual({ step, drill: drill.drill_id });
        expect({ step, contact: item.contact_level || 'none' }).toEqual({ step, contact: drill.contact_level });
      }
      // No scale level runs above the drill's own contact (a step's limit, GO condition 5); level B, the drill as
      // designed, runs at it. An easier level may sit lower (the open sparring drill's level A is controlled sparring).
      // A blank level contact is 'none' (the import's blankDefault); a value outside the vocabulary ranks -1 and fails.
      const rank = (value: string) => CONTACT.indexOf(value || 'none');
      for (const level of scales.get(drill.drill_id) ?? []) {
        const at = { drill: drill.drill_id, level: level.scale_level };
        expect({ ...at, known: rank(level.contact_level) >= 0, above: rank(level.contact_level) > rank(drill.contact_level) })
          .toEqual({ ...at, known: true, above: false });
        if (level.scale_level === 'B') expect({ ...at, b: rank(level.contact_level) }).toEqual({ ...at, b: rank(drill.contact_level) });
      }
    }
  });

  it('cover every typed or lane-linked step of each template they name, each step named by exactly one drill', () => {
    const namers = new Map<string, string[]>();
    for (const drill of laneDrills) {
      for (const step of namedSteps(drill).steps) namers.set(step, [...(namers.get(step) ?? []), drill.drill_id]);
    }
    const laneIds = new Set(laneDrills.map((drill) => drill.drill_id));
    const templates = new Set([...namers.keys()].map((step) => step.split(' ')[0]));
    const steps = items.filter((item) => templates.has(item.template_id) && (item.drill_id === '' || laneIds.has(item.drill_id)));
    expect(steps.length).toBeGreaterThan(0);
    for (const item of steps) {
      const step = `${item.template_id} ${item.ordinal}`;
      expect({ step, namedBy: (namers.get(step) ?? []).length }).toEqual({ step, namedBy: 1 });
    }
  });

  it('quote, for every template whose steps they link, exactly the typed lines it held before, and label that template', () => {
    const laneById = new Map(laneDrills.map((drill) => [drill.drill_id, drill]));
    const linkedTemplates = new Set(items.filter((item) => laneById.has(item.drill_id) && !isPilotReuse(item)).map((item) => item.template_id));
    expect([...linkedTemplates, ...Y48_REWRITES].sort()).toEqual(Object.keys(LINKED_LINES_SHA256).sort());
    for (const [templateId, expected] of Object.entries(LINKED_LINES_SHA256)) {
      // A Y48-1 rewrite's lines are read from the steps the drills name (its TL-1b numbering), not from its new steps.
      const linked = Y48_REWRITES.has(templateId)
        ? laneDrills.flatMap((drill) => namedSteps(drill).steps.filter((step) => step.split(' ')[0] === templateId)
          .map((step) => ({ ordinal: step.split(' ')[1], drill_id: drill.drill_id })))
        : items.filter((item) => item.template_id === templateId && laneById.has(item.drill_id));
      linked.sort((a, b) => Number(a.ordinal) - Number(b.ordinal));
      const text = linked.map((item) => `${item.ordinal}\t${namedSteps(laneById.get(item.drill_id) as Row).line}\n`).join('');
      expect({ templateId, sha256: createHash('sha256').update(text, 'utf8').digest('hex') }).toEqual({ templateId, sha256: expected });
      // The lane's label is a part of the template's own 'items' label, so the template screen marks the steps as drafts.
      const label = JSON.parse(templateRows.find((row) => row.template_id === templateId)?.field_labels ?? '{}').items?.drill_id;
      expect({ templateId, status: label?.status, draft: MARKER.test(label?.draft ?? '') }).toEqual({ templateId, status: 'INFERRED', draft: true });
    }
  });

  it('give each linked step its own stated time as its duration, and label it (Codex P1 and App Overwatch on #2177)', () => {
    // Issuing, timers and presets read duration_minutes, never details (workoutTemplates.ts, WorkoutTemplateItemRow
    // .details). A linked step whose details state a time of its own runs for that many minutes: its block_time range,
    // or, where it has none of its own, the minutes its block_title states ("(5 MIN)"), or else its details.time when
    // that states whole minutes ("15 min"; App Overwatch on #2162), each held by no other step of its template (the
    // title's and time's minutes are matched as written). A time several steps share is the block's, not a step's; and
    // only a step at contact none or light_technical may hold a duration (the import's rule, specs/templates.ts).
    // Anything else (a range, seconds, per-round text, minutes inside a typed line) is not read here; the review sheet
    // lists it.
    const laneIds = new Set(laneDrills.map((drill) => drill.drill_id));
    const detail = (item: Row, key: string) => (item.details ? JSON.parse(item.details)[key] : undefined);
    const holders = new Map<string, number>();
    for (const item of items) {
      for (const key of ['block_time', 'block_title', 'time']) {
        const at = `${item.template_id} ${key} ${detail(item, key)}`;
        holders.set(at, (holders.get(at) ?? 0) + 1);
      }
    }
    const own = (item: Row, key: string) => holders.get(`${item.template_id} ${key} ${detail(item, key)}`) === 1;
    const statedTime = (item: Row): { text: string; minutes: number } | null => {
      const range = own(item, 'block_time') ? blockMinutes(detail(item, 'block_time')) : null;
      if (range !== null) return { text: detail(item, 'block_time'), minutes: range };
      const title = own(item, 'block_title') ? String(detail(item, 'block_title') ?? '') : '';
      const found = [...title.matchAll(/\((\d{1,2}) MIN\)/g)];
      const minutes = found.length === 1 ? Number(found[0][1]) : 0;
      if (minutes >= 1 && minutes <= 90) return { text: found[0][0], minutes };
      const time = own(item, 'time') ? /^(\d{1,2}) min$/.exec(String(detail(item, 'time') ?? '')) : null;
      const timeMinutes = time ? Number(time[1]) : 0;
      return timeMinutes >= 1 && timeMinutes <= 90 ? { text: time?.[0] ?? '', minutes: timeMinutes } : null;
    };
    const timed = items.filter((item) => laneIds.has(item.drill_id) && statedTime(item) !== null
      && ['none', 'light_technical'].includes(item.contact_level));
    const byTemplate: Record<string, number[]> = {};
    for (const item of timed) (byTemplate[item.template_id] ??= []).push(Number(item.ordinal));
    expect(byTemplate).toEqual(TIMED_STEPS);
    const templateRows = rows('workout-templates/seed_workout_templates.csv');
    // Lane N72 batch 2 (2026-12-17): App Overwatch approved a named-step exception for Defense Day's Clock totals.
    const N72_CLOCK_STEPS: Partial<Record<string, { steps: number[]; minutes: number }>> = {
      wtp_3557c34e022c31: { steps: [6, 7, 8], minutes: 5 },
    };
    const N72_PAGE_MARK = 'AI draft, lane N72 (written by ChatGPT, applied and checked by Claude), 2026-12-16 (OD-2026-11-20-001 OW27-09; OD-2026-11-15-011)';
    for (const [templateId, clock] of Object.entries(N72_CLOCK_STEPS)) {
      if (!clock) throw new Error(`Lane N72: missing Clock exception for ${templateId}`);
      for (const ordinal of clock.steps) {
        expect(timed.filter((item) => item.template_id === templateId && Number(item.ordinal) === ordinal)).toHaveLength(1);
      }
    }
    for (const item of timed) {
      const step = `${item.template_id} ${item.ordinal}`;
      const { text, minutes } = statedTime(item) as { text: string; minutes: number };
      const clock = N72_CLOCK_STEPS[item.template_id];
      const clockStep = clock !== undefined && clock.steps.includes(Number(item.ordinal));
      expect({ step, duration: item.duration_minutes }).toEqual({ step, duration: String(clockStep ? clock.minutes : minutes) });
      const label = JSON.parse(templateRows.find((row) => row.template_id === item.template_id)?.field_labels ?? '{}').items?.duration_minutes;
      const basis = String(label?.basis ?? '');
      const lane = clock !== undefined
        ? label?.draft === N72_PAGE_MARK && basis.includes('as lane W4-8 set them')
        : basis.startsWith('lane W4-8');
      const named = clockStep
        ? basis.includes("Steps 6, 7 and 8 now take lane N72's Clock totals: 1 min rehearsal + 3 min round + 1 min recovery = 5 each")
        : basis.includes(`${item.ordinal} ('${text}' → ${minutes})`);
      expect({ step, status: label?.status, lane, named })
        .toEqual({ step, status: 'INFERRED', lane: true, named: true });
    }
  });

  it('are reused by the approved pilot rewrite on exactly the listed steps, at their own contact level', () => {
    const all = items.filter((item) => laneById().has(item.drill_id) && !namedBy(item));
    const pagesD = all.filter((item) => PHASE1_PAGES_D.has(item.template_id));
    expect(pagesD).toHaveLength(PHASE1_PAGES_D_REUSE_COUNT);
    for (const item of pagesD) {
      expect({ step: `${item.template_id} ${item.ordinal}`, contact: item.contact_level })
        .toEqual({ step: `${item.template_id} ${item.ordinal}`, contact: laneById().get(item.drill_id)?.contact_level });
    }
    const y48 = all.filter((item) => Y48_PAGES.has(item.template_id));
    expect(y48).toHaveLength(Y48_REUSE_COUNT);
    for (const item of y48) {
      expect({ step: `${item.template_id} ${item.ordinal}`, contact: item.contact_level })
        .toEqual({ step: `${item.template_id} ${item.ordinal}`, contact: laneById().get(item.drill_id)?.contact_level });
    }
    const bt = all.filter((item) => BT_PAGES.has(item.template_id));
    expect(bt).toHaveLength(BT_REUSE_COUNT);
    expect([...new Set(bt.map((item) => item.template_id))].sort()).toEqual([
      'wtp_4d509fa48087ab', 'wtp_52f7e4342df818', 'wtp_53b2fb2632b55b', 'wtp_a6af9b142437ca',
      'wtp_b368e0355b3bbb', 'wtp_bdb23cdf150b86', 'wtp_d6eb362e8eca13', 'wtp_f581f36db0076e',
      'wtp_fe550473f8a412',
    ]);
    for (const item of bt) {
      expect({ step: `${item.template_id} ${item.ordinal}`, contact: item.contact_level })
        .toEqual({ step: `${item.template_id} ${item.ordinal}`, contact: laneById().get(item.drill_id)?.contact_level });
    }
    const workouts = all.filter((item) => WORKOUT_PAGES.has(item.template_id));
    expect(workouts).toHaveLength(WORKOUT_REUSE_COUNT);
    for (const item of workouts) {
      expect({ step: `${item.template_id} ${item.ordinal}`, contact: item.contact_level })
        .toEqual({ step: `${item.template_id} ${item.ordinal}`, contact: laneById().get(item.drill_id)?.contact_level });
    }
    const camp = all.filter((item) => CAMP_PAGES.has(item.template_id));
    expect(camp).toHaveLength(CAMP_REUSE_COUNT);
    expect([...new Set(camp.map((item) => item.template_id))].sort()).toEqual([
      'wtp_00341d6779d8a3', 'wtp_04a930e185b4b4', 'wtp_138c9303388f12',
      'wtp_48cc724a1f156c', 'wtp_583ad018ccd5a5', 'wtp_6ac2062d547071',
      'wtp_8ba57eef012922', 'wtp_99da235b7b650d', 'wtp_a17754a392a3b2',
      'wtp_aa7a1b3eb97990', 'wtp_b60f8ac7591265', 'wtp_bc317f14c880d9',
      'wtp_cab1866257f7c6', 'wtp_d73185e2f7d8b8', 'wtp_d965c3e8b300a5',
      'wtp_e4f283a353a62f',
    ]);
    // A camp step may sit below its drill only when it names a scale level and states that level's own contact
    // (App Overwatch, 2026-12-17, CAMP-1, refining #2753's rule; seedNotesContact.test.ts): the weigh-in day's warm-up at level A.
    const levelContact = new Map(rows('drill-library/seed_drill_scale_levels.csv').map((level) => [`${level.drill_id} ${level.scale_level}`, level.contact_level]));
    for (const item of camp) {
      const atOwnLevel = item.scale_level !== '' && levelContact.get(`${item.drill_id} ${item.scale_level}`) === item.contact_level;
      expect({ step: `${item.template_id} ${item.ordinal}`, contact: item.contact_level })
        .toEqual({ step: `${item.template_id} ${item.ordinal}`, contact: atOwnLevel ? item.contact_level : laneById().get(item.drill_id)?.contact_level });
    }
    const reused = all.filter((item) => !PHASE1_PAGES_D.has(item.template_id) && !Y48_PAGES.has(item.template_id) && !BT_PAGES.has(item.template_id) && !CAMP_PAGES.has(item.template_id) && !WORKOUT_PAGES.has(item.template_id));
    expect(reused.map((item) => `${item.template_id} ${item.ordinal}`).sort()).toEqual(Object.keys(PILOT_REWRITE_REUSE).sort());
    for (const item of reused) {
      expect({ step: `${item.template_id} ${item.ordinal}`, drill: item.drill_id, contact: item.contact_level || 'none' })
        .toEqual({ step: `${item.template_id} ${item.ordinal}`, drill: PILOT_REWRITE_REUSE[`${item.template_id} ${item.ordinal}`], contact: laneById().get(item.drill_id)?.contact_level });
    }
  });

  it('are linked only from the steps they name', () => {
    const named = new Map(laneDrills.map((drill) => [drill.drill_id, new Set(namedSteps(drill).steps)]));
    for (const item of items.filter((candidate) => named.has(candidate.drill_id) && !isPilotReuse(candidate))) {
      expect({ drill: item.drill_id, step: `${item.template_id} ${item.ordinal}`, named: named.get(item.drill_id)?.has(`${item.template_id} ${item.ordinal}`) })
        .toEqual({ drill: item.drill_id, step: `${item.template_id} ${item.ordinal}`, named: true });
    }
  });
});
