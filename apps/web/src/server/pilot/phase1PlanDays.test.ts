// P1CONTENT-1 PR b: blocks 2 (Scenario B) and 3 (Scenario C) of trk_eaa2ecb5091bff, rebuilt from the Phase 1 day
// map (docs/current/P1CONTENT1_PLANDAYS_PLAN.md), read from the committed CSVs through the content-import core's parser.
//
// - Every week has all seven days, each with one or two rows; a two-row day reads "<Day> morning" then
//   "<Day> evening" (morning first by ordinal), a one-row day the plain weekday (App Overwatch on #2749, 03:11Z).
// - Ordinals run 1..n per block, and every row opens a page in the seed.
// - Live days (a step at a gated contact level, medicalRestrictions.ts GATED_CONTACT_LEVELS) come from the rows:
//   Friday only in Scenario B, Wednesday and Friday in Scenario C, never two days running (Sunday to Monday too).
// - The four pages no day opens any more are left in the library and listed here (03:11Z item 4).
// - The weakest-topic weeks open the general boxing skill page on purpose (03:31Z).

import fs from 'node:fs';
import path from 'node:path';

import { committedPath, datasetSpec } from './contentImport/specs';
import type { ParsedFile } from './contentImport/types';
import { parseFile } from './contentImport/validate';
import { GATED_CONTACT_LEVELS } from './medicalRestrictions';

const SEED_DATA = path.join(__dirname, '..', '..', '..', 'seed-data');

function committedFile(dataset: 'training-tracks' | 'workout-templates', file: string): ParsedFile {
  const spec = datasetSpec(dataset).files.find((candidate) => candidate.file === file);
  if (!spec) throw new Error(`no spec for ${file}`);
  const relative = committedPath(spec);
  const { file: parsed, findings } = parseFile(relative, spec, fs.readFileSync(path.join(SEED_DATA, relative), 'utf8'));
  if (findings.length > 0) throw new Error(`${relative} did not parse: ${findings[0].message}`);
  return parsed;
}

type Row = Record<string, string>;
const TRACK = 'trk_eaa2ecb5091bff';
const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const sessions = committedFile('training-tracks', 'seed_track_block_sessions.csv').rows.map(({ values }) => values);
const templates = committedFile('workout-templates', 'seed_workout_templates.csv').rows.map(({ values }) => values);
const items = committedFile('workout-templates', 'seed_workout_template_items.csv').rows.map(({ values }) => values);
const templateIds = new Set(templates.map((row) => row.template_id));
const livePages = new Set(items
  .filter((item) => (GATED_CONTACT_LEVELS as readonly string[]).includes(item.contact_level))
  .map((item) => item.template_id));

const SCENARIOS = [
  { block: '2', name: 'Scenario B', weeks: 26, rows: 234, liveDays: ['Friday'], weakest: [25, 26] },
  { block: '3', name: 'Scenario C', weeks: 39, rows: 468, liveDays: ['Wednesday', 'Friday'], weakest: [37, 38, 39] },
];
/** Pages the plan opened before this PR that the day map names on no day; they stay active in the library. */
const UNOPENED = ['wtp_4d5eb0ed94d617', 'wtp_6bdab8e5169726', 'wtp_b604cd74564a8c', 'wtp_e3aa9cda9f1675'];
const WEAKEST_PAGE = 'wtp_c2c4bec001a56b';

const blockRows = (rows: readonly Row[], block: string) => rows
  .filter((row) => row.track_id === TRACK && row.block_order === block)
  .sort((a, b) => Number(a.ordinal) - Number(b.ordinal));
const weekdayOf = (day: string) => day.replace(/ (morning|evening)$/, '');

/** Each day of the block, in order, as "<week> <weekday>", with the rows that day holds. */
function daysOf(rows: readonly Row[]): Map<string, Row[]> {
  const days = new Map<string, Row[]>();
  for (const row of rows) {
    const key = `${row.week} ${weekdayOf(row.day)}`;
    days.set(key, [...(days.get(key) ?? []), row]);
  }
  return days;
}

/** Live days two in a row, Sunday to the next Monday included, as "<week> <weekday>". */
function liveRuns(rows: readonly Row[]): string[] {
  const ordered = [...daysOf(rows).entries()]
    .sort(([a], [b]) => {
      const [weekA, dayA] = a.split(' ');
      const [weekB, dayB] = b.split(' ');
      return Number(weekA) - Number(weekB) || WEEKDAYS.indexOf(dayA) - WEEKDAYS.indexOf(dayB);
    })
    .map(([key, dayRows]) => ({ key, live: dayRows.some((row) => livePages.has(row.template_lineage_id)) }));
  return ordered.filter((day, index) => index > 0 && day.live && ordered[index - 1].live).map((day) => day.key);
}

describe('Phase 1 plan days, blocks 2 and 3 of the amateur track (P1CONTENT-1 PR b)', () => {
  it.each(SCENARIOS)('$name: every week has all seven days, one or two rows each, morning before evening', ({ block, weeks, rows: count }) => {
    const rows = blockRows(sessions, block);
    expect(rows).toHaveLength(count);
    const days = daysOf(rows);
    expect([...days.keys()].sort()).toEqual(
      Array.from({ length: weeks }, (_, week) => WEEKDAYS.map((day) => `${week + 1} ${day}`)).flat().sort());
    for (const [key, dayRows] of days) {
      const weekday = key.split(' ')[1];
      expect({ key, days: dayRows.map((row) => row.day) })
        .toEqual({ key, days: dayRows.length === 1 ? [weekday] : [`${weekday} morning`, `${weekday} evening`] });
    }
  });

  it.each(SCENARIOS)('$name: ordinals run 1..n in week and weekday order, and every row opens a page in the seed', ({ block }) => {
    const rows = blockRows(sessions, block);
    expect(rows.map((row) => Number(row.ordinal))).toEqual(rows.map((_, index) => index + 1));
    const order = rows.map((row) => Number(row.week) * 10 + WEEKDAYS.indexOf(weekdayOf(row.day)));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(rows.filter((row) => !templateIds.has(row.template_lineage_id) || row.block_session_id !== '')).toEqual([]);
  });

  it.each(SCENARIOS)('$name: live days fall only on the planned weekdays, never two days running', ({ block, liveDays }) => {
    const rows = blockRows(sessions, block);
    const live = new Set(rows.filter((row) => livePages.has(row.template_lineage_id)).map((row) => weekdayOf(row.day)));
    expect([...live].sort()).toEqual([...liveDays].sort());
    expect(liveRuns(rows)).toEqual([]);
  });

  it('a live day next to another is caught, the Sunday to Monday turn included', () => {
    const live = templates.find((row) => livePages.has(row.template_id))!.template_id;
    const calm = templates.find((row) => !livePages.has(row.template_id))!.template_id;
    const day = (week: number, weekday: string, page: string) => ({ week: String(week), day: weekday, template_lineage_id: page });
    expect(liveRuns([day(1, 'Sunday', live), day(2, 'Monday', live), day(2, 'Tuesday', calm)])).toEqual(['2 Monday']);
    expect(liveRuns([day(1, 'Wednesday', live), day(1, 'Thursday', calm), day(1, 'Friday', live)])).toEqual([]);
  });

  it('leaves the four pages no day opens any more in the library, and the weakest-topic weeks open the general skill page', () => {
    const opened = new Set(blockRows(sessions, '2').concat(blockRows(sessions, '3')).map((row) => row.template_lineage_id));
    expect(UNOPENED.filter((id) => opened.has(id) || !templateIds.has(id))).toEqual([]);
    for (const { block, weakest } of SCENARIOS) {
      const weeks = new Set(blockRows(sessions, block).filter((row) => row.template_lineage_id === WEAKEST_PAGE).map((row) => Number(row.week)));
      expect([...weeks].sort((a, b) => a - b)).toEqual(weakest);
    }
  });

  it('carries no draft placeholder name into any seed file', () => {
    const found: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith('.csv') && /\bNEW-[a-z]/.test(fs.readFileSync(full, 'utf8'))) found.push(entry.name);
      }
    };
    walk(SEED_DATA);
    expect(found).toEqual([]);
  });
});
