import { canonicalCell, unitContentHash } from './contentImport/canonical';
import { writeCsv } from './contentImport/csv';
import { MINT, REGISTRY_CLAIM_ID_PATTERN } from './contentImport/ids';
import { datasetSpec, fileSpecByName } from './contentImport/specs';
import type { FileSpec, FindingCode, PackageFileInput, ParsedPackage, ReferenceSets, WarningCode } from './contentImport/types';
import { parsePackage, validatePackage, type ValidationResult } from './contentImport/validate';
import { splitList } from './contentImport/values';
import { VOCABULARIES } from './contentImport/vocabularies';
import { COMPETENCE_DOMAINS } from './competenceCohorts';

/*
  The offline content-import validator, rule by rule, on small hand-built
  packages. Each case names the failure the rule exists for; most of them
  are things the old loaders let through silently or only discovered as a
  database error half way through a seed run.

  The reference sets are built here rather than read from the committed files
  so a case depends only on what it states. contentPackageContract.test.ts runs
  the same validator over the real committed data.
*/

const EXISTING_DRILL = MINT.drill('boxing', 'Touch to Reposition');
// A committed drill whose current version is withdrawn (active = false). It is
// still the head of its lineage, so a revision may name it; a template or
// script step may not.
const WITHDRAWN_DRILL = MINT.drill('boxing', 'Retired Pivot');
const EXISTING_TEMPLATE = MINT.template('Beginner Footwork');

const references: ReferenceSets = {
  claimIds: new Set(['A1-001', 'A2-002', 'PS-001']),
  skillCodes: new Set(['SK-STANCE-01', 'SK-GUARD-02', 'SK-FW-04']),
  disciplines: new Set(['boxing', 'conditioning']),
  levelOrdinals: new Set([1, 2, 3, 4, 5, 6]),
  drills: new Map([
    [EXISTING_DRILL, { discipline: 'boxing', name: 'Touch to Reposition', skillId: 'SK-FW-04', active: true, contactLevel: 'light_technical' }],
    [WITHDRAWN_DRILL, { discipline: 'boxing', name: 'Retired Pivot', skillId: 'SK-FW-04', active: false, contactLevel: 'none' }],
  ]),
  templates: new Set([EXISTING_TEMPLATE]),
  scripts: new Set(),
  blocks: new Set(),
};

function spec(file: string): FileSpec {
  const found = fileSpecByName(file);
  if (!found) throw new Error(`no spec ${file}`);
  return found;
}

/** A CSV with every column the spec defines, blanks where a row says nothing. */
function csvFor(file: string, rows: Record<string, string>[], header = spec(file).columns.map((c) => c.name)): string {
  return writeCsv(header, rows.map((row) => header.map((name) => row[name] ?? '')));
}

function input(file: string, rows: Record<string, string>[], folder = 'drill-library'): PackageFileInput {
  return { path: `${folder}/${file}`, text: csvFor(file, rows) };
}

function drill(overrides: Record<string, string> = {}): Record<string, string> {
  return {
    organization_id: '{{PPBF_ORG_ID}}',
    drill_id: 'new:mirror-jab',
    name: 'Mirror Jab',
    discipline: 'boxing',
    category: 'technical',
    skill_id: 'SK-STANCE-01',
    target_behavior: 'Jab lands and the guard returns before the next step.',
    purpose: 'Build a jab that comes home.',
    standard_setup: 'Mirror, stance width marked on the floor.',
    execution: 'Jab, return, step, repeat.',
    what_good_looks_like: 'Hand back to the chin before the feet move.',
    contact_level: 'none',
    requires_coach_authorization: 'false',
    content_class: 'COACHING CRAFT - PPBF source manual v3',
    created_by_account_id: '{{SEED_ACCOUNT_ID}}',
    difficulty: 'beginner',
    grounding_claim_ids: 'A1-001',
    field_provenance: 'PPBF source manual v3',
    ...overrides,
  };
}

function scale(drillId: string, level: string, start: boolean, overrides: Record<string, string> = {}): Record<string, string> {
  return {
    drill_id: drillId,
    scale_level: level,
    is_starting_point: start ? 'true' : 'false',
    demand_description: `Level ${level} demand.`,
    ...overrides,
  };
}

function stop(drillId: string, ordinal: string, overrides: Record<string, string> = {}): Record<string, string> {
  return { drill_id: drillId, ordinal, condition_text: 'Stop when the guard stays down.', rule_kind: 'technique_degradation', ...overrides };
}

/** A complete, valid new drill: library row, A/B/C with B as the start, one stop rule of its own. */
function goodDrillPackage(drillOverrides: Record<string, string> = {}): PackageFileInput[] {
  const id = drillOverrides.drill_id ?? 'new:mirror-jab';
  return [
    input('seed_drill_library.csv', [drill(drillOverrides)]),
    input('seed_drill_scale_levels.csv', [scale(id, 'A', false), scale(id, 'B', true), scale(id, 'C', false)]),
    input('seed_drill_stop_rules.csv', [stop(id, '1')]),
  ];
}

function run(inputs: PackageFileInput[], baseline?: ParsedPackage): ValidationResult {
  return validatePackage(inputs, { references, baseline });
}

function codes(result: ValidationResult): FindingCode[] {
  return result.blocking.map((finding) => finding.code);
}

function warningCodes(result: ValidationResult): WarningCode[] {
  return result.warnings.map((warning) => warning.code);
}

describe('a valid package', () => {
  it('has no blocking findings, so every case below fails for the reason it names', () => {
    const result = run(goodDrillPackage());
    expect(result.blocking).toEqual([]);
    expect(result.parsed.files.map((file) => file.rows.length)).toEqual([1, 3, 1]);
  });
});

describe('lists', () => {
  it("grounding_claim_ids 'A1-001|A2-002' yields two ids, not one", () => {
    // The old loader split on ; and , only (the retired seed-drill-library.mjs),
    // so 'A1-001|A2-002' became ONE array element and 82 of the 119 committed
    // drills were stored that way. Each id must be its own element.
    expect(splitList('A1-001|A2-002', '|')).toEqual(['A1-001', 'A2-002']);

    // And each is checked on its own: the loaded one passes, the unloaded one is named.
    const result = run(goodDrillPackage({ grounding_claim_ids: 'A1-001 | A9-999' }));
    expect(result.blocking).toEqual([
      expect.objectContaining({ code: 'orphan_reference', column: 'grounding_claim_ids', message: expect.stringContaining('A9-999') }),
    ]);
  });

  it('a database element holding the old joined value hashes the same as the two ids, so it never reads as a revision', () => {
    const column = spec('seed_drill_library.csv').columns.find((c) => c.name === 'grounding_claim_ids');
    if (!column) throw new Error('no grounding_claim_ids column');
    expect(canonicalCell(column, ['A1-001|A2-002'])).toBe(canonicalCell(column, ['A1-001', 'A2-002']));
    expect(canonicalCell(column, 'A1-001 |A2-002')).toBe('A1-001|A2-002');
  });

  it("a blank cell and its column's default are the same content, so a re-sent drill is not a revision", () => {
    // The loader stores 'none' / 'authored' for a blank (as the retired seed-drill-library.mjs did),
    // so a database row and the file that loaded it must hash the same.
    const dataset = datasetSpec('drill-library');
    const scaleRow = (contact: string, state: string) => ({
      scale_level: 'B',
      is_starting_point: 'true',
      demand_description: 'd',
      contact_level: contact,
      authoring_state: state,
    });
    const unit = (row: Record<string, string>) => ({ root: { name: 'x' }, children: { 'seed_drill_scale_levels.csv': [row] } });
    expect(unitContentHash(dataset, unit(scaleRow('', '')))).toBe(unitContentHash(dataset, unit(scaleRow('none', 'authored'))));
    expect(unitContentHash(dataset, unit(scaleRow('', '')))).not.toBe(unitContentHash(dataset, unit(scaleRow('light_technical', ''))));

    const athleteFacing = spec('seed_transfer_claims.csv').columns.find((c) => c.name === 'athlete_facing');
    if (!athleteFacing) throw new Error('no athlete_facing column');
    expect(canonicalCell(athleteFacing, '')).toBe(canonicalCell(athleteFacing, true));
    expect(canonicalCell(athleteFacing, 'TRUE')).toBe('true');
  });

  it.each([
    ['A1-001;A2-002'],
    ['A1-001,A2-002'],
  ])('a %s separator inside grounding_claim_ids is blocking, not silently split or mashed', (value) => {
    const result = run(goodDrillPackage({ grounding_claim_ids: value }));
    expect(codes(result)).toEqual(['bad_separator']);
  });

  it("cohort required_domains keeps its stored ',' separator; a '|' there is blocking, and each domain is checked", () => {
    const cohort = (overrides: Record<string, string>) => ({
      cohort_id: 'new:sparring-room',
      cohort_name: 'Sparring Room',
      discipline: 'boxing',
      ...overrides,
    });
    const ok = run([input('seed_cohort_definitions.csv', [cohort({ required_domains: 'defense, composure' })], 'competence-cohorts')]);
    expect(ok.blocking).toEqual([]);

    const wrong = run([input('seed_cohort_definitions.csv', [cohort({ required_domains: 'defense|composure' })], 'competence-cohorts')]);
    expect(codes(wrong)).toEqual(['bad_separator']);

    const unknown = run([input('seed_cohort_definitions.csv', [cohort({ tenure_bands: 'introduction,veteran' })], 'competence-cohorts')]);
    expect(unknown.blocking).toEqual([expect.objectContaining({ code: 'unknown_value', message: expect.stringContaining('veteran') })]);
  });
});

describe('vocabularies are refused before any database write', () => {
  it('an unknown contact_level is blocking', () => {
    // The old loader passed it through to the CHECK, which failed mid-run.
    const result = run(goodDrillPackage({ contact_level: 'light-technical' }));
    expect(result.blocking).toEqual([expect.objectContaining({ code: 'unknown_value', column: 'contact_level' })]);
  });

  it('an unknown rule_kind is blocking', () => {
    const inputs = goodDrillPackage();
    inputs[2] = input('seed_drill_stop_rules.csv', [stop('new:mirror-jab', '1', { rule_kind: 'injury' })]);
    const result = run(inputs);
    expect(result.blocking).toEqual([expect.objectContaining({ code: 'unknown_value', column: 'rule_kind' })]);
  });

  it('warmup_decay, added by the vocabulary widening migration, is accepted', () => {
    const inputs = goodDrillPackage();
    inputs[2] = input('seed_drill_stop_rules.csv', [stop('new:mirror-jab', '1', { rule_kind: 'warmup_decay' })]);
    expect(run(inputs).blocking).toEqual([]);
  });

  it('the competence domains match the list competenceCohorts.ts reads cohorts against', () => {
    expect([...VOCABULARIES.competence_domain.values]).toEqual([...COMPETENCE_DOMAINS]);
  });
});

describe('keys and ids', () => {
  it('a duplicate drill key is blocking', () => {
    const result = run([input('seed_drill_library.csv', [drill(), drill({ name: 'Mirror Jab Two' })])]);
    expect(codes(result)).toContain('duplicate_key');
  });

  it('two stop rules at the same (drill, ordinal) are blocking', () => {
    const inputs = goodDrillPackage();
    inputs[2] = input('seed_drill_stop_rules.csv', [stop('new:mirror-jab', '1'), stop('new:mirror-jab', '1', { condition_text: 'Stop when feet cross.' })]);
    const result = run(inputs);
    expect(result.blocking).toEqual([expect.objectContaining({ code: 'duplicate_key', key: 'new:mirror-jab / 1' })]);
  });

  it.each([
    ['drl_XYZ', 'drill_id'],
    ['new:Mirror_Jab', 'drill_id'],
  ])('%s is a bad id shape', (value, column) => {
    const result = run(goodDrillPackage({ drill_id: value }));
    expect(result.blocking).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'bad_id', column })]));
  });

  it('SKILL-02 in a skill column is blocking; family ids are derived, never stored (D2-B)', () => {
    const result = run(goodDrillPackage({ skill_id: 'SKILL-02' }));
    expect(result.blocking).toEqual([expect.objectContaining({ code: 'skill_family_in_skill_column', column: 'skill_id' })]);
  });

  it('a malformed skill code is blocking', () => {
    expect(codes(run(goodDrillPackage({ skill_id: 'sk-guard-2' })))).toEqual(['bad_id']);
  });

  it('a well-formed SK code skillFamilies.ts does not list is a WARNING naming the edit, not a block', () => {
    const result = run(goodDrillPackage({ skill_id: 'SK-GARD-02' }));
    expect(result.blocking).toEqual([]);
    expect(result.warnings).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: 'unmapped_skill_code', message: expect.stringContaining('UNMAPPED_SKILL_CODES') })]),
    );
  });

  it('the registry claim pattern takes every track shape the registry uses and nothing looser', () => {
    for (const id of ['A1-001', 'B6-012', 'PS-001', 'CB-008']) expect(REGISTRY_CLAIM_ID_PATTERN.test(id)).toBe(true);
    for (const id of ['A1-01', 'a1-001', 'A1-0001', 'SKILL-01', 'A5-T01']) expect(REGISTRY_CLAIM_ID_PATTERN.test(id)).toBe(false);
  });

  it('a new drill whose minted id is already a committed drill is blocking: revise it by its id instead', () => {
    const baseline = parsePackage([input('seed_drill_library.csv', [drill({ drill_id: EXISTING_DRILL, name: 'Touch to Reposition' })])]).parsed;
    const result = run(goodDrillPackage({ name: 'Touch to Reposition' }), baseline);
    expect(codes(result)).toEqual(expect.arrayContaining(['minted_id_exists', 'duplicate_value']));
  });

  it('lineage_id written as the same new:<name> as drill_id is accepted', () => {
    // The contract allows lineage_id "blank or the same as drill_id"; prepare
    // must then resolve it too (contentImportPrepare.test.ts).
    expect(run(goodDrillPackage({ lineage_id: 'new:mirror-jab' })).blocking).toEqual([]);
  });
});

describe('the minting formulas reproduce real committed ids', () => {
  // Fixed (inputs, id) pairs copied from the committed CSVs. When ids.ts was
  // written every committed row matched its formula (119 drills, 12 templates,
  // 6 cohorts, 82 items, 65 blocks, 4 renderings); these pin the formulas
  // themselves, so an edit to one fails here. They are not re-derived from
  // the live files: a renamed item keeps its id, so its current name no
  // longer mints it, and that is the contract working (review S1).
  it.each([
    ['boxing', 'Touch to Reposition', 'drl_7f812fecacfee4'],
    ['conditioning', 'Guard Through Fatigue', 'drl_d418eb017730d7'],
    ['conditioning', 'Footwork Under Accumulated Fatigue', 'drl_47e30881c7b416'],
  ])('drl_: %s / %s -> %s', (discipline, name, id) => {
    expect(MINT.drill(discipline, name)).toBe(id);
  });

  it('wtp_, coh_, wti_, blk_ and rnd_', () => {
    expect(MINT.template('Beginner Footwork')).toBe('wtp_98af8ee68020d0');
    expect(MINT.template('Intro to Boxing — Session 1')).toBe('wtp_216dfa4227233d');
    expect(MINT.cohort('Open Floor')).toBe('coh_bac0c06f582b46');
    expect(MINT.cohort('Working Group')).toBe('coh_ee6dbaa7f0edbd');
    expect(MINT.templateItem('wtp_216dfa4227233d', '1')).toBe('wti_78e9602c406a6f');
    expect(MINT.templateItem('wtp_98af8ee68020d0', '2')).toBe('wti_25c92d8e809246');
    expect(MINT.block('scr_0d0c3b6389e8d1', '1')).toBe('blk_989cbc8e4523e0');
    expect(MINT.block('scr_0d0c3b6389e8d1', '42')).toBe('blk_00c9e915ac9318');
    expect(MINT.rendering('scr_e2ed38b1a19670', 'cheat_sheet')).toBe('rnd_9c378b9c06cd21');
    expect(MINT.rendering('scr_e2ed38b1a19670', 'class_plan')).toBe('rnd_d4cc60f799b849');
  });
});

describe('a blank transfer_id is the whole key, so it is resolved before it is compared', () => {
  const claim = (overrides: Record<string, string> = {}) => ({
    transfer_id: '',
    drill_id: EXISTING_DRILL,
    claim_kind: 'life_skill_transfer',
    statement: 'Reset after mistakes and continue.',
    evidence_class: 'COACHING INTENT',
    ...overrides,
  });
  const claims = (rows: Record<string, string>[]) => input('seed_transfer_claims.csv', rows, 'transfer-claims');

  it('two blank rows describing the same claim are a duplicate, not a silent overwrite', () => {
    // Before: no finding, and prepare kept only the second row.
    const result = run([claims([claim(), claim({ evidence_class: 'EVIDENCE-SUPPORTED', registry_claim_id: 'A1-001' })])]);
    expect(result.blocking).toEqual([expect.objectContaining({ code: 'duplicate_key', column: 'transfer_id', line: 3 })]);
  });

  it('a blank row with the same target, claim_kind and statement as a committed claim takes its id', () => {
    const legacyId = 'txf_0000000000abcd'; // committed ids are not reproducible by any formula (ids.ts)
    const baseline = parsePackage([claims([claim({ transfer_id: legacyId })])]).parsed;
    const result = run([claims([claim({ evidence_class: 'EVIDENCE-SUPPORTED', registry_claim_id: 'A1-001' })])], baseline);
    expect(result.blocking).toEqual([]);
    expect([...result.blankKeyIds.values()]).toEqual([legacyId]);
  });

  it('a blank row whose minted id is a committed claim that has since been reworded is refused', () => {
    const minted = MINT.transfer(EXISTING_DRILL, 'life_skill_transfer', 'Reset after mistakes and continue.');
    const baseline = parsePackage([claims([claim({ transfer_id: minted, statement: 'Reset, then continue.' })])]).parsed;
    expect(codes(run([claims([claim()])], baseline))).toEqual(['minted_id_exists']);
  });
});

describe('references', () => {
  it('a transfer claim whose drill is in neither the package nor the reference set is an orphan', () => {
    const claim = (drillId: string) => ({
      transfer_id: '',
      drill_id: drillId,
      claim_kind: 'life_skill_transfer',
      statement: 'Reset after mistakes and continue.',
      evidence_class: 'COACHING INTENT',
    });
    const orphan = run([input('seed_transfer_claims.csv', [claim('drl_0871d69fccd12f')], 'transfer-claims')]);
    expect(orphan.blocking).toEqual([expect.objectContaining({ code: 'orphan_reference', column: 'drill_id' })]);

    const known = run([input('seed_transfer_claims.csv', [claim(EXISTING_DRILL)], 'transfer-claims')]);
    expect(known.blocking).toEqual([]);
  });

  it('a new:<name> reference resolves to an item of the same package, and to nothing else', () => {
    const item = (drillId: string) => ({ template_id: EXISTING_TEMPLATE, ordinal: '1', block: 'technical', drill_id: drillId });
    const resolved = run([...goodDrillPackage(), input('seed_workout_template_items.csv', [item('new:mirror-jab')], 'workout-templates')]);
    expect(resolved.blocking).toEqual([]);

    const ghost = run([...goodDrillPackage(), input('seed_workout_template_items.csv', [item('new:ghost-drill')], 'workout-templates')]);
    expect(ghost.blocking).toEqual([expect.objectContaining({ code: 'orphan_reference', message: expect.stringContaining('new:ghost-drill') })]);
  });

  it('an inline claim tag in prose must name a loaded claim', () => {
    const result = run(goodDrillPackage({ corrections: 'Shorten the step [A2-002], then [ZZ-123].' }));
    expect(result.blocking).toEqual([expect.objectContaining({ code: 'orphan_reference', message: expect.stringContaining('[ZZ-123]') })]);
  });
});

describe('organization, placeholders, media and tool-decided columns', () => {
  it('a literal organization_id is refused', () => {
    expect(codes(run(goodDrillPackage({ organization_id: 'punxsy_prominence' })))).toEqual(['literal_organization']);
  });

  it('a literal created_by_account_id is refused', () => {
    expect(codes(run(goodDrillPackage({ created_by_account_id: 'ppbf@punxsyprominence.org' })))).toEqual(['literal_account']);
  });

  it('any other {{ text is refused, including the right placeholder in the wrong column', () => {
    expect(codes(run(goodDrillPackage({ purpose: 'Build a {{JAB}}.' })))).toEqual(['stray_placeholder']);
    expect(codes(run(goodDrillPackage({ organization_id: '{{SEED_ACCOUNT_ID}}' })))).toEqual(['stray_placeholder']);
  });

  it('video, photos and archives are refused by name, whatever they contain', () => {
    const result = run([
      ...goodDrillPackage(),
      { path: 'drill-library/mirror-jab.MP4', text: '' },
      { path: 'stills/guard.jpg', text: '' },
      { path: 'everything.zip', text: '' },
    ]);
    expect(codes(result).sort()).toEqual(['archive_file', 'media_file', 'media_file']);
  });

  it.each([
    ['version', '2'],
    ['active', 'false'],
    ['superseded_at', '2026-09-29'],
    ['lineage_id', 'drl_0000000000abcd'],
  ])('%s set to %s is refused: the tool decides it', (column, value) => {
    expect(run(goodDrillPackage({ [column]: value })).blocking).toEqual([
      expect.objectContaining({ code: 'system_column_set', column }),
    ]);
  });

  it("today's defaults (version 1, active True, lineage = the id) are accepted", () => {
    const result = run(goodDrillPackage({ drill_id: EXISTING_DRILL, name: 'Touch to Reposition', version: '1', active: 'True', lineage_id: EXISTING_DRILL }));
    expect(result.blocking).toEqual([]);
  });

  it('a created_at column carried over from an export must be blank', () => {
    const header = [...spec('seed_drill_library.csv').columns.map((c) => c.name), 'created_at'];
    const text = csvFor('seed_drill_library.csv', [{ ...drill(), created_at: '2026-09-29T10:00:00Z' }], header);
    expect(codes(run([{ path: 'seed_drill_library.csv', text }]))).toEqual(['system_column_set']);
  });
});

describe('file shape', () => {
  // Jason, 2026-12-04 (lane NOTSET): a workout template's difficulty and length may be "not set". A blank
  // cell says so; a file that leaves the column out says nothing and is refused (App Overwatch, Q3 = C on #2441).
  it('a template may leave difficulty and duration_minutes blank, but the file must carry both columns; a written value is still checked', () => {
    const TEMPLATES = 'seed_workout_templates.csv';
    const template = (overrides: Record<string, string> = {}) => ({
      organization_id: '{{PPBF_ORG_ID}}',
      template_id: 'new:pad-rounds',
      name: 'Pad rounds',
      session_type: 'technical',
      difficulty: 'beginner',
      duration_minutes: '45',
      intent: 'Rounds on the pads.',
      created_by_account_id: '{{SEED_ACCOUNT_ID}}',
      ...overrides,
    });
    const item = { template_id: 'new:pad-rounds', ordinal: '1', block: 'technical', free_text_drill: 'Pads, three rounds' };
    const templatePackage = (rows: Record<string, string>[], header?: string[]): PackageFileInput[] => [
      { path: `workout-templates/${TEMPLATES}`, text: csvFor(TEMPLATES, rows, header) },
      input('seed_workout_template_items.csv', [item], 'workout-templates'),
    ];
    const headerWithout = (...names: string[]) => spec(TEMPLATES).columns.map((c) => c.name).filter((name) => !names.includes(name));

    expect(codes(run(templatePackage([template()])))).toEqual([]);
    expect(codes(run(templatePackage([template({ difficulty: '', duration_minutes: '' })])))).toEqual([]);
    const named = (result: ValidationResult) => result.blocking.map((finding) => `${finding.code}:${finding.column ?? ''}`).sort();
    expect(named(run(templatePackage([template()], headerWithout('difficulty'))))).toEqual(['missing_column:difficulty']);
    expect(named(run(templatePackage([template()], headerWithout('duration_minutes'))))).toEqual(['missing_column:duration_minutes']);
    expect(named(run(templatePackage([template()], headerWithout('difficulty', 'duration_minutes'))))).toEqual(['missing_column:difficulty', 'missing_column:duration_minutes']);

    expect(codes(run(templatePackage([template({ difficulty: 'easy' })])))).toEqual(['unknown_value']);
    expect(codes(run(templatePackage([template({ duration_minutes: '0' })])))).toEqual(['out_of_range']);
    expect(codes(run(templatePackage([template({ duration_minutes: '181' })])))).toEqual(['out_of_range']);

    // session_type and intent stay required.
    expect(codes(run(templatePackage([template({ session_type: '' })])))).toEqual(['missing_required']);
    expect(codes(run(templatePackage([template()], headerWithout('intent'))))).toEqual(['missing_column', 'missing_required']);
  });

  it('a missing required value, a missing required column and an unknown column are each blocking', () => {
    expect(codes(run(goodDrillPackage({ purpose: '' })))).toEqual(['missing_required']);

    const noPurpose = spec('seed_drill_library.csv').columns.map((c) => c.name).filter((name) => name !== 'purpose');
    expect(codes(run([{ path: 'seed_drill_library.csv', text: csvFor('seed_drill_library.csv', [drill()], noPurpose) }]))).toEqual([
      'missing_column',
      'missing_required',
    ]);

    const extra = [...spec('seed_drill_library.csv').columns.map((c) => c.name), 'coach_mood'];
    expect(codes(run([{ path: 'seed_drill_library.csv', text: csvFor('seed_drill_library.csv', [drill()], extra) }]))).toEqual(['unknown_column']);
  });

  it('a row with one cell too many is blocking with its line, instead of shifting every later value', () => {
    // The old loaders pad or drop cells by position (row[i] ?? ''), so a stray
    // comma moves every later field one column over without a word.
    const text = `${csvFor('seed_drill_scale_levels.csv', [scale('new:mirror-jab', 'B', true)])}${'x,'.repeat(10)}x\n`;
    const result = run([input('seed_drill_library.csv', [drill()]), { path: 'seed_drill_scale_levels.csv', text }]);
    expect(result.blocking).toEqual([expect.objectContaining({ code: 'column_count', line: 3 })]);
  });

  it('a file the CSV reader cannot read is one blocking finding, not a crash', () => {
    const result = run([{ path: 'seed_drill_cues.csv', text: 'drill_id,cue_text\ndrl_7f812fecacfee4,"Touch and go\n' }]);
    expect(codes(result)).toEqual(['csv_unreadable']);
  });

  it('a CSV the contract does not know is blocking; any other file is reported and ignored', () => {
    const result = run([...goodDrillPackage(), { path: 'drill-library/seed_drills.csv', text: 'a,b\n1,2\n' }, { path: 'notes/README.md', text: '' }]);
    expect(codes(result)).toEqual(['unknown_file']);
    expect(warningCodes(result)).toContain('ignored_file');
  });

  it('reads a BOM and CRLF line endings, as a spreadsheet export writes them', () => {
    const [library, ...rest] = goodDrillPackage();
    const crlf = `﻿${library.text.replace(/\n/g, '\r\n')}`;
    expect(run([{ ...library, text: crlf }, ...rest]).blocking).toEqual([]);
  });
});

describe('row and group rules', () => {
  it('scale levels: two starting points are blocking', () => {
    const inputs = goodDrillPackage();
    inputs[1] = input('seed_drill_scale_levels.csv', [scale('new:mirror-jab', 'A', true), scale('new:mirror-jab', 'B', true), scale('new:mirror-jab', 'C', false)]);
    expect(codes(run(inputs))).toEqual(['scale_rule']);
  });

  it('scale levels: starting anywhere but B is blocking', () => {
    const inputs = goodDrillPackage();
    inputs[1] = input('seed_drill_scale_levels.csv', [scale('new:mirror-jab', 'A', true), scale('new:mirror-jab', 'B', false), scale('new:mirror-jab', 'C', false)]);
    expect(run(inputs).blocking).toEqual([expect.objectContaining({ code: 'scale_rule', message: expect.stringContaining('starts at A') })]);
  });

  it('transfer claims: one target, a registry claim behind EVIDENCE-SUPPORTED, no unsupported public neuroscience', () => {
    const base = { drill_id: EXISTING_DRILL, claim_kind: 'neuro_mechanism', statement: 'Timing.' };
    const result = run(
      [
        input(
          'seed_transfer_claims.csv',
          [
            { ...base, script_id: 'scr_0d0c3b6389e8d1' },
            { ...base, statement: 'Supported.', evidence_class: 'EVIDENCE-SUPPORTED' },
            { ...base, statement: 'Public.', named_structure: 'cerebellum', public_facing: 'true' },
          ],
          'transfer-claims',
        ),
      ],
    );
    expect(result.blocking.filter((f) => f.code === 'row_rule').map((f) => f.line)).toEqual([2, 3, 4]);
  });

  it('template items: at least one of drill_id, free_text_drill or a non-empty details; no volume on sparring', () => {
    const item = (overrides: Record<string, string>) => ({ template_id: EXISTING_TEMPLATE, block: 'technical', ...overrides });
    const result = run([
      input(
        'seed_workout_template_items.csv',
        [
          // A drill and its dosage in words: taken (lane YR; pilot_wti_one_source as YR-a redefines it).
          item({ ordinal: '1', drill_id: EXISTING_DRILL, free_text_drill: 'Shadow box' }),
          // In words: a linked drill below sparring would also be step_contact_above_drill.
          item({ ordinal: '2', free_text_drill: 'Controlled sparring', contact_level: 'controlled_sparring', duration_minutes: '6' }),
          // Nothing at all: refused. An empty details object is nothing.
          item({ ordinal: '3' }),
          item({ ordinal: '4', details: '{}' }),
          // Only a sheet's fields: taken.
          item({ ordinal: '5', details: '{"block_title": "Jump rope"}' }),
        ],
        'workout-templates',
      ),
    ]);
    expect(result.blocking.map((f) => [f.code, f.line]).sort((a, b) => Number(a[1]) - Number(b[1]))).toEqual([
      ['row_rule', 3],
      ['row_rule', 4],
      ['row_rule', 5],
    ]);
  });

  // OD-2026-10-03-002 section 7: the AI workout prompt lists the gym's current
  // ACTIVE reference drills (drillLibraryV3.ts listDrillLibrary), and the
  // upload used to accept any lineage head, withdrawn included (a head stays
  // the head when it is withdrawn, lineage.ts). The two sides now agree: a
  // step may not link a withdrawn drill. A revision of that drill, which names
  // it as a parent, is a different column and is not touched here.
  it('a template step cannot link a withdrawn drill; an active one still links (script steps use the same reference column)', () => {
    const item = (overrides: Record<string, string>) => ({ template_id: EXISTING_TEMPLATE, block: 'technical', ...overrides });
    const result = run([
      input(
        'seed_workout_template_items.csv',
        [
          item({ ordinal: '1', drill_id: EXISTING_DRILL }),
          item({ ordinal: '2', drill_id: WITHDRAWN_DRILL }),
        ],
        'workout-templates',
      ),
    ]);
    expect(result.blocking.map((f) => [f.code, f.line, f.column])).toEqual([['withdrawn_drill', 3, 'drill_id']]);
    expect(result.blocking[0].message).toContain('withdrawn');
    // 27B-F4: it points to a current library drill; a step in words is never issued (workoutTemplates.ts TYPED_STEP_REASON).
    expect(result.blocking[0].message).toContain("Link a current drill from the gym's library in its place");
    expect(result.blocking[0].message).not.toContain('free_text_drill');
  });

  // PR #1208's design (Build List row from PR #1114's reviewer): a step that
  // LINKS a drill may not run it at more contact than the drill's own
  // contact_level, on the one ladder none < light_technical < conditioned <
  // controlled_sparring < open_sparring. EXISTING_DRILL is light_technical.
  describe('step_contact_above_drill', () => {
    const item = (overrides: Record<string, string>) => ({ template_id: EXISTING_TEMPLATE, block: 'technical', ...overrides });
    const contactFindings = (result: ValidationResult) =>
      result.blocking.filter((f) => f.code === 'step_contact_above_drill').map((f) => [f.file, f.line, f.column]);

    it('a template step above its linked committed drill is refused; at, below and blank are not', () => {
      const result = run([
        input(
          'seed_workout_template_items.csv',
          [
            item({ ordinal: '1', drill_id: EXISTING_DRILL, contact_level: 'light_technical' }),
            item({ ordinal: '2', drill_id: EXISTING_DRILL, contact_level: 'none' }),
            item({ ordinal: '3', drill_id: EXISTING_DRILL }),
            item({ ordinal: '4', drill_id: EXISTING_DRILL, contact_level: 'conditioned' }),
            item({ ordinal: '5', drill_id: EXISTING_DRILL, contact_level: 'open_sparring' }),
          ],
          'workout-templates',
        ),
      ]);
      expect(contactFindings(result)).toEqual([
        ['workout-templates/seed_workout_template_items.csv', 5, 'contact_level'],
        ['workout-templates/seed_workout_template_items.csv', 6, 'contact_level'],
      ]);
      // Only the new rule fires: no volume is set, so the sparring row rule is quiet.
      expect(codes(result)).toEqual(['step_contact_above_drill', 'step_contact_above_drill']);
      expect(result.blocking[0].message).toContain('conditioned');
      expect(result.blocking[0].message).toContain('light_technical');
      // Same rule as 27B-F4: a step in words is never issued, so the message no longer offers it.
      expect(result.blocking[0].message).toContain("link a current drill from the gym's library at that contact");
      expect(result.blocking[0].message).not.toContain('free_text_drill');
    });

    it('a step written in words is never compared', () => {
      const result = run([
        input('seed_workout_template_items.csv', [item({ ordinal: '1', free_text_drill: 'Open sparring', contact_level: 'open_sparring' })], 'workout-templates'),
      ]);
      expect(result.blocking).toEqual([]);
    });

    it("a drill in the package is judged by its own row, not the committed one", () => {
      // The package revises EXISTING_DRILL up to controlled_sparring: a
      // controlled_sparring step now links it. And a new drill at none
      // refuses a light_technical step.
      const revised = drill({ drill_id: EXISTING_DRILL, name: 'Touch to Reposition', skill_id: 'SK-FW-04', contact_level: 'controlled_sparring' });
      const result = run([
        input('seed_drill_library.csv', [revised, drill({ contact_level: 'none' })]),
        input('seed_drill_scale_levels.csv', [
          scale(EXISTING_DRILL, 'A', false), scale(EXISTING_DRILL, 'B', true), scale(EXISTING_DRILL, 'C', false),
          scale('new:mirror-jab', 'A', false), scale('new:mirror-jab', 'B', true), scale('new:mirror-jab', 'C', false),
        ]),
        input('seed_drill_stop_rules.csv', [stop(EXISTING_DRILL, '1'), stop('new:mirror-jab', '1')]),
        input(
          'seed_workout_template_items.csv',
          [
            item({ ordinal: '1', drill_id: EXISTING_DRILL, contact_level: 'controlled_sparring' }),
            item({ ordinal: '2', drill_id: 'new:mirror-jab', contact_level: 'light_technical' }),
          ],
          'workout-templates',
        ),
      ]);
      expect(contactFindings(result)).toEqual([['workout-templates/seed_workout_template_items.csv', 3, 'contact_level']]);
    });

    it('a script block above its linked drill is refused the same way', () => {
      const script = MINT.script('boxing', 'Footwork Night');
      const block = (overrides: Record<string, string>) => ({
        script_id: script,
        start_offset_min: '0',
        end_offset_min: '10',
        block_label: 'Footwork',
        drill_id: EXISTING_DRILL,
        ...overrides,
      });
      const result = validatePackage(
        [
          input(
            'seed_session_script_blocks.csv',
            [block({ block_order: '1', contact_level: 'light_technical' }), block({ block_order: '2', contact_level: 'controlled_sparring' })],
            'session-scripts',
          ),
        ],
        { references: { ...references, scripts: new Set([script]) } },
      );
      expect(contactFindings(result)).toEqual([['session-scripts/seed_session_script_blocks.csv', 3, 'contact_level']]);
    });

    // The same rule from the drill's side, at plan: a drill revision may not
    // lower contact_level beneath a committed step linking its lineage.
    it('a drill revised below a committed step that links it is refused, unless the package brings that step too', () => {
      const committedSteps = new Map([
        [EXISTING_DRILL, [{ file: 'seed_workout_template_items.csv' as const, parent: EXISTING_TEMPLATE, position: 2, contactLevel: 'light_technical' }]],
      ]);
      const atPlan = (inputs: PackageFileInput[]) => validatePackage(inputs, { references: { ...references, committedSteps } });
      const revisedTo = (level: string) => goodDrillPackage({ drill_id: EXISTING_DRILL, name: 'Touch to Reposition', skill_id: 'SK-FW-04', contact_level: level });
      const lowered = (result: ValidationResult) =>
        result.blocking.filter((f) => f.code === 'drill_contact_below_steps').map((f) => [f.file, f.line, f.column]);

      const below = atPlan(revisedTo('none'));
      expect(lowered(below)).toEqual([['drill-library/seed_drill_library.csv', 2, 'contact_level']]);
      expect(below.blocking.find((f) => f.code === 'drill_contact_below_steps')?.message).toContain(`${EXISTING_TEMPLATE} / 2 (light_technical)`);
      expect(lowered(atPlan(revisedTo('light_technical')))).toEqual([]);
      expect(lowered(atPlan(revisedTo('conditioned')))).toEqual([]);
      // The package brings the template's steps: they are the package's, and checkReferences judges them.
      expect(lowered(atPlan([
        ...revisedTo('none'),
        input('seed_workout_template_items.csv', [item({ ordinal: '2', drill_id: EXISTING_DRILL })], 'workout-templates'),
      ]))).toEqual([]);
      // Its root row alone does not: the template keeps its committed steps and carries them to the lowered head.
      const rootOnly = { template_id: EXISTING_TEMPLATE, name: 'Beginner Footwork', discipline: 'boxing' };
      expect(lowered(atPlan([...revisedTo('none'), input('seed_workout_templates.csv', [rootOnly], 'workout-templates')]))).toEqual([
        ['drill-library/seed_drill_library.csv', 2, 'contact_level'],
      ]);
      // Offline there is no committed-steps map: prepare re-validates the merged package instead.
      expect(lowered(run(revisedTo('none')))).toEqual([]);
    });

    it('an unknown drill or an off-ladder step level is its own finding, not this one', () => {
      const result = run([
        input(
          'seed_workout_template_items.csv',
          [
            item({ ordinal: '1', drill_id: MINT.drill('boxing', 'Nobody Wrote This'), contact_level: 'open_sparring' }),
            item({ ordinal: '2', drill_id: EXISTING_DRILL, contact_level: 'full_contact' }),
          ],
          'workout-templates',
        ),
      ]);
      expect(codes(result)).not.toContain('step_contact_above_drill');
      expect(codes(result)).toEqual(expect.arrayContaining(['orphan_reference', 'unknown_value']));
    });
  });

  it('secondary skills: never the primary again, and an expected primary must match', () => {
    const rows: Record<string, string>[] = [
      { drill_id: EXISTING_DRILL, skill_id: 'SK-FW-04' },
      { drill_id: EXISTING_DRILL, skill_id: 'SK-GUARD-02', expected_primary_skill_id: 'SK-STANCE-01' },
    ];
    const result = run([input('seed_drill_secondary_skills.csv', rows)]);
    expect(result.blocking.map((f) => f.message)).toEqual([
      expect.stringContaining('already the primary skill'),
      expect.stringContaining('expected primary SK-STANCE-01'),
    ]);
  });

  it('a drill name already used in the same discipline is blocking', () => {
    const baseline = parsePackage([input('seed_drill_library.csv', [drill({ drill_id: EXISTING_DRILL, name: 'Touch to Reposition' })])]).parsed;
    const renamedOnto = run(goodDrillPackage({ drill_id: 'drl_00000000000abc', name: 'Touch to Reposition' }), baseline);
    expect(codes(renamedOnto)).toEqual(['duplicate_value']);
  });
});

describe('warnings never block', () => {
  it('text repeated in 5+ rows, a constant column and a near-duplicate name are reported', () => {
    const boilerplate = 'Is the athlete repeating the target behaviour without the coach adding words.';
    const drills = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo'].map((name) =>
      drill({ drill_id: `new:${name.toLowerCase()}`, name: `${name} Slip`, corrections: boilerplate }),
    );
    const baseline = parsePackage([input('seed_drill_library.csv', [drill({ drill_id: EXISTING_DRILL, name: 'Touch to Reposition' })])]).parsed;
    const result = run(
      [input('seed_drill_library.csv', [...drills, drill({ drill_id: 'new:touch', name: 'Touch to Reposition (v2)' })])],
      baseline,
    );

    expect(result.blocking).toEqual([]);
    expect(result.warnings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'repeated_text', column: 'corrections', count: 5 }),
        expect.objectContaining({ code: 'constant_column', column: 'category' }),
        expect.objectContaining({ code: 'near_duplicate_name', message: expect.stringContaining(`is this a revision of ${EXISTING_DRILL}`) }),
      ]),
    );
  });

  it('a new drill that would load but could not be adopted says what it is missing', () => {
    const result = run([input('seed_drill_library.csv', [drill({ what_good_looks_like: '' })])]);
    expect(result.blocking).toEqual([]);
    const warning = result.warnings.find((w) => w.code === 'adoption_readiness');
    expect(warning?.message).toEqual(expect.stringContaining('does not say what good execution looks like'));
    expect(warning?.message).toEqual(expect.stringContaining('scaling is incomplete'));
    expect(warning?.message).toEqual(expect.stringContaining('no stop rules'));
  });

  describe('the stored-once injury rule and adoption readiness (Jason 2026-12-03 "Yes", option A)', () => {
    const universalFile = (levels = '') => input('seed_universal_stop_rules.csv', [
      { universal_rule_id: 'new:injury', ordinal: '1', condition_text: 'Stop the drill for any injury.', rule_kind: 'safety', applies_to_contact_levels: levels },
    ]);
    const noOwnRule = (overrides: Record<string, string> = {}) => [
      input('seed_drill_library.csv', [drill(overrides)]),
      input('seed_drill_scale_levels.csv', [scale('new:mirror-jab', 'A', false), scale('new:mirror-jab', 'B', true), scale('new:mirror-jab', 'C', false)]),
    ];
    const readinessMessage = (result: ValidationResult) => result.warnings.find((w) => w.code === 'adoption_readiness')?.message ?? '';

    it('a no-contact drill with no rule of its own warns when no universal rule is loaded', () => {
      expect(readinessMessage(run(noOwnRule()))).toEqual(expect.stringContaining('no stop rules'));
    });

    it('the same drill does not warn about stop rules once a universal rule that applies to it is in the package', () => {
      expect(readinessMessage(run([...noOwnRule(), universalFile()]))).not.toEqual(expect.stringContaining('no stop rules'));
    });

    it('a contact drill with only a universal rule still warns', () => {
      const result = run([...noOwnRule({ contact_level: 'light_technical' }), universalFile()]);
      expect(readinessMessage(result)).toEqual(expect.stringContaining('no stop rules'));
    });

    it('a universal rule that names other contact levels does not cover a no-contact drill', () => {
      expect(readinessMessage(run([...noOwnRule(), universalFile('conditioned')]))).toEqual(expect.stringContaining('no stop rules'));
    });

    it('a drill the package names empty in the stop-rule file loses the baseline rules; rows given beat the name', () => {
      const emptyRow = { organization_id: '{{PPBF_ORG_ID}}', drill_id: 'new:mirror-jab', child_file: 'seed_drill_stop_rules.csv' };
      const baseline = parsePackage([
        input('seed_drill_library.csv', [drill()]),
        input('seed_drill_stop_rules.csv', [stop('new:mirror-jab', '1')]),
      ]).parsed;
      const library = input('seed_drill_library.csv', [drill({ purpose: 'Build a jab that comes home, again.' })]);
      // Named empty, no rows given: the drill has none, whatever the baseline holds.
      const named = run([library, input('seed_drill_empty_children.csv', [emptyRow])], baseline);
      expect(readinessMessage(named)).toEqual(expect.stringContaining('no stop rules'));
      // Named empty and rows given: the rows win.
      const both = run([library, input('seed_drill_empty_children.csv', [emptyRow]), input('seed_drill_stop_rules.csv', [stop('new:mirror-jab', '1')])], baseline);
      expect(readinessMessage(both)).not.toEqual(expect.stringContaining('no stop rules'));
    });

    it('the warning agrees with adoptionReadiness on the committed shape: the baseline universal rule counts', () => {
      const baseline = parsePackage([universalFile()]).parsed;
      expect(readinessMessage(run(noOwnRule(), baseline))).not.toEqual(expect.stringContaining('no stop rules'));
    });
  });

  it('a new DRAFT drill warns that no gym can adopt it until a coach floor-tests it (OD-2026-10-06-026 ruling 3)', () => {
    const inputs = goodDrillPackage({
      field_provenance: 'COACHING-CRAFT DRAFT — no directly relevant research retrieved; REQUIRES FLOOR VALIDATION',
    });
    const result = run(inputs);
    expect(result.blocking).toEqual([]);
    const warning = result.warnings.find((w) => w.code === 'adoption_readiness');
    expect(warning?.message).toEqual(expect.stringContaining('requires floor validation'));
  });

  it("a legacy scope=universal stop rule is reported as the drill's own rule (R3)", () => {
    const inputs = goodDrillPackage();
    inputs[2] = input('seed_drill_stop_rules.csv', [stop('new:mirror-jab', '1', { scope: 'universal' })]);
    const result = run(inputs);
    expect(result.blocking).toEqual([]);
    expect(result.warnings).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: 'legacy_universal_stop_rule', message: expect.stringContaining('(R3)') })]),
    );
  });
});
