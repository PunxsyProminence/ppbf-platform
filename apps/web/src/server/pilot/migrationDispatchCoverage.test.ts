/**
 * Every migration SQL file must be dispatchable.
 *
 * The workflow already guarded the forward direction -- every `pilot:apply-*`
 * npm script appears in the `all` list -- and that guard was structurally blind
 * to the failure it most needed to catch. A migration with no npm script has
 * nothing for it to check, so seven of them sat in `infra/azure` reachable by
 * nothing at all:
 *
 *   onboarding                 account_activation_tokens
 *   shadow-evidence            4 tables + 4 tenant-identity unique indexes
 *   shadow-decision-loop       6 tables
 *   shadow-job-lease           shadow_jobs.lease_token / lease_expires_at
 *   shadow-chunk-embedding     shadow_library_chunks.embedding
 *   shadow-formula-foundation  columns across all three formula tables
 *   board-role                 the constraints that admit the 'board' role
 *
 * All seven are read or written by live application code, so a rebuilt
 * environment was missing eleven tables and four sets of columns the platform
 * queries -- including the SHADOW chat persistence path and the job queue's
 * lease.
 *
 * This test asserts the direction that catches that: start from the SQL on
 * disk, not from the scripts. A migration file is only real if an operator can
 * dispatch it, and it is only in the rebuild path if `all` names it.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const repositoryRoot = path.resolve(__dirname, '../../../../..');
const infraDir = path.join(repositoryRoot, 'infra/azure');
const scriptsDir = path.join(repositoryRoot, 'apps/web/scripts');
const workflowPath = path.join(repositoryRoot, '.github/workflows/apply-migrations.yml');
const packageJsonPath = path.join(repositoryRoot, 'apps/web/package.json');

const migrationFiles = fs
  .readdirSync(infraDir)
  .filter((name) => /^pilot_slice_postgres_.+_migration\.sql$/.test(name))
  .sort();

/**
 * filename -> slug, from scripts/migration-apply-order.mjs.
 *
 * The override table for the two filenames that do not mechanically produce
 * their workflow name (scheduler_registration_race, sparring_exposure_and_load)
 * used to be declared here as well as being needed by the schema verifier.
 * Two copies of it is the silent-divergence failure this file exists to catch,
 * applied to itself: a third mismatch added to one copy leaves the other
 * confidently wrong. There is one copy now, and this reads it.
 *
 * That module is real ESM consumed by a workflow-facing script, and the default
 * jest runner has no ESM loader (`npm test` does not pass
 * --experimental-vm-modules), so it is evaluated in one real `node` child
 * process -- the same shape as check-migration-declaration.test.ts.
 */
const slugByFile: Record<string, string> = (() => {
  const moduleUrl = pathToFileURL(
    path.join(scriptsDir, 'migration-apply-order.mjs'),
  ).href;
  const script = `
    import { slugFor } from ${JSON.stringify(moduleUrl)};
    const files = ${JSON.stringify(migrationFiles)};
    process.stdout.write(JSON.stringify(Object.fromEntries(files.map((f) => [f, slugFor(f)]))));
  `;
  return JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script], {
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
  }));
})();

function slugFor(sqlFileName: string): string {
  const slug = slugByFile[sqlFileName];
  if (!slug) throw new Error(`No slug derived for ${sqlFileName}`);
  return slug;
}

const workflow = fs.readFileSync(workflowPath, 'utf8');
const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8')) as {
  scripts: Record<string, string>;
};

const allMatches = [...workflow.matchAll(/for m in ([a-z0-9 -]+); do/g)];
const allowMatches = [...workflow.matchAll(/case " ([a-z0-9 -]+) " in/g)];
const allList = allMatches[0]?.[1].split(' ').filter(Boolean) ?? [];
const allowList = allowMatches[0]?.[1].split(' ').filter(Boolean) ?? [];

/**
 * Every `run: |` block in the workflow, dedented, ready for `bash -n`.
 *
 * Parsed by indentation rather than with a YAML library on purpose: this has to
 * hand the shell exactly the text a runner would run, and a YAML round-trip is
 * one more thing standing between the file and that claim.
 */
function shellSteps(): { line: number; script: string }[] {
  const lines = workflow.split('\n');
  const steps: { line: number; script: string }[] = [];
  lines.forEach((line, index) => {
    if (!/\brun: \|\s*$/.test(line)) return;
    const openIndent = line.length - line.trimStart().length;
    const body: string[] = [];
    for (const candidate of lines.slice(index + 1)) {
      if (candidate.trim() === '') {
        body.push('');
        continue;
      }
      if (candidate.length - candidate.trimStart().length <= openIndent) break;
      body.push(candidate);
    }
    const bodyIndent = Math.min(
      ...body.filter((l) => l.trim() !== '').map((l) => l.length - l.trimStart().length),
    );
    steps.push({
      line: index + 1,
      script: body.map((l) => (l.trim() === '' ? '' : l.slice(bodyIndent))).join('\n'),
    });
  });
  return steps;
}

describe('every migration is dispatchable and in the rebuild path', () => {
  test('the workflow declares exactly one apply order and one allowlist', () => {
    /*
     * Three of each landed on main at once. Three lanes each appended their
     * migration to these two lines, and the merge kept all three copies of both
     * instead of merging them. Every reader -- the two `match()` calls above and
     * scripts/migration-apply-order.mjs -- took the FIRST match, so the whole
     * guard family reported the other lanes' migrations as merely unregistered.
     *
     * The file was in a far worse state than that. Three consecutive
     * `for m in ...; do` share one `done`, and three `case ... in` share one
     * `esac`, so the apply step was a bash SYNTAX ERROR: no migration was
     * dispatchable by any path, `all` and single-slug dispatch alike, including
     * the two waiver migrations already waiting on a production run.
     *
     * A first-match parser cannot see a second list, so it names the wrong
     * defect with complete confidence. This counts them.
     */
    expect(allMatches).toHaveLength(1);
    expect(allowMatches).toHaveLength(1);
  });

  test('every run step in the workflow is parseable shell', () => {
    // The check that would have caught the above in one line, and catches the
    // general form of it: a workflow can be valid YAML, pass every content
    // assertion in this file, and still be a step no shell can parse.
    const steps = shellSteps();
    expect(steps.length).toBeGreaterThan(0);
    for (const { line, script } of steps) {
      let error = '';
      try {
        execFileSync('bash', ['-n'], { input: script, stdio: ['pipe', 'pipe', 'pipe'] });
      } catch (cause) {
        error = String((cause as { stderr?: Buffer }).stderr ?? cause);
      }
      expect(`apply-migrations.yml run block at line ${line}: ${error}`).toBe(
        `apply-migrations.yml run block at line ${line}: `,
      );
    }
  });

  test('the migration set is non-empty and the workflow lists parsed', () => {
    // Guards the guard: a regex that silently stopped matching would make every
    // assertion below vacuous.
    expect(migrationFiles.length).toBeGreaterThan(20);
    expect(allList.length).toBeGreaterThan(20);
    expect(allowList.length).toBeGreaterThan(20);
  });

  test.each(migrationFiles)('%s has a runner, a script, and is in `all`', (fileName) => {
    const slug = slugFor(fileName);

    const runner = path.join(scriptsDir, `pilot-apply-${slug}-migration.mjs`);
    expect(fs.existsSync(runner)).toBe(true);

    // The runner must read the migration it claims to apply. A copy-pasted
    // runner pointing at its template's SQL would pass every other check here
    // while applying the wrong file.
    const runnerSource = fs.readFileSync(runner, 'utf8');
    expect(runnerSource).toContain(fileName);

    // Naming the file is not the same as reaching it. The data-retention-deletion
    // runner shipped with '../../infra/azure', which resolves to apps/infra/azure
    // -- it passed the assertion above, passed CI, and died with ENOENT against
    // staging, because nothing here had ever checked the path depth. Every runner
    // sits at apps/web/scripts, so infra/azure is exactly three levels up.
    expect(runnerSource).toContain('../../../infra/azure');

    expect(packageJson.scripts[`pilot:apply-${slug}`]).toBe(
      `node scripts/pilot-apply-${slug}-migration.mjs`,
    );

    expect(allList).toContain(slug);
    expect(allowList).toContain(slug);

    // The dropdown is what an operator actually picks from; a migration absent
    // from it can only ever be run as part of `all`.
    expect(workflow).toMatch(new RegExp(`^\\s+- ${slug}$`, 'm'));
  });

  test('`all` and the allowlist agree, so neither can drift alone', () => {
    // `schema` is deliberately in the allowlist and not in `all`: the base
    // schema is applied to a new environment, not re-run across every existing
    // one. It is the only permitted difference.
    expect(allowList.filter((entry) => !allList.includes(entry))).toEqual(['schema']);
    expect(allList.filter((entry) => !allowList.includes(entry))).toEqual([]);
  });

  test('the dropdown offers exactly the `all` set plus its three named extras', () => {
    // The per-file test above proves every migration is IN the dropdown. This
    // is the converse and the exactness: nothing selectable that `all` does not
    // run, nothing listed twice. An option with no migration behind it reaches
    // `run_one` and dies on a missing npm script -- against whichever database
    // the operator had already confirmed.
    //
    // The three extras are the only choices that are not a migration slug:
    // `all` and `list-check` are modes, and the base schema is deliberately
    // selectable while staying out of `all` (see the allowlist test above).
    //
    // Read to the END of the options block (the first line indented no deeper
    // than `options:`), not to the first line that is not an option: a reader
    // that stops at a comment or a blank line never sees a choice added after
    // one. A line in the block that is none of option, comment or blank is
    // refused rather than skipped.
    const lines = workflow.replace(/\r\n/g, '\n').split('\n');
    const inputAt = lines.indexOf('      migration:');
    const optionsAt = lines.indexOf('        options:', inputAt);
    if (inputAt === -1 || optionsAt === -1) {
      throw new Error('apply-migrations.yml: could not read the migration choices');
    }
    // Nothing but the input's own keys may sit between the two, or the
    // `options:` found belongs to a later input.
    expect(lines.slice(inputAt + 1, optionsAt).filter((line) => !/^ {8}\S/.test(line))).toEqual([]);

    const options: string[] = [];
    for (const line of lines.slice(optionsAt + 1)) {
      if (line.trim() === '' || /^\s*#/.test(line)) continue;
      if (!/^ {9,}/.test(line)) break;
      const option = /^ {10}- (\S+)$/.exec(line);
      if (!option) throw new Error(`apply-migrations.yml: cannot read the options line "${line}"`);
      options.push(option[1]);
    }

    expect(options.length).toBeGreaterThan(20);
    expect(options.filter((option, index) => options.indexOf(option) !== index)).toEqual([]);

    const extras = ['all', 'list-check', 'base-schema-new-environment-only'];
    expect(extras.filter((extra) => !options.includes(extra))).toEqual([]);
    expect(options.filter((option) => !extras.includes(option)).sort()).toEqual([...allList].sort());
  });

  test('every `all` entry is a real migration file', () => {
    const slugs = new Set(migrationFiles.map(slugFor));
    expect(allList.filter((entry) => !slugs.has(entry))).toEqual([]);
  });

  test('a migration that alters a table runs after the migration that creates it', () => {
    // shadow-runtime creates the SHADOW tables the four column migrations widen,
    // and multiorg creates the organization columns board-role and onboarding
    // depend on. Ordering is only expressible in the `all` loop, and getting it
    // wrong fails a rebuild at the first ALTER against a missing table.
    const at = (slug: string) => allList.indexOf(slug);
    for (const dependent of [
      'research-triage-view',
      'shadow-evidence',
      'shadow-decision-loop',
      'shadow-chunk-embedding',
      'shadow-formula-foundation',
      'shadow-job-lease',
    ]) {
      expect(at(dependent)).toBeGreaterThan(at('shadow-runtime'));
    }
    for (const dependent of ['onboarding', 'board-role']) {
      expect(at(dependent)).toBeGreaterThan(at('multiorg'));
    }
    // platform-library-scope splits shadow_evidence_items.organization_id into
    // two columns, and shadow-evidence is the migration that creates the table
    // and the library foreign keys it repoints.
    expect(at('platform-library-scope')).toBeGreaterThan(at('shadow-evidence'));
    // research-archive-originals' source key references the unique index on
    // shadow_library_sources (source_id, organization_id) that shadow-evidence creates.
    expect(at('research-archive-originals')).toBeGreaterThan(at('shadow-evidence'));
    // session-run-plain (#1523) relaxes pilot.session_script_runs' script columns and redefines
    // the cursor check that session-run-state creates; run first, it would fail on run_state.
    expect(at('session-run-plain')).toBeGreaterThan(at('session-run-state'));
    // scheduler-class-coaching-request (SCHED-1 22B-F1) adds a column and an index to
    // pilot.scheduler_classes, which scheduler-tables creates.
    expect(at('scheduler-class-coaching-request')).toBeGreaterThan(at('scheduler-tables'));
    // session-run-class adds class_id to pilot.session_script_runs (whose live-run index reads
    // run_state, from session-run-state) with a key into pilot.scheduler_classes, and widens
    // pilot.session_run_athletes with a key into pilot.scheduler_attendance; all must exist first.
    for (const prerequisite of ['session-run-state', 'session-run-plain', 'session-run-athletes', 'scheduler-tables']) {
      expect(at('session-run-class')).toBeGreaterThan(at(prerequisite));
    }
    // attendance-reconciled-cancelled replaces the view attendance-precedence creates (and reads
    // the scheduler tables). Run first, a dispatch of `all` would end with the old view, which
    // still counts a cancelled class's marks.
    for (const prerequisite of ['attendance-precedence', 'scheduler-tables']) {
      expect(at('attendance-reconciled-cancelled')).toBeGreaterThan(at(prerequisite));
    }
    // medical-clearance-expiry adds expires_at to
    // pilot.shadow_medical_administrative_status, which shadow-decision-loop
    // creates. Applied first, a rebuild dies on ALTER against a missing table.
    expect(at('medical-clearance-expiry')).toBeGreaterThan(at('shadow-decision-loop'));
    // assessment-catalog keys its gates to pilot.pathway_stages, reuses the
    // pathway catalog's no-delete trigger function (pathway-catalog), and adds
    // columns to pilot.assessment_protocols (assessment-protocols).
    for (const prerequisite of ['pathway-catalog', 'assessment-protocols', 'multiorg']) {
      expect(at('assessment-catalog')).toBeGreaterThan(at(prerequisite));
    }
    // workout-template-details adds a details column to pilot.workout_templates
    // and pilot.workout_template_items, which workout-templates-v2 creates.
    expect(at('workout-template-details')).toBeGreaterThan(at('workout-templates-v2'));
    // workout-template-not-set rewrites the 1-180 length check workout-template-details
    // sets, and refuses to run without the details column it adds.
    expect(at('workout-template-not-set')).toBeGreaterThan(at('workout-template-details'));
    // film-study-coach-reported widens shadow_film_study_proposals -- adding
    // origin, the reporter, the correction column and the 'corrected' verdict
    // -- against the table film-study-proposals creates.
    expect(at('film-study-coach-reported')).toBeGreaterThan(at('film-study-proposals'));
    /* athlete-development-block-competition-target ALTERs
       pilot.athlete_development_blocks and points it at
       pilot.external_competitions and pilot.wrestling_league_events, so all
       three have to exist first. Applied before any of them, a rebuild dies
       on the ALTER or on the foreign key. */
    expect(at('athlete-development-block-competition-target'))
      .toBeGreaterThan(at('athlete-development-blocks'));
    expect(at('athlete-development-block-competition-target'))
      .toBeGreaterThan(at('external-competition'));
    expect(at('athlete-development-block-competition-target'))
      .toBeGreaterThan(at('wrestling-league'));
    /* athlete-development-block-source-track ALTERs
       pilot.athlete_development_blocks and points it at pilot.track_blocks,
       which training-tracks creates. Applied before either, a rebuild dies on
       the ALTER or on the foreign key. */
    expect(at('athlete-development-block-source-track'))
      .toBeGreaterThan(at('athlete-development-blocks'));
    expect(at('athlete-development-block-source-track'))
      .toBeGreaterThan(at('training-tracks'));
    /* athlete-track-session-progress points at three tables: the development
       blocks, the training-track block sessions (training-tracks) and the
       issued workouts (workout-issues). Applied before any of them, a rebuild
       dies on a foreign key. */
    expect(at('athlete-track-session-progress'))
      .toBeGreaterThan(at('athlete-development-blocks'));
    expect(at('athlete-track-session-progress'))
      .toBeGreaterThan(at('training-tracks'));
    expect(at('athlete-track-session-progress'))
      .toBeGreaterThan(at('workout-issues'));
    // athlete-placement-lane (lane BB-1a) drops a check on, and adds a column
    // to, pilot.athlete_pathway_stages, which athlete-pathway creates.
    expect(at('athlete-placement-lane')).toBeGreaterThan(at('athlete-pathway'));
    // athlete-placement-spine (lane BB-1c) maps the stored adult keys to spine
    // keys, which only athlete-placement-lane's shape check admits, and adds a
    // foreign key to pilot.pathway_stages, which pathway-catalog creates.
    expect(at('athlete-placement-spine')).toBeGreaterThan(at('athlete-placement-lane'));
    expect(at('athlete-placement-spine')).toBeGreaterThan(at('pathway-catalog'));
    /* coach-development hangs both of its tables off
       pilot.organization_memberships with a composite FK, and multiorg is the
       migration that creates that table. Applied before it, a rebuild dies on
       the foreign key -- and this ordering is easy to get wrong precisely
       because the base schema ALSO declares organization_memberships, so a
       reader checking pilot_slice_postgres.sql would conclude no dependency
       exists. The `all` loop is applied to environments that already have the
       base schema, and multiorg is where that table's current shape comes
       from. */
    expect(at('coach-development')).toBeGreaterThan(at('multiorg'));
    /* session-block-link joins pilot.session_script_runs to
       pilot.athlete_development_blocks with a composite FK into each, so both
       have to exist first. The session-scripts dependency is the one a reader
       is likeliest to miss: this migration's name says "block", and nothing in
       it mentions scripts. */
    expect(at('session-block-link')).toBeGreaterThan(at('session-scripts'));
    expect(at('session-block-link')).toBeGreaterThan(at('athlete-development-blocks'));
    /* session-objective-link's two composite FKs point at the objectives table
       and at session-block-link's own table, so BOTH have to exist first. It
       also adds a unique index to pilot.athlete_development_block_objectives,
       which is a second reason that migration cannot come later. */
    expect(at('session-objective-link'))
      .toBeGreaterThan(at('athlete-development-block-objectives'));
    expect(at('session-objective-link')).toBeGreaterThan(at('session-block-link'));
    /* block-review's composite FK points at pilot.athlete_development_blocks,
       so that table has to exist first. Its READS reach further -- training
       attempts, the activity log, assessments, intervention executions,
       coach reviews -- but reads are a runtime concern and every one of those
       is already in `all`; only the foreign key constrains the ORDER. */
    expect(at('block-review')).toBeGreaterThan(at('athlete-development-blocks'));
    // session-scripts-discipline-fk points pilot.session_scripts at
    // pilot.disciplines. It needs BOTH: multidiscipline creates the registry it
    // references, session-scripts creates the table it constrains. Applied
    // before either, a rebuild dies on ALTER against a missing table -- and
    // this is the ordering a fresh environment depends on, because
    // multidiscipline sits LATER in the list than the drill library it does
    // not constrain, and adjacent to the table it does.
    //
    // Deliberately no absolute indices here. This comment carried three
    // (62 / 63 / 49) and every one of them was wrong within days: each is
    // pushed down by any migration inserted ahead of it, and this list gains
    // entries continually. The assertion below is the durable statement; a
    // number in a comment is a claim nothing re-checks.
    for (const prerequisite of ['multidiscipline', 'session-scripts']) {
      expect(at('session-scripts-discipline-fk')).toBeGreaterThan(at(prerequisite));
    }
    // drill-library-discipline-fk is the same shape and the ordering is LESS
    // obvious, which is exactly why it is asserted: drill-library-v3 creates
    // the table well before multidiscipline creates the registry it must now
    // reference. Anyone grouping this migration next to the table it
    // constrains would place it many entries too early, and a rebuild would
    // die on ALTER against a pilot.disciplines that does not exist yet.
    for (const prerequisite of ['multidiscipline', 'drill-library-v3']) {
      expect(at('drill-library-discipline-fk')).toBeGreaterThan(at(prerequisite));
    }
    // cohort-definitions-discipline-fk completes the set. competence-cohorts
    // creates the table it constrains; multidiscipline creates the registry.
    for (const prerequisite of ['multidiscipline', 'competence-cohorts']) {
      expect(at('cohort-definitions-discipline-fk')).toBeGreaterThan(at(prerequisite));
    }
    // discipline-fk-validation issues `validate constraint` against all three of
    // the keys above, so all three must already be installed. Applied earlier it
    // would find nothing, skip all three by design -- the guard SKIPS a missing
    // constraint rather than raising, because raising would take down an `all`
    // dispatch on an environment lacking the keys -- and report success while
    // achieving nothing. That is a silent no-op rather than a failure, which is
    // exactly the class of defect no other check here would catch.
    for (const prerequisite of [
      'session-scripts-discipline-fk',
      'drill-library-discipline-fk',
      'cohort-definitions-discipline-fk',
    ]) {
      expect(at('discipline-fk-validation')).toBeGreaterThan(at(prerequisite));
    }
    // drill-library-check-drop is the only migration here that REMOVES a
    // constraint, and its ordering carries more than the usual "the table must
    // exist first".
    //
    // After drill-library-v3, because that is where
    // pilot_drill_library_discipline_check is created. Placed before it, the
    // drop would run against a constraint that does not exist yet and v3 would
    // then install it -- so a whole dispatch would end with the CHECK back in
    // place and a green result reporting that it had been removed.
    //
    // After drill-library-discipline-fk, because that is the authority the drop
    // hands the column over to. The migration REFUSES to run without it rather
    // than dropping anyway -- a column governed by neither constraint is free
    // text, and worse than either state the owner chose between -- so getting
    // this order wrong is a failed dispatch rather than a silent hole. That is
    // the intended behaviour, and it is still the wrong place for it to be
    // discovered.
    for (const prerequisite of ['drill-library-v3', 'drill-library-discipline-fk']) {
      expect(at('drill-library-check-drop')).toBeGreaterThan(at(prerequisite));
    }
    // athlete-check-in-measures adds the six extended-check-in columns to
    // pilot.athlete_check_ins, which athlete-check-ins creates. The owner's
    // growth model for this table is one migration per measure decided, so
    // this is the first of a series that will all sit behind the same
    // prerequisite -- asserting it once here is what stops the next one being
    // grouped next to its sibling instead of after its table.
    expect(at('athlete-check-in-measures')).toBeGreaterThan(at('athlete-check-ins'));
    // content-import alters two tables it does not create (drill-library-v3's
    // pilot.drill_library, workout-templates-v2's pilot.workout_templates) and
    // copies the WIDENED rule_kind vocabulary, which its SQL refuses to do
    // before drill-vocabulary-widening has run. After v3 matters a second way:
    // v3 re-runs on every `all` dispatch and re-applies the old
    // drill_stop_rules comment, so only a later position leaves the corrected
    // comment in place at the end of the dispatch.
    for (const prerequisite of ['drill-library-v3', 'drill-vocabulary-widening', 'workout-templates-v2']) {
      expect(at('content-import')).toBeGreaterThan(at(prerequisite));
    }
    // drill-owner-authored-label replaces a CHECK on drill-library-v3's
    // pilot.drill_library; its SQL raises before v3 on a fresh rebuild, and on
    // an existing database the position does not matter (v3 guards the
    // constraint by name), so this pins the order the rebuild needs.
    expect(at('drill-owner-authored-label')).toBeGreaterThan(at('drill-library-v3'));
    // drill-long-road-label replaces that same CHECK with a superset of
    // drill-owner-authored-label's list. Each leaves a check that already
    // holds its values alone, so either order ends at five on a re-run; on a
    // fresh rebuild the later one decides the list, and it must be the wider.
    expect(at('drill-long-road-label')).toBeGreaterThan(at('drill-owner-authored-label'));
    // calibration-adjudication-revisions adds the revision column and its
    // unique index to pilot.calibration_adjudications, which
    // calibration-adjudication creates. Applied first, a rebuild dies on ALTER
    // against a missing table.
    expect(at('calibration-adjudication-revisions'))
      .toBeGreaterThan(at('calibration-adjudication'));
    // one-percent-nomination-athlete-cascade replaces a foreign key on
    // pilot.one_percent_nominations, which one-percent-club creates, and its
    // SQL refuses to run without that table.
    expect(at('one-percent-nomination-athlete-cascade')).toBeGreaterThan(at('one-percent-club'));
    // drill-exit-correction-fields adds exit_condition and correction_path to
    // pilot.drill_library, which drill-library-v3 creates; its SQL refuses to
    // run without that table.
    expect(at('drill-exit-correction-fields')).toBeGreaterThan(at('drill-library-v3'));
    // calibration-gold-body-points keys its tables to pilot.calibration_gold_records,
    // which calibration-gold creates, and to pilot.teach_boxer_groups, which
    // capture-take-marks creates; its SQL refuses to run without either.
    expect(at('calibration-gold-body-points')).toBeGreaterThan(at('calibration-gold'));
    expect(at('calibration-gold-body-points')).toBeGreaterThan(at('capture-take-marks'));
    // teach-training-exports keys its items to pilot.capture_takes'
    // capture_takes_org_scoped_unique, which capture-sessions creates, and to
    // pilot.video_sessions' pilot_video_sessions_org_video_uq, which
    // calibration-projects adds; its SQL refuses to run without either.
    expect(at('teach-training-exports')).toBeGreaterThan(at('capture-sessions'));
    expect(at('teach-training-exports')).toBeGreaterThan(at('calibration-projects'));
    // drill-home-safe-marks keys its rows to pilot.drills.lineage_id, which
    // drill-versioning adds; its SQL refuses to run without it.
    expect(at('drill-home-safe-marks')).toBeGreaterThan(at('drill-versioning'));
    // independent-executions keys its rows to pilot.drills.lineage_id
    // (drill-versioning) and references pilot.training_attempts
    // (training-attempts); its SQL refuses to run without either.
    expect(at('independent-executions')).toBeGreaterThan(at('drill-versioning'));
    expect(at('independent-executions')).toBeGreaterThan(at('training-attempts'));
    // training-attempt-partials references pilot.training_attempts; its SQL
    // refuses to run without it.
    expect(at('training-attempt-partials')).toBeGreaterThan(at('training-attempts'));
    // session-objective-outcomes requires a standing objective link and a
    // settled run (session-objective-link, session-run-state); its SQL refuses
    // to run without either.
    expect(at('session-objective-outcomes')).toBeGreaterThan(at('session-objective-link'));
    expect(at('session-objective-outcomes')).toBeGreaterThan(at('session-run-state'));
    // skill-rating-pair-reviews keys its rows to pilot.assessments rows by
    // (organization_id, assessment_id) (multiorg) and reads administered_on
    // (assessment-protocols); its SQL refuses to run without the latter.
    expect(at('skill-rating-pair-reviews')).toBeGreaterThan(at('multiorg'));
    expect(at('skill-rating-pair-reviews')).toBeGreaterThan(at('assessment-protocols'));
    // Its guard reads accounts.deleted_at and athletes.deleted_at
    // (data-retention-deletion) when a row is written.
    expect(at('skill-rating-pair-reviews')).toBeGreaterThan(at('data-retention-deletion'));
    // drill-easier-links keys both its drills to pilot.drill_library rows by
    // (organization_id, drill_id) (drill-library-v3) and its writer to
    // organization_memberships (multiorg); its guard reads
    // accounts.deleted_at (data-retention-deletion) when a row is written.
    expect(at('drill-easier-links')).toBeGreaterThan(at('drill-library-v3'));
    expect(at('drill-easier-links')).toBeGreaterThan(at('multiorg'));
    expect(at('drill-easier-links')).toBeGreaterThan(at('data-retention-deletion'));
    // frustration-responses checks the writer against pilot.accounts.deleted_at,
    // which data-retention-deletion adds; its SQL refuses to run without it.
    expect(at('frustration-responses')).toBeGreaterThan(at('data-retention-deletion'));
    // reset-entries checks the writer against pilot.accounts.deleted_at too.
    expect(at('reset-entries')).toBeGreaterThan(at('data-retention-deletion'));
    // confidence-entries checks the writer against pilot.accounts.deleted_at too.
    expect(at('confidence-entries')).toBeGreaterThan(at('data-retention-deletion'));
    // cohort-signoffs references pilot.cohort_definitions (competence-cohorts)
    // and keys its athletes by (organization_id, athlete_id), which multiorg
    // keys pilot.athletes by; its SQL refuses to run without either.
    expect(at('cohort-signoffs')).toBeGreaterThan(at('competence-cohorts'));
    expect(at('cohort-signoffs')).toBeGreaterThan(at('multiorg'));
    // barrier-report-handled-marks keys each mark to its report by
    // (organization_id, note_id, athlete_id) over
    // uq_pilot_coach_observations_org_note_athlete, which family-message-reads
    // creates; its SQL refuses to run without it.
    expect(at('barrier-report-handled-marks')).toBeGreaterThan(at('family-message-reads'));
    // session-run-blocks-done keys its rows into pilot.session_script_runs and
    // pilot.session_script_blocks (session-scripts) and settles with the run
    // states run-state adds; its SQL refuses to run without the tables.
    expect(at('session-run-blocks-done')).toBeGreaterThan(at('session-scripts'));
    expect(at('session-run-blocks-done')).toBeGreaterThan(at('session-run-state'));
    // learning-policy-gap-outcome-verdict-kind replaces the kind check on
    // pilot.learning_policies, which learning-loop creates; its SQL refuses to
    // run without the table.
    expect(at('learning-policy-gap-outcome-verdict-kind')).toBeGreaterThan(at('learning-loop'));
    // progression-gap-start-day adds columns and a unique index to
    // pilot.progression_gaps, which progression creates, and keys its attempt
    // table onto it; its SQL refuses to run without the table.
    expect(at('progression-gap-start-day')).toBeGreaterThan(at('progression'));
    // athlete-track-progress-issue-fk replaces a key on the plan marks' table; its
    // SQL refuses to run before athlete-track-session-progress creates it.
    expect(at('athlete-track-progress-issue-fk')).toBeGreaterThan(at('athlete-track-session-progress'));
    // athlete-track-session-issues keys its rows onto the development blocks
    // and the issued workouts; its SQL refuses to run without either table.
    expect(at('athlete-track-session-issues')).toBeGreaterThan(at('athlete-development-blocks'));
    expect(at('athlete-track-session-issues')).toBeGreaterThan(at('workout-issues'));
    // knowledge-ladder-lesson-start replaces the snapshot guard knowledge-ladder
    // creates, so knowledge-ladder run after it would put the old rule back.
    expect(at('knowledge-ladder-lesson-start')).toBeGreaterThan(at('knowledge-ladder'));
    // behaviour-key-direction adds a column to pilot.behaviour_keys and replaces its
    // guard function, both from learning-loop; its SQL refuses to run without the table.
    expect(at('behaviour-key-direction')).toBeGreaterThan(at('learning-loop'));
    // behaviour-drafts adds two columns to pilot.behaviour_observations (learning-loop), and its
    // SQL refuses to run without it; its guard reads tables and columns these others add.
    for (const prerequisite of ['learning-loop', 'video-sessions', 'capture-sessions', 'drill-library-v3', 'session-scripts', 'data-retention-deletion']) {
      expect(at(prerequisite)).toBeGreaterThan(-1);
      expect(at('behaviour-drafts')).toBeGreaterThan(at(prerequisite));
    }
    // goal-request-key adds a column and a unique index to pilot.goals; it runs
    // after the two migrations that add the columns a keyed create compares or reads.
    expect(at('goal-request-key')).toBeGreaterThan(at('goal-category-progress'));
    expect(at('goal-request-key')).toBeGreaterThan(at('achievements'));
    // training-attempt-drill adds a column to the attempts and keys it onto the
    // drill library; its SQL refuses to run without either table.
    expect(at('training-attempt-drill')).toBeGreaterThan(at('training-attempts'));
    expect(at('training-attempt-drill')).toBeGreaterThan(at('drill-library-v3'));
    // intervention-execution-option-sessions adds columns and checks to the executions table,
    // and its not-delivered check reads the adherence column that table already has.
    expect(at('intervention-execution-option-sessions')).toBeGreaterThan(at('intervention-executions'));
    expect(at('intervention-execution-option-sessions')).toBeGreaterThan(at('intervention-execution-request-key'));
    // improvement-drafts keys onto the behaviour keys, the gaps' scoped index and the decisions' scoped index,
    // and its guard reads the drill library's levels and the templates' versions; its SQL refuses to run without them.
    for (const prerequisite of [
      'learning-loop', 'drill-library-v3', 'workout-templates-v2', 'progression-gap-start-day', 'intervention-executions', 'shadow-decision-loop',
    ]) {
      expect(at(prerequisite)).toBeGreaterThan(-1);
      expect(at('improvement-drafts')).toBeGreaterThan(at(prerequisite));
    }
    // improvement-issue adds a column to the assignments and a table that keys onto them, the issued workouts and
    // the lists' acceptances; its SQL refuses to run without any of the three.
    for (const prerequisite of ['progression', 'coach-cards', 'workout-issues', 'improvement-drafts']) {
      expect(at(prerequisite)).toBeGreaterThan(-1);
      expect(at('improvement-issue')).toBeGreaterThan(at(prerequisite));
    }
  });
});
