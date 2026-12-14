import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { runPrepare } from './contentImport/cli';
import { readCsv, writeCsv } from './contentImport/csv';
import { MINT } from './contentImport/ids';
import { loadOfflineReferenceSets, readCommittedBaseline } from './contentImport/referenceSets';
import { fileSpecByName } from './contentImport/specs';
import { validateParsed } from './contentImport/validate';

/*
  `content:prepare` against a TEMPORARY COPY of the committed seed data, never
  the real folder. It must MERGE: replace rows it names, add new ones, replace
  a parent's child rows only where the package lists that parent, and never
  drop a row the package leaves out -- copying a subset over the committed
  CSVs would silently delete the rest (CRITIQUE, missing).
*/

const REAL_SEED_DATA = path.resolve(__dirname, '../../../seed-data');
const DATASET_FOLDERS = ['multidiscipline', 'competence-cohorts', 'drill-library', 'workout-templates', 'session-scripts', 'transfer-claims'];
const CHUNKS = 'shadow-research/2026-08-07/seed_shadow_library_chunks.csv';

const REVISED_DRILL = 'drl_7f812fecacfee4'; // Touch to Reposition: 3 scale rows, 5 stop rules
const TEMPLATE = 'wtp_216dfa4227233d'; // Intro to Boxing -- Session 1: 7 items

let root: string;
let seedData: string;
let handoff: string;

function copySeedData(target: string): void {
  for (const folder of DATASET_FOLDERS) fs.cpSync(path.join(REAL_SEED_DATA, folder), path.join(target, folder), { recursive: true });
  fs.mkdirSync(path.dirname(path.join(target, CHUNKS)), { recursive: true });
  fs.copyFileSync(path.join(REAL_SEED_DATA, CHUNKS), path.join(target, CHUNKS));
}

function hashTree(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (current: string) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const abs = path.join(current, entry.name);
      if (entry.isDirectory()) walk(abs);
      else out[path.relative(dir, abs).replace(/\\/g, '/')] = createHash('sha256').update(fs.readFileSync(abs)).digest('hex');
    }
  };
  walk(dir);
  return out;
}

function table(relative: string, dir = seedData) {
  const parsed = readCsv(fs.readFileSync(path.join(dir, relative), 'utf8'));
  return parsed.records.map((record) => Object.fromEntries(parsed.header.map((name, i) => [name, record.cells[i]])));
}

/** A package file with every column its spec defines, less any named in `omit` (a file made before they existed). */
function writePackageFile(file: string, rows: Record<string, string>[], omit: readonly string[] = []): void {
  const spec = fileSpecByName(file);
  if (!spec) throw new Error(`no spec ${file}`);
  const header = spec.columns.map((column) => column.name).filter((name) => !omit.includes(name));
  fs.mkdirSync(path.join(handoff, spec.folder), { recursive: true });
  fs.writeFileSync(path.join(handoff, spec.folder, file), writeCsv(header, rows.map((row) => header.map((name) => row[name] ?? ''))));
}

function prepare(write: boolean): { code: number; output: string } {
  const lines: string[] = [];
  const code = runPrepare({ packageDir: handoff, seedDataDir: seedData, write }, { log: (line) => lines.push(line) });
  return { code, output: lines.join('\n') };
}

/** The committed drill row, revised: one content field changed, every tool-decided column left blank. */
function revisedDrill(): Record<string, string> {
  const committed = table('drill-library/seed_drill_library.csv', REAL_SEED_DATA).find((row) => row.drill_id === REVISED_DRILL);
  if (!committed) throw new Error('fixture drill missing');
  return { ...committed, purpose: 'Score clean, then leave on an angle. Revised.', lineage_id: '', version: '', active: '', created_by_account_id: '', organization_id: '' };
}

function newDrill(): Record<string, string> {
  return {
    drill_id: 'new:mirror-jab',
    name: 'Mirror Jab',
    discipline: 'boxing',
    category: 'technical',
    skill_id: 'SK-JAB-01',
    target_behavior: 'The jab comes home before the feet move.',
    purpose: 'Build a jab that returns to the chin.',
    standard_setup: 'Mirror; stance width marked on the floor.',
    execution: 'Jab, return, step, repeat.',
    what_good_looks_like: 'Hand back to the chin before the next step.',
    contact_level: 'none',
    requires_coach_authorization: 'false',
    content_class: 'COACHING CRAFT - PPBF source manual v3',
    difficulty: 'beginner',
    grounding_claim_ids: 'A2-063 | A2-068',
    field_provenance: 'PPBF source manual v3',
  };
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ppbf-content-prepare-'));
  seedData = path.join(root, 'seed-data');
  handoff = path.join(root, 'handoff');
  fs.mkdirSync(handoff);
  copySeedData(seedData);
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe('content:prepare merges a hand-off into the committed files', () => {
  beforeEach(() => {
    writePackageFile('seed_drill_library.csv', [revisedDrill(), newDrill()]);
    writePackageFile('seed_drill_scale_levels.csv', [
      { drill_id: 'new:mirror-jab', scale_level: 'A', is_starting_point: 'false', demand_description: 'Slow, against the mirror.' },
      { drill_id: 'new:mirror-jab', scale_level: 'B', is_starting_point: 'true', demand_description: 'At working pace.' },
      { drill_id: 'new:mirror-jab', scale_level: 'C', is_starting_point: 'false', demand_description: 'Partner calls the step.' },
    ]);
    writePackageFile('seed_drill_stop_rules.csv', [
      { drill_id: REVISED_DRILL, ordinal: '1', condition_text: 'Stop when exits become late on consecutive reps.', rule_kind: 'technique_degradation' },
      { drill_id: REVISED_DRILL, ordinal: '2', condition_text: 'Stop when fatigue makes balance recovery unreliable.', rule_kind: 'fatigue' },
      { drill_id: 'new:mirror-jab', ordinal: '1', condition_text: 'Stop when the hand stays out.', rule_kind: 'technique_degradation' },
    ]);
    writePackageFile('seed_workout_template_items.csv', [
      { template_id: TEMPLATE, ordinal: '1', block: 'warmup', drill_id: 'drl_dbb0347500e7eb', duration_minutes: '8', contact_level: 'none' },
      { template_id: TEMPLATE, ordinal: '2', block: 'technical', drill_id: 'new:mirror-jab', duration_minutes: '10', contact_level: 'none' },
    ]);
  });

  it('without --write it reports the merge and writes nothing', () => {
    const before = hashTree(seedData);
    const { code, output } = prepare(false);
    expect(code).toBe(0);
    expect(output).toContain('RESULT: DRY RUN');
    expect(hashTree(seedData)).toEqual(before);
  });

  it('mints the new drill by the committed formula and rewrites every reference to it', () => {
    const { code, output } = prepare(true);
    expect(code).toBe(0);
    const minted = MINT.drill('boxing', 'Mirror Jab');
    expect(output).toContain(`drill new:mirror-jab -> ${minted}`);

    const drills = table('drill-library/seed_drill_library.csv');
    const added = drills.find((row) => row.drill_id === minted);
    expect(added).toMatchObject({
      lineage_id: minted,
      version: '1',
      active: 'true',
      organization_id: '{{PPBF_ORG_ID}}',
      created_by_account_id: '{{SEED_ACCOUNT_ID}}',
      grounding_claim_ids: 'A2-063|A2-068',
    });
    expect(table('drill-library/seed_drill_scale_levels.csv').filter((row) => row.drill_id === minted).map((row) => row.scale_id)).toEqual([
      MINT.scale(minted, 'A'),
      MINT.scale(minted, 'B'),
      MINT.scale(minted, 'C'),
    ]);
    expect(table('workout-templates/seed_workout_template_items.csv').find((row) => row.template_id === TEMPLATE && row.ordinal === '2')?.drill_id).toBe(minted);
    for (const relative of ['drill-library/seed_drill_scale_levels.csv', 'drill-library/seed_drill_stop_rules.csv', 'workout-templates/seed_workout_template_items.csv']) {
      expect(fs.readFileSync(path.join(seedData, relative), 'utf8')).not.toContain('new:');
    }
  });

  it('puts the minted ids into the hand-off files, so preparing the same folder again changes nothing', () => {
    expect(prepare(true).code).toBe(0);
    const minted = MINT.drill('boxing', 'Mirror Jab');
    const handoffLibrary = fs.readFileSync(path.join(handoff, 'drill-library/seed_drill_library.csv'), 'utf8');
    expect(handoffLibrary).toContain(minted);
    expect(handoffLibrary).not.toContain('new:');

    // Before the write-back, a second run refused every new: item because its
    // minted id now exists in the committed library (minted_id_exists).
    const afterFirst = hashTree(seedData);
    const second = prepare(true);
    expect(second.output).toContain('BLOCKING: 0');
    expect(second.code).toBe(0);
    expect(hashTree(seedData)).toEqual(afterFirst);
  });

  it('replaces a revised row in place and keeps its committed id, lineage, version and placeholders', () => {
    const before = table('drill-library/seed_drill_library.csv', REAL_SEED_DATA);
    expect(prepare(true).code).toBe(0);
    const after = table('drill-library/seed_drill_library.csv');

    const index = before.findIndex((row) => row.drill_id === REVISED_DRILL);
    expect(after[index]).toMatchObject({
      drill_id: REVISED_DRILL,
      lineage_id: REVISED_DRILL,
      version: '1',
      active: 'True',
      organization_id: '{{PPBF_ORG_ID}}',
      created_by_account_id: '{{SEED_ACCOUNT_ID}}',
      purpose: 'Score clean, then leave on an angle. Revised.',
    });
    expect(after).toHaveLength(before.length + 1);
  });

  it("replaces a drill's child rows only where the package lists that drill, and never drops anything it leaves out", () => {
    const beforeStops = table('drill-library/seed_drill_stop_rules.csv', REAL_SEED_DATA);
    const beforeScale = table('drill-library/seed_drill_scale_levels.csv', REAL_SEED_DATA);
    expect(prepare(true).code).toBe(0);
    const afterStops = table('drill-library/seed_drill_stop_rules.csv');

    // The revised drill's 5 committed stop rules become the package's 2; its
    // committed ids are kept where (drill, ordinal) matches.
    const revised = afterStops.filter((row) => row.drill_id === REVISED_DRILL);
    expect(beforeStops.filter((row) => row.drill_id === REVISED_DRILL)).toHaveLength(5);
    expect(revised.map((row) => [row.ordinal, row.stop_rule_id])).toEqual(
      beforeStops.filter((row) => row.drill_id === REVISED_DRILL && ['1', '2'].includes(row.ordinal)).map((row) => [row.ordinal, row.stop_rule_id]),
    );
    expect(revised.map((row) => row.condition_text)).toEqual([
      'Stop when exits become late on consecutive reps.',
      'Stop when fatigue makes balance recovery unreliable.',
    ]);
    expect(afterStops).toHaveLength(beforeStops.length - 5 + 2 + 1);

    // Every other drill's rows are exactly what they were.
    const untouched = (rows: Record<string, string>[]) => rows.filter((row) => row.drill_id !== REVISED_DRILL && row.drill_id !== MINT.drill('boxing', 'Mirror Jab'));
    expect(untouched(afterStops)).toEqual(untouched(beforeStops));
    // The package listed no scale rows for the revised drill, so it keeps its three.
    expect(table('drill-library/seed_drill_scale_levels.csv').filter((row) => row.drill_id === REVISED_DRILL)).toEqual(
      beforeScale.filter((row) => row.drill_id === REVISED_DRILL),
    );
    // No committed drill id disappeared from any drill file.
    for (const relative of ['drill-library/seed_drill_library.csv', 'drill-library/seed_drill_scale_levels.csv', 'drill-library/seed_drill_cues.csv']) {
      const beforeIds = new Set(table(relative, REAL_SEED_DATA).map((row) => row.drill_id));
      const afterIds = new Set(table(relative).map((row) => row.drill_id));
      expect([...beforeIds].filter((id) => !afterIds.has(id))).toEqual([]);
    }
  });

  it('a drill named empty in seed_drill_empty_children.csv loses its committed rows in that file, and every other drill keeps its own', () => {
    const beforeCues = table('drill-library/seed_drill_cues.csv', REAL_SEED_DATA);
    expect(beforeCues.filter((row) => row.drill_id === REVISED_DRILL).length).toBeGreaterThan(0);
    writePackageFile('seed_drill_empty_children.csv', [{ organization_id: '{{PPBF_ORG_ID}}', drill_id: REVISED_DRILL, child_file: 'seed_drill_cues.csv' }]);
    expect(prepare(true).code).toBe(0);
    const afterCues = table('drill-library/seed_drill_cues.csv');
    expect(afterCues.filter((row) => row.drill_id === REVISED_DRILL)).toEqual([]);
    expect(afterCues.filter((row) => row.drill_id !== REVISED_DRILL)).toEqual(beforeCues.filter((row) => row.drill_id !== REVISED_DRILL));
    expect(table('drill-library/seed_drill_empty_children.csv').map((row) => [row.drill_id, row.child_file])).toContainEqual([REVISED_DRILL, 'seed_drill_cues.csv']);
  });

  it('a drill named empty in a child file that the package also sends rows for keeps those rows: rows win, as the loader has it', () => {
    writePackageFile('seed_drill_empty_children.csv', [{ organization_id: '{{PPBF_ORG_ID}}', drill_id: REVISED_DRILL, child_file: 'seed_drill_stop_rules.csv' }]);
    expect(prepare(true).code).toBe(0);
    expect(table('drill-library/seed_drill_stop_rules.csv').filter((row) => row.drill_id === REVISED_DRILL).map((row) => row.ordinal)).toEqual(['1', '2']);
  });

  it("replaces a template's items as one set and leaves the other templates' items alone", () => {
    const before = table('workout-templates/seed_workout_template_items.csv', REAL_SEED_DATA);
    expect(prepare(true).code).toBe(0);
    const after = table('workout-templates/seed_workout_template_items.csv');
    expect(after.filter((row) => row.template_id === TEMPLATE).map((row) => row.item_id)).toEqual([
      before.find((row) => row.template_id === TEMPLATE && row.ordinal === '1')?.item_id,
      MINT.templateItem(TEMPLATE, '2'),
    ]);
    expect(after.filter((row) => row.template_id !== TEMPLATE)).toEqual(before.filter((row) => row.template_id !== TEMPLATE));
  });

  it('leaves every file the package does not touch byte for byte, and the merged data still meets the contract', () => {
    const before = hashTree(seedData);
    expect(prepare(true).code).toBe(0);
    const after = hashTree(seedData);
    const changed = Object.keys(before).filter((file) => before[file] !== after[file]).sort();
    expect(changed).toEqual([
      'drill-library/seed_drill_library.csv',
      'drill-library/seed_drill_scale_levels.csv',
      'drill-library/seed_drill_stop_rules.csv',
      'workout-templates/seed_workout_template_items.csv',
    ]);

    const baseline = readCommittedBaseline(seedData);
    const blocking = validateParsed(baseline, { references: loadOfflineReferenceSets(seedData, baseline), baseline }).blocking;
    expect(blocking.every((finding) => finding.file === 'transfer-claims/seed_transfer_claims.csv')).toBe(true);
    expect(blocking).toHaveLength(173);
  });
});

describe('content:prepare refuses', () => {
  it('a package with a blocking finding, and writes nothing', () => {
    writePackageFile('seed_drill_library.csv', [{ ...newDrill(), contact_level: 'light-technical' }]);
    const before = hashTree(seedData);
    const { code, output } = prepare(true);
    expect(code).toBe(1);
    expect(output).toContain('[unknown_value]');
    expect(hashTree(seedData)).toEqual(before);
  });

  // Lane NOTSET (App Overwatch, Q3 = C on #2441): a template's difficulty and length may be "not set", said
  // by a blank cell. A file that leaves either column out says nothing, so it is refused and the committed
  // values stay; read as blank, it would have blanked them in the committed seed.
  it('a templates file without difficulty or duration_minutes, and writes nothing; a blank cell in each is a revision to not set', () => {
    const committed = table('workout-templates/seed_workout_templates.csv', REAL_SEED_DATA).find((row) => row.template_id === TEMPLATE);
    if (!committed) throw new Error('fixture template missing');
    expect(committed.difficulty).not.toBe('');
    expect(committed.duration_minutes).not.toBe('');
    const revised = { ...committed, intent: `${committed.intent} Revised.`, lineage_id: '', version: '', active: '', created_by_account_id: '', organization_id: '' };
    for (const omitted of ['difficulty', 'duration_minutes']) {
      writePackageFile('seed_workout_templates.csv', [revised], [omitted]);
      const before = hashTree(seedData);
      const { code, output } = prepare(true);
      expect(code).toBe(1);
      expect(output).toMatch(new RegExp(`\\[missing_column\\].*${omitted}`));
      expect(hashTree(seedData)).toEqual(before);
    }

    writePackageFile('seed_workout_templates.csv', [{ ...revised, difficulty: '', duration_minutes: '' }]);
    expect(prepare(true).code).toBe(0);
    expect(table('workout-templates/seed_workout_templates.csv').find((row) => row.template_id === TEMPLATE)).toMatchObject({
      intent: revised.intent, difficulty: '', duration_minutes: '',
    });
  });

  it('a merge that would leave a blocking problem the committed files do not have', () => {
    // The package is valid on its own: one drill's A/B/C with B as the start.
    // But its A row reuses a scale_id another committed drill already holds,
    // which only the merged file shows -- and the fast guard would then fail
    // the PR. prepare refuses it before writing.
    const otherId = table('drill-library/seed_drill_scale_levels.csv', REAL_SEED_DATA).find((row) => row.drill_id !== REVISED_DRILL)?.scale_id ?? '';
    writePackageFile('seed_drill_scale_levels.csv', [
      { drill_id: REVISED_DRILL, scale_id: otherId, scale_level: 'A', is_starting_point: 'false', demand_description: 'A.' },
      { drill_id: REVISED_DRILL, scale_level: 'B', is_starting_point: 'true', demand_description: 'B.' },
      { drill_id: REVISED_DRILL, scale_level: 'C', is_starting_point: 'false', demand_description: 'C.' },
    ]);
    const before = hashTree(seedData);
    const { code, output } = prepare(true);
    expect(code).toBe(1);
    expect(output).toContain('RESULT: REFUSED');
    expect(output).toContain('[duplicate_id]');
    expect(hashTree(seedData)).toEqual(before);
  });
});

describe('re-sending committed rows unchanged', () => {
  it('is reported as unchanged and rewrites nothing', () => {
    const committed = table('workout-templates/seed_workout_templates.csv', REAL_SEED_DATA).slice(0, 2);
    writePackageFile('seed_workout_templates.csv', committed);
    const before = hashTree(seedData);
    const { code, output } = prepare(true);
    expect(code).toBe(0);
    expect(output).toContain('workout-templates/seed_workout_templates.csv: no change');
    expect(output).toContain('unchanged: 2');
    expect(hashTree(seedData)).toEqual(before);
  });

  it('as a spreadsheet writes them (TRUE, 8 for 8.0, a blank for the default) is still unchanged, bytes kept', () => {
    // Before: compared as raw text, these were REVISED, raised the revision
    // NOTICE and rewrote the committed rows (review S1, probe B).
    const templates = table('workout-templates/seed_workout_templates.csv', REAL_SEED_DATA)
      .slice(0, 2)
      .map((row) => ({ ...row, requires_coach_authorization: row.requires_coach_authorization.toUpperCase(), active: row.active.toUpperCase() }));
    const items = table('workout-templates/seed_workout_template_items.csv', REAL_SEED_DATA)
      .filter((row) => row.template_id === TEMPLATE)
      .map((row) => ({
        ...row,
        duration_minutes: row.duration_minutes.replace(/\.0$/, ''),
        contact_level: row.contact_level === 'none' ? '' : row.contact_level,
      }));
    expect(items.some((row) => row.contact_level === '')).toBe(true);
    writePackageFile('seed_workout_templates.csv', templates);
    writePackageFile('seed_workout_template_items.csv', items);

    const before = hashTree(seedData);
    const { code, output } = prepare(true);
    expect(code).toBe(0);
    expect(output).toContain('workout-templates/seed_workout_templates.csv: no change');
    expect(output).toContain('workout-templates/seed_workout_template_items.csv: no change');
    expect(output).not.toContain('REVISED');
    expect(hashTree(seedData)).toEqual(before);
  });
});

// A DRILL FILE MADE BEFORE A COLUMN EXISTED (lane GD; Overwatch Q-GD2-1 = A on #2056).
// NW-b (#1976) added exit_condition and correction_path. A hand-off made before it has neither column. prepare
// read the missing column as blank: it reported every filled drill as REVISED and wrote empty cells over the
// committed ones, which the next seed load then stored as the drills' next versions.
describe('a drill file made before exit_condition and correction_path existed', () => {
  const LIBRARY = 'drill-library/seed_drill_library.csv';
  const ADDED_COLUMNS = ['exit_condition', 'correction_path'];
  const committedLibrary = () => table(LIBRARY, REAL_SEED_DATA);
  /** The committed drills that hold either field: the ones such a file would have blanked. */
  const filled = () => committedLibrary().filter((row) => ADDED_COLUMNS.some((name) => row[name].trim() !== ''));
  /** One that holds both, so each field's fate can be told apart on one drill. */
  const bothFilled = () => {
    const row = committedLibrary().find((candidate) => ADDED_COLUMNS.every((name) => candidate[name].trim() !== ''));
    if (!row) throw new Error('no committed drill holds both fields');
    return row;
  };

  it('re-sending the filled drills merges byte for byte as the same rows with both columns do', () => {
    // Compared with the same rows sent WITH both columns, not with "no change": these drills' committed rows
    // carry a blank created_by_account_id, which prepare fills with its placeholder either way (seen
    // 2026-11-21), so the re-send reports them revised whether or not the hand-off has the two columns.
    expect(filled().length).toBeGreaterThan(0);
    const libraryAfter = (omit: readonly string[]) => {
      fs.rmSync(seedData, { recursive: true, force: true });
      copySeedData(seedData);
      writePackageFile('seed_drill_library.csv', filled(), omit);
      expect(prepare(true).code).toBe(0);
      return fs.readFileSync(path.join(seedData, LIBRARY), 'utf8');
    };
    const withColumns = libraryAfter([]);
    const withoutColumns = libraryAfter(ADDED_COLUMNS);
    // So this cannot pass vacuously: the second hand-off really lacks both columns.
    const header = readCsv(fs.readFileSync(path.join(handoff, LIBRARY), 'utf8')).header;
    expect(header.filter((name) => ADDED_COLUMNS.includes(name))).toEqual([]);

    expect(withoutColumns).toBe(withColumns);
    const after = table(LIBRARY);
    for (const drill of filled()) {
      expect(after.find((row) => row.drill_id === drill.drill_id)).toMatchObject({
        exit_condition: drill.exit_condition,
        correction_path: drill.correction_path,
      });
    }
  });

  it('re-sending one whose committed row is otherwise as prepare writes it: no change, committed bytes kept', () => {
    // As above, the committed row's blank created_by_account_id would read as a revision on its own, so this
    // drill is given its placeholder in the temporary copy first: the two missing columns are the only difference.
    const drill: Record<string, string> = { ...bothFilled(), created_by_account_id: '{{SEED_ACCOUNT_ID}}' };
    const committed = readCsv(fs.readFileSync(path.join(seedData, LIBRARY), 'utf8'));
    const idAt = committed.header.indexOf('drill_id');
    const placeholderAt = committed.header.indexOf('created_by_account_id');
    fs.writeFileSync(path.join(seedData, LIBRARY), writeCsv(committed.header, committed.records.map((record) =>
      record.cells.map((cell, index) => (index === placeholderAt && record.cells[idAt] === drill.drill_id ? drill.created_by_account_id : cell)))));
    writePackageFile('seed_drill_library.csv', [drill], ADDED_COLUMNS);

    const before = hashTree(seedData);
    const { code, output } = prepare(true);
    expect(code).toBe(0);
    expect(output).toContain(`${LIBRARY}: no change`);
    expect(output).toContain('unchanged: 1');
    expect(output).not.toContain('REVISED');
    expect(hashTree(seedData)).toEqual(before);
  });

  it('a revision from such a file keeps both committed cells', () => {
    const drill = bothFilled();
    const purpose = `${drill.purpose} Revised by an old-shape file.`;
    writePackageFile('seed_drill_library.csv', [{ ...drill, purpose }], ADDED_COLUMNS);

    const { code, output } = prepare(true);
    expect(code).toBe(0);
    expect(output).toContain(`revised: ${drill.drill_id}`);
    const after = table(LIBRARY).find((row) => row.drill_id === drill.drill_id);
    expect(after).toMatchObject({ purpose, exit_condition: drill.exit_condition, correction_path: drill.correction_path });
  });

  it('a file that has the column says what its cell says: an empty cell blanks it, and the column it lacks is kept', () => {
    const drill = bothFilled();
    writePackageFile('seed_drill_library.csv', [{ ...drill, exit_condition: '' }], ['correction_path']);
    expect(readCsv(fs.readFileSync(path.join(handoff, LIBRARY), 'utf8')).header).toContain('exit_condition');

    const { code, output } = prepare(true);
    expect(code).toBe(0);
    expect(output).toContain(`revised: ${drill.drill_id}`);
    const after = table(LIBRARY).find((row) => row.drill_id === drill.drill_id);
    expect(after).toMatchObject({ exit_condition: '', correction_path: drill.correction_path });
    expect(drill.correction_path).not.toBe('');
  });

  it('a new drill from such a file has no committed row to keep from: both cells are blank', () => {
    writePackageFile('seed_drill_library.csv', [newDrill()], ADDED_COLUMNS);
    expect(prepare(true).code).toBe(0);
    const added = table(LIBRARY).find((row) => row.drill_id === MINT.drill('boxing', 'Mirror Jab'));
    expect(added).toMatchObject({ exit_condition: '', correction_path: '' });
  });
});

// A HAND-OFF THAT LEAVES OUT A LABEL COLUMN (lane GD, GD-2b; Overwatch Q-GD2-2 = B on #2042).
// prepare read a missing field_labels, evidence or stage_keys column as blank and wrote '' over the
// committed labels, exit 0; the next load reads a file that has the column, and a present blank cell
// means "no labels" (datasets/contentLabels.ts). A load keeps the stored labels instead (withStoredLabels).
describe('a hand-off that leaves out a label column (field_labels, evidence, stage_keys)', () => {
  const LABELS = ['field_labels', 'evidence', 'stage_keys'];
  const LIBRARY = 'drill-library/seed_drill_library.csv';
  const TEMPLATES = 'workout-templates/seed_workout_templates.csv';
  /** Committed rows that carry all three labels: the ones such a hand-off would have wiped. */
  const labelled = (relative: string) => table(relative, REAL_SEED_DATA).filter((row) => LABELS.every((name) => row[name].trim() !== ''));

  it('a revision without them keeps every committed label cell', () => {
    const drill = labelled(LIBRARY)[0];
    const purpose = `${drill.purpose} Revised without labels.`;
    writePackageFile('seed_drill_library.csv', [{ ...drill, purpose }], LABELS);
    // So this cannot pass vacuously: the hand-off really lacks all three.
    expect(readCsv(fs.readFileSync(path.join(handoff, LIBRARY), 'utf8')).header.filter((name) => LABELS.includes(name))).toEqual([]);

    const { code, output } = prepare(true);
    expect(code).toBe(0);
    expect(output).toContain(`revised: ${drill.drill_id}`);
    expect(table(LIBRARY).find((row) => row.drill_id === drill.drill_id)).toMatchObject({
      purpose, field_labels: drill.field_labels, evidence: drill.evidence, stage_keys: drill.stage_keys,
    });
  });

  it('re-sending labelled rows without them merges byte for byte as the same rows sent with them, drills and templates alike', () => {
    for (const [file, relative] of [['seed_drill_library.csv', LIBRARY], ['seed_workout_templates.csv', TEMPLATES]] as const) {
      const rows = labelled(relative).slice(0, 5);
      expect(rows.length).toBeGreaterThan(0);
      const after = (omit: readonly string[]) => {
        for (const dir of [seedData, handoff]) fs.rmSync(dir, { recursive: true, force: true });
        fs.mkdirSync(handoff);
        copySeedData(seedData);
        writePackageFile(file, rows, omit);
        expect(prepare(true).code).toBe(0);
        return fs.readFileSync(path.join(seedData, relative), 'utf8');
      };
      expect({ file, bytes: after(LABELS) }).toEqual({ file, bytes: after([]) });
    }
  });

  it('a header that has the column says what its cell says: an empty cell blanks it, and the columns it lacks are kept', () => {
    const drill = labelled(LIBRARY)[0];
    writePackageFile('seed_drill_library.csv', [{ ...drill, field_labels: '' }], ['evidence', 'stage_keys']);
    expect(prepare(true).code).toBe(0);
    expect(table(LIBRARY).find((row) => row.drill_id === drill.drill_id)).toMatchObject({
      field_labels: '', evidence: drill.evidence, stage_keys: drill.stage_keys,
    });
  });

  it('a track block keeps them too, though in that child file they are plain content columns', () => {
    // Data-integrity review on #2103: matched by role ('annotation', root files only), a hand-off of one
    // track's blocks without these columns wiped their labels, exit 0.
    const BLOCKS = 'training-tracks/seed_track_blocks.csv';
    // The shared copy leaves the training-tracks folder out; this case needs the committed blocks.
    fs.cpSync(path.join(REAL_SEED_DATA, 'training-tracks'), path.join(seedData, 'training-tracks'), { recursive: true });
    const committed = table(BLOCKS, REAL_SEED_DATA);
    const block = committed.find((row) => LABELS.every((name) => row[name].trim() !== ''));
    if (!block) throw new Error('no committed track block carries all three labels');
    const track = committed.filter((row) => row.track_id === block.track_id);
    const title = `${block.title} Revised without labels.`;
    writePackageFile('seed_track_blocks.csv', track.map((row) => (row.track_block_id === block.track_block_id ? { ...row, title } : row)), LABELS);

    const { code, output } = prepare(true);
    expect(code).toBe(0);
    expect(output).toContain(`${BLOCKS}: changed`);
    const after = table(BLOCKS);
    expect(after.find((row) => row.track_block_id === block.track_block_id)?.title).toBe(title);
    for (const row of track) {
      expect(after.find((candidate) => candidate.track_block_id === row.track_block_id)).toMatchObject({
        field_labels: row.field_labels, evidence: row.evidence, stage_keys: row.stage_keys,
      });
    }
  });

  it('a block keeps its own labels when the hand-off reorders the blocks: labels follow the block id, not its place', () => {
    // Re-review on #2103: matched by the file's key (track_id + block_order), two swapped blocks took each other's labels.
    const BLOCKS = 'training-tracks/seed_track_blocks.csv';
    fs.cpSync(path.join(REAL_SEED_DATA, 'training-tracks'), path.join(seedData, 'training-tracks'), { recursive: true });
    const committed = table(BLOCKS, REAL_SEED_DATA);
    const block = committed.find((row) => LABELS.every((name) => row[name].trim() !== ''));
    if (!block) throw new Error('no committed track block carries all three labels');
    const track = committed.filter((row) => row.track_id === block.track_id);
    const [first, second] = track;
    expect(LABELS.some((name) => first[name] !== second[name])).toBe(true);
    const swapped = track.map((row) => {
      if (row.track_block_id === first.track_block_id) return { ...row, block_order: second.block_order };
      if (row.track_block_id === second.track_block_id) return { ...row, block_order: first.block_order };
      return row;
    });
    writePackageFile('seed_track_blocks.csv', swapped, LABELS);

    expect(prepare(true).code).toBe(0);
    const after = table(BLOCKS);
    for (const row of [first, second]) {
      expect(after.find((candidate) => candidate.track_block_id === row.track_block_id)).toMatchObject({
        field_labels: row.field_labels, evidence: row.evidence, stage_keys: row.stage_keys,
      });
    }
  });

  it('a new drill has no committed row to keep from: its label cells are blank', () => {
    writePackageFile('seed_drill_library.csv', [newDrill()], LABELS);
    expect(prepare(true).code).toBe(0);
    expect(table(LIBRARY).find((row) => row.drill_id === MINT.drill('boxing', 'Mirror Jab'))).toMatchObject({ field_labels: '', evidence: '', stage_keys: '' });
  });
});

describe('a new drill whose lineage_id repeats its new:<name>', () => {
  it('is prepared like a blank lineage: both become the minted id, in the committed file and the hand-off', () => {
    // Before: validate passed it and prepare threw "has no minted id".
    writePackageFile('seed_drill_library.csv', [{ ...newDrill(), lineage_id: 'new:mirror-jab' }]);
    const { code } = prepare(true);
    expect(code).toBe(0);
    const minted = MINT.drill('boxing', 'Mirror Jab');
    expect(table('drill-library/seed_drill_library.csv').find((row) => row.drill_id === minted)?.lineage_id).toBe(minted);
    const handoffRow = table('drill-library/seed_drill_library.csv', handoff);
    expect(handoffRow.map((row) => [row.drill_id, row.lineage_id])).toEqual([[minted, minted]]);
  });
});

describe('transfer claims sent with a blank transfer_id', () => {
  const claim = (overrides: Record<string, string> = {}) => ({
    drill_id: REVISED_DRILL,
    claim_kind: 'life_skill_transfer',
    statement: 'Reset after mistakes and continue.',
    evidence_class: 'COACHING INTENT',
    ...overrides,
  });
  const CLAIMS = 'transfer-claims/seed_transfer_claims.csv';

  it('two rows for the same claim are refused, and nothing is written', () => {
    // Before: BLOCKING 0, then 'added' and 'revised' the same txf_ id and only
    // the second row survived (review S1, probe2).
    writePackageFile('seed_transfer_claims.csv', [claim(), claim({ evidence_class: 'EVIDENCE-SUPPORTED', registry_claim_id: 'A1-001' })]);
    const before = hashTree(seedData);
    const { code, output } = prepare(true);
    expect(code).toBe(1);
    expect(output).toContain('[duplicate_key]');
    expect(hashTree(seedData)).toEqual(before);
  });

  it('re-sending a claim without its id revises that claim in place instead of adding a second one', () => {
    writePackageFile('seed_transfer_claims.csv', [claim()]);
    expect(prepare(true).code).toBe(0);
    const minted = MINT.transfer(REVISED_DRILL, 'life_skill_transfer', 'Reset after mistakes and continue.');
    const afterFirst = table(CLAIMS);
    expect(afterFirst).toHaveLength(table(CLAIMS, REAL_SEED_DATA).length + 1);
    expect(afterFirst.filter((row) => row.drill_id === REVISED_DRILL).map((row) => row.transfer_id)).toEqual([minted]);

    writePackageFile('seed_transfer_claims.csv', [claim({ evidence_class: 'EVIDENCE-SUPPORTED', registry_claim_id: 'A1-001' })]);
    const second = prepare(true);
    expect(second.code).toBe(0);
    expect(second.output).toContain(`revised: ${minted}`);
    const afterSecond = table(CLAIMS);
    expect(afterSecond).toHaveLength(afterFirst.length);
    expect(afterSecond.filter((row) => row.drill_id === REVISED_DRILL)).toEqual([
      expect.objectContaining({ transfer_id: minted, evidence_class: 'EVIDENCE-SUPPORTED', registry_claim_id: 'A1-001' }),
    ]);
  });
});
