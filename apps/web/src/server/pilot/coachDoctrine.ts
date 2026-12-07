import { randomUUID } from 'node:crypto';

import { getStaffAuthorName } from './achievements';
import type { PilotRole } from './contracts';
import { query, queryOne } from './db';
import { ForbiddenError, ValidationError } from './errors';
import { roleEquals } from './roleAlias';

// Coach doctrine (core capability CAP-O-002; lane DOC-1, plan
// docs/current/DOC1_COACH_DOCTRINE_PLAN.md). The gym's own written coaching
// principles and rules: a title, the text, an optional area, who wrote it and
// who last changed it. Information only: nothing here gates, warns or changes
// an athlete's training, and there is no athlete in it.
//
// ORGANIZATION: every function takes the organization from its caller, which
// is always the signed-in principal's (the route never reads one from the
// request), and every statement names it. Edit and retire match
// (organization_id, entry_id) together, so another gym's entry id changes no
// row and returns null, exactly as an id that does not exist.
//
// WHO may call these is the route's decision, not this module's.

/**
 * The areas an entry may carry, or none. Held here, not in a CHECK constraint
 * (Overwatch, Q2 answer on #2480): adding an area is a code change. The route
 * checks it too; this module checks it again so no other caller can store an
 * area outside the list.
 */
export const COACH_DOCTRINE_AREAS = ['boxing', 'conditioning', 'safety', 'conduct'] as const;
export type CoachDoctrineArea = (typeof COACH_DOCTRINE_AREAS)[number];

export const COACH_DOCTRINE_TITLE_MAX = 200;
export const COACH_DOCTRINE_BODY_MAX = 8000;

/**
 * The roles that may write an entry: the drill-author roles, as the route's
 * DOCTRINE_WRITER_ROLES (the GO on #2480). The route decides who may call; this
 * refuses any other caller that passes some other role, so a stored role is
 * always one that names its writer as staff (reviewer finding on #2480).
 */
export const COACH_DOCTRINE_WRITER_ROLES = ['coach', 'organization_admin', 'admin'] as const;

// roleEquals, the one alias-aware role answer (roleAlias.ts), not an exact
// .includes: requireRoleAlias.test.ts holds every exact role match to account.
function assertWriter(writer: DoctrineWriter): void {
  const role = writer.role as PilotRole;
  if (!COACH_DOCTRINE_WRITER_ROLES.some((allowed) => roleEquals(role, allowed))) {
    throw new ForbiddenError('Only coaches and admins write the doctrine.');
  }
}

export function isCoachDoctrineArea(value: unknown): value is CoachDoctrineArea {
  return typeof value === 'string' && (COACH_DOCTRINE_AREAS as readonly string[]).includes(value);
}

export interface CoachDoctrineContent {
  title: string;
  body: string;
  area: CoachDoctrineArea | null;
}

/** Characters as PostgreSQL's length() counts them (code points, not UTF-16 units). */
const characters = (text: string) => Array.from(text).length;

/** Trims and checks an entry's content; the table's CHECKs hold the same lengths. */
export function normalizeDoctrineContent(input: { title?: unknown; body?: unknown; area?: unknown }): CoachDoctrineContent {
  const title = typeof input.title === 'string' ? input.title.trim() : '';
  const body = typeof input.body === 'string' ? input.body.trim() : '';
  // PostgreSQL text cannot hold a NUL; refuse it here as a 400, not a 500.
  if (title.includes('\u0000') || body.includes('\u0000')) {
    throw new ValidationError('The title or text holds a character that cannot be saved.');
  }
  if (!title) throw new ValidationError('An entry needs a title.');
  if (characters(title) > COACH_DOCTRINE_TITLE_MAX) {
    throw new ValidationError(`A title is at most ${COACH_DOCTRINE_TITLE_MAX} characters.`);
  }
  if (!body) throw new ValidationError('An entry needs its text.');
  if (characters(body) > COACH_DOCTRINE_BODY_MAX) {
    throw new ValidationError(`The text is at most ${COACH_DOCTRINE_BODY_MAX} characters.`);
  }
  const area = input.area === undefined || input.area === null || input.area === '' ? null : input.area;
  if (area !== null && !isCoachDoctrineArea(area)) {
    throw new ValidationError(`area must be one of ${COACH_DOCTRINE_AREAS.join(', ')}, or none.`);
  }
  return { title, body, area };
}

/**
 * What a reader gets: no account ids, the writers by name only. area is the
 * stored value as it is: one outside today's list (written before an area was
 * taken off it, or by hand) is shown, not turned into "no area".
 */
export interface CoachDoctrineEntry {
  entry_id: string;
  title: string;
  body: string;
  area: string | null;
  active: boolean;
  created_at: string;
  created_by_name: string;
  updated_at: string | null;
  updated_by_name: string | null;
}

interface StoredRow {
  entry_id: string;
  title: string;
  body: string;
  area: string | null;
  active: boolean;
  created_by_account_id: string;
  created_by_role: string;
  created_at: string;
  updated_by_account_id: string | null;
  updated_by_role: string | null;
  updated_at: string | null;
}

const FIELDS = `entry_id, title, body, area, active, created_by_account_id, created_by_role, created_at,
  updated_by_account_id, updated_by_role, updated_at`;

/**
 * Names each writer as the gym names staff elsewhere (getStaffAuthorName:
 * a coach as "Coach <name>", an admin by name, else "Gym office"). The name
 * is resolved within this organization only, so an account with no claim on
 * it is never named from another gym's records.
 */
async function present(organizationId: string, rows: StoredRow[]): Promise<CoachDoctrineEntry[]> {
  const names = new Map<string, Promise<string>>();
  const nameOf = (accountId: string, role: string) => {
    const key = `${role}\u0000${accountId}`;
    if (!names.has(key)) names.set(key, getStaffAuthorName(organizationId, accountId, role));
    return names.get(key)!;
  };
  return Promise.all(rows.map(async (row) => ({
    entry_id: row.entry_id,
    title: row.title,
    body: row.body,
    area: row.area,
    active: row.active,
    created_at: row.created_at,
    created_by_name: await nameOf(row.created_by_account_id, row.created_by_role),
    updated_at: row.updated_at,
    updated_by_name: row.updated_by_account_id && row.updated_by_role
      ? await nameOf(row.updated_by_account_id, row.updated_by_role)
      : null,
  })));
}

export async function listDoctrine(organizationId: string, includeRetired = false): Promise<CoachDoctrineEntry[]> {
  const rows = await query<StoredRow>(
    `select ${FIELDS} from pilot.coach_doctrine_entries
     where organization_id = $1 and ($2 or active)
     order by active desc, created_at asc, entry_id asc`,
    [organizationId, includeRetired],
  );
  return present(organizationId, rows);
}

export interface DoctrineWriter {
  organizationId: string;
  accountId: string;
  role: string;
}

export async function createDoctrineEntry(
  writer: DoctrineWriter,
  input: { title?: unknown; body?: unknown; area?: unknown },
): Promise<CoachDoctrineEntry | null> {
  assertWriter(writer);
  const content = normalizeDoctrineContent(input);
  const row = await queryOne<StoredRow>(
    `insert into pilot.coach_doctrine_entries
       (organization_id, entry_id, title, body, area, created_by_account_id, created_by_role)
     values ($1, $2, $3, $4, $5, $6, $7)
     returning ${FIELDS}`,
    [writer.organizationId, randomUUID(), content.title, content.body, content.area, writer.accountId, writer.role],
  );
  return row ? (await present(writer.organizationId, [row]))[0] : null;
}

/** Changes an active entry of this organization in place; null if there is none to change. */
export async function editDoctrineEntry(
  writer: DoctrineWriter,
  entryId: string,
  input: { title?: unknown; body?: unknown; area?: unknown },
): Promise<CoachDoctrineEntry | null> {
  assertWriter(writer);
  const content = normalizeDoctrineContent(input);
  const row = await queryOne<StoredRow>(
    `update pilot.coach_doctrine_entries
        set title = $3, body = $4, area = $5,
            updated_by_account_id = $6, updated_by_role = $7, updated_at = now()
      where organization_id = $1 and entry_id = $2 and active
      returning ${FIELDS}`,
    [writer.organizationId, entryId, content.title, content.body, content.area, writer.accountId, writer.role],
  );
  return row ? (await present(writer.organizationId, [row]))[0] : null;
}

/** Retires an active entry of this organization; null if there is none to retire. Nothing is deleted. */
export async function retireDoctrineEntry(writer: DoctrineWriter, entryId: string): Promise<CoachDoctrineEntry | null> {
  assertWriter(writer);
  const row = await queryOne<StoredRow>(
    `update pilot.coach_doctrine_entries
        set active = false,
            updated_by_account_id = $3, updated_by_role = $4, updated_at = now()
      where organization_id = $1 and entry_id = $2 and active
      returning ${FIELDS}`,
    [writer.organizationId, entryId, writer.accountId, writer.role],
  );
  return row ? (await present(writer.organizationId, [row]))[0] : null;
}
