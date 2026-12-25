import { randomUUID } from 'node:crypto';

import type { PoolClient, QueryResultRow } from 'pg';

import { gymDayIso } from '@/src/lib/gymTime';
import { staffDisplayNameFor } from '@/src/shared/coachDisplayName';

import { type ActorIdentity, assertActorCanAccessAthlete, isOrganizationAdminRole } from './access';
import { writePilotAuditEvent } from './audit';
import { query, queryOne, withTransaction } from './db';
import { accountDeletedSql } from './deletedAccountSignIn';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from './errors';
import { storedStaffNameSql } from './staffDisplayNameRead';

// pilot.competence_levels, pilot.athlete_competence, pilot.cohort_definitions
// and pilot.v_athlete_tenure are owned by
// infra/azure/pilot_slice_postgres_competence_cohorts_migration.sql, and
// pilot.cohort_signoffs by pilot_slice_postgres_cohort_signoffs_migration.sql,
// applied through the apply-migrations workflow like every other table.
// Nothing here issues DDL.
//
// READS, PLUS THE COHORT SIGN-OFF WRITER. Recording a competence level is a
// coach judgement with its own evidence and audit requirements, written by
// competenceWrite.ts; this module reads what has been recorded and works out
// which rooms an athlete currently fits. The one thing it writes is a coach's
// sign-off of an athlete into a room that requires one (lane COHORT-1, 25F-F2;
// recordCohortSignoff / withdrawCohortSignoff at the end of this file). A
// sign-off never admits an athlete the room's rules do not.
//
// AGE IS NOT A GROUPING AXIS. Athletes group by competence and time in the
// programme. Age enters only where a rulebook binds it -- round structure and
// contact eligibility -- so it is derived from pilot.athletes.dob at read time
// and never stored as a band. A cohort carrying an age bound must cite the
// rulebook imposing it (pilot_cohortdef_reg_basis); this module surfaces that
// citation rather than presenting a bare number.
//
// TENURE IS DERIVED FROM LOGGED TRAINING, NOT FROM THE CALENDAR. Someone
// enrolled eighteen months who attended twice is not an eighteen-month
// athlete. pilot.v_athlete_tenure bands on training hours for that reason.

export const COMPETENCE_DOMAINS = [
  'stance_base',
  'footwork',
  'offense',
  'defense',
  'distance_timing',
  'decision_making',
  'composure',
  'conditioning',
  'ring_craft',
  'partner_control',
] as const;

export type CompetenceDomain = (typeof COMPETENCE_DOMAINS)[number];

export interface CompetenceLevelRow {
  organization_id: string;
  level_key: string;
  ordinal: number;
  display_name: string;
  observable_test: string;
  typical_scale: 'A' | 'B' | 'C' | null;
}

export interface AthleteCompetenceRow {
  organization_id: string;
  competence_id: string;
  athlete_id: string;
  domain: CompetenceDomain;
  level_key: string;
  ordinal: number;
  display_name: string;
  basis: string;
  assessment_id: string | null;
  assessed_by_account_id: string;
  assessed_on: string;
  evidence_note: string;
}

export interface AthleteTenureRow {
  organization_id: string;
  athlete_id: string;
  first_session_on: string;
  last_session_on: string;
  sessions_logged: number;
  hours_logged: string;
  days_enrolled: number;
  tenure_band: string;
}

export interface CohortDefinitionRow {
  organization_id: string;
  cohort_id: string;
  cohort_name: string;
  discipline: string;
  min_level_ordinal: number | null;
  max_level_ordinal: number | null;
  required_domains: string;
  tenure_bands: string;
  min_age_regulatory: number | null;
  max_age_regulatory: number | null;
  regulatory_basis: string;
  contact_permitted: string;
  requires_coach_approval: boolean;
  notes: string;
  active_flag: boolean;
}

const LEVEL_FIELDS = 'organization_id, level_key, ordinal, display_name, observable_test, typical_scale';

const COHORT_FIELDS =
  'organization_id, cohort_id, cohort_name, discipline, min_level_ordinal, max_level_ordinal, '
  + 'required_domains, tenure_bands, min_age_regulatory, max_age_regulatory, regulatory_basis, '
  + 'contact_permitted, requires_coach_approval, notes, active_flag';

/**
 * Runs a read on the pool, or on a writer's transaction. The sign-off writer
 * re-reads levels and tenure on its own client, under its athlete-row lock,
 * through the same statements the report uses.
 */
type ReadRows = <T extends QueryResultRow>(text: string, params: unknown[]) => Promise<T[]>;

const poolRows: ReadRows = (text, params) => query(text, params);

function clientRows(client: PoolClient): ReadRows {
  return async <T extends QueryResultRow>(text: string, params: unknown[]) => (await client.query<T>(text, params)).rows;
}

/** The gym's competence ladder, lowest rung first. */
export async function listCompetenceLevels(organizationId: string): Promise<CompetenceLevelRow[]> {
  return query<CompetenceLevelRow>(
    `select ${LEVEL_FIELDS} from pilot.competence_levels
     where organization_id = $1
     order by ordinal`,
    [organizationId],
  );
}

/**
 * One athlete's CURRENT level in each domain.
 *
 * Superseded rows are excluded: the migration keeps history rather than
 * overwriting a level, so reading without the `superseded_by is null` filter
 * would return every assessment an athlete has ever had and silently pick an
 * arbitrary one as current. The partial unique index guarantees at most one
 * live row per (athlete, domain).
 */
export async function getAthleteCompetence(
  organizationId: string,
  athleteId: string,
  read: ReadRows = poolRows,
): Promise<AthleteCompetenceRow[]> {
  return read<AthleteCompetenceRow>(
    `select c.organization_id, c.competence_id, c.athlete_id, c.domain, c.level_key,
            l.ordinal, l.display_name, c.basis, c.assessment_id, c.assessed_by_account_id,
            c.assessed_on, c.evidence_note
     from pilot.athlete_competence c
     join pilot.competence_levels l
       on l.organization_id = c.organization_id and l.level_key = c.level_key
     where c.organization_id = $1
       and c.athlete_id = $2
       and c.superseded_by is null
     order by c.domain`,
    [organizationId, athleteId],
  );
}

/**
 * Time in the programme, derived from logged activity.
 *
 * Returns null for an athlete with no logged activity at all. That is not an
 * error and not a zero: pilot.v_athlete_tenure inner-joins pilot.activity_log,
 * so an athlete who has never trained has no row rather than a row of zeroes.
 * Callers must treat null as "no history yet", which is exactly what the
 * 'insufficient_history' band means once any sessions exist.
 */
export async function getAthleteTenure(
  organizationId: string,
  athleteId: string,
  read: ReadRows = poolRows,
): Promise<AthleteTenureRow | null> {
  const rows = await read<AthleteTenureRow>(
    // sessions_logged is count(*), which Postgres types as bigint and the
    // driver hands back as a STRING. Cast it so the declared number type is
    // true rather than a lie a caller would only discover doing arithmetic.
    // Dates are cast to text for the same reason: the driver otherwise returns
    // a Date built in the process timezone, which is not the gym's.
    `select organization_id, athlete_id,
            to_char(first_session_on, 'YYYY-MM-DD') as first_session_on,
            to_char(last_session_on, 'YYYY-MM-DD')  as last_session_on,
            sessions_logged::int                    as sessions_logged,
            hours_logged, days_enrolled, tenure_band
     from pilot.v_athlete_tenure
     where organization_id = $1 and athlete_id = $2`,
    [organizationId, athleteId],
  );
  return rows[0] ?? null;
}

/** The cohort rules. Inactive definitions are hidden unless asked for. */
export async function listCohortDefinitions(
  organizationId: string,
  filter: { discipline?: string; includeInactive?: boolean } = {},
): Promise<CohortDefinitionRow[]> {
  return query<CohortDefinitionRow>(
    `select ${COHORT_FIELDS} from pilot.cohort_definitions
     where organization_id = $1
       and ($2::boolean or active_flag)
       and ($3::text is null or discipline = $3)
     order by coalesce(min_level_ordinal, 0), cohort_name`,
    [organizationId, filter.includeInactive ?? false, filter.discipline ?? null],
  );
}

// ---------------------------------------------------------------------------
// Eligibility. Pure, so it can be tested exhaustively without a database.

export interface CohortFit {
  cohort_id: string;
  cohort_name: string;
  eligible: boolean;
  /** Why not, in the coach's terms. Empty when eligible. */
  unmet: string[];
  /** True when the cohort still needs a coach to sign off even though the rules pass. */
  requires_coach_approval: boolean;
  contact_permitted: string;
  /** The cited rulebook, when this cohort carries an age bound. Empty otherwise. */
  regulatory_basis: string;
  /**
   * The standing coach sign-off into this room, or null when there is none.
   * Filled by getAthleteCohortReport; evaluateCohortFit, which reads no
   * database, always leaves it null. A sign-off never changes `eligible`.
   */
  signoff: CohortSignoff | null;
}

export interface CohortSignoff {
  signoff_id: string;
  /** When it was recorded, an ISO timestamp in UTC. */
  signed_off_at: string;
  /** Who recorded it, as the gym names its staff; null when nobody can be named. */
  signed_off_by_name: string | null;
}

export interface CohortFitInput {
  /** domain -> current level ordinal. Domains never assessed are simply absent. */
  competenceByDomain: Partial<Record<CompetenceDomain, number>>;
  /** null when the athlete has no logged activity at all. */
  tenureBand: string | null;
  /** null only when dob is unknown, which pilot.athletes does not permit. */
  ageYears: number | null;
}

/** Splits a comma-separated definition field, tolerating spaces and trailing commas. */
function splitList(raw: string): string[] {
  return raw.split(',').map((part) => part.trim()).filter((part) => part !== '');
}

/**
 * Whole years old on a given gym-local day, computed by calendar arithmetic on
 * YYYY-MM-DD strings.
 *
 * Deliberately not done with Date subtraction: an athlete must age up at
 * midnight in the gym's own timezone, not at midnight UTC, which falls at 7pm
 * or 8pm the previous local evening -- exactly when a session is running and
 * exactly when a regulatory contact bound would flip on the wrong night.
 */
export function ageOnGymDay(dob: string, gymDay: string): number | null {
  const birth = dob.slice(0, 10).split('-').map(Number);
  const today = gymDay.slice(0, 10).split('-').map(Number);
  if (birth.length !== 3 || today.length !== 3 || birth.some(Number.isNaN) || today.some(Number.isNaN)) {
    return null;
  }
  const [by, bm, bd] = birth;
  const [ty, tm, td] = today;
  let age = ty - by;
  if (tm < bm || (tm === bm && td < bd)) {
    age -= 1;
  }
  return age;
}

/**
 * Today in the gym's timezone, as YYYY-MM-DD.
 *
 * Not formatGymDay, which renders "June 16, 2026" for people to read. This
 * needs the sortable, parseable form. Using toISOString() instead would name
 * the wrong day every evening, because UTC is already tomorrow while the gym
 * is still training.
 *
 * One "today" for the whole platform: this is gymTime.gymDayIso under the name
 * its callers already use. It throws on an unusable date, as it always has,
 * because every caller here needs a day and has no honest fallback.
 */
export function gymToday(now: Date = new Date()): string {
  const day = gymDayIso(now);
  if (!day) throw new RangeError('Invalid time value');
  return day;
}

/**
 * Does this athlete fit this cohort, and if not, what is missing?
 *
 * Every check reports its own reason rather than short-circuiting, so a coach
 * sees everything standing between an athlete and a room instead of fixing one
 * gap only to find another.
 */
export function evaluateCohortFit(input: CohortFitInput, cohort: CohortDefinitionRow): CohortFit {
  const unmet: string[] = [];

  const requiredDomains = splitList(cohort.required_domains);
  const { min_level_ordinal: min, max_level_ordinal: max } = cohort;
  const hasRange = min !== null || max !== null;
  const inRange = (ordinal: number) => (min === null || ordinal >= min) && (max === null || ordinal <= max);

  if (requiredDomains.length > 0) {
    // Named domains: EVERY one must be assessed, and in range if a range is
    // set. The assessment requirement is checked even when the cohort carries
    // no level bound -- required_domains means the domain must have been
    // looked at, and skipping the check when min and max are both null would
    // fail OPEN, admitting an unassessed athlete to a room that names the very
    // domains it cares about. No cohort in the current seed hits that shape,
    // which is exactly why it is worth pinning before one does.
    for (const domain of requiredDomains) {
      const ordinal = input.competenceByDomain[domain as CompetenceDomain];
      if (ordinal === undefined) {
        unmet.push(`No assessed level in ${domain.replace(/_/g, ' ')}.`);
      } else if (hasRange && !inRange(ordinal)) {
        unmet.push(`${domain.replace(/_/g, ' ')} is at level ${ordinal}, outside this room's range.`);
      }
    }
  } else if (hasRange) {
    // Blank required_domains means any domain qualifies, so one in-range
    // domain is enough -- but zero assessments is still not enough.
    const ordinals = Object.values(input.competenceByDomain).filter(
      (o): o is number => typeof o === 'number',
    );
    if (ordinals.length === 0) {
      unmet.push('No assessed competence levels yet.');
    } else if (!ordinals.some(inRange)) {
      unmet.push("No assessed domain falls in this room's level range.");
    }
  }

  const bands = splitList(cohort.tenure_bands);
  if (bands.length > 0) {
    if (input.tenureBand === null) {
      unmet.push('No logged training yet, so time in the programme cannot be established.');
    } else if (!bands.includes(input.tenureBand)) {
      unmet.push(`Time in the programme is "${input.tenureBand.replace(/_/g, ' ')}", which this room does not take.`);
    }
  }

  if (cohort.min_age_regulatory !== null || cohort.max_age_regulatory !== null) {
    if (input.ageYears === null) {
      unmet.push('Date of birth is unknown, so the regulatory age bound cannot be checked.');
    } else {
      if (cohort.min_age_regulatory !== null && input.ageYears < cohort.min_age_regulatory) {
        unmet.push(`Regulatory minimum age is ${cohort.min_age_regulatory} (${cohort.regulatory_basis}).`);
      }
      if (cohort.max_age_regulatory !== null && input.ageYears > cohort.max_age_regulatory) {
        unmet.push(`Regulatory maximum age is ${cohort.max_age_regulatory} (${cohort.regulatory_basis}).`);
      }
    }
  }

  return {
    cohort_id: cohort.cohort_id,
    cohort_name: cohort.cohort_name,
    eligible: unmet.length === 0,
    unmet,
    requires_coach_approval: cohort.requires_coach_approval,
    contact_permitted: cohort.contact_permitted,
    regulatory_basis: cohort.regulatory_basis,
    signoff: null,
  };
}

export interface AthleteCohortReport {
  athlete_id: string;
  tenure: AthleteTenureRow | null;
  age_years: number | null;
  competence: AthleteCompetenceRow[];
  fits: CohortFit[];
}

/**
 * The full picture for one athlete: what they have been assessed at, how long
 * they have actually trained, and which rooms that puts them in.
 *
 * A cohort is a rule, not a roster -- nothing here writes a membership row, so
 * an athlete moves rooms the moment their assessed level or logged hours
 * change, with no list to keep in sync.
 */
export async function getAthleteCohortReport(
  organizationId: string,
  athleteId: string,
  options: { discipline?: string; now?: Date } = {},
): Promise<AthleteCohortReport | null> {
  const athlete = await queryOne<{ athlete_id: string; dob: string }>(
    // dob is cast to text in the query rather than converted in JS. The driver
    // returns a `date` column as a Date object constructed in the process
    // timezone, so a JS-side conversion would shift the birthday by a day
    // whenever the server runs west of UTC -- and this value decides a
    // regulatory contact bound.
    `select athlete_id, to_char(dob, 'YYYY-MM-DD') as dob
     from pilot.athletes
     where organization_id = $1 and athlete_id = $2`,
    [organizationId, athleteId],
  );
  if (!athlete) {
    return null;
  }

  const [competence, tenure, cohorts, signoffs] = await Promise.all([
    getAthleteCompetence(organizationId, athleteId),
    getAthleteTenure(organizationId, athleteId),
    listCohortDefinitions(organizationId, { discipline: options.discipline }),
    listStandingCohortSignoffs(organizationId, athleteId),
  ]);

  const ageYears = ageOnGymDay(String(athlete.dob), gymToday(options.now));

  const competenceByDomain: Partial<Record<CompetenceDomain, number>> = {};
  for (const row of competence) {
    competenceByDomain[row.domain] = row.ordinal;
  }

  const fitInput: CohortFitInput = {
    competenceByDomain,
    tenureBand: tenure?.tenure_band ?? null,
    ageYears,
  };

  return {
    athlete_id: athleteId,
    tenure,
    age_years: ageYears,
    competence,
    fits: cohorts.map((cohort) => ({
      ...evaluateCohortFit(fitInput, cohort),
      signoff: signoffs.get(cohort.cohort_id) ?? null,
    })),
  };
}

// ---------------------------------------------------------------------------
// Cohort sign-off (lane COHORT-1 PR a, 25F-F2; OVERWATCH GO on #2627).
//
// A room with requires_coach_approval needs a coach to approve each athlete
// into it (contentImport/specs/competence.ts: "A coach must approve each
// athlete into the cohort"). This records that approval and withdraws it.
//
// WHO. A coach of the athlete's gym or an organization admin -- the level
// writer's guard (competenceWrite.ts): the role first, because the access
// guard also admits an athlete to their own record and a parent to a linked
// child's, and neither may sign anyone off; then assertActorCanAccessAthlete.
// Withdraw is open to the same people, not only the one who signed.
//
// WHEN. Only into an active room of this gym that requires approval, and only
// while the athlete fits its rules -- the screen asks for a sign-off only on a
// room that fits. A sign-off is approval on top of the rules, never instead of
// them: if the athlete later drops out of the rules the room reads "Not yet"
// whatever is signed, and the sign-off stays on record until withdrawn.
//
// HISTORY, IN PLACE (D6). A withdraw marks the standing row; signing off
// again adds a row. Recording over a standing sign-off, or withdrawing when
// none stands, writes nothing (changed: false). Each write carries one audit
// row on the same transaction.
//
// Nothing else reads a sign-off: no session, sparring or contact check
// refuses on it.

export interface CohortSignoffInput {
  athleteId: string;
  cohortId: string;
}

export interface CohortSignoffResult {
  /** False when nothing was written: already signed off, or nothing to withdraw. */
  changed: boolean;
  /** The sign-off recorded, found standing, or withdrawn; null when none stood to withdraw. */
  signoff_id: string | null;
  cohort_id: string;
}

/** The standing sign-offs for one athlete, keyed by cohort. */
async function listStandingCohortSignoffs(
  organizationId: string,
  athleteId: string,
): Promise<Map<string, CohortSignoff>> {
  // The signer is named only while their account stands and they belong to
  // this gym (familySupportRecords.ts, the rule achievements.ts names staff by).
  const rows = await query<{
    cohort_id: string; signoff_id: string; signed_off_at: string;
    signer_account_id: string | null; signer_email: string | null; signer_display_name: string | null;
  }>(
    `select s.cohort_id, s.signoff_id,
            to_char(s.signed_off_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as signed_off_at,
            acc.account_id as signer_account_id,
            acc.login_email as signer_email,
            ${storedStaffNameSql('s.organization_id', 'acc.account_id')} as signer_display_name
       from pilot.cohort_signoffs s
       left join pilot.accounts acc
         on acc.account_id = s.signed_off_by_account_id and not ${accountDeletedSql('acc')}
        and (acc.organization_id = s.organization_id or exists (
              select 1 from pilot.organization_memberships om
               where om.account_id = acc.account_id and om.organization_id = s.organization_id and om.active_flag))
      where s.organization_id = $1 and s.athlete_id = $2 and s.withdrawn_at is null`,
    [organizationId, athleteId],
  );
  return new Map(rows.map((row) => [row.cohort_id, {
    signoff_id: row.signoff_id,
    signed_off_at: row.signed_off_at,
    signed_off_by_name: staffDisplayNameFor(row.signer_display_name, row.signer_email, row.signer_account_id ?? undefined),
  }]));
}

function requiredText(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new ValidationError(`Missing ${field}.`);
  }
  return value.trim();
}

/** Validates a request body. The organization never comes from here. */
export function parseCohortSignoffBody(body: unknown): CohortSignoffInput {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw new ValidationError('Request body must be a JSON object.');
  }
  const raw = body as Record<string, unknown>;
  return { athleteId: requiredText(raw.athlete_id, 'athlete_id'), cohortId: requiredText(raw.cohort_id, 'cohort_id') };
}

/**
 * The role, then the athlete guard, then the athlete row locked for the rest
 * of the transaction -- the lock the level writer takes, so a level change and
 * a sign-off for one athlete never interleave, and a delete that lands after
 * the guard is seen. Returns the athlete's date of birth for the fit.
 */
async function lockAthleteForSignoff(
  actor: ActorIdentity,
  athleteId: string,
  client: PoolClient,
): Promise<{ dob: string }> {
  const athlete = await client.query<{ dob: string; deleted_at: string | null }>(
    `select to_char(dob, 'YYYY-MM-DD') as dob, deleted_at from pilot.athletes
     where organization_id = $1 and athlete_id = $2
     for no key update`,
    [actor.organizationId, athleteId],
  );
  if (athlete.rows.length === 0 || athlete.rows[0].deleted_at !== null) {
    // The refusal the guard gives, so losing a race to a delete does not read
    // differently from a missing athlete.
    throw new Error('Forbidden: athlete does not belong to organization');
  }
  return { dob: athlete.rows[0].dob };
}

async function assertMaySignOff(actor: ActorIdentity, athleteId: string): Promise<void> {
  if (actor.role !== 'coach' && !isOrganizationAdminRole(actor.role)) {
    throw new ForbiddenError('Only a coach or an organization admin can sign an athlete off into a cohort.');
  }
  // A coach or an admin of the athlete's own gym (a coach's reach is the whole
  // gym, issue #1480); a deleted athlete fails here.
  await assertActorCanAccessAthlete(actor, athleteId);
}

export async function recordCohortSignoff(
  actor: ActorIdentity,
  input: CohortSignoffInput,
  options: { now?: Date } = {},
): Promise<CohortSignoffResult> {
  await assertMaySignOff(actor, input.athleteId);
  const organizationId = actor.organizationId;

  return withTransaction(async (client) => {
    const { dob } = await lockAthleteForSignoff(actor, input.athleteId, client);

    // Shared-locked, so an edit to this room's rules (the content import, in
    // place) waits for this record or lands before it is read -- never between
    // the fit check and the insert.
    const cohort = (await client.query<CohortDefinitionRow>(
      `select ${COHORT_FIELDS} from pilot.cohort_definitions
       where organization_id = $1 and cohort_id = $2
       for share`,
      [organizationId, input.cohortId],
    )).rows[0];
    if (!cohort || !cohort.active_flag) {
      throw new NotFoundError('No active cohort with that id in this gym.', 'COHORT_NOT_FOUND');
    }
    if (!cohort.requires_coach_approval) {
      throw new ValidationError('This cohort does not need a coach to sign anyone off.', 'COHORT_NEEDS_NO_SIGNOFF');
    }

    const standing = (await client.query<{ signoff_id: string }>(
      `select signoff_id from pilot.cohort_signoffs
       where organization_id = $1 and athlete_id = $2 and cohort_id = $3 and withdrawn_at is null`,
      [organizationId, input.athleteId, input.cohortId],
    )).rows[0];
    if (standing) {
      return { changed: false, signoff_id: standing.signoff_id, cohort_id: input.cohortId };
    }

    // The fit, re-read on this transaction under the athlete lock, through the
    // report's own statements and rule.
    // One after the other: a single client runs one query at a time.
    const read = clientRows(client);
    const competence = await getAthleteCompetence(organizationId, input.athleteId, read);
    const tenure = await getAthleteTenure(organizationId, input.athleteId, read);
    const competenceByDomain: Partial<Record<CompetenceDomain, number>> = {};
    for (const row of competence) competenceByDomain[row.domain] = row.ordinal;
    const fit = evaluateCohortFit({
      competenceByDomain,
      tenureBand: tenure?.tenure_band ?? null,
      ageYears: ageOnGymDay(String(dob), gymToday(options.now)),
    }, cohort);
    if (!fit.eligible) {
      throw new ConflictError('The athlete does not fit this cohort\'s rules yet, so there is nothing to sign off.', 'COHORT_NOT_FIT');
    }

    const signoffId = `cso_${randomUUID()}`;
    await client.query(
      `insert into pilot.cohort_signoffs
         (organization_id, signoff_id, athlete_id, cohort_id, signed_off_by_account_id, signed_off_by_role)
       values ($1,$2,$3,$4,$5,$6)`,
      [organizationId, signoffId, input.athleteId, input.cohortId, actor.accountId, actor.role],
    );
    await writePilotAuditEvent({
      event_type: 'create',
      actor_account_id: actor.accountId,
      actor_role: actor.role,
      organization_id: organizationId,
      entity_type: 'cohort_signoff',
      entity_id: signoffId,
      details: { athlete_id: input.athleteId, cohort_id: input.cohortId },
    }, client);

    return { changed: true, signoff_id: signoffId, cohort_id: input.cohortId };
  });
}

export async function withdrawCohortSignoff(
  actor: ActorIdentity,
  input: CohortSignoffInput,
): Promise<CohortSignoffResult> {
  await assertMaySignOff(actor, input.athleteId);
  const organizationId = actor.organizationId;

  return withTransaction(async (client) => {
    await lockAthleteForSignoff(actor, input.athleteId, client);

    const withdrawn = (await client.query<{ signoff_id: string }>(
      `update pilot.cohort_signoffs
          set withdrawn_by_account_id = $4, withdrawn_by_role = $5, withdrawn_at = now()
        where organization_id = $1 and athlete_id = $2 and cohort_id = $3 and withdrawn_at is null
        returning signoff_id`,
      [organizationId, input.athleteId, input.cohortId, actor.accountId, actor.role],
    )).rows[0];
    if (!withdrawn) {
      return { changed: false, signoff_id: null, cohort_id: input.cohortId };
    }

    await writePilotAuditEvent({
      event_type: 'update',
      actor_account_id: actor.accountId,
      actor_role: actor.role,
      organization_id: organizationId,
      entity_type: 'cohort_signoff',
      entity_id: withdrawn.signoff_id,
      details: { athlete_id: input.athleteId, cohort_id: input.cohortId, action: 'withdrawn' },
    }, client);

    return { changed: true, signoff_id: withdrawn.signoff_id, cohort_id: input.cohortId };
  });
}
