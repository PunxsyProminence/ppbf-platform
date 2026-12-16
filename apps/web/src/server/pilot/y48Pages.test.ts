// Lane Y48-1 (wave 12 brief of 2026-12-15; OD-2026-12-11-004, OD-2026-12-11-005): the 48-session youth manual
// (trk_c517c15740fb41) gets one page per week, used for all four sessions of that week. Weeks 1, 5 and 9 are the
// three committed pages rewritten in place under their lineage ids; the other nine are new. Read from the committed
// CSVs through the content-import core's own parser:
//
// - No draft placeholder (`NEW-...`) reaches a seed file; each new page has the id every committed template has
//   ('wtp_' and the first 14 hex of sha256 of its name, contentImport/ids.ts MINT.template). The three rewrites keep
//   theirs, though their names changed (ids.ts: a renamed item keeps its id).
// - Each page runs 60 minutes in the manual's five blocks, 8, 12, 15, 15 and 10 minutes, so the committed block
//   notes (warm-up 0-8, technical 8-20, conditioning 35-50) still hold; all twelve carry them unchanged.
// - Every step links a current active drill at that drill's contact level, which is none; so contact_structure is
//   non_contact by the contactStructure rule (sessionScriptAuthoring.ts).
// - Each old step's details stay on the step of the same page that now does its work, or, where the work moved to
//   another week, the page lists it in details.replaced_steps with the page that now does it (OD-2026-11-17-002, as
//   #2749). A step that was not there before has no details.
// - The AI-draft mark is on every drafted field, with the brief's reason text; never "floor tested". A new page
//   carries no evidence entry; the three rewrites keep theirs.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { breaksCueRule, isConditioningLabel } from '../../lib/drillCueRule';
import { MINT } from './contentImport/ids';
import { committedPath, datasetSpec } from './contentImport/specs';
import type { ParsedFile } from './contentImport/types';
import { parseFile } from './contentImport/validate';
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

type Row = Record<string, string>;
const templates = committedFile('workout-templates', 'seed_workout_templates.csv').rows.map(({ values }) => values);
const items = committedFile('workout-templates', 'seed_workout_template_items.csv').rows.map(({ values }) => values);
const drills = new Map(committedFile('drill-library', 'seed_drill_library.csv').rows.map(({ values }) => [values.drill_id, values]));
const cueRows = committedFile('drill-library', 'seed_drill_cues.csv').rows.map(({ values }) => values);

/** The twelve weekly pages in week order (docs/content-review/y48/Y48_IDS.md). */
const WEEKS: readonly string[] = [
  'wtp_43c793b8f90e77', // week 1, rewritten
  'wtp_81f0ab5581a3b3', // week 2, NEW-y48-week-2
  'wtp_2b7c8ac59ea433', // week 3, NEW-y48-week-3
  'wtp_8bfa845493a84f', // week 4, NEW-y48-week-4
  'wtp_ed57bea28de0f7', // week 5, rewritten
  'wtp_f217d6d136229b', // week 6, NEW-y48-week-6
  'wtp_bc55dbbcbf167d', // week 7, NEW-y48-week-7
  'wtp_b94816e33f8881', // week 8, NEW-y48-week-8
  'wtp_d861f584584788', // week 9, rewritten
  'wtp_710a694c45709c', // week 10, NEW-y48-week-10
  'wtp_fa12736d4b250c', // week 11, NEW-y48-week-11
  'wtp_2c8a405f33ba20', // week 12, NEW-y48-week-12
];
const REWRITES = [WEEKS[0], WEEKS[4], WEEKS[8]];
const NEW_PAGES = WEEKS.filter((id) => !REWRITES.includes(id));

/** The committed block notes of all three pages at main cd02e535 (DOC-151), kept unchanged on all twelve. */
const BLOCK_NOTES = [
  { block: 'warmup', block_time: '0–8 min', note: 'Coaching cue: Posture before speed.' },
  { block: 'technical', block_time: '8–20 min', note: 'Coaching standard: Guard returns after every punch.' },
  { block: 'conditioning', block_time: '35–50 min', note: 'Rule: Technique breakdown = reset.' },
];
const BLOCK_MINUTES: [string, number][] = [['warmup', 8], ['technical', 12], ['applied_rounds', 15], ['conditioning', 15], ['character_integration', 10]];
const BLOCK_TIME: Record<string, string> = {
  warmup: '0–8 min', technical: '8–20 min', applied_rounds: '20–35 min', conditioning: '35–50 min', character_integration: '50–60 min',
};

/** The rewrites' old steps at main cd02e535, by ordinal: each step's drill (its details were its block's time). */
const OLD_STEPS: Record<string, [string, string][]> = {
  wtp_43c793b8f90e77: [
    ['drl_dce3452a913583', 'warmup'], ['drl_40f93d01bd4b69', 'warmup'], ['drl_79538b5ffad0d9', 'technical'],
    ['drl_73fdc4c1546d8f', 'technical'], ['drl_4803fcc892043a', 'technical'], ['drl_bbf178262859b4', 'technical'],
    ['drl_2bd1d0742ece8d', 'applied_rounds'], ['drl_8c42877a38946f', 'applied_rounds'], ['drl_5927f2f35347c2', 'applied_rounds'],
    ['drl_6396e76abea2e0', 'conditioning'], ['drl_ba386c3e7d41e1', 'conditioning'], ['drl_0ef91e6a066df9', 'character_integration'],
    ['drl_0967cc300cfc5e', 'character_integration'], ['drl_1e56dfc77428eb', 'character_integration'],
  ],
  wtp_ed57bea28de0f7: [
    ['drl_dce3452a913583', 'warmup'], ['drl_40f93d01bd4b69', 'warmup'], ['drl_1e5bca7ee0270c', 'technical'],
    ['drl_1018aaf93ab01e', 'technical'], ['drl_e27266e197f9b4', 'technical'], ['drl_3f49ec223f945f', 'technical'],
    ['drl_2bd1d0742ece8d', 'applied_rounds'], ['drl_8c42877a38946f', 'applied_rounds'], ['drl_5927f2f35347c2', 'applied_rounds'],
    ['drl_4df0b9ab4b632c', 'conditioning'], ['drl_1508f028c4ce4e', 'conditioning'], ['drl_4cc1133e4158e8', 'character_integration'],
    ['drl_0967cc300cfc5e', 'character_integration'], ['drl_1e56dfc77428eb', 'character_integration'],
  ],
  wtp_d861f584584788: [
    ['drl_dce3452a913583', 'warmup'], ['drl_40f93d01bd4b69', 'warmup'], ['drl_d822a0557f8882', 'technical'],
    ['drl_b97cc0357410f4', 'technical'], ['drl_72ef6e618606cf', 'technical'], ['drl_b0963dc04e4e4b', 'technical'],
    ['drl_2bd1d0742ece8d', 'applied_rounds'], ['drl_8c42877a38946f', 'applied_rounds'], ['drl_5927f2f35347c2', 'applied_rounds'],
    ['drl_273f6b1e785e96', 'conditioning'], ['drl_7c236b9eb91129', 'conditioning'], ['drl_b6903e7c2c7291', 'character_integration'],
    ['drl_0967cc300cfc5e', 'character_integration'], ['drl_1e56dfc77428eb', 'character_integration'],
  ],
};
/** sha256 of each rewrite's evidence cell at main cd02e535: the rewrite keeps it. */
const EVIDENCE_SHA256: Record<string, string> = {
  wtp_43c793b8f90e77: '0f57a513cf52dc0afd9aa7aeb6123bd67512dfeb2b7f8ada8150bf13b09c62c3',
  wtp_ed57bea28de0f7: '2f47f6647d4fc08ca050631e1e989924e0cb07f231de9a0414880f58234cbe9e',
  wtp_d861f584584788: '873a7cd6414c64a22b851853e1e8d1fbc8a33751d5f3cf0c9879cc573ea27a34',
};

/**
 * sha256 of each page's content as the drafts give it (overwatch/phase1-content-drafts f2d64e29; a one-off script found
 * all 1,412 fields equal to the drafts): JSON of [name, session_type, difficulty, age_band, duration_minutes, intent,
 * coach_notes, steps], each step [ordinal, block, drill_id, free_text_drill, duration_minutes, rep_count, contact_level,
 * scale_level, coach_note] in ordinal order. The drafts are not committed, so this is what holds a step's drill, level
 * and words to them (reviewer A on #2818: a swapped drill at contact none passed every other check).
 */
const CONTENT_SHA256: Record<string, string> = {
  wtp_43c793b8f90e77: '12ebfe7c9db733be4809cf68dc8c6c24ddaae420f9a7ebe0e5e2afe1356f72fb',
  wtp_81f0ab5581a3b3: '5f1cc3c20fd688bd389a5d253ce4ca632ce853955e6db318f19993f4af7013b3',
  wtp_2b7c8ac59ea433: '0c3e1cfe302857ee4f6a9e5fb1ad0e3e268396dcf2f76f1b7fe44427e5e81ddf',
  wtp_8bfa845493a84f: '8e7be3a30124361bcfe9a71e4c2ea801c1338260f151f99f12e49c3b78defa73',
  wtp_ed57bea28de0f7: '4f7d2a0e6ed62243ad6cd85957671be9354e64f3f8917b78efdec5cb5b3f025f',
  wtp_f217d6d136229b: '93e324987df4b5299bdba215f4079487b2b0b4c8cbf18d6be2618cd03afbc6d8',
  wtp_bc55dbbcbf167d: '0549bee5bd35a69908c74cee5974bfba5c69f5b0f4ba296fee328e1bbcebc64e',
  wtp_b94816e33f8881: '99951159581501614276a2702c083f51cc3193db9b9ef2af5cb09b0a3e5ad82b',
  wtp_d861f584584788: '53365fbcad8270d47de7e70a7118fa6438716698cd3cb7a5a39274eeb494e567',
  wtp_710a694c45709c: '943eacc3cc1776057b118edb67dd6fd4e8d7d4875d5daf95228b75dd3c2e4cfd',
  wtp_fa12736d4b250c: '7aa9289eea6f60db5530688e7f77161848a38aa3170f909168fb0171a3c95cce',
  wtp_2c8a405f33ba20: 'e44146519fbba15ec2569515d3460e91d59bf79f3a5338582353000f3dd8deb6',
};

const MARK = 'AI draft, lane Y48-1, 2026-12-16 (OD-2026-12-11-004; OD-2026-12-11-005; OD-2026-11-15-011)';
const REASON = ['ChatGPT', 'checked by script', 'nine fresh readers (REPORTED', 'end-of-build review list', 'not tested on the floor'];
const DRAFTED_ON_REWRITES = ['name', 'intent', 'coach_notes', 'items'];
const DRAFTED_ON_NEW = ['name', 'session_type', 'difficulty', 'age_band', 'duration_minutes', 'intent', 'coach_notes', 'items'];

const page = (id: string): Row => {
  const row = templates.find((candidate) => candidate.template_id === id);
  if (!row) throw new Error(`no committed page ${id}`);
  return row;
};
const stepsOf = (id: string): Row[] => items.filter((item) => item.template_id === id).sort((a, b) => Number(a.ordinal) - Number(b.ordinal));
const details = (row: Row): Record<string, unknown> => (row.details ? JSON.parse(row.details) : {});
const labels = (row: Row): Record<string, Record<string, unknown>> => JSON.parse(row.field_labels);

describe('the 48-session youth manual, one page per week (lane Y48-1, committed rows)', () => {
  it('has no draft placeholder in any seed file, and each new page has the minted id of its name', () => {
    for (const file of ['workout-templates/seed_workout_templates.csv', 'workout-templates/seed_workout_template_items.csv', 'training-tracks/seed_track_block_sessions.csv']) {
      expect({ file, placeholder: fs.readFileSync(path.join(SEED_DATA, file), 'utf8').includes('NEW-y48') }).toEqual({ file, placeholder: false });
    }
    for (const id of NEW_PAGES) expect({ id, minted: MINT.template(page(id).name) }).toEqual({ id, minted: id });
    expect(new Set(templates.map((row) => row.template_id)).size).toBe(templates.length);
  });

  it('holds each page\'s words, steps, drills and levels to the drafts', () => {
    for (const id of WEEKS) {
      const row = page(id);
      const steps = stepsOf(id).map((step) => [step.ordinal, step.block, step.drill_id, step.free_text_drill, step.duration_minutes,
        step.rep_count, step.contact_level, step.scale_level, step.coach_note]);
      const text = JSON.stringify([row.name, row.session_type, row.difficulty, row.age_band, row.duration_minutes, row.intent, row.coach_notes, steps]);
      expect({ id, sha256: createHash('sha256').update(text, 'utf8').digest('hex') }).toEqual({ id, sha256: CONTENT_SHA256[id] });
    }
  });

  it('names each page by its week, Monday to Thursday', () => {
    WEEKS.forEach((id, index) => {
      expect({ id, name: page(id).name }).toEqual({ id, name: `48-Session Fully Scripted Youth Coaching Manual — Week ${index + 1}, Monday to Thursday` });
    });
  });

  it('keeps the system columns: the rewrites under their lineage at version 1, the new pages version 1 of their own', () => {
    for (const id of WEEKS) {
      const row = page(id);
      expect({ id, system: [row.lineage_id, row.version, row.supersedes_template_id, row.superseded_at, row.created_by_account_id] })
        .toEqual({ id, system: [id, '1', '', '', ''] });
      expect({ id, fields: [row.session_type, row.difficulty, row.age_band, row.duration_minutes, row.requires_coach_authorization, row.active, row.stage_keys] })
        .toEqual({ id, fields: ['technical', 'beginner', 'youth', '60', 'false', 'true', 'Y1|Y2'] });
    }
  });

  it('runs each page 60 minutes in the five blocks, 8, 12, 15, 15 and 10, with ordinals 1 to n', () => {
    for (const id of WEEKS) {
      const steps = stepsOf(id);
      expect({ id, ordinals: steps.map((step) => Number(step.ordinal)) }).toEqual({ id, ordinals: steps.map((_, index) => index + 1) });
      const blocks: [string, number][] = [];
      for (const step of steps) {
        const last = blocks[blocks.length - 1];
        if (last && last[0] === step.block) last[1] += Number(step.duration_minutes);
        else blocks.push([step.block, Number(step.duration_minutes)]);
      }
      expect({ id, blocks }).toEqual({ id, blocks: BLOCK_MINUTES });
    }
  });

  it('keeps the committed block notes on all twelve, and non_contact by the contactStructure rule', () => {
    for (const id of WEEKS) {
      const own = details(page(id));
      expect({ id, notes: own.block_notes, contact: own.contact_structure }).toEqual({ id, notes: BLOCK_NOTES, contact: 'non_contact' });
      expect({ id, rule: contactStructure(stepsOf(id).map((step) => ({ contact_level: step.contact_level }))) }).toEqual({ id, rule: 'non_contact' });
      expect({ id, keys: Object.keys(own).sort() })
        .toEqual({ id, keys: id === 'wtp_ed57bea28de0f7' ? ['block_notes', 'contact_structure', 'replaced_steps'] : ['block_notes', 'contact_structure'] });
    }
  });

  it('links a current active drill on every step, at the drill\'s own contact level, with no sign-off and the cue rule met', () => {
    const cued = new Set(cueRows.filter((cue) => cue.cue_text.trim() !== '').map((cue) => cue.drill_id));
    const used = new Set<string>();
    for (const id of WEEKS) {
      for (const step of stepsOf(id)) {
        const at = `${id} ${step.ordinal}`;
        const drill = drills.get(step.drill_id);
        if (!drill) throw new Error(`${at}: no drill ${step.drill_id}`);
        used.add(step.drill_id);
        expect({ at, free: step.free_text_drill, current: drill.active === 'true' && drill.superseded_at === '', contact: step.contact_level, drill: drill.contact_level })
          .toEqual({ at, free: '', current: true, contact: 'none', drill: 'none' });
        expect({ at, signOff: drill.requires_coach_authorization }).toEqual({ at, signOff: 'false' });
        expect({ at, breaks: breaksCueRule({ conditioning: isConditioningLabel(drill.discipline), cues: cued.has(drill.drill_id) ? ['cue'] : [] }) })
          .toEqual({ at, breaks: false });
      }
    }
    expect(used.size).toBe(28);
    // The one drill with no cue is a conditioning drill, which the rule does not ask a cue of (OD-2026-10-06-026).
    expect([...used].filter((id) => !cued.has(id))).toEqual(['drl_7c236b9eb91129']);
    expect(drills.get('drl_7c236b9eb91129')?.discipline).toBe('conditioning');
  });

  it('keeps each old step\'s details on the step that now does its work, and gives a new step none', () => {
    const kept = new Set<string>();
    for (const id of REWRITES) {
      const steps = stepsOf(id);
      const replaced = (details(page(id)).replaced_steps ?? []) as { ordinal: number; drill_id: string; details: unknown; now_on: string; line: string; contact_level: string }[];
      OLD_STEPS[id].forEach(([drillId, block], index) => {
        const at = `${id} old step ${index + 1}`;
        const oldDetails = JSON.stringify({ block_time: BLOCK_TIME[block] });
        const home = steps.filter((step) => step.drill_id === drillId);
        const moved = replaced.filter((entry) => entry.ordinal === index + 1);
        if (home.length > 0) {
          expect({ at, home: home.length, details: home[0].details, block: home[0].block, moved: moved.length }).toEqual({ at, home: 1, details: oldDetails, block, moved: 0 });
          kept.add(`${id} ${home[0].ordinal}`);
        } else {
          // Its work moved to other weeks: named, with the page that now does it, which links the same drill.
          expect({ at, moved: moved.map((entry) => [entry.drill_id, JSON.stringify(entry.details), entry.contact_level]) })
            .toEqual({ at, moved: [[drillId, oldDetails, 'none']] });
          expect({ at, nowOnLinks: stepsOf(moved[0].now_on).some((step) => step.drill_id === drillId), week: WEEKS.includes(moved[0].now_on) })
            .toEqual({ at, nowOnLinks: true, week: true });
        }
      });
      expect({ id, replaced: replaced.length }).toEqual({ id, replaced: id === 'wtp_ed57bea28de0f7' ? 1 : 0 });
    }
    // Week 5's step 11, the fourth-round simulation, moved to weeks 7 and 8, as its typed line says.
    expect((details(page('wtp_ed57bea28de0f7')).replaced_steps as { line: string; now_on: string }[]).map((entry) => [entry.line, entry.now_on]))
      .toEqual([['Add 4th round simulation in Weeks 7–8', 'wtp_bc55dbbcbf167d']]);
    expect(stepsOf('wtp_b94816e33f8881').some((step) => step.drill_id === 'drl_1508f028c4ce4e')).toBe(true);
    for (const id of WEEKS) {
      for (const step of stepsOf(id)) {
        if (!kept.has(`${id} ${step.ordinal}`)) expect({ at: `${id} ${step.ordinal}`, details: step.details }).toEqual({ at: `${id} ${step.ordinal}`, details: '' });
      }
    }
    expect(kept.size).toBe(41);
  });

  it('marks every drafted field as an AI draft with the reason, never as floor tested', () => {
    for (const id of WEEKS) {
      const own = labels(page(id));
      const drafted = REWRITES.includes(id) ? DRAFTED_ON_REWRITES : DRAFTED_ON_NEW;
      for (const field of drafted) {
        const label = own[field];
        expect({ id, field, draft: label?.draft, status: label?.status }).toEqual({ id, field, draft: MARK, status: 'INFERRED' });
      }
      for (const field of ['intent', 'coach_notes', 'items']) {
        const basis = String(own[field]?.basis ?? '');
        for (const part of REASON) expect({ id, field, part, has: basis.includes(part) }).toEqual({ id, field, part, has: true });
      }
      expect({ id, floorTested: /floor[- ]tested/i.test(page(id).field_labels) }).toEqual({ id, floorTested: false });
      expect({ id, mark: page(id).coach_notes.startsWith('AI draft — coach to edit.') }).toEqual({ id, mark: true });
      expect({ id, contact: own.contact_structure?.status, block: own.block_notes?.status }).toEqual({ id, contact: 'INFERRED', block: 'OBSERVED' });
    }
  });

  it('gives a new page no evidence entry, and keeps each rewrite\'s', () => {
    for (const id of NEW_PAGES) expect({ id, evidence: page(id).evidence }).toEqual({ id, evidence: '' });
    for (const id of REWRITES) {
      expect({ id, sha256: createHash('sha256').update(page(id).evidence, 'utf8').digest('hex') }).toEqual({ id, sha256: EVIDENCE_SHA256[id] });
    }
  });
});
