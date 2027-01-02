import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { BOARD_MINIMUM_COHORT_SIZE } from './boardSummary';
import {
  FIELD_TIERS,
  PRIVACY_TIER_DOCTRINE,
  PRIVACY_TIERS,
  PUBLIC_RANKING_FORBIDDEN_TABLES,
  PUBLIC_SURFACE_FORBIDDEN_COLUMNS,
  PUBLIC_SURFACE_FORBIDDEN_TABLES,
} from './privacyTiers';
import { MINOR_CIRCLE } from './profileVisibility';
import { SHADOW_PHI_ROLES } from './shadowRoleSets';

/**
 * The tier registry is a set of CLAIMS about enforcement that lives
 * elsewhere. Claims drift; these tests are the alarm. Each one asserts that
 * the thing a tier says about the codebase is still true of the codebase --
 * the same drift-guard shape as safetyGateSeedsOwnership.test.ts and
 * auditEventVocabulary.test.ts, and for the same reason: a registry that
 * can silently diverge from its enforcers is worse than no registry,
 * because readers will trust the registry.
 */

const HERE = __dirname;

describe('the tier vocabulary', () => {
  it('is closed: exactly the six tiers, each with doctrine', () => {
    expect(PRIVACY_TIERS).toHaveLength(6);
    expect([...PRIVACY_TIERS].sort()).toEqual(Object.keys(PRIVACY_TIER_DOCTRINE).sort());
  });

  it('never gets compared numerically anywhere in the pilot server code or routes', () => {
    // The header says tiers are not a ladder. This keeps it true: no
    // production module may index, rank, or sort PRIVACY_TIERS -- the
    // registry itself and this test are the only legitimate mentions.
    // Recursive over BOTH roots (matching the guardianAccess sweep's
    // scope), so formulas/ and route files cannot hide a comparison.
    const offenders: string[] = [];
    const webRoot = path.resolve(HERE, '../../..');

    function* walk(dir: string): Generator<string> {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const resolved = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          yield* walk(resolved);
        } else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')) {
          yield resolved;
        }
      }
    }

    for (const root of [HERE, path.join(webRoot, 'app/api/pilot')]) {
      for (const file of walk(root)) {
        if (path.basename(file) === 'privacyTiers.ts') continue;
        const source = readFileSync(file, 'utf8');
        if (/PRIVACY_TIERS\s*\.\s*(indexOf|findIndex|sort)|PRIVACY_TIERS\s*\[/.test(source)) {
          offenders.push(path.relative(webRoot, file));
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});

describe('each tier still holds the invariant it claims', () => {
  it('minor_circle: exactly self, coach_of_subject, guardian_of_subject', () => {
    expect([...MINOR_CIRCLE]).toEqual(['self', 'coach_of_subject', 'guardian_of_subject']);
  });

  it('board_aggregate: the k-anonymity floor is five distinct athletes', () => {
    expect(BOARD_MINIMUM_COHORT_SIZE).toBe(5);
  });

  it('deidentified_platform: platform_owner holds no PHI role', () => {
    expect(SHADOW_PHI_ROLES).not.toContain('platform_owner');
  });

  it('athlete_record: access.ts still refuses platform_owner and board outright', () => {
    const source = readFileSync(path.join(HERE, 'access.ts'), 'utf8');
    expect(source).toContain('platform owner cannot access organization-private athlete records');
    expect(source).toContain('board role is restricted to organization-level aggregates');
  });

  it('public: the wall consent gate still defaults to initials', () => {
    const source = readFileSync(path.join(HERE, 'wallDisplay.ts'), 'utf8');
    expect(source).toContain('resolveDisplayVisibility');
    expect(source.toLowerCase()).toContain('initials');
  });
});

describe('every enforcedBy names real code', () => {
  const references = [
    ...Object.values(PRIVACY_TIER_DOCTRINE).flatMap((doctrine) => doctrine.enforcedBy),
    ...Object.values(FIELD_TIERS).flatMap((entry) => entry.enforcedBy),
  ];

  it.each([...new Set(references)])('%s exists and contains its symbol', (reference) => {
    const [file, symbol] = reference.split('#');
    const resolved = path.join(HERE, file);
    expect({ reference, exists: existsSync(resolved) }).toEqual({ reference, exists: true });
    if (symbol) {
      const source = readFileSync(resolved, 'utf8');
      expect({ reference, found: source.includes(symbol) }).toEqual({ reference, found: true });
    }
  });
});

describe('the field registry', () => {
  it('assigns only known tiers', () => {
    for (const [field, entry] of Object.entries(FIELD_TIERS)) {
      expect({ field, known: PRIVACY_TIERS.includes(entry.tier) }).toEqual({ field, known: true });
    }
  });

  it('covers every column the public-surface denylist forbids -- no exemptions', () => {
    // The column denylist and the field registry must not drift apart: a
    // column forbidden on public surfaces is sensitive, so it has a tier.
    // The bare 'note' entry matches by prefix: it stands in for every
    // *.note / *.notes field the registry carries.
    const fieldColumns = Object.keys(FIELD_TIERS).map((key) => key.split('.').pop() ?? '');
    for (const column of PUBLIC_SURFACE_FORBIDDEN_COLUMNS) {
      const tiered = fieldColumns.some((name) => name === column || name.startsWith(column));
      expect({ column, tiered }).toEqual({ column, tiered: true });
    }
  });

  it('no public tier is ever assigned to a field -- public is earned per read via consent, not per field', () => {
    for (const [field, entry] of Object.entries(FIELD_TIERS)) {
      expect({ field, tier: entry.tier === 'public' ? 'public' : 'not-public' }).toEqual({
        field,
        tier: 'not-public',
      });
    }
  });
});

describe('the promoted denylists are pinned exactly', () => {
  // Promotion created a single point of weakening: one deletion here would
  // silently narrow BOTH wall suites at once, where the old inline lists
  // required edits inside the files that own the teeth. So the contents are
  // pinned exactly, the same way MINOR_CIRCLE is -- shrinking a denylist is
  // an edit somebody has to make in two places, on purpose, with a diff
  // that says so.
  it('the forbidden tables are exactly these clinical/safety/conduct tables', () => {
    expect([...PUBLIC_SURFACE_FORBIDDEN_TABLES].sort()).toEqual([
      'pilot.assessments',
      // A coach's plain-text capacity notes for one athlete (module 013 slice, OD-2026-10-08-002).
      'pilot.athlete_capacity_notes',
      // A coach's sparring limits for one child (map item 15).
      'pilot.athlete_contact_caps',
      // A child's own period start dates, athlete-only (Jason 2026-10-18).
      'pilot.athlete_cycle',
      // A child's standing height, coach-entered, coach-only (OD-2026-10-17-026 (b)).
      'pilot.athlete_heights',
      'pilot.athlete_injuries',
      // An athlete's own numbers for a gym day (NUTRI-2 N2-3).
      'pilot.athlete_intake_amounts',
      // An athlete's own food, fluid and tolerance notes for a gym day (NUTRI-1 PR 6b).
      'pilot.athlete_intake_logs',
      // A coach-written meal plan for one athlete (NUTRI-2 N2-1).
      'pilot.athlete_meal_plans',
      // A coach's heat, weight-cut and supervision limits for one child (OD-2026-10-06-024 ruling 2).
      'pilot.athlete_minor_limits',
      // Coach-set nutrition targets for one athlete (NUTRI-2 N2-1).
      'pilot.athlete_nutrition_targets',
      // Why a coach let a minor onto the adult pathway (map item 17).
      'pilot.athlete_pathway_minor_allowances',
      // A coach's free-text note beside a stage placement (map item 17).
      'pilot.athlete_pathway_stages',
      // Who reached out to an athlete on the stopped-coming list, and when (lane W4-6). Staff only.
      'pilot.athlete_reached_out_marks',
      // Days a coach marked a child as resting or away (lane R6-b1). Staff only.
      'pilot.athlete_rest_marks',
      // An athlete's own after-training log: quality and their own words (NUTRI-1 PR 3).
      'pilot.athlete_session_logs',
      // A coach-set sleep target for one athlete (NUTRI-2 N2-1).
      'pilot.athlete_sleep_targets',
      // The amount an athlete typed for a supplement use, and a coach's dose range for one athlete (NUTRI-2 N2-3).
      'pilot.athlete_supplement_dose_amounts',
      'pilot.athlete_supplement_dose_ranges',
      // An athlete's own supplement entries, in their own words (NUTRI-1 PR 6a).
      'pilot.athlete_supplement_uses',
      // A coach's weight-cut plan for one athlete (NUTRI-2 N2-4).
      'pilot.athlete_weight_cut_plans',
      // Who marked a family's barrier report handled, and when (COACHNEED-1, 23B-F5). Staff only.
      'pilot.barrier_report_handled_marks',
      // A coach's report of what a child did in a drill, and why (lane L49). Staff only.
      'pilot.behaviour_observations',
      'pilot.coach_observations',
      'pilot.compliance_violations',
      // A coach's words on how sure of themselves a child looked at one moment (CONF-1). Staff only.
      'pilot.confidence_entries',
      'pilot.documents',
      'pilot.emergency_contacts',
      'pilot.feedback',
      // A coach's words on how a child responded to frustration (FRUST-1). Staff only.
      'pilot.frustration_responses',
      // A coach's list of options for one child, and what was chosen (ALGO-IMPROVE slice 12). Staff only.
      'pilot.improvement_drafts',
      // The work issued for an option a coach accepted for one child, with the limits shown (ALGO-IMPROVE slice 14). Staff only.
      'pilot.improvement_issues',
      'pilot.intake_cases',
      // A child's saved pattern and lesson evaluations (SHADOW build item 13). Staff only.
      'pilot.knowledge_ladder',
      'pilot.medical_intake',
      // Coach-set nutrition and recovery rule settings (NUTRI-2 N2-2a).
      'pilot.nutrition_recovery_alert_actions',
      'pilot.nutrition_recovery_alerts',
      'pilot.nutrition_recovery_athlete_rule_settings',
      'pilot.nutrition_recovery_gym_rule_settings',
      'pilot.nutrition_recovery_rule_runs',
      'pilot.readiness',
      // A coach's words on how a child reset after something went wrong (RESET-1). Staff only.
      'pilot.reset_entries',
      // Which children a coach marked present in one session run (F-067). Staff only.
      'pilot.session_run_athletes',
      // A coach's words on what a session did for one objective (OUTCOME-1). Staff only.
      'pilot.session_run_objective_outcomes',
      // A coach's own note on a child's session, in the coach's name (OD-2026-10-06-025 ruling 4).
      'pilot.session_staff_notes',
      'pilot.shadow_medical',
      'pilot.shadow_near_misses',
      // A staff member's note on a child's lower skill rating (SKREG-2). Staff only.
      'pilot.skill_rating_pair_reviews',
      // Head-contact exposure per child: a safety record.
      'pilot.sparring_exposure',
      // What a child ticked after sparring: a safety record.
      'pilot.sparring_symptom_reports',
      // A staff member's words on what held and what did not in a child's attempt (FAIL-1).
      'pilot.training_attempt_partials',
      'pilot.training_holds',
      // A workout issued to one child: the coach's note and contact level per step (lane P7c).
      'pilot.workout_issue_steps',
      'pilot.workout_issues',
    ]);
  });

  it('every forbidden table matches a real table -- no entry can silently protect nothing', () => {
    // Regression guard: 'pilot.compliance_records' sat in this list for a
    // while matching no real table (the athlete-linked one it meant to name
    // is pilot.compliance_violations), so it silently protected nothing.
    // Entries match by PREFIX, same as the wall tests matching substrings
    // against query text -- 'pilot.feedback' covers pilot.feedback_submissions,
    // 'pilot.shadow_medical' covers pilot.shadow_medical_administrative_status.
    const azureDir = path.join(HERE, '../../../../../infra/azure');
    const sqlFiles = readdirSync(azureDir).filter((file) => file.endsWith('.sql'));
    const allSql = sqlFiles
      .map((file) => readFileSync(path.join(azureDir, file), 'utf8'))
      .join('\n')
      .toLowerCase();
    const realTables = [...allSql.matchAll(/create table if not exists\s+(pilot\.[a-z_]+)/g)].map((m) => m[1]);

    for (const table of PUBLIC_SURFACE_FORBIDDEN_TABLES) {
      const matches = realTables.some((real) => real === table || real.startsWith(table));
      expect({ table, matches }).toEqual({ table, matches: true });
    }
  });

  it('the forbidden columns are exactly the eight', () => {
    expect([...PUBLIC_SURFACE_FORBIDDEN_COLUMNS].sort()).toEqual([
      'checked_in_by_account_id',
      'checked_in_by_role',
      'clearance_status',
      'emergency_contact',
      'gym_status',
      'note',
      'signed_by_name',
      'weight_class',
    ]);
  });

  it('the ranking tables are exactly the five, and stay separate from sensitivity tables', () => {
    expect([...PUBLIC_RANKING_FORBIDDEN_TABLES].sort()).toEqual([
      'pilot.athlete_mental_skill_entries',
      'pilot.athlete_milestones',
      'pilot.attendance',
      'pilot.independent_executions',
      'pilot.scheduler_attendance',
      'pilot.sessions',
    ]);
    for (const table of PUBLIC_RANKING_FORBIDDEN_TABLES) {
      expect(PUBLIC_SURFACE_FORBIDDEN_TABLES).not.toContain(table);
    }
  });
});

describe('the development-block entries: routes reach these rows only through the gated modules', () => {
  /*
   * Both athlete_development_block* entries name a module function as their
   * enforcer, and the test above proves that function exists. What it cannot
   * prove is that the module is the ONLY way in. A route that imported the
   * database handle and wrote its own SELECT would leave both entries reading
   * exactly as they do now while being false -- the failure mode this whole
   * file exists to catch, and the one a reader of a registry cannot see.
   *
   * So this pins the shape instead of the prose: every route under this
   * capability imports at least one of the two gate-bearing modules, and none
   * of them imports pilot/db. Direct SQL from a route is normal elsewhere in
   * this codebase (admin/export/roster and a dozen others do it), which is
   * precisely why it needs refusing here rather than assuming.
   */
  const API_ROOT = path.resolve(HERE, '../../..', 'app/api/pilot');
  const GATED_MODULES = ['athleteDevelopmentBlocks', 'athleteDevelopmentBlockObjectives', 'developmentBlockTemplates'];

  function developmentBlockRoutes(dir: string): string[] {
    const found: string[] = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const resolved = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        found.push(...developmentBlockRoutes(resolved));
      } else if (entry.name === 'route.ts' && resolved.includes('development-block')) {
        found.push(resolved);
      }
    }
    return found;
  }

  const routes = developmentBlockRoutes(API_ROOT);

  it('finds routes at all -- a vacuous pass would be worse than no test', () => {
    expect(routes.length).toBeGreaterThan(0);
  });

  it.each(routes.map((file) => [path.relative(API_ROOT, file), file]))(
    '%s holds no database handle of its own',
    (_label, file) => {
      const source = readFileSync(file, 'utf8');
      expect(source).not.toMatch(/from '@\/src\/server\/pilot\/db'/);
    },
  );

  it.each(routes.map((file) => [path.relative(API_ROOT, file), file]))(
    '%s reads through a gate-bearing module',
    (_label, file) => {
      const source = readFileSync(file, 'utf8');
      expect(GATED_MODULES.some((module) => source.includes(`/${module}'`))).toBe(true);
    },
  );

  it('the family route carries no write verb at all', () => {
    /* The objective entry's note tells a reader that a family surface is
       read-only "by construction rather than by convention": there is no
       write verb for a page to call, so no future button on the athlete or
       parent screen can become one by accident. That is a claim about a file,
       and this is the file. A family write path is a decision for the owner,
       not a diff -- if one is ever wanted, this test is what makes adding it
       deliberate. */
    const familyRoute = routes.find((file) => file.includes(`${path.sep}athlete${path.sep}`));
    expect(familyRoute).toBeDefined();
    const source = readFileSync(familyRoute as string, 'utf8');
    expect(source).toMatch(/export async function GET\b/);
    for (const verb of ['POST', 'PATCH', 'PUT', 'DELETE']) {
      expect({ verb, declared: new RegExp(`export (async )?function ${verb}\\b`).test(source) })
        .toEqual({ verb, declared: false });
    }
  });
});

/* A-FIN-08 corrected this entry. The old one said sessions.notes was
   athlete_record and described it as "Free text a coach typed about a child",
   and both halves were wrong: every writer is the athlete, and the read is
   organization-scoped, not per-relationship. A registry that misdescribes a
   column about children is worse than no registry, so the correction is
   pinned rather than trusted. ('every enforcedBy names real code' above
   already proves the four paths below resolve to real files.) */
describe('athlete_injuries.staff_note stays with staff', () => {
  const entry = FIELD_TIERS['athlete_injuries.staff_note'];

  it('is a staff tier, not one the athlete or guardian is in', () => {
    expect(entry.tier).toBe('organization');
  });

  it('names the family projection that never selects it, and both routes', () => {
    expect(entry.enforcedBy).toEqual([
      'athleteInjuries.ts#listFamilyInjuries',
      '../../../app/api/pilot/athlete/injuries/route.ts#GET',
      '../../../app/api/pilot/coach/injuries/route.ts#assertStanding',
    ]);
  });
});

describe('assessments.conditions_note stays with staff', () => {
  const entry = FIELD_TIERS['assessments.conditions_note'];

  it('is a staff tier, not one the athlete or guardian is in', () => {
    expect(entry.tier).toBe('organization');
  });

  it('names the athlete-record projection and the adult athlete\'s own results route', () => {
    expect(entry.enforcedBy).toEqual([
      'intake.ts#assessmentColumnsForReader',
      '../../../app/api/pilot/athlete/assessments/route.ts#fromHistory',
      '../../../app/api/pilot/athlete/assessments/route.ts#fromMobility',
    ]);
  });
});

describe('check-in body mass is recorded at the tier the code enforces', () => {
  const entry = FIELD_TIERS['shadow_formula_observations.body_weight'];

  it('is tiered athlete_record: staff reads go through the relationship gate (OD-2026-10-05-024 ruling 2)', () => {
    expect(entry.tier).toBe('athlete_record');
  });

  it('names the youth narrowing, both reads and the relationship gate it reuses', () => {
    expect(entry.enforcedBy).toEqual([
      'athleteBodyMass.ts#bodyMassVisibleTo',
      'athleteBodyMass.ts#athleteIsYouth',
      '../../../app/api/pilot/coach/athlete-body-mass/route.ts#GET',
      '../../../app/api/pilot/parent/body-mass/route.ts#GET',
      'access.ts#assertActorCanAccessAthlete',
    ]);
  });

  it('says in its note that a youth is narrowed and parents read youth only', () => {
    expect(entry.note).toMatch(/YOUTH/);
    expect(entry.note).toMatch(/Parents read it for a youth only/);
  });
});

describe('sessions.notes is recorded as what it actually is', () => {
  const entry = FIELD_TIERS['sessions.notes'];

  it('is classified at the tier the code actually enforces', () => {
    // OD-2026-10-05-024 ruling 2: the staff read moved from organization
    // membership to assertActorCanAccessAthlete.
    expect(entry.tier).toBe('athlete_record');
  });

  it('names the dedicated staff read as an enforcer', () => {
    expect(entry.enforcedBy).toContain('../../../app/api/pilot/coach/athlete-session-note/route.ts#GET');
    expect(entry.enforcedBy).toContain('sessionNotes.ts#getTodaySessionNote');
  });

  it('names the projection that closes the guardian exposure', () => {
    expect(entry.enforcedBy).toContain('passbook.ts#mapSession');
  });

  // sessions/list was deliberately NOT widened, so the gate it carries is
  // still part of this column's enforcement story.
  it('still names the relationship gate that sessions/list kept', () => {
    expect(entry.enforcedBy).toContain('access.ts#assertActorCanAccessAthlete');
  });

  it('no longer claims a coach wrote it', () => {
    expect(entry.note).toBeDefined();
    expect(entry.note).not.toContain('Free text a coach typed about a child.');
    expect(entry.note).toContain('ATHLETE');
  });

  it('records that authorship is not established', () => {
    expect(entry.note).toContain('AUTHORSHIP IS NOT ESTABLISHED');
    expect(entry.note).toContain('no author or last-editor column');
  });

  // OD-2026-10-06-025 ruling 4: the edit rule is decided and enforced in the
  // write path, so the registry names the enforcer rather than an open question.
  it('records that only the writer edits, and names the write-path enforcers', () => {
    expect(entry.note).toContain('ONLY THE WRITER EDITS');
    expect(entry.note).not.toContain('open owner decision');
    expect(entry.enforcedBy).toContain('sessionNotes.ts#isSessionNoteWriter');
    expect(entry.enforcedBy).toContain('entities.ts#upsertSession');
  });

  it('records that linked guardians are excluded', () => {
    expect(entry.note).toContain('LINKED GUARDIANS ARE EXCLUDED');
  });

  it('records that system text is not note text', () => {
    expect(entry.note).toContain('SYSTEM TEXT IS NOT NOTE TEXT');
  });
});
