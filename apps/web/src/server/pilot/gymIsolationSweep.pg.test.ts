// Two gyms, every read route: nothing that belongs to gym B may come back to a
// person signed in to gym A.
//
// WHY. All gyms share one set of tables, told apart only by organization_id.
// OD-2026-10-06-018 left the gym-versus-gym checks out while there was one gym
// and called them "one more step" if a second ever joined. This is that step.
//
// HOW. Embedded Postgres with the full production schema. Every pilot table
// that has an organization_id gets one row in gym A and up to twelve in gym B.
// Wherever the keys allow, the first row of each carries the SAME ids, so a
// query that forgets the gym matches both. Free text in gym B's rows is marked.
// Each GET handler is then called, as written, with real session rows: no gate,
// query or session is mocked. The
// coach and the parent belong to BOTH gyms, which is the case a second gym
// brings: signed in to A, they must not be shown their own B records either.
//
// Then gym B's records are deleted and gym A asks again. A leaked count, date
// or flag carries no mark, but it cannot survive that: every answer to A must
// be the same, byte for byte, with and without gym B's records.
//
// THE POSITIVE CONTROL IS THE POINT. A route that answers 400 leaks nothing and
// proves nothing. So each request is also made from inside gym B. A route is
// proven only when B's answer changed with those records and A's did not, and
// the proven count has a floor. The rest are not proven either way.
//
// WATCHED TO FAIL, 2026-12-28, the organization filter taken out of one query at
// a time: listFamilyInjuries, listInjuriesForAthlete, listPainReportsForAthletes,
// listParentMessages, listFamilyThreadsForStaff, listRecentCheckIns,
// listLeagueSeasons and the board's planned-season count. The first two passed
// unnoticed until rows were seeded with their columns' own defaults.
//
// BLIND SPOTS. Reads only, not writes. Proof is per route, not per query: a
// figure withheld under five people can hide one leaking count behind another.
// A route that needs storage, an outside service or an id this file cannot
// guess is not proven. platform_owner is cross-gym by design and is not swept.
// docs/current/GYM2_PLAN.md lists the routes and tables still open.
// Constraints a generic row cannot satisfy are dropped in this throwaway
// database, so this says nothing about whether the rows would be valid.
//
// Test data only. It NEVER connects to production or staging.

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

import inventory from './apiRouteInventory.json';
import { PILOT_SESSION_COOKIE } from './env';

jest.setTimeout(900_000);

const WEB_ROOT = path.resolve(__dirname, '../../..');
const DATA_DIR = path.join(os.tmpdir(), `ppbf-gym-isolation-pg-test-${process.pid}-${Date.now()}`);
const GYM_A = 'gym-a';
const GYM_B = 'gym-b';
const ATHLETE = 'ath-shared';
const MARK = 'GYMB-MARK';
/**
 * Gym B's further rows. Each takes the next allowed status and turns over one
 * more flag, so a query for "archived" or "published" rows meets some too.
 * Rows 1 to 5 are five further athletes, because board figures are withheld
 * under five people (BOARD_MINIMUM_COHORT_SIZE). Rows 6 to 11 are the SHARED
 * athlete's, because most lists are read one athlete at a time.
 */
const EXTRA_B_ROWS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const SHARED_ATHLETE_FROM = 6;

type Gym = typeof GYM_A | typeof GYM_B;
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
  // The first clip is one a coach can open; the rest are teaching footage in every state.
  'video_sessions.status': (_, extra) => (extra === 0 ? 'ready' : ['quarantined', 'infected', 'processing', 'ready'][extra % 4]),
  'video_sessions.capture_take_id': (_, extra, gym) => (extra === 0 ? null : keyValue('capture_take_id', 'uuid', gym, extra)),
};

/** Request parameters named differently from the column they are matched against. */
const PARAMETER_COLUMNS: Record<string, string> = { video_id: 'video_session_id', session_run_id: 'run_id' };

/** Ids that are numbers. Gym B's first row holds 2. */
const NUMBERED_IDS = new Set(['research_requirement_id', 'feedback_id', 'shadow_event_id', 'event_id']);

/** The part of an answer that is the time of asking, from the database's own clock. */
const TIME_OF_ASKING: Record<string, RegExp> = { '/api/pilot/shadow/medical-status': /"evaluatedAt":"[^"]*"/ };

/** Who is signed in. `accounts` differ per gym only where one login cannot belong to both. */
const PEOPLE = [
  { role: 'organization_admin', accounts: { [GYM_A]: 'admin-a', [GYM_B]: 'admin-b' } },
  { role: 'coach', accounts: { [GYM_A]: 'coach-both', [GYM_B]: 'coach-both' } },
  { role: 'parent', accounts: { [GYM_A]: 'parent-both', [GYM_B]: 'parent-both' } },
  { role: 'athlete', accounts: { [GYM_A]: 'athlete-a', [GYM_B]: 'athlete-b' } },
  { role: 'volunteer', accounts: { [GYM_A]: 'volunteer-both', [GYM_B]: 'volunteer-both' } },
  { role: 'board', accounts: { [GYM_A]: 'board-both', [GYM_B]: 'board-both' } },
] as const;

/** Routes any visitor may read for any gym. Each needs its reason. */
const PUBLIC_BY_DESIGN: Record<string, string> = {
  '/api/public/store': 'addressed per gym, signed out; the same exception organizationScope.convention.test.ts records',
};

/** Read routes this suite proves. Raise it when coverage grows; lower it only in the change that removes a route. */
const PROVEN_FLOOR = 267;

/** Athlete tables whose answers hold no text, only numbers and dates: shown to be read by emptying them alone. */
const NUMBERS_ONLY = ['sparring_symptom_reports', 'family_message_reads'];

/**
 * Young people's records that must really reach gym B's answers. Each was read
 * on 2026-12-28. If one stops, its routes can look proven on something else,
 * which is how a leak in athlete_injuries once passed.
 */
const MUST_SURFACE = [
  'athletes', 'guardian_links', 'athlete_check_ins', 'athlete_injuries', 'coach_observations', 'family_message_replies',
  'family_thread_posts', 'safety_escalations', 'shadow_chat_messages', 'shadow_near_misses', ...NUMBERS_ONLY,
];

let db: Client;
let server: ChildProcessByStdio<null, Readable, Readable>;
/** Key columns whose value is unique across the platform, so the gyms cannot share one. */
const perGymKeys = new Set<string>();
const seededTables: string[] = [];
const athleteTables: string[] = [];
/** `table.column` to the column it references, so rows join as real ones do. A row's optional link to its own table is null. */
const references = new Map<string, { table: string; column: string }>();

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;
const sessionToken = (role: string, gym: Gym) => `sweep-${role}-${gym}`;
const isKey = (name: string) => /(^|_)(id|key|code|slug|slot)$/.test(name);
/** The gym's calendar day, not UTC's: after 7 pm in Pennsylvania they differ, and "today" would find nothing. */
const gymDay = (ahead = 0) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(Date.now() + ahead));
const uuidOf = (text: string) => createHash('md5').update(text).digest('hex')
  .replace(/^(.{8})(.{4}).(.{3}).(.{3})(.{12})$/, '$1-$2-4$3-8$4-$5');

function accountFor(name: string, gym: Gym): string {
  if (/parent|guardian/.test(name)) return 'parent-both';
  if (/athlete/.test(name)) return gym === GYM_A ? 'athlete-a' : 'athlete-b';
  if (/admin/.test(name)) return gym === GYM_A ? 'admin-a' : 'admin-b';
  return 'coach-both';
}

/** The value a key column holds in `gym`; the same rule names the ids a request asks for. */
function keyValue(name: string, type: string, gym: Gym, extra = 0): string {
  if (name === 'organization_id') return gym;
  if (/account_id$|^coach_id$|^parent_id$/.test(name)) return accountFor(name, gym);
  const suffix = extra === 0 ? '' : `-${extra}`;
  if (/athlete_id$/.test(name)) return extra >= SHARED_ATHLETE_FROM ? ATHLETE : `${ATHLETE}${suffix}`;
  const text = `${perGymKeys.has(name) ? gym : 'shared'}-${name}${suffix}`;
  return type === 'uuid' ? uuidOf(text) : text;
}

function valueFor(table: string, column: Column, choices: Map<string, string[]>, gym: Gym, extra: number, flags: readonly string[]): unknown {
  const { name, type } = column;
  const words = gym === GYM_B ? `${MARK}:${table}.${name}` : `gym a ${table}.${name}`;
  const real = REAL_VALUES[`${table}.${name}`];
  if (real) return real(words, extra, gym);
  const target = references.get(`${table}.${name}`);
  if (target?.table === table && column.nullable) return null;
  if (target && name !== 'organization_id' && (type === 'uuid' || type === 'text')) {
    return target.table === 'accounts' ? accountFor(name, gym) : keyValue(target.column, type, gym, extra);
  }
  const allowed = choices.get(name);
  if (allowed && !type.startsWith('json')) {
    const live = ['active', 'approved', 'published', 'current', 'open', 'granted'].find((value) => allowed.includes(value));
    const value = extra === 0 ? live ?? allowed[0] : allowed[extra % allowed.length];
    return type.endsWith('[]') ? [value] : value;
  }
  if (type === 'uuid' || (isKey(name) && type === 'text')) return keyValue(name, type, gym, extra);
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
  // A numbered id follows the order the rows go in: gym A's first, then gym B's.
  if (/int/.test(type) && /_id$/.test(name)) return gym === GYM_A ? 1 : 2 + extra;
  if (/int|numeric|double|real/.test(type)) return 1;
  if (type === 'bytea') return Buffer.from(words);
  return null;
}

async function seedTable(table: string): Promise<void> {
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
  const rows = [[GYM_A, 0], [GYM_B, 0], ...EXTRA_B_ROWS.map((extra) => [GYM_B, extra])] as Array<[Gym, number]>;
  const flags = columns.filter((column) => column.type === 'boolean').map((column) => column.name);
  for (const [gym, extra] of rows) {
    const row = new Map(columns.map((column) => [column.name, valueFor(table, column, choices, gym, extra, flags)]));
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
          await db.query(`alter table pilot.${table} drop constraint "${constraint}"`);
        } else if (code === '23505' && extra > 0) {
          break; // One such row per gym is the rule here, and gym B has its one.
        } else if (code === '23505' && constraint) {
          // A platform-wide unique rule neither row can share: keep both rows, drop the rule.
          await db.query(`alter table pilot.${table} drop constraint if exists "${constraint}" cascade`);
          await db.query(`drop index if exists pilot."${constraint}"`);
        } else {
          throw new Error(`${table}: ${code} ${message}`);
        }
      }
    }
  }
  seededTables.push(table);
  if (columns.some(({ name }) => name === 'athlete_id' || references.get(`${table}.${name}`)?.column === 'athlete_id')) athleteTables.push(table);
}

async function seedTwoGyms(): Promise<void> {
  const { createOrganization } = await import('./auth');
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
        [createHash('sha256').update(sessionToken(role, gym)).digest('hex'), account, gym],
      );
    }
  }
  for (const [gym, extra] of [[GYM_A, 0], [GYM_B, 0], ...EXTRA_B_ROWS.filter((n) => n < SHARED_ATHLETE_FROM).map((n) => [GYM_B, n])] as Array<[Gym, number]>) {
    await db.query(
      `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status,
         emergency_contact, active_flag, coach_id, created_at, updated_at)
       values ($1, $2, $3, '2012-01-01', $3, 'active', $3, true, 'coach-both', now(), now())`,
      [gym, keyValue('athlete_id', 'text', gym, extra), gym === GYM_B ? `${MARK}:athletes.full_name` : 'Gym A athlete'],
    );
  }

  const unique = (await db.query<{ columns: string[] }>(
    `select array(select a.attname::text from unnest(i.indkey) k join pg_attribute a on a.attrelid = i.indrelid and a.attnum = k) as columns
       from pg_index i join pg_class c on c.oid = i.indrelid join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'pilot' and i.indisunique`,
  )).rows;
  for (const { columns } of unique) if (columns.length === 1) perGymKeys.add(columns[0]);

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
  for (const table of tables) await seedTable(table).catch((error: Error) => { refused.push(error.message); });
  if (refused.length > 0) throw new Error(`tables with no gym B row:\n${refused.join('\n')}`);
  await db.query(`set session_replication_role = origin`);
}

let asked = 0;
type Handler = (request: NextRequest, context: { params: Promise<Record<string, string>> }) => Promise<Response>;
type Route = { id: string; path: string; file: string };

const snake = (name: string) => name.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);

/** Every id a route reads, asked for as gym B holds it: none, the athlete alone, each alone, then all. */
function requestsFor(route: Route): string[] {
  const source = fs.readFileSync(path.join(WEB_ROOT, route.file), 'utf8');
  const names = [...new Set([...source.matchAll(/\.get\(\s*['"](\w+)['"]\s*\)/g)].map((match) => match[1]))]
    .filter((name) => isKey(snake(name)));
  const values = names.flatMap((name) => {
    const columns = [snake(name), PARAMETER_COLUMNS[snake(name)]].filter((column) => column !== undefined);
    const asked = columns.flatMap((column) => [keyValue(column, 'text', GYM_B), keyValue(column, 'uuid', GYM_B), ...(NUMBERED_IDS.has(column) ? ['2'] : [])]);
    return [...new Set(asked)].map((value) => [name, value] as const);
  });
  const athlete = names.filter((name) => /athlete/i.test(name)).map((name) => [name, ATHLETE] as const);
  const all = (pick: 0 | 1) => names.map((name) => {
    const options = values.filter(([other]) => other === name);
    return [name, (options[pick] ?? options[0])[1]] as const;
  });
  const queries = [[], athlete, ...values.map((pair) => [...athlete.filter(([name]) => name !== pair[0]), pair]), all(0), all(1)];
  return [...new Set(queries.map((pairs) => new URLSearchParams(pairs.map(([name, value]) => [name, value])).toString()))];
}

async function read(handler: Handler, route: Route, search: string, uuidPath: boolean, role: string, gym: Gym): Promise<string> {
  asked += 1;
  const params: Record<string, string> = {};
  const url = route.path.replace(/\[(\w+)\]/g, (_, name: string) => {
    params[name] = keyValue(PARAMETER_COLUMNS[snake(name)] ?? snake(name), uuidPath ? 'uuid' : 'text', GYM_B);
    return params[name];
  });
  const request = new NextRequest(`http://localhost${url}${search ? `?${search}` : ''}`, {
    headers: {
      cookie: `${PILOT_SESSION_COOKIE}=${sessionToken(role, gym)}`,
      // Its own address each time, or the public routes' per-IP budget answers instead of the route.
      'x-forwarded-for': `10.${(asked >> 16) & 255}.${(asked >> 8) & 255}.${asked & 255}`,
    },
  });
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

beforeAll(async () => {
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
  const helper = await nativeDynamicImport(pathToFileURL(path.join(WEB_ROOT, 'scripts/lib/full-schema.mjs')).href);
  await (helper.applyFullSchema as (client: Client) => Promise<unknown>)(db);
  await seedTwoGyms();
  // A frozen clock: an answer stamped with the time of asking is otherwise never the same twice.
  jest.useFakeTimers({
    now: Date.now(),
    doNotFake: ['hrtime', 'nextTick', 'performance', 'queueMicrotask', 'setImmediate', 'clearImmediate',
      'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'],
  });
  // No route may reach outside this machine.
  jest.spyOn(global, 'fetch').mockRejectedValue(new Error('no network in this suite'));
  for (const method of ['error', 'warn', 'info', 'log'] as const) jest.spyOn(console, method).mockImplementation(() => {});
});

afterAll(async () => {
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
});

type Answers = Map<string, string>;

/** Every route, request and role, answered as people signed in to `gym`. */
async function askAll(routes: readonly Route[], gym: Gym): Promise<Map<string, Answers>> {
  const byRoute = new Map<string, Answers>();
  for (const route of routes) {
    const handler = ((await import(path.join(WEB_ROOT, route.file))) as { GET: Handler }).GET;
    const answers: Answers = new Map();
    for (const search of requestsFor(route)) {
      for (const uuidPath of route.path.includes('[') ? [false, true] : [false]) {
        for (const { role } of PEOPLE) {
          const answer = await read(handler, route, search, uuidPath, role, gym);
          answers.set(`${role} ?${search}${uuidPath ? ' (uuid path)' : ''}`, answer.replace(TIME_OF_ASKING[route.path] ?? '', ''));
        }
      }
    }
    byRoute.set(route.path, answers);
  }
  return byRoute;
}

const differences = (one: Answers, two: Answers) => [...one.keys()].filter((key) => one.get(key) !== two.get(key));

/** Removes everything gym B recorded. Its organization, logins and sessions stay, so B can still ask. */
async function emptyGymB(tables: readonly string[] = [...seededTables, 'athletes']): Promise<void> {
  await db.query('set session_replication_role = replica');
  for (const table of tables) await db.query(`delete from pilot.${table} where organization_id = $1`, [GYM_B]);
  await db.query('set session_replication_role = origin');
}

describe('gym isolation: every GET route, two gyms sharing ids', () => {
  test('gym A\'s answers carry nothing of gym B\'s and do not change when gym B\'s records are gone', async () => {
    const routes: Route[] = inventory
      .filter((entry) => entry.method === 'GET' && !(entry.path in PUBLIC_BY_DESIGN))
      .map((entry) => ({ id: entry.id, path: entry.path, file: entry.id.split('#')[0] }));

    // A read may write (a "seen" stamp, a first-use default), so A is asked
    // until warm, then twice for the record: an answer that moves on its own is
    // noise, and is never counted as proof.
    await askAll(routes, GYM_A);
    await askAll(routes, GYM_B);
    const before = await askAll(routes, GYM_A);
    const again = await askAll(routes, GYM_A);
    const bFull = await askAll(routes, GYM_B);
    // Which athlete tables any answer to gym B is made of: by its marked text, or,
    // for a table of numbers and dates, by an answer that moves when it is emptied.
    const surfaced = new Set<string>();
    for (const answers of bFull.values()) {
      for (const answer of answers.values()) {
        for (const [, table] of answer.matchAll(new RegExp(`${MARK}:(\\w+)`, 'g'))) surfaced.add(table);
      }
    }
    const unread: string[] = [];
    let last = bFull;
    for (const table of athleteTables.filter((name) => !surfaced.has(name))) {
      if (!process.env.PPBF_ISOLATION_EVERY_TABLE && !NUMBERS_ONLY.includes(table)) continue;
      await emptyGymB([table]);
      const now = await askAll(routes, GYM_B);
      if (routes.some(({ path: route }) => differences(last.get(route)!, now.get(route)!).length > 0)) surfaced.add(table);
      else unread.push(table);
      last = now;
    }
    await emptyGymB();
    const after = await askAll(routes, GYM_A);
    const bEmpty = await askAll(routes, GYM_B);

    const leaks: string[] = [];
    const proven: string[] = [];
    const unproven: string[] = [];
    const noisy: string[] = [];
    for (const { path: route } of routes) {
      const unstable = new Set(differences(before.get(route)!, again.get(route)!));
      const marked = [...before.get(route)!].filter(([, answer]) => answer.includes(MARK)).map(([key]) => key);
      const moved = differences(again.get(route)!, after.get(route)!).filter((key) => !unstable.has(key));
      for (const key of new Set([...marked, ...moved])) leaks.push(`${route} as ${key}`);
      if (unstable.size > 0) noisy.push(route);
      // Proof needs a request whose answer is made of gym B's rows when B asks,
      // and whose answer to A held still while those rows went away.
      const sensitive = differences(bFull.get(route)!, bEmpty.get(route)!).filter((key) => !unstable.has(key));
      if (marked.length + moved.length === 0) (sensitive.length > 0 ? proven : unproven).push(route);
    }

    if (process.env.PPBF_ISOLATION_REPORT) {
      fs.writeFileSync(process.env.PPBF_ISOLATION_REPORT, JSON.stringify({ seededTables, leaks, proven, unproven, noisy, surfaced: [...surfaced].sort(), athleteTables, unread }, null, 1));
    }
    expect(leaks).toEqual([]);
    expect(MUST_SURFACE.filter((table) => !surfaced.has(table))).toEqual([]);
    expect(proven.length).toBeGreaterThanOrEqual(PROVEN_FLOOR);
  });
});
