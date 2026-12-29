import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { readCsv, writeCsv } from '../src/server/pilot/contentImport/csv';
import { FILE_SPECS } from '../src/server/pilot/contentImport/specs';

// Lane AP: the Backbone -> amateur + pro exporter. Over a small fixture Backbone built here (an
// amateur class track whose blocks carry no block_ids, a pro library track, templates with blank
// fields and their drafts, and records of other lanes it must leave out), driven through the
// module with fixture drafts; then checks on the committed seed: its counts, its drafts and labels,
// that it regenerates byte for byte from the frozen Backbone when that folder is on this machine
// (skipped elsewhere), and that every reference the loaded rows hold resolves.

const SCRIPT = path.resolve(__dirname, 'backbone-export-amateur-pro.mjs');
const SEED_DIR = path.resolve(__dirname, '../seed-data');
const FROZEN = 'C:\\Users\\jason\\OneDrive - PUNXSY PROMINENCE BOXING AND FITNESS\\PPBF-AI-Lanes\\Research\\Backbone';
const ORG = '{{PPBF_ORG_ID}}';

const TEMPLATES = 'workout-templates/seed_workout_templates.csv';
const ITEMS = 'workout-templates/seed_workout_template_items.csv';
const TRACKS = 'training-tracks/seed_training_tracks.csv';
const BLOCKS = 'training-tracks/seed_track_blocks.csv';
const SESSIONS = 'training-tracks/seed_track_block_sessions.csv';
const DRILLS = 'drill-library/seed_drill_library.csv';
const WRITTEN = [TEMPLATES, ITEMS, TRACKS, BLOCKS, SESSIONS];

const CLASS = 'trk_00000000000001';
const LIBRARY = 'trk_00000000000002';
const YOUTH = 'trk_00000000000003';
const FT1_TRACK = 'trk_d104860a7eccef';
const B1 = 'trb_00000000000001';
const B2 = 'trb_00000000000002';
const T1 = 'wtp_00000000000001';
const T2 = 'wtp_00000000000002';
const T_YR = 'wtp_00000000000003';
const T_FT1 = 'wtp_0000000000000f';
const D1 = 'drl_00000000000001';
const MARK = 'AI draft, lane AP, 2026-11-17 (OD-2026-11-17-001)';
const SHEET = 'docs/content-review/amateur-pro/TEMPLATE_DRAFTS_REVIEW.md';

type Json = Record<string, unknown>;
type Row = Record<string, string>;
const temps: string[] = [];
afterAll(() => {
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
});
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ppbf-ap-export-test-'));
  temps.push(dir);
  return dir;
}
const sha16 = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex').slice(0, 16);
const labels = (fields: string[]) => Object.fromEntries(fields.map((field) => [field, { status: 'REPORTED', sources: ['LR-050'] }]));
const research = () => ({
  evidence_category: 'research', evidence_label: 'EMERGING', check_state: 'verified', evidence_item_ids: [], registry_claim_ids: [], covers: ['CL-1'],
  citation: 'Someone et al. 2020', source_id: 'EXT-X', quote: 'A licensed sentence that must never reach the repository.',
  sp10: { limitations: 'The Backbone note stays.' },
});
const passage = () => ({ doc: 'DOC-072', doc_title: 'Pro Boxing Skill System Master Registry', sheet: 'Drill_Registry', row_id: 'S01-001', beside: ['groups'], read_for: 'DOC-023', difference: null });

const track = (id: string, stageKeys: string[], extra: Json = {}): Json => ({
  organization_id: ORG, track_id: id, lineage_id: id, name: `Track ${id}`, lane: 'standard', track: null, delivered_to_program_id: null, age_band: 'any',
  active: true, status: 'REPORTED', sources: ['LR-050'], stage_keys: stageKeys, stage_links: [], evidence: [research()], field_labels: labels(['name']), ...extra,
});
const block = (id: string, order: number, refs: Json[], extra: Json = {}): Json => ({
  organization_id: ORG, track_block_id: id, lineage_id: id, track_id: CLASS, block_order: order, title: `Block ${order}`, weeks: null, session_refs: refs,
  active: true, status: 'REPORTED', sources: ['LR-231'], stage_keys: ['T2', 'PR1'], evidence: [], field_labels: labels(['title']), ...extra,
});
const item = (ordinal: number, extra: Json = {}): Json => ({ item_id: `wti_0000000000000${ordinal}`, ordinal, block: 'technical', contact_level: 'none', ...extra });
const template = (id: string, stageKeys: string[], items: Json[], extra: Json = {}): Json => ({
  organization_id: ORG, session_kind: 'template', template_id: id, lineage_id: id, name: `Session ${id}`, session_type: 'technical', difficulty: 'advanced',
  age_band: 'any', duration_minutes: 60, intent: 'Boxing skill', coach_notes: null, requires_coach_authorization: false, contact_structure: 'non_contact', items,
  track_id: CLASS, active: true, status: 'REPORTED', sources: ['LR-231', 'Jason 2026-10-31 (D-PK67-6)'], stage_keys: stageKeys, stage_links: [], evidence: [],
  field_labels: labels(['name']), ...extra,
});

interface Fixture { tracks: Json[]; blocks: Json[]; sessions: Json[] }
function fixture(): Fixture {
  return {
    tracks: [
      // No block_ids: its blocks are taken by their own track_id.
      track(CLASS, ['T2', 'AM1', 'PR1'], { block_use_rule: { text: 'Copy and adapt' } }),
      track(LIBRARY, ['PR1', 'PR2'], {
        part_heading: 'PART 1', groups: [{ order: 1, section: 'DOC-023 lines 1-2', blocks: [{ type: 'text', text: '  Kept with its spaces  ' }], drill_refs: [] }],
        owner_passages: [passage()], session_refs: [], weekly_template: { Monday: 'Skill' },
      }),
      track(YOUTH, ['Y3', 'T1']),
      track(FT1_TRACK, ['FT1']),
    ],
    blocks: [
      block(B1, 1, [{ week: 1, day: 'Monday', template_id: T1 }, { week: 1, day: '1 (bout day)', template_id: T2 }], { plan_items: ['Strength'] }),
      block(B2, 2, []),
    ],
    sessions: [
      template(T1, ['T2', 'PR1'], [
        item(1, { drill_id: D1, slot: 'AM' }),
        item(2, { block: 'sparring', contact_level: 'controlled_sparring', free_text_drill: 'Constrained live', duration_minutes: 30, slot: 'PM' }),
      ], {
        session_type: null, duration_minutes: null, day_role: 'hard skill',
        field_labels: { ...labels(['name']), duration_minutes: { status: 'UNVERIFIED', sources: [] } },
      }),
      template(T2, ['PR1'], [item(1, { item_id: 'wti_00000000000021', free_text_drill: 'Round 1 mitts', phase: 'Round 1' })], { difficulty: null, pass_fail: 'clean exits.', owner_passages: [passage()] }),
      template(T_YR, ['T1', 'RC1'], [item(1, { item_id: 'wti_00000000000031', free_text_drill: 'Youth' })]),
      template(T_FT1, ['FT1'], [item(1, { item_id: 'wti_000000000000f1', free_text_drill: 'FT1 only' })]),
    ],
  };
}
const DRAFTS = {
  [T1]: {
    session_type: { value: 'sparring', status: 'INFERRED', basis: 'its PM slot is constrained live', sheets: [] },
    duration_minutes: { value: 90, status: 'UNVERIFIED', basis: 'the same document\'s sheet', sheets: ['LR-218 (wtp_080c41583b3757, written 90 min)'], caveat: 'a caveat' },
  },
  [T2]: { difficulty: { value: 'advanced', status: 'INFERRED', basis: 'the lowest stage it serves is PR1', sheets: [] } },
};
const BLOCKS_BY_TRACK = { [CLASS]: 2 };

function backbone(data: Fixture = fixture(), after?: (dir: string) => void): string {
  const dir = tempDir();
  const files: { path: string; sha256_16: string }[] = [];
  const write = (rel: string, body: Json) => {
    const text = JSON.stringify(body, null, 2);
    fs.mkdirSync(path.join(dir, path.dirname(rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
    files.push({ path: rel, sha256_16: sha16(text) });
  };
  const wrap = (record: Json) => ({ status_line: 'Status: DRAFT', record_kind: 'x', gaps: [], review_notes: [], conversion: {}, record });
  for (const record of data.tracks) write(`data/content/tracks/${record.track_id}.json`, wrap(record));
  for (const record of data.blocks) write(`data/content/blocks/${record.track_block_id}.json`, wrap(record));
  for (const record of data.sessions) write(`data/content/sessions/${record.template_id as string}.json`, wrap(record));
  fs.writeFileSync(path.join(dir, 'FREEZE_MANIFEST.json'), JSON.stringify({ files }));
  after?.(dir);
  return dir;
}

const csvText = (header: string[], rows: Row[]) => writeCsv(header, rows.map((row) => header.map((name) => row[name] ?? '')));
/** A committed seed folder: the drill a template names, an FT1 track row and a youth template row (other lanes'). */
function seed(): string {
  const dir = tempDir();
  const put = (name: string, text: string) => {
    fs.mkdirSync(path.join(dir, path.dirname(name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  };
  put(DRILLS, csvText(['organization_id', 'drill_id', 'name'], [{ organization_id: ORG, drill_id: D1, name: 'Jab' }]));
  put(TRACKS, csvText(['organization_id', 'track_id', 'lineage_id', 'version', 'name', 'lane', 'status'],
    [{ organization_id: ORG, track_id: FT1_TRACK, lineage_id: FT1_TRACK, version: '1', name: 'FT1', lane: 'standard', status: 'REPORTED' }]));
  put(TEMPLATES, csvText(['organization_id', 'template_id', 'lineage_id', 'version', 'name', 'session_type', 'difficulty', 'duration_minutes', 'intent'],
    [{ organization_id: ORG, template_id: T_YR, lineage_id: T_YR, version: '1', name: 'Youth', session_type: 'technical', difficulty: 'beginner', duration_minutes: '45', intent: 'Youth' }]));
  return dir;
}

interface Run { out: string; status: number | null; stdout: string; stderr: string }
/** Runs the module's export over `dir` into a copy of `from`, with the fixture's tables; exit 1 on an export error, 2 on count differences. */
function exportInto(dir: string, from: string = seed(), options: Json = {}): Run {
  const out = tempDir();
  fs.cpSync(from, out, { recursive: true });
  const code = `
    import fs from 'node:fs';
    import path from 'node:path';
    const { exportAmateurPro } = await import(${JSON.stringify(pathToFileURL(SCRIPT).href)});
    const [dir, out, options] = JSON.parse(process.argv[1]);
    const existing = (name) => (fs.existsSync(path.join(out, name)) ? fs.readFileSync(path.join(out, name), 'utf8') : undefined);
    try {
      const result = exportAmateurPro(dir, existing, options);
      for (const [name, text] of Object.entries(result.files)) fs.writeFileSync(path.join(out, name), text, 'utf8');
      console.log(JSON.stringify({ counts: result.counts }));
      for (const notice of result.notices) console.log(notice);
      process.exit(result.differences.length ? 2 : 0);
    } catch (error) {
      if (error.constructor.name !== 'ExportError') throw error;
      console.error(error.message);
      process.exit(1);
    }`;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', code, JSON.stringify([dir, out, { drafts: DRAFTS, blocksByTrack: BLOCKS_BY_TRACK, ...options }])], { encoding: 'utf8' });
  return { out, status: result.status, stdout: result.stdout, stderr: result.stderr };
}
const read = (out: string, name: string) => fs.readFileSync(path.join(out, name), 'utf8');
function rowsOf(text: string): Row[] {
  const table = readCsv(text);
  expect(table.problems).toEqual([]);
  return table.records.map((record) => Object.fromEntries(table.header.map((name, index) => [name, record.cells[index]])));
}
const json = (cell: string) => JSON.parse(cell) as Json;

describe('backbone-export-amateur-pro', () => {
  const dir = backbone();
  const first = exportInto(dir);

  it('writes each package file with the spec\'s column list in order', () => {
    expect(first.stderr).toBe('');
    // exit 2 = counts differ from the brief's (the fixture is small on purpose); the files are still written.
    expect(first.status).toBe(2);
    expect(first.stdout).toContain('COUNTS DIFFER FROM THE BRIEF');
    for (const name of WRITTEN) {
      const spec = FILE_SPECS.find((file) => file.file === path.basename(name));
      expect(spec).toBeDefined();
      expect(readCsv(read(first.out, name)).header).toEqual(spec!.columns.map((column) => column.name));
    }
  });

  it('takes the amateur and pro records only (not FT1-only, not any with a youth or RC1 stage), and keeps other lanes\' rows first', () => {
    expect(rowsOf(read(first.out, TRACKS)).map((row) => row.track_id)).toEqual([FT1_TRACK, CLASS, LIBRARY]);
    expect(rowsOf(read(first.out, TEMPLATES)).map((row) => row.template_id)).toEqual([T_YR, T1, T2]);
    // The youth row is the committed one, untouched.
    expect(rowsOf(read(first.out, TEMPLATES))[0]).toEqual(expect.objectContaining({ template_id: T_YR, name: 'Youth', duration_minutes: '45' }));
    expect(JSON.parse(first.stdout.split('\n')[0]).counts).toEqual(expect.objectContaining({
      tracks: 2, amateurTracks: 1, proTracks: 1, blocks: 2, blockSessions: 2, templates: 2, amateurTemplates: 1, proTemplates: 1, items: 3, heldTemplates: 0,
      quoteKeys: 2, ownerPassageLists: 2, ownerPassages: 2, sparringMinutes: 1, drafts: 3,
    }));
  });

  it('fills a blank field from its draft, labelled with the marker, its basis and sources, and keeps the frozen label it replaces', () => {
    const [, t1, t2] = rowsOf(read(first.out, TEMPLATES));
    expect([t1.session_type, t1.difficulty, t1.duration_minutes, t1.intent]).toEqual(['sparring', 'advanced', '90', 'Boxing skill']);
    const labelsOf = json(t1.field_labels);
    expect(labelsOf.session_type).toEqual({
      status: 'INFERRED', draft: MARK, basis: 'its PM slot is constrained live', sources: ['LR-231', 'Jason 2026-10-31 (D-PK67-6)', SHEET],
    });
    expect(labelsOf.duration_minutes).toEqual({
      status: 'UNVERIFIED', draft: MARK, basis: 'the same document\'s sheet', caveat: 'a caveat',
      sources: ['LR-231', 'Jason 2026-10-31 (D-PK67-6)', 'LR-218 (wtp_080c41583b3757, written 90 min)', SHEET],
      backbone_label: { status: 'UNVERIFIED', sources: [] },
    });
    expect(labelsOf.name).toEqual({ status: 'REPORTED', sources: ['LR-050'] });
    expect([t2.difficulty, json(t2.field_labels).difficulty]).toEqual(['advanced', expect.objectContaining({ status: 'INFERRED', draft: MARK })]);
    expect(first.stdout).toContain('drafted (OD-2026-11-17-001): difficulty INFERRED x1, duration_minutes UNVERIFIED x1, session_type INFERRED x1');
  });

  it('stops on a blank field with no draft, a draft over a written value, or a draft the checks would refuse', () => {
    const noDraft = exportInto(dir, seed(), { drafts: { [T2]: DRAFTS[T2] } });
    expect(noDraft.status).toBe(1);
    expect(noDraft.stderr).toContain(`template ${T1}: session_type is blank and has no draft`);
    const written = exportInto(dir, seed(), { drafts: { ...DRAFTS, [T2]: { ...DRAFTS[T2], intent: { value: 'x', status: 'INFERRED', basis: 'b', sheets: [] } } } });
    expect(written.stderr).toContain(`template ${T2}: intent is written in the Backbone ("Boxing skill"); a written value is never drafted over`);
    const tooLong = exportInto(dir, seed(), { drafts: { ...DRAFTS, [T1]: { ...DRAFTS[T1], duration_minutes: { ...DRAFTS[T1].duration_minutes, value: 181 } } } });
    expect(tooLong.stderr).toContain('drafted duration_minutes 181 is not a whole number from 1 to 180');
    const badLevel = exportInto(dir, seed(), { drafts: { ...DRAFTS, [T2]: { difficulty: { value: 'expert', status: 'INFERRED', basis: 'b', sheets: [] } } } });
    expect(badLevel.stderr).toContain('drafted difficulty expert is not one of beginner, intermediate, advanced, elite');
    const unlabelled = exportInto(dir, seed(), { drafts: { ...DRAFTS, [T2]: { difficulty: { value: 'advanced', status: 'OBSERVED', basis: 'b', sheets: [] } } } });
    expect(unlabelled.stderr).toContain('the difficulty draft needs value, status (INFERRED or UNVERIFIED), basis and sheets');
    const stray = exportInto(dir, seed(), { drafts: { ...DRAFTS, wtp_000000000000aa: { intent: DRAFTS[T2].difficulty } } });
    expect(stray.stderr).toContain('DRAFTS names template(s) outside this set: wtp_000000000000aa');
  });

  it('keeps every Backbone field: columns as written, the rest whole in details, research quotes dropped, owner passages kept', () => {
    const library = rowsOf(read(first.out, TRACKS)).find((row) => row.track_id === LIBRARY)!;
    expect([library.duration_weeks, library.stage_keys]).toEqual(['', 'PR1|PR2']);
    const details = json(library.details);
    expect(details.groups).toEqual([{ order: 1, section: 'DOC-023 lines 1-2', blocks: [{ type: 'text', text: '  Kept with its spaces  ' }], drill_refs: [] }]);
    expect([details.owner_passages, details.weekly_template, details.part_heading]).toEqual([[passage()], { Monday: 'Skill' }, 'PART 1']);
    for (const name of WRITTEN) expect(read(first.out, name)).not.toContain('A licensed sentence');
    const t2 = rowsOf(read(first.out, TEMPLATES)).find((row) => row.template_id === T2)!;
    expect(json(t2.details)).toEqual({ contact_structure: 'non_contact', owner_passages: [passage()], pass_fail: 'clean exits.' });
    expect(first.stdout).toContain('research excerpt keys dropped: quote 2, quotes 0; sp10 sentences repeating their quote dropped: 0; owner passages carried: 2 in 2 lists');
  });

  it('puts sparring minutes in the item\'s details with the column blank, and an item\'s other keys in details', () => {
    expect(rowsOf(read(first.out, ITEMS)).map((row) => [row.template_id, row.ordinal, row.drill_id, row.free_text_drill, row.duration_minutes, row.contact_level, row.details])).toEqual([
      [T1, '1', D1, '', '', 'none', '{"slot":"AM"}'],
      [T1, '2', '', 'Constrained live', '', 'controlled_sparring', '{"duration_minutes":30,"slot":"PM"}'],
      [T2, '1', '', 'Round 1 mitts', '', 'none', '{"phase":"Round 1"}'],
    ]);
    expect(first.stdout).toContain(`template ${T1} item 2: controlled_sparring with 30 min -> details.duration_minutes`);
  });

  it('takes a track\'s blocks by their own track_id when it carries no block_ids, with the day as written', () => {
    expect(rowsOf(read(first.out, BLOCKS)).map((row) => [row.track_block_id, row.track_id, row.block_order, row.weeks, row.details])).toEqual([
      [B1, CLASS, '1', '', '{"plan_items":["Strength"]}'], [B2, CLASS, '2', '', ''],
    ]);
    expect(rowsOf(read(first.out, SESSIONS)).map((row) => [row.track_id, row.block_order, row.ordinal, row.week, row.day, row.template_lineage_id]))
      .toEqual([[CLASS, '1', '1', '1', 'Monday', T1], [CLASS, '1', '2', '1', '1 (bout day)', T2]]);
  });

  it('stops when a track\'s blocks differ from BLOCKS_BY_TRACK or from its block_ids', () => {
    expect(exportInto(dir, seed(), { blocksByTrack: { [CLASS]: 3 } }).stderr).toContain(`track ${CLASS}: 2 blocks, expected 3 (BLOCKS_BY_TRACK)`);
    const listed = fixture();
    listed.tracks[0] = { ...listed.tracks[0], block_ids: [B2, B1] };
    expect(exportInto(backbone(listed)).stderr).toContain(`track ${CLASS}: block_ids ["${B2}","${B1}"] differ from the blocks in block_order`);
  });

  it('a second run over the first run\'s output is byte-identical', () => {
    const rerun = exportInto(dir, first.out);
    expect(rerun.status).toBe(2);
    for (const name of WRITTEN) expect(read(rerun.out, name)).toBe(read(first.out, name));
  });

  it('a rerun that would change a committed non-blank cell stops, naming it, and writes nothing; --allow-overwrite writes', () => {
    const edited = tempDir();
    fs.cpSync(first.out, edited, { recursive: true });
    const table = readCsv(read(edited, TEMPLATES));
    const cells = table.records.map((record) => [...record.cells]);
    cells[1][table.header.indexOf('intent')] = 'Edited in the repo.';
    fs.writeFileSync(path.join(edited, TEMPLATES), writeCsv(table.header, cells));
    const refused = exportInto(dir, edited);
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain(`${TEMPLATES} template_id ${T1}: changes intent of ${T1}`);
    expect(read(refused.out, TEMPLATES)).toBe(read(edited, TEMPLATES));
    const forced = exportInto(dir, edited, { allowOverwrite: true });
    expect(read(forced.out, TEMPLATES)).toBe(read(first.out, TEMPLATES));
  });

  // LANE GD: TWO STOPS NO FLAG PASSES (lib/backbone-export-guards.mjs; Overwatch Q2 = A and C1 on #2042).

  it('a row that carries the DOC-136 source key stops the export, with or without allowOverwrite, and nothing is written', () => {
    const sourced = fixture();
    sourced.tracks[0] = { ...sourced.tracks[0], sources: ['LR-050', 'DOC-136 (a made-up source line)'] };
    const held = backbone(sourced);
    for (const options of [{}, { allowOverwrite: true }]) {
      const refused = exportInto(held, first.out, options);
      expect(refused.status).toBe(1);
      expect(refused.stderr).toContain(`  ${TRACKS} track_id ${CLASS}: sources names a held DOC-136 record`);
      expect(refused.stderr).toContain('Nothing was written, and --allow-overwrite does not change that.');
      for (const name of WRITTEN) expect(read(refused.out, name)).toBe(read(first.out, name));
    }
  });

  it('a committed step that links a drill is never written back as a typed line, with or without allowOverwrite', () => {
    const typed = fixture();
    // The Backbone still has T1's first step as a typed line.
    typed.sessions[0] = { ...typed.sessions[0], items: [item(1, { free_text_drill: 'Jump rope', slot: 'AM' }), (typed.sessions[0].items as Json[])[1]] };
    const typedDir = backbone(typed);
    for (const options of [{}, { allowOverwrite: true }]) {
      const refused = exportInto(typedDir, first.out, options);
      expect(refused.status).toBe(1);
      expect(refused.stderr).toContain(`  ${ITEMS} template_id ${T1}: step 1 links drill ${D1}; the export would write it back as a typed line`);
      expect(refused.stderr).toContain('Nothing was written, and --allow-overwrite does not change that.');
      for (const name of WRITTEN) expect(read(refused.out, name)).toBe(read(first.out, name));
    }
  });

  it('stops on an unknown record key, a manifest mismatch, a drill the drill library lacks, or a block session naming a template outside the set', () => {
    const unknown = fixture();
    unknown.sessions[0] = { ...unknown.sessions[0], new_field: 'x' };
    expect(exportInto(backbone(unknown)).stderr).toContain(`template ${T1}: key "new_field" has no column`);
    const tampered = backbone(fixture(), (folder) => fs.appendFileSync(path.join(folder, `data/content/tracks/${LIBRARY}.json`), ' '));
    expect(exportInto(tampered).stderr).toMatch(/differs from FREEZE_MANIFEST.json/);
    const missingDrill = fixture();
    missingDrill.sessions[1] = template(T2, ['PR1'], [item(1, { item_id: 'wti_00000000000021', drill_id: 'drl_000000000000ff' })], { difficulty: null });
    expect(exportInto(backbone(missingDrill)).stderr).toContain('drill drl_000000000000ff is not in drill-library/seed_drill_library.csv');
    const outside = fixture();
    (outside.blocks[1].session_refs as Json[]).push({ week: 2, day: 'Monday', template_id: T_YR });
    expect(exportInto(backbone(outside)).stderr).toContain(`template ${T_YR} is not in this set`);
  });
});

describe('the committed amateur + pro rows', () => {
  const rows = (name: string) => rowsOf(fs.readFileSync(path.join(SEED_DIR, name), 'utf8'));
  const stages = (row: Row) => (row.stage_keys.startsWith('[') ? (JSON.parse(row.stage_keys) as string[]) : row.stage_keys.split('|'));
  // The exporter's own filter: not exactly ["FT1"], no youth or RC1 stage, an amateur or pro stage.
  const inLane = (row: Row) => !(stages(row).length === 1 && stages(row)[0] === 'FT1') && !stages(row).some((key) => ['Y1', 'Y2', 'Y3', 'Y4', 'Y5', 'RC1'].includes(key))
    && stages(row).some((key) => ['T1', 'T2', 'AM1', 'AM2', 'AM3', 'PR1', 'PR2', 'PR3', 'PR4', 'PR5'].includes(key));
  const templates = rows(TEMPLATES).filter(inLane);
  const tracks = rows(TRACKS).filter(inLane);
  const templateIds = new Set(templates.map((row) => row.template_id));
  const trackIds = new Set(tracks.map((row) => row.track_id));
  const items = rows(ITEMS).filter((row) => templateIds.has(row.template_id));

  it('are 113 templates, 841 items, 14 tracks, 16 blocks and 856 block sessions, with blocks 8, 3, 3 and 2 per track', () => {
    // 81 templates since P1CONTENT-1 PR d and its batch 4 and 5 follow-up (15 new Phase 1 pages, 9 one-line pages rewritten);
    // 162 items as exported, 170 after PR a rewrote the Scenario B Friday (1 -> 9 steps), 320 with PR d's pages.
    // 407 after lane BT-1 replaced the 14 Block Templates pages' 20 typed steps with 107 linked steps (2026-12-17; App Overwatch's answer A on BT-1).
    // 99 templates and 559 items after lane CAMP-1 added 18 eight-week camp pages (152 steps) and rewrote the bout-day page's 9 steps in place;
    // 800 block sessions after it replaced trk_a5e16184502c0f's one plan row with 56 (2026-12-17; App Overwatch's answer A on CAMP-1).
    // 583 items after lane WORKOUTS-1 (2026-12-28) replaced the 7 First 90 Days pages' 17 typed steps with 41 linked steps,
    // and 625 after WORKOUTS-2 replaced the 7 Phase 1 Scenario A pages' 7 typed steps with 49.
    // 681 items after lane WORKOUTS-3 (2026-12-29) replaced the 7 Phase 3 camp-week pages' 19 typed steps with 75.
    // 734 items after lane WORKOUTS-4 (2026-12-29) replaced the 7 Phase 4 mid-camp pages' 14 typed steps with 67.
    // 113 templates, 841 items and 856 block sessions after lane WORKOUTS-5 (2026-12-29) added First 90 Days weeks 5 to 12:
    // 14 pages, 107 steps, and 28 plan rows in each of blocks 2 and 3 of trk_2e224d9fc9f63c, which had none.
    // 498 block sessions as exported, 745 after PR b rebuilt blocks 2 and 3 of trk_eaa2ecb5091bff from the day map (455 rows -> 702).
    expect([templates.length, items.length, tracks.length]).toEqual([113, 841, 14]);
    const blocks = rows(BLOCKS).filter((row) => trackIds.has(row.track_id));
    expect([blocks.length, rows(SESSIONS).filter((row) => trackIds.has(row.track_id)).length]).toEqual([16, 856]);
    const perTrack: Record<string, number> = {};
    for (const row of blocks) perTrack[row.track_id] = (perTrack[row.track_id] ?? 0) + 1;
    expect(perTrack).toEqual({ trk_2e224d9fc9f63c: 3, trk_89c3ba325a7e0d: 2, trk_a5e16184502c0f: 8, trk_eaa2ecb5091bff: 3 });
  });

  // OD-2026-11-17-001: every blank session_type, difficulty, duration_minutes and intent is drafted.
  const DRAFTED = ['session_type', 'difficulty', 'duration_minutes', 'intent'];
  type Label = { status?: string; draft?: string; basis?: string; sources?: string[]; caveat?: string };
  // Lane P1CONTENT-1 (2026-12-14) rewrote the written intent of the Scenario B Friday under its own draft mark (PR a),
  // and PR d's Phase 1 pages carry the lane's mark too; neither is this lane's draft of a blank cell, so both are left
  // out here and pinned in the tests below.
  const P1CONTENT = 'AI draft, lane P1CONTENT-1, 2026-12-14';
  const allDrafted = templates.flatMap((row) => {
    const labelsOf = JSON.parse(row.field_labels) as Record<string, Label>;
    return DRAFTED.filter((field) => labelsOf[field]?.draft).map((field) => ({ row, field, label: labelsOf[field] }));
  });
  const P1CONTENT_D = 'AI draft, lane P1CONTENT-1, 2026-12-14 (OD-2026-12-11-004; OD-2026-12-14-001; OD-2026-12-11-005; OD-2026-11-15-011)';
  // Lane N72 (2026-12-17, batch 3) rewrote the intent of eight written pro and mitt pages under its own mark; not this
  // lane's drafts of blank cells either, so left out here and pinned in the test below.
  const N72 = 'AI draft, lane N72';
  const N72_D = 'AI draft, lane N72 (written by ChatGPT, applied and checked by Claude), 2026-12-16 (OD-2026-11-20-001 OW27-09; OD-2026-11-15-011)';
  // Lane BT-1 (2026-12-17; App Overwatch's answer A on BT-1) rewrote the 14 Block Templates pages.
  // Its 14 intents and 14 durations carry BT's own mark, so they are left out here and pinned apart below.
  const BT = 'AI draft, lane BT';
  const BT_PAGE_MARK = 'AI draft, lane BT, 2026-12-16 (OD-2026-12-11-004; OD-2026-12-11-005; OD-2026-11-15-011)';
  // Lane CAMP-1 (2026-12-17; App Overwatch's answer A on CAMP-1) added 18 eight-week camp pages and rewrote the bout-day page.
  // Its drafts carry the lane's own mark, so they are left out here and pinned apart below.
  const CAMP = 'AI draft, lane CAMP';
  const CAMP_PAGE_MARK = 'AI draft, lane CAMP, 2026-12-16 (OD-2026-12-11-004; OD-2026-12-11-005; OD-2026-11-15-011)';
  // Lane WORKOUTS (2026-12-28) rewrote the one-line pages in place; their intents carry its own mark and are pinned apart below.
  const WORKOUTS = 'AI draft, lane WORKOUTS';
  const drafted = allDrafted.filter(({ label }) => !label.draft?.startsWith(P1CONTENT) && !label.draft?.startsWith(N72) && !label.draft?.startsWith(BT) && !label.draft?.startsWith(CAMP) && !label.draft?.startsWith(WORKOUTS));

  it('hold lane CAMP-1 drafts on all four fields of its 18 new pages and the bout-day page\'s intent, each INFERRED with the full mark', () => {
    const campDrafted = allDrafted.filter(({ label }) => label.draft?.startsWith(CAMP));
    const added = [
      'wtp_00341d6779d8a3', 'wtp_04a930e185b4b4', 'wtp_138c9303388f12', 'wtp_139e12d5ddd3c4',
      'wtp_48cc724a1f156c', 'wtp_583ad018ccd5a5', 'wtp_6ac2062d547071', 'wtp_8ba57eef012922',
      'wtp_99da235b7b650d', 'wtp_a17754a392a3b2', 'wtp_aa7a1b3eb97990', 'wtp_b60f8ac7591265',
      'wtp_bc317f14c880d9', 'wtp_cab1866257f7c6', 'wtp_d73185e2f7d8b8', 'wtp_d965c3e8b300a5',
      'wtp_e4f283a353a62f', 'wtp_f84dd525569400',
    ];
    // The bout-day page keeps lane AP's drafted duration (40, its steps' sum) and session type; only its intent is the lane's.
    expect(campDrafted.map(({ row, field }) => `${row.template_id} ${field}`).sort()).toEqual([
      ...added.flatMap((id) => DRAFTED.map((field) => `${id} ${field}`)),
      'wtp_c0c9286e8bc870 intent',
    ].sort());
    for (const { label } of campDrafted) {
      expect(label.draft).toBe(CAMP_PAGE_MARK);
      expect(label.status).toBe('INFERRED');
    }
  });

  it('hold lane WORKOUTS drafts on exactly these 28 intents and four fields of the 14 new pages, each INFERRED', () => {
    const own = allDrafted.filter(({ label }) => label.draft?.startsWith(WORKOUTS));
    // Lane WORKOUTS-5 wrote these pages whole: First 90 Days weeks 5 to 8, then 9 to 12.
    const added = [
      'wtp_8d73089cbffe40', 'wtp_7b5ca4387d2337', 'wtp_780bd8e26a8410', 'wtp_de140e471eb5a4',
      'wtp_dc039c192304f8', 'wtp_dc5dd23d5a0049', 'wtp_df6bc214c71bf4', 'wtp_74c5efd8087f6d',
      'wtp_05c50a65c2eb91', 'wtp_7a25b80deaf1ad', 'wtp_e87b916182739e', 'wtp_7010aae52d458a',
      'wtp_266f4dd4cdb8fa', 'wtp_703311c81d5b11',
    ];
    expect(own.map(({ row, field }) => `${row.template_id} ${field}`).sort()).toEqual([
      'wtp_010bb6fbf7c731', 'wtp_08e72f7394aefe', 'wtp_1745f8a78ac098', 'wtp_5df3589b9085d2',
      'wtp_aa6e79d35d0ec7', 'wtp_c90799996823b7', 'wtp_e33a4f20bca215',
      'wtp_08589f20aec776', 'wtp_1e77dabdfa54f8', 'wtp_305c9d8653ae3c', 'wtp_58f38298573058',
      'wtp_650f015252583e', 'wtp_66bc4949709320', 'wtp_84cb2cf887a94a',
      'wtp_10c6082f9d5089', 'wtp_1881d8b08576e5', 'wtp_2759a2e4865091', 'wtp_70dc2415bd2c93',
      'wtp_7e4b1fcacf2a9b', 'wtp_cfa42f86002f98', 'wtp_f448464103ec0a',
      'wtp_060d401d23d474', 'wtp_06679961df65bb', 'wtp_15fd46693aae7e', 'wtp_23849b29f8592f',
      'wtp_588adc80b308df', 'wtp_6bd117a9ae1263', 'wtp_b52e6a56afea4b',
    ].map((id) => `${id} intent`)
      .concat(added.flatMap((id) => ['difficulty', 'duration_minutes', 'intent', 'session_type'].map((field) => `${id} ${field}`))).sort());
    expect(own.every(({ label }) => label.status === 'INFERRED')).toBe(true);
  });

  it('hold lane BT-1 drafts on exactly these 14 intents and 14 durations, each INFERRED with the full mark', () => {
    const btDrafted = allDrafted.filter(({ label }) => label.draft?.startsWith(BT));
    const intents = [
      'wtp_4d509fa48087ab', 'wtp_52f7e4342df818', 'wtp_53b2fb2632b55b', 'wtp_66e85b0fc287ea',
      'wtp_7db7ce1a5c11d8', 'wtp_9cd67911f6c526', 'wtp_a6af9b142437ca', 'wtp_a7b1f9ac59530e',
      'wtp_b368e0355b3bbb', 'wtp_bdb23cdf150b86', 'wtp_ca384cb3b5581a', 'wtp_d6eb362e8eca13',
      'wtp_f581f36db0076e', 'wtp_fe550473f8a412',
    ];
    // Every page's length now comes from its own steps, so all 14 carry BT's label, the two that stay at 90 included.
    const durations = intents;
    expect(btDrafted.map(({ row, field }) => `${row.template_id} ${field}`).sort()).toEqual([
      ...intents.map((id) => `${id} intent`),
      ...durations.map((id) => `${id} duration_minutes`),
    ].sort());
    for (const { label } of btDrafted) {
      expect(label.draft).toBe(BT_PAGE_MARK);
      expect(label.status).toBe('INFERRED');
    }
  });

  it('hold lane N72 drafts (batch 3) on exactly these 8 intents, each with the full mark', () => {
    const n72Drafted = allDrafted.filter(({ label }) => label.draft?.startsWith(N72));
    expect(n72Drafted.map(({ row, field }) => `${row.template_id} ${field}`).sort()).toEqual([
      'wtp_0b2bb48d17e3be intent',
      'wtp_25a003f73a472c intent',
      'wtp_3ba3110f2428d2 intent',
      'wtp_a2d9f97418ec52 intent',
      'wtp_a97e05c665c596 intent',
      'wtp_bc964fe230d8f3 intent',
      'wtp_c49ef523671d1d intent',
      'wtp_d2f730ec22b7fb intent',
    ]);
    expect(n72Drafted.every(({ label }) => label.draft === N72_D)).toBe(true);
  });

  it('leave out of the drafted cells exactly the one PR a rewrite beside PR d\'s pages (lane P1CONTENT-1)', () => {
    expect(allDrafted.filter(({ label }) => label.draft?.startsWith(P1CONTENT) && label.draft !== P1CONTENT_D).map(({ row, field }) => `${row.template_id} ${field}`))
      .toEqual(['wtp_f76a229c0ca26a intent']);
  });

  it('hold lane P1CONTENT-1 drafts on exactly the 15 new Phase 1 pages (all four fields) and the 9 rewritten ones (intent)', () => {
    const own = allDrafted.filter(({ label }) => label.draft === P1CONTENT_D);
    const pages = (field: string) => own.filter((entry) => entry.field === field).map(({ row }) => row.template_id).sort();
    const added = pages('session_type');
    expect(added).toHaveLength(15);
    for (const field of ['difficulty', 'duration_minutes']) expect(pages(field)).toEqual(added);
    expect(pages('intent')).toHaveLength(24);
    expect(pages('intent').filter((id) => !added.includes(id))).toEqual([
      'wtp_000d2b85b29bbb', 'wtp_43010f10a6b0b3', 'wtp_485b1e28f6cf9a', 'wtp_5303f3ce867b0c', 'wtp_6664906527b540',
      'wtp_73621edf20014a', 'wtp_996aa8be552ed0', 'wtp_c4ce7036fc104d', 'wtp_d359ba85193b3b',
    ]);
  });

  it('fill all four fields on every template, 50 of them drafted by lane AP: 39 INFERRED, 11 UNVERIFIED, each with the marker, basis and the review sheet', () => {
    for (const row of templates) for (const field of DRAFTED) expect({ id: row.template_id, field, blank: row[field] === '' }).toEqual({ id: row.template_id, field, blank: false });
    const byField = (field: string) => drafted.filter((entry) => entry.field === field).length;
    // 68 drafts and 7 drafted intents until P1CONTENT-1 PR d (three) and its follow-up (one) rewrote four of the drafted intents.
    // Lane BT-1 (2026-12-17; App Overwatch's answer A on BT-1) replaced 14 of lane AP's drafted durations, one INFERRED and 13 UNVERIFIED.
    expect([drafted.length, byField('session_type'), byField('difficulty'), byField('duration_minutes'), byField('intent')]).toEqual([50, 10, 5, 32, 3]);
    for (const { row, field, label } of drafted) {
      expect({ id: row.template_id, field, draft: label.draft, basis: Boolean(label.basis), sheet: label.sources?.at(-1) })
        .toEqual({ id: row.template_id, field, draft: MARK, basis: true, sheet: SHEET });
    }
    expect([drafted.filter(({ label }) => label.status === 'INFERRED').length, drafted.filter(({ label }) => label.status === 'UNVERIFIED').length]).toEqual([39, 11]); // [40, 24] until lane BT-1 (2026-12-17) replaced one INFERRED and 13 UNVERIFIED drafted durations
    // Every UNVERIFIED draft names a sheet beyond the template's own sources.
    for (const { row, label } of drafted.filter((entry) => entry.label.status === 'UNVERIFIED')) {
      expect({ id: row.template_id, sheets: (label.sources ?? []).some((source) => /\((wtp|trk)_[0-9a-f]{14}/.test(source)) }).toEqual({ id: row.template_id, sheets: true });
    }
  });

  it('give the five mitt templates 12 minutes and advanced, both UNVERIFIED, with the caveat word for word, the DOC-072 row and the DOC-022 contrary (Overwatch Q-B; difficulty ruling A)', () => {
    const mitts = ['wtp_3ba3110f2428d2', 'wtp_a97e05c665c596', 'wtp_c49ef523671d1d', 'wtp_d2f730ec22b7fb', 'wtp_e2302f73a5d19a'];
    for (const id of mitts) {
      const row = templates.find((candidate) => candidate.template_id === id)!;
      const label = (JSON.parse(row.field_labels) as Record<string, Label>).duration_minutes;
      expect([row.duration_minutes, row.difficulty, label.status, label.caveat]).toEqual(['12', 'advanced', 'UNVERIFIED',
        'pad round length from DOC-072 Workout_Map (W-S10-007); rest between rounds not counted; DOC-022 and DOC-023 state no mitt round length']);
      expect(label.sources?.some((source) => source.startsWith('DOC-072 W-S10-007 via trk_5ca8d83f2a1a66'))).toBe(true);
      expect(label.sources?.some((source) => source.startsWith('DOC-022 (trk_24e2dcbf4b0edc'))).toBe(true);
      // Difficulty: no PR-stage template writes one, so the nearest written stage below (AM1, AM2: all advanced).
      const difficulty = (JSON.parse(row.field_labels) as Record<string, Label>).difficulty;
      expect(difficulty.status).toBe('UNVERIFIED');
      expect(difficulty.sources?.filter((source) => /\((wtp_0b2bb48d17e3be|wtp_060d401d23d474), .*written difficulty advanced\)$/.test(source))).toHaveLength(2);
    }
    expect(drafted.filter(({ label }) => label.caveat !== undefined).map(({ row }) => row.template_id).sort()).toEqual(mitts);
  });

  it('draft each intent as its own items\' text joined by " | ", and session_type rest only on rest days', () => {
    for (const { row } of drafted.filter((entry) => entry.field === 'intent')) {
      const own = items.filter((candidate) => candidate.template_id === row.template_id).sort((a, b) => Number(a.ordinal) - Number(b.ordinal));
      expect(row.intent).toBe(own.map((candidate) => candidate.free_text_drill).join(' | '));
    }
    const types = drafted.filter((entry) => entry.field === 'session_type').map(({ row }) => row.session_type);
    expect(types.sort()).toEqual([...Array(9).fill('rest'), 'warmup']);
  });

  it('keep the 11 sparring minutes in item details, the column blank (OD-2026-11-17-002)', () => {
    const sparring = items.filter((row) => !['none', 'light_technical'].includes(row.contact_level) && row.details.includes('"duration_minutes"'));
    expect(sparring.map((row) => [row.template_id, row.ordinal, row.duration_minutes, json(row.details).duration_minutes])).toEqual([
      ['wtp_25a003f73a472c', '2', '', 55], ['wtp_a2d9f97418ec52', '4', '', 30],
      ['wtp_b368e0355b3bbb', '4', '', 30], // Lane BT-1, 2026-12-17, Block Templates page 13.
      ['wtp_bc964fe230d8f3', '6', '', 30],
      ['wtp_bc317f14c880d9', '12', '', 12], // Lane CAMP-1, 2026-12-17, new:camp-d2-wk1-2.
      ['wtp_8ba57eef012922', '12', '', 30], // Lane CAMP-1, 2026-12-17, new:camp-d2-wk3-7.
      ['wtp_00341d6779d8a3', '4', '', 30], // Lane CAMP-1, 2026-12-17, new:camp-d6-sparring.
      ['wtp_f84dd525569400', '6', '', 15], // Lane CAMP-1, 2026-12-17, new:camp-d6-compsim.
      ['wtp_f84dd525569400', '8', '', 16], // Lane CAMP-1, 2026-12-17, new:camp-d6-compsim.
      ['wtp_f84dd525569400', '9', '', 17], // Lane CAMP-1, 2026-12-17, new:camp-d6-compsim.
      ['wtp_6ac2062d547071', '4', '', 12], // Lane CAMP-1, 2026-12-17, new:camp-7-days-out.
    ]);
    expect(items.filter((row) => !['none', 'light_technical'].includes(row.contact_level) && row.duration_minutes !== '')).toEqual([]);
  });

  it('hold no research quote, and every owner passage is DOC-027 or DOC-072', () => {
    const blocks = rows(BLOCKS).filter((row) => trackIds.has(row.track_id));
    const cells = [...templates, ...tracks, ...blocks, ...items].flatMap((row) => [row.details, row.evidence, row.field_labels]).filter(Boolean).map((cell) => json(cell));
    const keys = new Set<string>();
    const docs = new Set<string>();
    const walk = (value: unknown) => {
      if (Array.isArray(value)) value.forEach(walk);
      else if (value && typeof value === 'object') {
        for (const [key, inner] of Object.entries(value)) {
          keys.add(key);
          if (key === 'owner_passages' && Array.isArray(inner)) for (const one of inner) docs.add((one as Json).doc as string);
          walk(inner);
        }
      }
    };
    cells.forEach(walk);
    expect([keys.has('quote'), keys.has('quotes')]).toEqual([false, false]);
    expect([...docs].sort()).toEqual(['DOC-027', 'DOC-072']);
  });

  it('name only drills, templates and tracks the committed seed holds', () => {
    const ids = (name: string, column: string) => new Set(rows(name).map((row) => row[column]));
    const tables: [RegExp, Set<string>][] = [
      [/\bdrl_[0-9a-f]{14}\b/g, ids(DRILLS, 'drill_id')],
      [/\bwtp_[0-9a-f]{14}\b/g, ids(TEMPLATES, 'template_id')],
      [/\btrk_[0-9a-f]{14}\b/g, ids(TRACKS, 'track_id')],
    ];
    const text = [...templates, ...tracks, ...items].map((row) => [row.details, row.drill_id, row.field_labels].join(' ')).join('\n');
    for (const [pattern, known] of tables) {
      const missing = [...new Set(text.match(pattern) ?? [])].filter((id) => !known.has(id));
      expect({ pattern: pattern.source, missing }).toEqual({ pattern: pattern.source, missing: [] });
    }
  });

  // Lane W4-8, TL-5b (OD-2026-11-19-030, OW26-05 B; OD-2026-11-20-001, OW27-09 B; GO answer item 2 on #2162): the typed
  // steps of the Phase 2 archetype session vs. a pressure fighter now link the drills the lane wrote for their lines, and
  // the template's 'items' label gains the lane's 'drill_id' part. The frozen Backbone keeps the typed lines, so a rerun
  // is an exact refusal naming those steps and that label; with --allow-overwrite the typed-line stop alone still refuses,
  // naming the steps. Neither run writes anything. With
  // the lane's rows put back as the frozen Backbone holds them, it still regenerates byte for byte. UNVERIFIED where
  // written (no frozen folder); App Overwatch runs this case on the PR's head before merging it (#2162).
  const LANE_W48_TEMPLATE = 'wtp_bc964fe230d8f3';
  const LANE_W48_STEPS = [1, 2, 6, 9];
  const LANE_W48_LINE = /typed line of (?:wtp_[0-9a-f]{14} step \d+)(?:, wtp_[0-9a-f]{14} step \d+)*: '([^]*)'$/;
  const runFrozen = (from: string, flags: string[] = []) => {
    const out = tempDir();
    fs.cpSync(from, out, { recursive: true });
    const result = spawnSync(process.execPath, [SCRIPT, FROZEN, '--out', out, ...flags], { encoding: 'utf8' });
    return { out, status: result.status, stdout: result.stdout, stderr: result.stderr };
  };
  const haveFrozen = fs.existsSync(path.join(FROZEN, 'FREEZE_MANIFEST.json'));
  (haveFrozen ? it : it.skip)('refuse a rerun from the frozen Backbone over lane W4-8\'s linked steps, naming exactly them, and regenerate byte for byte with them put back (skipped where that folder is absent)', () => {
    // The steps that link a lane W4-8 drill are exactly LANE_W48_STEPS.
    const laneDrills = new Set(rows(DRILLS).filter((row) => row.content_class.startsWith('AI DRAFT - lane W4-8')).map((row) => row.drill_id));
    const laneSteps = rows(ITEMS).filter((row) => row.template_id === LANE_W48_TEMPLATE && laneDrills.has(row.drill_id));
    expect(laneSteps.map((row) => Number(row.ordinal))).toEqual(LANE_W48_STEPS);
    const typedStop = [
      `refused: this run would write ${laneSteps.length} typed line(s) back over a step that links a drill (OW26-05 B, OW27-09 B). Nothing was written, and --allow-overwrite does not change that.`,
      ...laneSteps.map((row) => `  ${ITEMS} template_id ${LANE_W48_TEMPLATE}: step ${row.ordinal} links drill ${row.drill_id}; the export would write it back as a typed line`),
    ];
    const refused = runFrozen(SEED_DIR);
    expect([refused.status, refused.stdout]).toEqual([1, '']);
    expect(refused.stderr).toBe(`${[
      `backbone-export-amateur-pro: refused: this run would change or remove ${1 + laneSteps.length} committed row(s): edits made in the repo since the export. Nothing was written.`,
      `  ${TEMPLATES} template_id ${LANE_W48_TEMPLATE}: changes field_labels of ${LANE_W48_TEMPLATE}`,
      ...laneSteps.map((row) => `  ${ITEMS} template_id ${LANE_W48_TEMPLATE}: changes drill_id of ${row.item_id}`),
      '--allow-overwrite would not write this run either.',
      ...typedStop,
    ].join('\n')}\n`);
    const forced = runFrozen(SEED_DIR, ['--allow-overwrite']);
    expect([forced.status, forced.stdout]).toEqual([1, '']);
    expect(forced.stderr).toBe(`backbone-export-amateur-pro: ${typedStop.join('\n')}\n`);
    for (const { out } of [refused, forced]) for (const name of WRITTEN) expect(read(out, name)).toBe(fs.readFileSync(path.join(SEED_DIR, name), 'utf8'));

    // The lane's rows put back: each linked step gets its typed line (quoted word for word in its drill's source_ref)
    // and a blank drill_id, and the template's 'items' label loses the lane's 'drill_id' part.
    const typed = tempDir();
    fs.cpSync(SEED_DIR, typed, { recursive: true });
    const sourceRef = new Map(rows(DRILLS).map((row) => [row.drill_id, row.source_ref]));
    const rewrite = (name: string, edit: (row: Row) => Row) => {
      const header = readCsv(read(typed, name)).header;
      fs.writeFileSync(path.join(typed, name), writeCsv(header, rowsOf(read(typed, name)).map(edit).map((row) => header.map((column) => row[column] ?? ''))));
    };
    rewrite(ITEMS, (row) => {
      if (!laneSteps.some((step) => step.item_id === row.item_id)) return row;
      const line = LANE_W48_LINE.exec(sourceRef.get(row.drill_id) ?? '')?.[1];
      if (line === undefined) throw new Error(`${row.item_id}: its drill's source_ref quotes no typed line`);
      return { ...row, drill_id: '', free_text_drill: line };
    });
    rewrite(TEMPLATES, (row) => {
      if (row.template_id !== LANE_W48_TEMPLATE) return row;
      const labels = JSON.parse(row.field_labels);
      expect(String(labels.items?.drill_id?.draft ?? '')).toMatch(/^AI draft, lane W4-8/);
      delete labels.items.drill_id;
      return { ...row, field_labels: JSON.stringify(labels) };
    });
    const result = runFrozen(typed);
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('counts: drafts 68, sparringMinutes 3, tracks 14, amateurTracks 7, proTracks 7, blocks 16, blockSessions 498, templates 66, amateurTemplates 61, '
      + 'proTemplates 5, items 162, heldTemplates 0, quoteKeys 193, ownerPassageLists 22, ownerPassages 202, sp10Sentences 0');
    for (const name of WRITTEN) expect(read(result.out, name)).toBe(read(typed, name));
  });
});
