// Lane CAMP-1: the Eight-week camp (trk_a5e16184502c0f), its 56 plan days and 19 pages
// (docs/content-review/camp/CAMP1_IDS.md), read from the committed CSVs through the content-import core's parser.
//
// - 8 blocks of one week; `week` is the week of the whole plan (the importer's rule, contentImport/specs/trainingTracks.ts)
//   and ordinals run 1 to 7 in each block. Weeks 1 to 7 run Day 1 to Day 7; week 8 counts the days out, the bout day
//   last (ordinal 7, CAMP-SHEET.md CD12). No week lists a day twice.
// - Every day opens the page CAMP-SHEET.md's plan-day table names, current and active in the seed: 5 days out opens the
//   Day 7 page, and the bout day keeps its lineage (wtp_c0c9286e8bc870, revised in place, a new version at load).
// - The 18 new pages are version 1 under their own ids, and take requires_coach_authorization, stage_keys and active
//   from the bout-day page (CAMP-1 brief, item 4). Every step links a current drill that lists one of the track's
//   stages or none; no step states less contact than its drill, except at its own scale level's contact (App
//   Overwatch, 2026-12-17, CAMP-1); a step above light_technical carries no minutes or reps in its columns (the app's
//   pilot_wti_no_contact_volume check). A page books its steps' minutes, and a two-slot day its longest slot (lane AP's
//   Q1 A, docs/backbone/AMATEUR_PRO_PROVENANCE.md:93).
// - Under 18 (startableTracks.ts): the plan stays carriesLoadOrTaper true, so it stays hidden for minors unless the
//   coach ticks the box (OD-2026-10-04-014).

import fs from 'node:fs';
import path from 'node:path';

import { committedPath, datasetSpec } from './contentImport/specs';
import type { ParsedFile } from './contentImport/types';
import { parseFile } from './contentImport/validate';
import { VOCABULARIES } from './contentImport/vocabularies';
import { STARTABLE_TRACKS } from './startableTracks';

const SEED_DATA = path.join(__dirname, '..', '..', '..', 'seed-data');

function committedFile(dataset: 'training-tracks' | 'workout-templates' | 'drill-library', file: string): ParsedFile {
  const spec = datasetSpec(dataset).files.find((candidate) => candidate.file === file);
  if (!spec) throw new Error(`no spec for ${file}`);
  const relative = committedPath(spec);
  const { file: parsed, findings } = parseFile(relative, spec, fs.readFileSync(path.join(SEED_DATA, relative), 'utf8'));
  if (findings.length > 0) throw new Error(`${relative} did not parse: ${findings[0].message}`);
  return parsed;
}

const TRACK = 'trk_a5e16184502c0f';
const BOUT = 'wtp_c0c9286e8bc870';
const STAGES = ['T2', 'AM1', 'AM2', 'AM3', 'PR1', 'PR2', 'PR3', 'PR4', 'PR5'];
const CONTACT: readonly string[] = VOCABULARIES.contact_level.values;
/** The 18 new pages (CAMP1_IDS.md). */
const P = {
  d1Wk1: 'wtp_d965c3e8b300a5', d1Wk2: 'wtp_48cc724a1f156c', d1Wk36: 'wtp_138c9303388f12', d1Wk457: 'wtp_cab1866257f7c6',
  d2Wk12: 'wtp_bc317f14c880d9', d2Wk37: 'wtp_8ba57eef012922', d3: 'wtp_a17754a392a3b2', d4Wk14: 'wtp_583ad018ccd5a5',
  d4Wk56: 'wtp_99da235b7b650d', d5: 'wtp_e4f283a353a62f', d6Sparring: 'wtp_00341d6779d8a3', d6CompSim: 'wtp_f84dd525569400',
  d7: 'wtp_139e12d5ddd3c4', out11: 'wtp_d73185e2f7d8b8', out7: 'wtp_6ac2062d547071', out6: 'wtp_04a930e185b4b4',
  out4And3: 'wtp_aa7a1b3eb97990', out2: 'wtp_b60f8ac7591265',
} as const;
const NEW_PAGES: readonly string[] = Object.values(P);
const DAYS = ['Day 1', 'Day 2', 'Day 3', 'Day 4', 'Day 5', 'Day 6', 'Day 7'];
const OUT = ['7 days out', '6 days out', '5 days out', '4 days out', '3 days out', '2 days out', '1 (bout day)'];
/** CAMP-SHEET.md's plan-day table, a row per week. */
const WEEKS: readonly (readonly string[])[] = [
  [P.d1Wk1, P.d2Wk12, P.d3, P.d4Wk14, P.d5, P.d6Sparring, P.d7],
  [P.d1Wk2, P.d2Wk12, P.d3, P.d4Wk14, P.d5, P.d6Sparring, P.d7],
  [P.d1Wk36, P.d2Wk37, P.d3, P.d4Wk14, P.d5, P.d6Sparring, P.d7],
  [P.d1Wk457, P.d2Wk37, P.d3, P.d4Wk14, P.d5, P.d6Sparring, P.d7],
  [P.d1Wk457, P.d2Wk37, P.d3, P.d4Wk56, P.d5, P.d6CompSim, P.d7],
  [P.d1Wk36, P.d2Wk37, P.d3, P.d4Wk56, P.d5, P.d6CompSim, P.d7],
  [P.d1Wk457, P.d2Wk37, P.d3, P.out11, P.d5, P.d6Sparring, P.d7],
  [P.out7, P.out6, P.d7, P.out4And3, P.out4And3, P.out2, BOUT],
];

const sessions = committedFile('training-tracks', 'seed_track_block_sessions.csv').rows.map(({ values }) => values);
const blocks = committedFile('training-tracks', 'seed_track_blocks.csv').rows.map(({ values }) => values);
const templates = committedFile('workout-templates', 'seed_workout_templates.csv').rows.map(({ values }) => values);
const items = committedFile('workout-templates', 'seed_workout_template_items.csv').rows.map(({ values }) => values);
const drills = new Map(committedFile('drill-library', 'seed_drill_library.csv').rows.map(({ values }) => [values.drill_id, values]));
/** Each drill's scale level -> that level's own contact_level. */
const levelContact = new Map(committedFile('drill-library', 'seed_drill_scale_levels.csv').rows.map(({ values }) => [`${values.drill_id} ${values.scale_level}`, values.contact_level]));
const days = sessions.filter((row) => row.track_id === TRACK)
  .sort((a, b) => Number(a.block_order) - Number(b.block_order) || Number(a.ordinal) - Number(b.ordinal));
const page = (id: string) => templates.find((row) => row.template_id === id);
const stepsOf = (id: string) => items.filter((item) => item.template_id === id).sort((a, b) => Number(a.ordinal) - Number(b.ordinal));
const details = (cell: string | undefined): Record<string, unknown> => (cell ? JSON.parse(cell) : {});

describe('the Eight-week camp (lane CAMP-1, committed rows)', () => {
  it('runs 8 one-week blocks of 7 days, ordinals 1 to 7 a block, week of the whole plan, the bout day last', () => {
    expect(days).toHaveLength(56);
    expect(blocks.filter((row) => row.track_id === TRACK).map((row) => [row.block_order, row.weeks]).sort())
      .toEqual(['1', '2', '3', '4', '5', '6', '7', '8'].map((order) => [order, '1']));
    days.forEach((row, index) => {
      const week = Math.floor(index / 7) + 1;
      expect({ at: index, block: row.block_order, ordinal: row.ordinal, week: row.week, day: row.day })
        .toEqual({ at: index, block: String(week), ordinal: String((index % 7) + 1), week: String(week), day: (week < 8 ? DAYS : OUT)[index % 7] });
    });
    const seen = days.map((row) => `${row.week} ${row.day}`);
    expect(new Set(seen).size).toBe(seen.length);
  });

  it('opens on each day the page the sheet names, current and active in the seed', () => {
    for (const row of days) {
      const at = `${row.week} ${row.day}`;
      expect({ at, page: row.template_lineage_id }).toEqual({ at, page: WEEKS[Number(row.week) - 1][Number(row.ordinal) - 1] });
      const current = templates.filter((t) => t.lineage_id === row.template_lineage_id && t.superseded_at === '' && t.active === 'true');
      expect({ at, current: current.length }).toEqual({ at, current: 1 });
    }
    expect(days.find((row) => row.day === '5 days out')?.template_lineage_id).toBe(P.d7);
    expect(days.find((row) => row.day === '1 (bout day)')?.template_lineage_id).toBe(BOUT);
  });

  it('adds 18 version-1 pages that take the bout-day page\'s sign-off, stages and active', () => {
    const bout = page(BOUT)!;
    expect([bout.requires_coach_authorization, bout.stage_keys, bout.active]).toEqual(['false', STAGES.join('|'), 'true']);
    for (const id of NEW_PAGES) {
      const row = page(id);
      expect({ id, lineage: row?.lineage_id, version: row?.version, supersedes: row?.supersedes_template_id, superseded: row?.superseded_at,
        signOff: row?.requires_coach_authorization, stages: row?.stage_keys, active: row?.active })
        .toEqual({ id, lineage: id, version: '1', supersedes: '', superseded: '', signOff: 'false', stages: bout.stage_keys, active: 'true' });
    }
  });

  it('links every step to a current drill of the track\'s stages, below its drill only at its own level\'s contact, a live step without volume', () => {
    const steps = [...NEW_PAGES, BOUT].flatMap((id) => stepsOf(id));
    expect(steps).toHaveLength(161);
    for (const step of steps) {
      const drill = drills.get(step.drill_id);
      const at = `${step.template_id} ${step.ordinal}`;
      const stages = (drill?.stage_keys ?? '').split('|').filter(Boolean);
      expect({ at, current: drill?.superseded_at === '' && drill?.active.toLowerCase() === 'true' }).toEqual({ at, current: true });
      expect({ at, stagesFit: stages.length === 0 || stages.some((stage) => STAGES.includes(stage)) }).toEqual({ at, stagesFit: true });
      // Below its drill only at its own scale level's contact (App Overwatch, 2026-12-17, CAMP-1; seedNotesContact.test.ts).
      const atOwnLevel = step.scale_level !== '' && levelContact.get(`${step.drill_id} ${step.scale_level}`) === step.contact_level;
      expect({ at, belowDrill: CONTACT.indexOf(step.contact_level) < CONTACT.indexOf(drill!.contact_level) && !atOwnLevel }).toEqual({ at, belowDrill: false });
      if (CONTACT.indexOf(step.contact_level) > CONTACT.indexOf('light_technical')) expect({ at, minutes: step.duration_minutes, reps: step.rep_count }).toEqual({ at, minutes: '', reps: '' });
    }
  });

  it('books each page\'s steps, a two-slot day its longest slot', () => {
    for (const id of [...NEW_PAGES, BOUT]) {
      const slots = new Map<string, number>();
      for (const step of stepsOf(id)) {
        const extra = details(step.details);
        const slot = String(extra.slot ?? '-');
        slots.set(slot, (slots.get(slot) ?? 0) + Number(step.duration_minutes || 0) + Number(extra.duration_minutes ?? 0));
      }
      const booked = slots.size > 1 ? Math.max(...slots.values()) : [...slots.values()][0];
      expect({ id, minutes: page(id)?.duration_minutes }).toEqual({ id, minutes: String(booked) });
    }
  });

  it('stays hidden for under-18s unless the coach ticks the box (carriesLoadOrTaper true)', () => {
    expect(STARTABLE_TRACKS.find((track) => track.lineageId === TRACK)?.carriesLoadOrTaper).toBe(true);
  });
});
