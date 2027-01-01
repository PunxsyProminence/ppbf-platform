// Two gyms on the full production schema, sharing ids, with real people signed
// in to each. The gym isolation suites (gymIsolationSweep.pg.test.ts for reads,
// gymWriteIsolation.pg.test.ts for writes) drive real route handlers over it.
//
// Every pilot table that has an organization_id gets up to twelve rows in each
// gym, and gym B one more. Wherever the keys allow, the two gyms' rows carry the SAME ids, so a
// query that forgets the gym matches both. Free text in gym B's rows is marked.
// The coach and the parent belong to BOTH gyms, which is the
// case a second gym brings.
//
// Constraints a generic row cannot satisfy are dropped in this throwaway
// database, so nothing here says whether the rows would be valid. The suites
// pass in the statement that drops one (DropRule): DDL belongs in test files
// (noRuntimeDdl.test.ts), and this is not one. Test data only. It NEVER
// connects to production or staging.

import { type ChildProcessByStdio, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { NextRequest } from 'next/server';
import { Client } from 'pg';

import { PILOT_SESSION_COOKIE } from '@/src/server/pilot/env';
import { GYM_TV_DEVICE_COOKIE, GYM_TV_DEVICE_COOKIE_PATH } from '@/src/server/pilot/gymTvs';

export const WEB_ROOT = path.resolve(__dirname, '../..');
const DATA_DIR = path.join(os.tmpdir(), `ppbf-two-gyms-pg-test-${process.pid}-${Date.now()}`);
/** Sorts after gym B, so an index that forgets the gym meets gym B's row first too. */
export const GYM_A = 'gym-z';
export const GYM_B = 'gym-b';
export const ATHLETE = 'ath-shared';
export const MARK = 'GYMB-MARK';
/**
 * Each gym's further rows, under the same ids in both. Each takes the next
 * allowed status and turns over one more flag, so a query for "archived" or
 * "published" rows meets some too. Rows 1 to 5 are five further athletes,
 * because board figures are withheld under five people
 * (BOARD_MINIMUM_COHORT_SIZE). Rows 6 to 11 are the first athlete's, because
 * most lists are read one athlete at a time.
 */
export const EXTRA_ROWS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const SHARED_ATHLETE_FROM = 6;
/** One more row that only gym B holds, so every kind of id has one that points across. */
export const ONLY_GYM_B = 12;

export type Gym = typeof GYM_A | typeof GYM_B;
/** Drops one named rule of a pilot table, whether a constraint or a unique index, in the throwaway database. */
export type DropRule = (client: Client, table: string, rule: string) => Promise<unknown>;
type Column = { name: string; type: string; nullable: boolean; generated: boolean; fallback: string | null };

/**
 * Words and shapes the schema does not state but the readers require. Without
 * them a filler row is skipped by its own reader and the route proves nothing.
 * A list is rotated through gym B's rows.
 */
const REAL_VALUES: Record<string, (words: string, extra: number, gym: Gym) => unknown> = {
  // Further guardians share the first one's email address and hold no login: a duplicate, as staff meet them.
  'parents.parent_id': (_, extra) => (extra === 0 ? 'parent-both' : `parent-duplicate-${extra}`),
  'parents.account_id': (_, extra) => (extra === 0 ? 'parent-both' : null),
  'family_thread_posts.author_account_id': () => 'parent-both',
  'family_thread_posts.author_role': () => 'parent',
  'family_message_replies.author_account_id': () => 'parent-both',
  'family_message_reads.reader_account_id': () => 'parent-both',
  'coach_observations.note_type': (_, extra) => ['parent_message', 'home_barrier', 'transportation_barrier', 'coach_note'][extra % 4],
  'shadow_near_misses.metadata': (words) => JSON.stringify({ trigger: 'athlete_pain_report', note: words }),
  'shadow_user_profiles.remembered_facts': (words) => JSON.stringify([{ key: words, value: words, observationCount: 1 }]),
  'account_profiles.account_id': (_, extra, gym) => [accountFor('athlete', gym), 'parent-both', 'coach-both', 'volunteer-both'][extra % 4],
  'account_profiles.photo_review_state': (_, extra) => (extra % 2 === 0 ? 'pending_review' : 'released'),
  'safety_escalations.metadata': (words, _, gym) => JSON.stringify({
    channel: 'pain_report_note', near_miss_id: keyValue('near_miss_id', 'uuid', gym), note: words,
  }),
  // One athlete's hold has run out and is still marked active: the next look at holds is what closes it.
  'training_holds.status': (_, extra) => (extra < 2 ? 'active' : ['lifted', 'expired'][extra % 2]),
  'training_holds.expires_at': (_, extra) => new Date(Date.now() + (extra === 1 ? -3_600_000 : 86_400_000)).toISOString(),
  // And one recommendation has run out undecided: opening the list is what closes it.
  'shadow_recommendations.status': (_, extra) => (extra < 2 ? 'provisional' : ['accepted', 'rejected', 'expired'][extra % 3]),
  'shadow_recommendations.expires_at': (_, extra) => new Date(Date.now() + (extra === 1 ? -3_600_000 : 86_400_000)).toISOString(),
  'family_goals.created_by_role': (_, extra) => (extra % 2 === 0 ? 'parent' : 'coach'),
  'family_goals.created_by_account_id': (_, extra) => (extra % 2 === 0 ? 'parent-both' : 'coach-both'),
  'athlete_injuries.linked_rtt_plan_id': (_, extra, gym) => (extra === 0 ? null : keyValue('plan_id', 'text', gym, extra)),
  // One active plan's step is already done, so the plan can be finished; the first plan's can be advanced.
  'return_to_training_steps.advanced_at': (_, extra) => (extra === 6 ? new Date(Date.now()).toISOString() : null),
  // The first clip is one a coach can open; the rest are teaching footage in every state.
  'video_sessions.status': (_, extra) => (extra === 0 ? 'ready' : ['quarantined', 'infected', 'processing', 'ready'][extra % 4]),
  'video_sessions.capture_take_id': (_, extra, gym) => (extra === 0 ? null : keyValue('capture_take_id', 'uuid', gym, extra)),
};

/**
 * Whole rows a reader knows only by several columns at once: laid over the
 * filler row with that number. Both gyms hold them, so a reader that forgets
 * the gym finds two where it expects one, or takes the other gym's.
 */
const REAL_ROWS: Record<string, Record<number, (words: string, gym: Gym) => Record<string, unknown>>> = {
  admin_track_assignments: { 0: (words) => ({ assignments: JSON.stringify({ [ATHLETE]: [words] }) }) },
  // The nutrition page: one current track that cites LR-160, and the two texts it keeps elsewhere.
  training_tracks: {
    0: (words) => ({
      active: true, superseded_at: null, sources: ['LR-160'],
      details: JSON.stringify({ groups: [
        { order: 1, heading: words, source: 'LR-160', blocks: [{ type: 'text', text: words }] },
        { order: 2, heading: words, source: 'LR-160', blocks: [{ type: 'table', rows: [{
          Supplement: 'Creatine', Evidence: words, 'Boxing relevance': words, Dosing: '3 to 5 g daily', 'Practical notes': words }] }] },
      ] }),
    }),
    5: () => ({ active: true, superseded_at: null }),
  },
  pathway_stage_defaults: {
    1: (words) => ({ default_key: 'supplement_anti_doping_practice', active_flag: true, sources: ['LR-160'], display_text: words }),
    2: (words) => ({ default_key: 'supplement_evidence_information', active_flag: true, sources: ['LR-160'], display_text: `${words} / | Supplement | Evidence |` }),
  },
  // One drill a week past its day, and one lost bout: what two of the suggestion rules speak for.
  drill_assignments: { 2: () => ({ status: 'assigned', due_date: gymDay(-7 * 86_400_000), completion_percentage: 0 }) },
  external_competition_entries: { 3: () => ({ status: 'entered', result: 'lost' }) },
  // A paired TV with a live session on it. Its key is its own: the gym is the TV's, whoever stands before it.
  gym_tvs: { 0: (_, gym) => ({ device_key_hash: sha256(tvKey(gym)), paired_at: new Date().toISOString(), current_run_id: keyValue('run_id', 'text', gym, 2) }) },
  // A class that ran last week, with one child's mark: the week-over-week view leaves this week out.
  scheduler_classes: { 4: () => ({ start_at: new Date(Date.now() - 7 * 86_400_000).toISOString(), end_at: new Date(Date.now() - 7 * 86_400_000 + 3_600_000).toISOString(), status: 'open' }) },
  scheduler_registrations: { 4: () => ({ status: 'registered' }) },
  scheduler_attendance: { 4: () => ({ status: 'present' }) },
  // Views beside the first one: an escalation that is no pain note, a review past the hourly allowance, a
  // video a person blocked and a team clip nobody has decided, a quote on show, and a track with no blocks.
  safety_escalations: { 2: (words) => ({ metadata: JSON.stringify({ channel: 'coach_report', note: words }) }) },
  shadow_human_review_queue: { 0: () => ({ status: 'open', review_allowance: 'within' }), 6: () => ({ status: 'open', review_allowance: 'overflow' }) },
  video_sessions: {
    4: (words) => ({ athlete_id: null, status: 'quarantined', scan_state: 'blocked', scan_detail: JSON.stringify({ note: words }) }),
    8: (words) => ({ status: 'quarantined', scan_state: 'blocked', scan_detail: JSON.stringify({ human_review: { decision: 'block', reviewed_by_account_id: 'coach-both', reviewed_at: new Date().toISOString(), notes: words } }) }),
  },
  org_quotes: { 0: () => ({ active: true }) },
  // Clips cut from footage that was recorded to teach SHADOW, and is ready to play.
  calibration_clips: { 0: (_, gym) => ({ video_session_id: keyValue('video_session_id', 'text', gym, 7) }), 1: (_, gym) => ({ video_session_id: keyValue('video_session_id', 'text', gym, 11) }) },
  track_blocks: { 5: (_, gym) => ({ track_id: keyValue('track_id', 'text', gym, 4) }) },
  session_script_runs: { 2: () => ({ run_state: 'in_progress', show_on_wall: true, paused_at: null }) },
};

/** Request parameters named differently from the column they are matched against. */
export const PARAMETER_COLUMNS: Record<string, string> = { video_id: 'video_session_id', session_run_id: 'run_id' };

/** Ids that are numbers. Gym B's first row holds 1, gym A's 2. */
export const NUMBERED_IDS = new Set(['research_requirement_id', 'feedback_id', 'shadow_event_id', 'event_id']);

/** Who is signed in. `accounts` differ per gym only where one login cannot belong to both. */
export const PEOPLE = [
  { role: 'organization_admin', accounts: { [GYM_A]: 'admin-a', [GYM_B]: 'admin-b' } },
  { role: 'coach', accounts: { [GYM_A]: 'coach-both', [GYM_B]: 'coach-both' } },
  { role: 'parent', accounts: { [GYM_A]: 'parent-both', [GYM_B]: 'parent-both' } },
  { role: 'athlete', accounts: { [GYM_A]: 'athlete-a', [GYM_B]: 'athlete-b' } },
  { role: 'volunteer', accounts: { [GYM_A]: 'volunteer-both', [GYM_B]: 'volunteer-both' } },
  { role: 'board', accounts: { [GYM_A]: 'board-both', [GYM_B]: 'board-both' } },
] as const;

let db: Client;
let server: ChildProcessByStdio<null, Readable, Readable>;
/** Key columns whose value is unique across the platform, so the gyms cannot share one. */
const perGymKeys = new Set<string>();
/** `table.column` keys that are unique only within a gym, whatever another table does with the same name. */
const withinGymKeys = new Set<string>();
/** Tables with one row per gym: its settings. */
const settingsTables = new Set<string>();
export const seededTables: string[] = [];
export const athleteTables: string[] = [];
/** `table.column` to the column it references, so rows join as real ones do. A row's optional link to its own table is null. */
const references = new Map<string, { table: string; column: string }>();

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;
export const sessionToken = (role: string, gym: Gym) => `sweep-${role}-${gym}`;
export const isKey = (name: string) => /(^|_)(id|key|code|slug|slot)$/.test(name);
/** The gym's calendar day, not UTC's: after 7 pm in Pennsylvania they differ, and "today" would find nothing. */
export const gymDay = (ahead = 0) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(Date.now() + ahead));
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
/** The key a gym's paired TV holds, in place of a person's session. */
const tvKey = (gym: Gym) => `sweep-tv-${gym}`;
/** Tables that keep uuids in text columns: their routes accept nothing else. */
const UUID_IN_TEXT = /^calibration_/;
const uuidOf = (text: string) => createHash('md5').update(text).digest('hex')
  .replace(/^(.{8})(.{4}).(.{3}).(.{3})(.{12})$/, '$1-$2-4$3-8$4-$5');

function accountFor(name: string, gym: Gym): string {
  if (/parent|guardian/.test(name)) return 'parent-both';
  if (/athlete/.test(name)) return gym === GYM_A ? 'athlete-a' : 'athlete-b';
  if (/admin/.test(name)) return gym === GYM_A ? 'admin-a' : 'admin-b';
  return 'coach-both';
}

/**
 * The value a key column holds in `gym`; the same rule names the ids a request
 * asks for. `shared`: both gyms hold this very id, which only a key unique
 * across the platform forbids.
 */
export function keyValue(name: string, type: string, gym: Gym, extra = 0, shared = !perGymKeys.has(name)): string {
  if (name === 'organization_id') return gym;
  if (/account_id$|^coach_id$|^parent_id$/.test(name)) return accountFor(name, gym);
  const suffix = extra === 0 ? '' : `-${extra}`;
  if (/athlete_id$/.test(name)) return extra >= SHARED_ATHLETE_FROM ? ATHLETE : `${ATHLETE}${suffix}`;
  const text = `${shared ? 'shared' : gym}-${name}${suffix}`;
  return type === 'uuid' ? uuidOf(text) : text;
}

function valueFor(table: string, column: Column, choices: Map<string, string[]>, gym: Gym, extra: number, flags: readonly string[]): unknown {
  const { name } = column;
  const type = column.type === 'text' && /_id$/.test(name) && UUID_IN_TEXT.test(references.get(`${table}.${name}`)?.table ?? table) ? 'uuid' : column.type;
  const words = gym === GYM_B ? `${MARK}:${table}.${name}` : `gym a ${table}.${name}`;
  const real = REAL_VALUES[`${table}.${name}`];
  if (real) return real(words, extra, gym);
  const target = references.get(`${table}.${name}`);
  if (target?.table === table && column.nullable) return null;
  if (target && name !== 'organization_id' && (type === 'uuid' || type === 'text')) {
    return target.table === 'accounts' ? accountFor(name, gym) : keyValue(target.column, type, gym, extra, withinGymKeys.has(`${target.table}.${target.column}`) || undefined);
  }
  const allowed = choices.get(name);
  if (allowed && !type.startsWith('json')) {
    const live = ['active', 'approved', 'published', 'current', 'open', 'granted'].find((value) => allowed.includes(value));
    // Two gyms that chose the same setting would hide a reader that takes the wrong gym's.
    const value = settingsTables.has(table) ? allowed[gym === GYM_B ? allowed.length - 1 : 0]
      : extra === 0 ? live ?? allowed[0] : allowed[extra % allowed.length];
    return type.endsWith('[]') ? [value] : value;
  }
  if (type === 'uuid' || (isKey(name) && type === 'text')) return keyValue(name, type, gym, extra, withinGymKeys.has(`${table}.${name}`) || undefined);
  if (type === 'text' || type.startsWith('character')) return words;
  if (type === 'text[]') return [words];
  if (type === 'uuid[]') return [keyValue(name, 'uuid', gym, extra)];
  if (type.startsWith('json')) return JSON.stringify({ note: words });
  if (type === 'boolean') {
    // The column's own default is what an ordinary row holds. Guessing `true` from the name once set
    // athlete_injuries.entered_in_error, hid every injury from every reader, and passed as proof.
    const usual = column.fallback === 'true' || (column.fallback === null && !column.nullable);
    return flags.length > 0 && extra > 0 && flags[(extra - 1) % flags.length] === name ? !usual : usual;
  }
  if (type === 'date' || type.startsWith('timestamp')) {
    // A nullable end-of-life stamp stays empty: a deleted or revoked row is one routes rightly never show.
    if (column.nullable && !/start|creat|updat|record|occur|observ|publish|approv|schedul/.test(name)) return null;
    const later = /end|expire|until|due/.test(name) ? 86_400_000 : 0;
    return type === 'date' ? gymDay(later) : new Date(Date.now() + later).toISOString();
  }
  if (type.startsWith('time')) return '10:00';
  if (type.endsWith('[]')) return [];
  // A numbered id follows the order the rows go in: gym B's first, then gym A's.
  if (/int/.test(type) && /_id$/.test(name)) return 2 * extra + (gym === GYM_B ? 1 : 2);
  if (/int|numeric|double|real/.test(type)) return 1;
  if (type === 'bytea') return Buffer.from(words);
  return null;
}

async function seedTable(table: string, dropRule: DropRule): Promise<void> {
  const columns = (await db.query<Column>(
    `select a.attname as name, format_type(a.atttypid, null) as type, not a.attnotnull as nullable,
            (a.attgenerated <> '' or a.attidentity <> '') as generated,
            pg_get_expr(d.adbin, d.adrelid) as fallback
       from pg_attribute a left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
      where a.attrelid = $1::regclass and a.attnum > 0 and not a.attisdropped order by a.attnum`,
    [`pilot.${table}`],
  )).rows.filter((column) => !column.generated && !column.fallback?.startsWith('nextval('));
  const checks = (await db.query<{ definition: string }>(
    `select pg_get_constraintdef(oid) as definition from pg_constraint where conrelid = $1::regclass and contype = 'c'`,
    [`pilot.${table}`],
  )).rows;
  const choices = new Map<string, string[]>();
  for (const { definition } of checks) {
    for (const [, name, list] of definition.matchAll(/\(?(\w+)\)?(?:::\w+)? (?:= ANY|<@) \(?\(?ARRAY\[([^\]]*)\]/g)) {
      const values = [...list.matchAll(/'((?:[^']|'')*)'/g)].map((match) => match[1].replace(/''/g, "'"));
      if (values.length > 0 && !choices.has(name)) choices.set(name, values);
    }
  }
  // Gym B's row goes in first, so a query that forgets the gym and takes the first row it meets takes gym B's.
  const rows = [...[0, ...EXTRA_ROWS].flatMap((extra) => [[GYM_B, extra], [GYM_A, extra]]), [GYM_B, ONLY_GYM_B]] as Array<[Gym, number]>;
  const flags = columns.filter((column) => column.type === 'boolean').map((column) => column.name);
  for (const [gym, extra] of rows) {
    const row = new Map(columns.map((column) => [column.name, valueFor(table, column, choices, gym, extra, flags)]));
    const real = Object.entries(REAL_ROWS[table]?.[extra]?.(gym === GYM_B ? `${MARK}:${table}.row` : `gym a ${table}.row`, gym) ?? {});
    for (const [name, value] of real) {
      if (!row.has(name)) throw new Error(`${table} has no column ${name}`);
      row.set(name, value);
    }
    for (let attempt = 0; ; attempt += 1) {
      const names = [...row.keys()];
      try {
        await db.query(
          `insert into pilot.${table} (${names.map((name) => `"${name}"`).join(', ')})
           values (${names.map((_, index) => `$${index + 1}`).join(', ')})`,
          names.map((name) => row.get(name)),
        );
        break;
      } catch (error) {
        const { code, constraint, message } = error as { code?: string; constraint?: string; message: string };
        if (attempt > 25) throw new Error(`${table}: ${message}`);
        if (code === '23514' && constraint) {
          await dropRule(db, table, constraint);
        } else if (code === '23505' && extra > 0) {
          break; // One such row per gym is the rule here, and the gym has its one.
        } else if (code === '23505' && constraint) {
          // A platform-wide unique rule neither row can share: keep both rows, drop the rule.
          await dropRule(db, table, constraint);
        } else {
          throw new Error(`${table}: ${code} ${message}`);
        }
      }
    }
  }
  seededTables.push(table);
  if (columns.some(({ name }) => name === 'athlete_id' || references.get(`${table}.${name}`)?.column === 'athlete_id')) athleteTables.push(table);
}

async function seedTwoGyms(dropRule: DropRule): Promise<void> {
  const { createOrganization } = await import('@/src/server/pilot/auth');
  await createOrganization(GYM_A, 'Gym A', 'owner');
  await createOrganization(GYM_B, `${MARK}:organization`, 'owner');

  await db.query(`set session_replication_role = replica`);
  for (const { role, accounts } of PEOPLE) {
    for (const gym of [GYM_A, GYM_B] as const) {
      const account = accounts[gym];
      await db.query(
        `insert into pilot.accounts (account_id, role, organization_id, auth_provider, athlete_id, login_email, active_flag)
         values ($1, $2, $3, 'microsoft', $4, $5, true) on conflict (account_id) do nothing`,
        [account, role, gym, role === 'athlete' ? ATHLETE : null, `${account}@example.org`],
      );
      await db.query(
        `insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, $3, true)`,
        [account, gym, role],
      );
      await db.query(
        `insert into pilot.session_tokens (token_hash, account_id, organization_id, expires_at, sign_in_method)
         values ($1, $2, $3, now() + interval '1 day', 'microsoft')`,
        [sha256(sessionToken(role, gym)), account, gym],
      );
    }
  }
  for (const [gym, extra] of [0, ...EXTRA_ROWS].filter((n) => n < SHARED_ATHLETE_FROM).flatMap((n) => [[GYM_B, n], [GYM_A, n]]) as Array<[Gym, number]>) {
    await db.query(
      `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status,
         emergency_contact, active_flag, coach_id, created_at, updated_at)
       values ($1, $2, $3, '2012-01-01', $3, 'active', $3, true, 'coach-both', now(), now())`,
      [gym, keyValue('athlete_id', 'text', gym, extra), gym === GYM_B ? `${MARK}:athletes.full_name` : 'Gym A athlete'],
    );
  }

  const unique = (await db.query<{ table: string; columns: string[] }>(
    `select c.relname as table, array(select a.attname::text from unnest(i.indkey) k join pg_attribute a on a.attrelid = i.indrelid and a.attnum = k) as columns
       from pg_index i join pg_class c on c.oid = i.indrelid join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'pilot' and i.indisunique`,
  )).rows;
  // A key unique across the platform in its own table can never be shared, even if a second index pairs it with the gym.
  const acrossPlatform = new Set(unique.filter(({ columns }) => columns.length === 1).map(({ table, columns }) => `${table}.${columns[0]}`));
  for (const { table, columns } of unique) {
    if (columns.length === 1 && columns[0] === 'organization_id') settingsTables.add(table);
    if (columns.length === 1) perGymKeys.add(columns[0]);
    const key = columns.length === 2 && columns.includes('organization_id') ? columns.find((name) => name !== 'organization_id') : undefined;
    if (key && !acrossPlatform.has(`${table}.${key}`)) withinGymKeys.add(`${table}.${key}`);
  }

  const links = (await db.query<{ from_table: string; from_column: string; to_table: string; to_column: string }>(
    `select f.relname as from_table, fa.attname as from_column, t.relname as to_table, ta.attname as to_column
       from pg_constraint c
       cross join lateral unnest(c.conkey, c.confkey) as pair(from_number, to_number)
       join pg_class f on f.oid = c.conrelid join pg_namespace n on n.oid = f.relnamespace
       join pg_class t on t.oid = c.confrelid
       join pg_attribute fa on fa.attrelid = c.conrelid and fa.attnum = pair.from_number
       join pg_attribute ta on ta.attrelid = c.confrelid and ta.attnum = pair.to_number
      where c.contype = 'f' and n.nspname = 'pilot' order by c.oid, pair.from_number`,
  )).rows;
  for (const link of links) {
    const from = `${link.from_table}.${link.from_column}`;
    if (!references.has(from)) references.set(from, { table: link.to_table, column: link.to_column });
  }

  const already = ['organizations', 'accounts', 'organization_memberships', 'session_tokens', 'athletes'];
  const tables = (await db.query<{ table: string }>(
    `select c.relname as table from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'pilot' and c.relkind = 'r'
        and exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'organization_id' and not a.attisdropped)
      order by 1`,
  )).rows.map((row) => row.table).filter((table) => !already.includes(table));
  const refused: string[] = [];
  for (const table of tables) await seedTable(table, dropRule).catch((error: Error) => { refused.push(error.message); });
  if (refused.length > 0) throw new Error(`tables with no gym B row:\n${refused.join('\n')}`);
  await db.query(`set session_replication_role = origin`);
}

let asked = 0;
export type Handler = (request: NextRequest, context: { params: Promise<Record<string, string>> }) => Promise<Response>;
export type Route = { id: string; path: string; file: string };

/** The key a request field is matched against: its own name, or the one the schema's references say it stands for. */
export function keyFor(field: string): string {
  const name = snake(field);
  if (PARAMETER_COLUMNS[name]) return PARAMETER_COLUMNS[name];
  if (perGymKeys.has(name)) return name;
  const target = [...references].find(([from, to]) => from.endsWith(`.${name}`) && to.table !== 'accounts' && to.column !== 'organization_id');
  return target ? target[1].column : name;
}

export const snake = (name: string) => name.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);

/** Calls a route handler as the person holding `role` in `gym`, naming ids in the address as gym B holds them unless told otherwise. */
export async function call(
  handler: Handler, route: Route, role: string, gym: Gym,
  { search = '', uuidPath = false, method = 'GET', body, readBody, pathGym = GYM_B }: {
    search?: string; uuidPath?: boolean; method?: string; body?: unknown;
    /** Whose ids the address names. */
    pathGym?: Gym;
    /** What request.json() gives the route instead of a fresh parse: a body that watches which fields are read. */
    readBody?: () => unknown;
  } = {},
): Promise<string> {
  asked += 1;
  const params: Record<string, string> = {};
  const url = route.path.replace(/\[(\w+)\]/g, (_, name: string) => {
    params[name] = keyValue(PARAMETER_COLUMNS[snake(name)] ?? snake(name), uuidPath ? 'uuid' : 'text', pathGym);
    return params[name];
  });
  const request = new NextRequest(`http://localhost${url}${search ? `?${search}` : ''}`, {
    method,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    headers: {
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      cookie: `${PILOT_SESSION_COOKIE}=${sessionToken(role, gym)}${route.path.startsWith(GYM_TV_DEVICE_COOKIE_PATH) ? `; ${GYM_TV_DEVICE_COOKIE}=${tvKey(gym)}` : ''}`,
      // Its own address each time, or the public routes' per-IP budget answers instead of the route.
      'x-forwarded-for': `10.${(asked >> 16) & 255}.${(asked >> 8) & 255}.${asked & 255}`,
    },
  });
  if (readBody) Object.defineProperty(request, 'json', { value: async () => readBody() });
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      handler(request, { params: Promise.resolve(params) }).then(async (response) => `${response.status} ${await response.text()}`),
      new Promise<string>((resolve) => { timer = setTimeout(() => resolve('timed out'), 10_000); }),
    ]);
  } catch (error) {
    // A throw reaches the person as a bare 500; its text is not in the answer.
    return `threw ${(error as Error).name}`;
  } finally {
    clearTimeout(timer);
  }
}

/** Starts the database, applies the schema, seeds both gyms, freezes the clock and cuts the network. */
export async function startTwoGyms(dropRule: DropRule): Promise<Client> {
  const port = await new Promise<number>((resolve, reject) => {
    const probe = net.createServer();
    probe.on('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port: free } = probe.address() as net.AddressInfo;
      probe.close(() => resolve(free));
    });
  });
  server = spawn(process.execPath, [path.join(WEB_ROOT, 'scripts/test-embedded-pg-server.mjs'), DATA_DIR, String(port)], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  server.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
  await new Promise<void>((resolve, reject) => {
    const lines = readline.createInterface({ input: server.stdout });
    lines.on('line', (line) => { if (line.includes('EMBEDDED_PG_READY')) resolve(); });
    server.once('exit', (code) => reject(new Error(`Embedded Postgres exited early (${code}). ${stderr}`)));
  });
  const connectionString = `postgres://postgres:postgres@localhost:${port}/postgres`;
  process.env.AZURE_POSTGRES_CONNECTION_STRING = connectionString;
  process.env.PPBF_POSTGRES_DISABLE_SSL = 'true';
  db = new Client({ connectionString });
  await db.connect();
  // Or rows of the same name change places while a suite compares two answers.
  await db.query('alter system set autovacuum = off');
  await db.query('select pg_reload_conf()');
  const helper = await nativeDynamicImport(pathToFileURL(path.join(WEB_ROOT, 'scripts/lib/full-schema.mjs')).href);
  await (helper.applyFullSchema as (client: Client) => Promise<unknown>)(db);
  await seedTwoGyms(dropRule);
  // A frozen clock: an answer stamped with the time of asking is otherwise never the same twice.
  jest.useFakeTimers({
    now: Date.now(),
    doNotFake: ['hrtime', 'nextTick', 'performance', 'queueMicrotask', 'setImmediate', 'clearImmediate',
      'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'],
  });
  // No route may reach outside this machine.
  jest.spyOn(global, 'fetch').mockRejectedValue(new Error('no network in this suite'));
  for (const method of ['error', 'warn', 'info', 'log'] as const) jest.spyOn(console, method).mockImplementation(() => {});
  return db;
}

export async function stopTwoGyms(): Promise<void> {
  jest.useRealTimers();
  jest.restoreAllMocks();
  await db?.end().catch(() => {});
  await new Promise<void>((resolve) => {
    const safety = setTimeout(resolve, 15_000);
    safety.unref();
    server.once('exit', () => { clearTimeout(safety); resolve(); });
    server.kill('SIGTERM');
  });
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
}
