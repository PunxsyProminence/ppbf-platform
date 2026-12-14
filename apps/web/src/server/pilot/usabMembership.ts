import { writePilotAuditEvent } from './audit';
import { queryOne, withTransaction } from './db';
import { athleteNotDeletedSql } from './deletedAthletes';
import { ConflictError, NotFoundError, ValidationError } from './errors';

/**
 * USA Boxing membership on a member's club record (Backbone P12 as SP-3; the
 * usab_membership migration says what each field is). Lane BB-2, PR BB2-10a.
 *
 * One row per member (plan #2309 Q1 A); also_masters only on an athlete
 * membership. A save carries the whole record: null is stored as not recorded
 * (null, or 'unknown'), never none, no or active.
 *
 * THE SIGNATURE: the actor at clock_timestamp(), which the migration's trigger
 * proves moved. The caller sends the usab_recorded_at it read (null when
 * none); the row is locked and a different one on file is a conflict. Times
 * and days are written as text by fixed patterns, never by session settings.
 *
 * No row yet: one is created the roster import's way (rosterImport.ts:
 * member_id = athlete_id, full_name null), created by the actor. clubMembers.ts
 * and the roster import stay create-only. The athlete row is held `for share`
 * for the length of the save, so a concurrent change to it waits milliseconds;
 * no other save is refused. The audit row carries FIELD NAMES ONLY.
 */

export const USAB_MEMBERSHIP_TYPES = [
  'athlete', 'masters', 'non_athlete', 'junior_fitness_non_contact', 'adult_fitness_non_contact',
] as const;
export const USAB_STATUSES = ['active', 'administrative_hold', 'medical_suspension', 'in_progress', 'suspended'] as const;
export const PASSBOOK_STATUSES = ['with_member', 'sent_to_lbc', 'not_issued', 'unknown'] as const;
export const PROFESSIONAL_ANSWERS = ['yes', 'no', 'unknown'] as const;
export const USAB_MEMBER_ID_MAX = 40;
export const USAB_WRITER_ROLES = ['coach', 'organization_admin', 'admin'] as const;

export type UsabMembershipType = (typeof USAB_MEMBERSHIP_TYPES)[number];
export type UsabStatus = (typeof USAB_STATUSES)[number];
export type PassbookStatus = (typeof PASSBOOK_STATUSES)[number];
export type ProfessionalAnswer = (typeof PROFESSIONAL_ANSWERS)[number];
export type UsabWriterRole = (typeof USAB_WRITER_ROLES)[number];

export interface UsabMembershipRow {
  athlete_id: string;
  member_id: string;
  membership_type: UsabMembershipType;
  /** Null is not recorded, never no. */
  also_masters: boolean | null;
  usab_member_id: string | null;
  /** Null is not recorded, never active. */
  usab_status: UsabStatus | null;
  /** YYYY-MM-DD. */
  usab_expires_on: string | null;
  passbook_status: PassbookStatus;
  competed_as_professional: ProfessionalAnswer;
  usab_recorded_by_account_id: string | null;
  /** UTC, YYYY-MM-DDTHH:MM:SS.ffffffZ; the caller sends it back as expected_recorded_at. */
  usab_recorded_at: string | null;
}

const FACT_COLUMNS = `m.membership_type, m.also_masters, m.usab_member_id, m.usab_status,
  to_char(m.usab_expires_on, 'YYYY-MM-DD') as usab_expires_on, m.passbook_status, m.competed_as_professional,
  to_char(m.usab_recorded_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as usab_recorded_at`;
const SELECT_SQL = `select m.athlete_id, m.member_id, ${FACT_COLUMNS}, m.usab_recorded_by_account_id from pilot.club_members m`;

const stale = () => new ConflictError(
  "This member's USA Boxing record changed since it was read. Read it again, then save.", 'USAB_MEMBERSHIP_STALE',
);
const rosterIdTaken = () => new ConflictError(
  "This athlete's roster entry id is already used by another roster entry, so nothing was saved. A gym admin checks the roster.",
  'USAB_MEMBERSHIP_ROSTER_ID_TAKEN',
);

// The checks a caller can reach, in words. Any other refusal stays a plain
// error: the caller sees a server error, not the schema's names.
const CONSTRAINT_WORDS: Readonly<Record<string, string>> = {
  pilot_club_members_membership_type_check: `Unsupported membership_type: must be one of ${USAB_MEMBERSHIP_TYPES.join(', ')}`,
  pilot_club_members_also_masters_check: 'Unsupported also_masters: only an athlete membership records whether it also holds a Masters membership',
  pilot_club_members_usab_member_id_check: `Unsupported usab_member_id: 1 to ${USAB_MEMBER_ID_MAX} characters`,
  pilot_club_members_usab_status_check: `Unsupported usab_status: must be one of ${USAB_STATUSES.join(', ')}`,
  pilot_club_members_usab_expires_check: 'Unsupported usab_expires_on: a USA Boxing membership expires on 31 December',
  pilot_club_members_passbook_check: `Unsupported passbook_status: must be one of ${PASSBOOK_STATUSES.join(', ')}`,
  pilot_club_members_professional_check: `Unsupported competed_as_professional: must be one of ${PROFESSIONAL_ANSWERS.join(', ')}`,
};

/** The database's refusals, as the caller's error. */
function translate(error: unknown): unknown {
  const { code, message, constraint } = (error ?? {}) as { code?: unknown; message?: unknown; constraint?: unknown };
  if (code === 'P0001' && typeof message === 'string' && message.startsWith('USAB_MEMBERSHIP_UNSIGNED')) return stale();
  if (code === '23505' && constraint === 'idx_club_members_one_per_athlete') return stale();
  const words = typeof constraint === 'string' && code === '23514' ? CONSTRAINT_WORDS[constraint] : undefined;
  if (words) return new ValidationError(words);
  if (code === '22008' || code === '22007') return new ValidationError('Unsupported usab_expires_on: not a real date');
  return error;
}

/** The athlete's membership row, or null when there is none. A deleted member's is never returned. */
export async function readMembership(organizationId: string, athleteId: string): Promise<UsabMembershipRow | null> {
  return queryOne<UsabMembershipRow>(
    `${SELECT_SQL} where m.organization_id = $1 and m.athlete_id = $2 and ${athleteNotDeletedSql('m')}`,
    [organizationId, athleteId],
  );
}

/**
 * readMembership for a save path (P14 notes, BB2-12): 'not_applied' while the
 * usab-membership migration is not (a missing column, 42703, or table, 42P01),
 * so a save keeps working before the release. Any other failure throws.
 */
export async function readMembershipIfApplied(organizationId: string, athleteId: string): Promise<UsabMembershipRow | null | 'not_applied'> {
  try {
    return await readMembership(organizationId, athleteId);
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    if (code === '42703' || code === '42P01') return 'not_applied';
    throw error;
  }
}

export interface RecordMembershipInput {
  organizationId: string;
  athleteId: string;
  membershipType: UsabMembershipType;
  alsoMasters: boolean | null;
  usabMemberId: string | null;
  usabStatus: UsabStatus | null;
  usabExpiresOn: string | null;
  passbookStatus: PassbookStatus;
  competedAsProfessional: ProfessionalAnswer;
  /** The usab_recorded_at the caller read; null when none was on file. */
  expectedRecordedAt: string | null;
  actorAccountId: string;
  actorRole: UsabWriterRole;
}

const FACT_FIELDS = ['membership_type', 'also_masters', 'usab_member_id', 'usab_status', 'usab_expires_on',
  'passbook_status', 'competed_as_professional'] as const;
type Facts = Record<(typeof FACT_FIELDS)[number], unknown>;

/** Saves the whole USA Boxing record, signed by the actor, and its audit row, in one transaction. */
export async function recordMembership(input: RecordMembershipInput): Promise<UsabMembershipRow> {
  return withTransaction(async (client) => {
    const live = await client.query(
      `select 1 from pilot.athletes where organization_id = $1 and athlete_id = $2 and deleted_at is null for share`,
      [input.organizationId, input.athleteId],
    );
    if (!live.rowCount) throw new NotFoundError('Not found: no such member');

    const current = (await client.query<Facts & { member_id: string; usab_recorded_at: string | null }>(
      `select m.member_id, ${FACT_COLUMNS} from pilot.club_members m
        where m.organization_id = $1 and m.athlete_id = $2 for update`,
      [input.organizationId, input.athleteId],
    )).rows[0] ?? null;
    if ((current?.usab_recorded_at ?? null) !== input.expectedRecordedAt) throw stale();

    const facts: Facts = {
      membership_type: input.membershipType, also_masters: input.alsoMasters, usab_member_id: input.usabMemberId,
      usab_status: input.usabStatus, usab_expires_on: input.usabExpiresOn, passbook_status: input.passbookStatus,
      competed_as_professional: input.competedAsProfessional,
    };
    const values = FACT_FIELDS.map((field) => facts[field]);
    let inserted = true;
    try {
      if (current) {
        await client.query(
          `update pilot.club_members
              set membership_type = $3, also_masters = $4, usab_member_id = $5, usab_status = $6, usab_expires_on = $7::date,
                  passbook_status = $8, competed_as_professional = $9, usab_recorded_by_account_id = $10,
                  usab_recorded_at = clock_timestamp(), updated_at = clock_timestamp()
            where organization_id = $1 and member_id = $2`,
          [input.organizationId, current.member_id, ...values, input.actorAccountId],
        );
      } else {
        const result = await client.query(
          `insert into pilot.club_members (organization_id, member_id, athlete_id, full_name, membership_type, also_masters,
             usab_member_id, usab_status, usab_expires_on, passbook_status, competed_as_professional, created_by_account_id,
             usab_recorded_by_account_id, usab_recorded_at)
           values ($1, $2, $2, null, $3, $4, $5, $6, $7::date, $8, $9, $10, $10, clock_timestamp())
           on conflict (organization_id, member_id) do nothing returning member_id`,
          [input.organizationId, input.athleteId, ...values, input.actorAccountId],
        );
        inserted = Boolean(result.rowCount);
      }
    } catch (error) {
      throw translate(error);
    }
    if (!inserted) {
      // A row committed since the locked read: this member's is a stale read; anyone else's holds the id.
      const holder = (await client.query<{ athlete_id: string | null }>(
        `select athlete_id from pilot.club_members where organization_id = $1 and member_id = $2`,
        [input.organizationId, input.athleteId],
      )).rows[0];
      throw holder?.athlete_id === input.athleteId ? stale() : rosterIdTaken();
    }

    const row = (await client.query<UsabMembershipRow>(
      `${SELECT_SQL} where m.organization_id = $1 and m.athlete_id = $2`,
      [input.organizationId, input.athleteId],
    )).rows[0];
    if (!row) throw new Error('Unable to record the USA Boxing membership.');

    // Field names only, never values: what is recorded now, and what this save changed.
    const fields = FACT_FIELDS.filter((field) => facts[field] !== null && facts[field] !== 'unknown');
    const changed = current ? FACT_FIELDS.filter((field) => facts[field] !== current[field]) : fields;
    await writePilotAuditEvent(
      {
        event_type: current ? 'update' : 'create',
        actor_account_id: input.actorAccountId,
        actor_role: input.actorRole,
        organization_id: input.organizationId,
        entity_type: 'usab_membership',
        entity_id: row.member_id,
        details: { athlete_id: input.athleteId, action: 'record', fields, changed },
        shadow_mirror: false,
      },
      client,
    );
    return row;
  });
}
