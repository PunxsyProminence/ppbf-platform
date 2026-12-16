// Lane Y48-1, piece 2: the 48 days of the 48-session youth manual (trk_c517c15740fb41), one page per week
// (docs/content-review/y48/Y48_IDS.md), from the drafts' day map, read from the committed CSVs through the
// content-import core's parser.
//
// - 12 weeks, Monday to Thursday, 4 days a week in 3 blocks of 4 weeks; `week` is the week of the whole plan (the
//   importer's rule, contentImport/specs/trainingTracks.ts) and ordinals run 1 to 16 in each block.
// - Every day of a week opens that week's page, which is current and active in the seed; no week lists a day twice.
// - Under 18 (startableTracks.ts): the plan stays carriesLoadOrTaper false, because its pages carry no load and no
//   taper. Every step is non-contact at its drill's level; no drill used needs equipment beyond a jump rope; and each
//   check week (4, 8, 12) runs the same drills, in the same order, as the week before, so it is lighter only by what
//   its steps' own notes cut, never by added work (the minutes and doses are checked by check48.py, piece 3).

import fs from 'node:fs';
import path from 'node:path';

import { committedPath, datasetSpec } from './contentImport/specs';
import type { ParsedFile } from './contentImport/types';
import { parseFile } from './contentImport/validate';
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

const TRACK = 'trk_c517c15740fb41';
const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday'];
/** The page of each week, in week order (Y48_IDS.md). */
const WEEK_PAGES: readonly string[] = [
  'wtp_43c793b8f90e77', 'wtp_81f0ab5581a3b3', 'wtp_2b7c8ac59ea433', 'wtp_8bfa845493a84f',
  'wtp_ed57bea28de0f7', 'wtp_f217d6d136229b', 'wtp_bc55dbbcbf167d', 'wtp_b94816e33f8881',
  'wtp_d861f584584788', 'wtp_710a694c45709c', 'wtp_fa12736d4b250c', 'wtp_2c8a405f33ba20',
];
const CHECK_WEEKS = [4, 8, 12];

const sessions = committedFile('training-tracks', 'seed_track_block_sessions.csv').rows.map(({ values }) => values);
const blocks = committedFile('training-tracks', 'seed_track_blocks.csv').rows.map(({ values }) => values);
const templates = committedFile('workout-templates', 'seed_workout_templates.csv').rows.map(({ values }) => values);
const items = committedFile('workout-templates', 'seed_workout_template_items.csv').rows.map(({ values }) => values);
const drills = new Map(committedFile('drill-library', 'seed_drill_library.csv').rows.map(({ values }) => [values.drill_id, values]));
const days = sessions.filter((row) => row.track_id === TRACK)
  .sort((a, b) => Number(a.block_order) - Number(b.block_order) || Number(a.ordinal) - Number(b.ordinal));
const stepsOf = (id: string) => items.filter((item) => item.template_id === id).sort((a, b) => Number(a.ordinal) - Number(b.ordinal));

describe('the 48 days of the 48-session youth manual (lane Y48-1, committed rows)', () => {
  it('are 12 weeks of Monday to Thursday in 3 blocks of 4 weeks, ordinals 1 to 16 a block, week of the whole plan', () => {
    expect(days).toHaveLength(48);
    expect(blocks.filter((row) => row.track_id === TRACK).map((row) => [row.block_order, row.weeks]).sort())
      .toEqual([['1', '4'], ['2', '4'], ['3', '4']]);
    days.forEach((row, index) => {
      const week = Math.floor(index / 4) + 1;
      expect({ at: index, block: row.block_order, ordinal: row.ordinal, week: row.week, day: row.day })
        .toEqual({ at: index, block: String(Math.ceil(week / 4)), ordinal: String((index % 16) + 1), week: String(week), day: DAYS[index % 4] });
    });
    const seen = days.map((row) => `${row.week} ${row.day}`);
    expect(new Set(seen).size).toBe(seen.length);
  });

  it('open on every day of a week that week\'s page, current and active in the seed', () => {
    for (const row of days) {
      const page = WEEK_PAGES[Number(row.week) - 1];
      expect({ day: `${row.week} ${row.day}`, page: row.template_lineage_id }).toEqual({ day: `${row.week} ${row.day}`, page });
      const current = templates.filter((template) => template.lineage_id === page && template.superseded_at === '' && template.active === 'true');
      expect({ page, current: current.length }).toEqual({ page, current: 1 });
    }
  });

  it('keep the plan carriesLoadOrTaper false: no load, no taper, nothing above non-contact', () => {
    // The flag is hand-kept (startableTracks.ts header); these are the facts it rests on for this plan.
    expect(STARTABLE_TRACKS.find((track) => track.lineageId === TRACK)?.carriesLoadOrTaper).toBe(false);
    for (const page of WEEK_PAGES) {
      expect({ page, contact: JSON.parse(templates.find((row) => row.template_id === page)?.details ?? '{}').contact_structure })
        .toEqual({ page, contact: 'non_contact' });
      for (const step of stepsOf(page)) {
        const drill = drills.get(step.drill_id);
        const at = `${page} ${step.ordinal}`;
        expect({ at, step: step.contact_level, drill: drill?.contact_level, equipment: ['', 'jump rope'].includes(drill?.equipment_needed ?? '-') })
          .toEqual({ at, step: 'none', drill: 'none', equipment: true });
      }
    }
    // A check week runs the week before's drills in the same order and the same five blocks: nothing is added.
    for (const week of CHECK_WEEKS) {
      const shape = (page: string) => stepsOf(page).map((step) => [step.block, step.drill_id]);
      expect({ week, steps: shape(WEEK_PAGES[week - 1]) }).toEqual({ week, steps: shape(WEEK_PAGES[week - 2]) });
    }
  });
});
