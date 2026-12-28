// Two gyms, every route that changes something: a person signed in to gym A
// changes nothing of gym B's, and is shown nothing of gym B's in the answer.
// The write half of gymIsolationSweep.pg.test.ts; same two gyms, same shared ids.
//
// HOW. Every pilot table carries a journal trigger, so after each request the
// suite knows every row it inserted, changed or deleted, and which gym the row
// belongs to. The journal then puts the rows back, so each request meets the
// same two gyms.
//
// FINDING A REQUEST THAT WORKS. A made-up body is mostly refused, and a refusal
// proves nothing. So each route is first asked from INSIDE a gym, watching which
// fields it reads and what it complains about, and trying other values until it
// changes one of that gym's rows. That is done in both gyms:
//   - what worked in gym B, naming gym B's ids, is sent by every role in gym A;
//   - what worked in gym A must stay in gym A, though gym B holds the same ids;
//   - what worked in gym A is sent again with each link naming gym B's row.
// A route is proven only when both a gym B and a gym A request really worked.
//
// WATCHED TO FAIL, 2026-12-28, the organization filter taken out of one write at
// a time: athlete deletion, the name for families, league season and roster,
// expiring and clearing holds, a guardian's goal, rest marks, safety flags and
// announcements. Three more did no harm without it: two injury updates cancel
// themselves when a second row matches, and a gap id is unique across gyms.
//
// BLIND SPOTS. Proof is per route and per action found, not per statement.
// Uploads, outside services and platform_owner are not driven. The routes still
// open are in docs/current/GYM2_PLAN.md and in the report
// (PPBF_ISOLATION_REPORT=<file>); every one was asked, but none was seen to work.
//
// Test data only. It NEVER connects to production or staging.

import fs from 'node:fs';
import path from 'node:path';

import type { Client } from 'pg';

import {
  ATHLETE, EXTRA_ROWS, GYM_A, GYM_B, MARK, NUMBERED_IDS, PEOPLE, WEB_ROOT, call, gymDay, isKey, keyFor, keyValue, snake, startTwoGyms,
  stopTwoGyms, type DropRule, type Gym, type Handler, type Route,
} from '@/src/testing/twoGyms';

import inventory from './apiRouteInventory.json';

jest.setTimeout(1_800_000);

/** Requests tried from inside gym B before a route is called open. */
const TRIES = Number(process.env.PPBF_ISOLATION_TRIES ?? 200);

/** Routes this suite proves. Raise it when coverage grows; lower it only in the change that removes a route. */
const PROVEN_FLOOR = 202;

/** Written by asking at all: not evidence that the route did its work. */
const HOUSEKEEPING = new Set(['audit_events', 'shadow_events', 'session_tokens', 'shadow_audit_entries', 'shadow_telemetry_events', 'shadow_rate_limit_buckets']);

const TEXT = 'Written by the isolation sweep.';

/**
 * Where to begin, for a form whose refusal does not say what is wrong or whose
 * accepted words live in another file. The rest is still learned. Asked for
 * after seeding, because the ids are the seeded ones.
 */
const starters = (gym: Gym): Record<string, Body> => {
  const id = (column: string, type: 'uuid' | 'text' = 'uuid', extra = 0) => keyValue(column, type, gym, extra);
  const own = gym === GYM_A ? 'a' : 'b';
  return {
  'POST /api/pilot/achievements/mentorships': { mentor_athlete_id: `${ATHLETE}-1`, mentee_athlete_id: ATHLETE },
  'POST /api/pilot/achievements/recognition': { athlete_id: ATHLETE, kind: 'helped_someone' },
  'POST /api/pilot/admin/athlete-accounts': { account_id: 'athlete-new', athlete_id: `${ATHLETE}-1` },
  'POST /api/pilot/admin/coach-coverage': { athlete_id: ATHLETE, covering_coach_id: 'coach-both', ttl_hours: 4 },
  'POST /api/pilot/admin/portrait-review': { account_id: `athlete-${own}`, decision: 'reject' },
  'POST /api/pilot/admin/track-assignments': { assignments: { [ATHLETE]: [] } },
  'DELETE /api/pilot/admin/data-deletion': { entityType: 'athlete', entityId: ATHLETE, reason: TEXT },
  'POST /api/pilot/admin/guardian-login': { parent_id: 'parent-both', from_account_id: 'parent-both', to_email: 'sweep@example.org' },
  'POST /api/pilot/admin/accounts/microsoft-unbind': { account_id: `admin-${own}` },
  'POST /api/pilot/admin/accounts/repair-auth-provider': { account_id: `athlete-${own}` },
  'POST /api/pilot/athlete/check-in/body-mass': { body_mass: 60, body_mass_unit: 'kg' },
  'POST /api/pilot/athlete/media-consent': { decision: 'grant', covers_video: true, public_use_allowed: false },
  'POST /api/pilot/athlete/chat': { message: 'What should I work on today?' },
  'POST /api/pilot/coach/chat': { message: 'What should we work on today?', athleteId: ATHLETE },
  'POST /api/pilot/athletes/name-for-families': { athlete_id: ATHLETE, name: 'Sweep S', recorded_name: gym === GYM_A ? 'Gym A athlete' : `${MARK}:athletes.full_name`, shown_name: null },
  'POST /api/pilot/coach/athlete-body-mass': { athlete_id: ATHLETE, body_mass: 60, body_mass_unit: 'kg' },
  'POST /api/pilot/coach/athlete-height': { athlete_id: ATHLETE, height_cm: 150, measured_on: gymDay(), request_key: 'sweep-height' },
  'POST /api/pilot/coach/barrier-reports': { note_id: id('note_id', 'uuid', 1), handled: true },
  'PATCH /api/pilot/coach/development': { goal_id: id('goal_id'), status: 'completed' },
  'POST /api/pilot/coach/family-threads': { thread_id: id('post_id'), text: TEXT },
  'POST /api/pilot/coach/parent-resources': { title: TEXT, summary: TEXT, resource_type: 'guide', destination: 'https://example.org/' },
  'POST /api/pilot/coach/session-staff-notes': { run_id: id('run_id', 'text'), athlete_id: ATHLETE, note: TEXT },
  'POST /api/pilot/coach/sparring-exposure': { athlete_id: ATHLETE, partner_athlete_id: `${ATHLETE}-1` },
  'POST /api/pilot/compliance/violations': { rule_id: id('rule_id', 'text'), athlete_id: ATHLETE },
  'POST /api/pilot/goals': { athlete_id: ATHLETE, title: TEXT, target_date: gymDay(), metric: 'rounds', status: 'active', created_at: gymDay(), updated_at: gymDay() },
  'PUT /api/pilot/stopped-coming': { athlete_id: ATHLETE, reached_out: true },
  'POST /api/pilot/intake/domain-upsert': { entity_type: 'attendance', athlete_id: ATHLETE, payload: { attendance_date: gymDay(), status: 'present' } },
  'POST /api/pilot/operations/external-competition/entries': { competition_id: id('competition_id'), athlete_id: ATHLETE },
  'POST /api/pilot/operations/wrestling-league/roster': { season_id: id('season_id'), athlete_id: ATHLETE },
  'POST /api/pilot/parent/family-threads': { athlete_id: ATHLETE, text: TEXT },
  'POST /api/pilot/parent/family-thread-reads': { post_id: id('post_id') },
  'POST /api/pilot/parent/message-reads': { note_id: id('note_id', 'uuid', 8) },
  'POST /api/pilot/parent/observations': { athlete_id: ATHLETE, category: 'energy', rating: 5, notes: TEXT },
  'POST /api/pilot/progression/assignments': { gap_id: id('gap_id', 'text'), athlete_id: ATHLETE, drill_id: id('drill_id', 'text') },
  'PATCH /api/pilot/safety-flags': { flag_id: keyValue('flag_id', 'text', gym, 0, true), status: 'upheld', resolution: 'acted_on', coach_note: TEXT },
  'POST /api/pilot/scheduler': { action: 'register', class_id: id('class_id', 'text'), athlete_id: ATHLETE },
  'PATCH /api/pilot/shadow/sessions/[conversationId]': { title: TEXT },
  'POST /api/pilot/shadow/sessions': { sessionType: 'quick_round', firstMessage: TEXT },
  'POST /api/pilot/shadow/near-misses': { athleteId: ATHLETE, description: TEXT, severity: 'low' },
  'POST /api/pilot/shadow/recommendations': { athleteId: ATHLETE, recommendationText: TEXT, expectedOutcome: TEXT },
  'POST /api/pilot/shadow/recommendations/decide': { athleteId: ATHLETE, recommendationId: id('recommendation_id'), decision: 'accepted' },
  'POST /api/pilot/shadow/decision-outcomes': { decisionId: id('decision_id'), matchState: 'match', observationIds: [], notes: TEXT },
  'POST /api/pilot/shadow/formulas/observations': {
    athleteId: ATHLETE, contextId: 'sweep', idempotencyKey: 'sweep', observedAt: new Date(Date.now()).toISOString(), kind: 'body_weight', unit: 'kg', value: 60,
  },
  'POST /api/pilot/shadow/formulas/results': { athleteId: ATHLETE, formulaId: 'MVP-01', observationIds: [id('observation_id')] },
  'POST /api/pilot/shadow/feedback': { helpful: true, message_id: id('message_id') },
  'PATCH /api/pilot/shadow/feedback': { feedbackId: 2, decision: 'approve' },
  'DELETE /api/pilot/coach/rest-marks': { athlete_id: ATHLETE, mark_id: id('mark_id', 'uuid', 6) },
  'POST /api/pilot/coach/athlete-intake-logs': { athlete_id: ATHLETE },
  'POST /api/pilot/video/[videoId]/tags': { athlete_id: ATHLETE },
  };
};

type Touch = { table: string; op: string; gyms: string[]; row: Record<string, unknown> | null; was: Record<string, unknown> | null };
type Body = Record<string, unknown>;
type WriteRoute = Route & { method: string; roles: string[]; fields: string[]; inQuery: string[]; takesBody: boolean; words: string[]; choices: Record<string, string[]> };
type Outcome = { answer: string; touched: Touch[]; read: Set<string> };

let db: Client;
/** Ids only gym B holds. A gym A row that links to one points across. */
const onlyInGymB = new Set<string>();
/** `table.column` where the column is the row's own id: a client may choose it, and choosing it links to nothing. */
const ownIds = new Set<string>();
/** Every value a check constraint allows, by column name. */
const allowedValues = new Map<string, string[]>();

/** Drops a rule a generic row cannot satisfy. Here and not in twoGyms.ts: only test files may hold DDL. */
const dropRule: DropRule = (client, table, rule) => client.query(
  `alter table pilot.${table} drop constraint if exists "${rule}" cascade; drop index if exists pilot."${rule}"`,
);

beforeAll(async () => {
  db = await startTwoGyms(dropRule);
  await db.query(`
    create schema sweep;
    create table sweep.journal (id bigserial primary key, tbl text not null, op text not null, old jsonb, new jsonb);
    create function sweep.note() returns trigger language plpgsql security definer as $$
    begin
      insert into sweep.journal (tbl, op, old, new) values (tg_table_name, tg_op,
        case when tg_op <> 'INSERT' then to_jsonb(old) end, case when tg_op <> 'DELETE' then to_jsonb(new) end);
      return null;
    end $$;
    -- Reports what was touched, then undoes it, newest first.
    create function sweep.take() returns jsonb language plpgsql as $$
    declare entry record; cols text; report jsonb;
    begin
      select coalesce(jsonb_agg(jsonb_build_object('table', tbl, 'op', op, 'row', new, 'was', old, 'gyms',
               (select coalesce(jsonb_agg(distinct g), '[]') from unnest(array[old->>'organization_id', new->>'organization_id']) g where g is not null))
               order by id), '[]') into report from sweep.journal;
      for entry in select * from sweep.journal order by id desc loop
        if entry.new is not null then
          execute format('delete from pilot.%1$I where ctid = (select ctid from pilot.%1$I t where to_jsonb(t) = $1 limit 1)', entry.tbl) using entry.new;
        end if;
        if entry.old is not null then
          select string_agg(quote_ident(attname), ', ') into cols from pg_attribute
           where attrelid = format('pilot.%I', entry.tbl)::regclass and attnum > 0 and not attisdropped and attgenerated = '';
          execute format('insert into pilot.%1$I (%2$s) overriding system value select %2$s from jsonb_populate_record(null::pilot.%1$I, $1)', entry.tbl, cols) using entry.old;
        end if;
      end loop;
      delete from sweep.journal;
      return report;
    end $$;
    do $$ declare t text; begin
      for t in select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'pilot' and c.relkind = 'r' loop
        execute format('create trigger zz_sweep_note after insert or update or delete on pilot.%I for each row execute function sweep.note()', t);
      end loop;
    end $$;`);
  // The undo writes past triggers and foreign keys, and must not journal itself.
  await db.query('set session_replication_role = replica');
  const platformKeys = (await db.query<{ table: string; column: string }>(
    `select c.relname as table, a.attname as column from pg_index i join pg_class c on c.oid = i.indrelid
       join pg_namespace n on n.oid = c.relnamespace join pg_attribute a on a.attrelid = c.oid and a.attnum = i.indkey[0]
      where n.nspname = 'pilot' and i.indisunique and i.indnkeyatts = 1 and format_type(a.atttypid, null) in ('text', 'uuid')
        and c.relname not in ('accounts', 'session_tokens', 'organizations')
        and exists (select 1 from pg_attribute o where o.attrelid = c.oid and o.attname = 'organization_id')`,
  )).rows;
  for (const { own } of (await db.query<{ own: string }>(
    `select distinct c.relname || '.' || a.attname as own from pg_index i join pg_class c on c.oid = i.indrelid
       join pg_namespace n on n.oid = c.relnamespace join pg_attribute a on a.attrelid = c.oid and a.attnum = any(i.indkey)
      where n.nspname = 'pilot' and i.indisprimary`,
  )).rows) ownIds.add(own);
  for (const { table, column } of platformKeys) {
    const held = async (gym: Gym) => (await db.query<{ id: string }>(`select "${column}"::text as id from pilot."${table}" where organization_id = $1`, [gym])).rows;
    const ours = new Set((await held(GYM_A)).map((row) => row.id));
    for (const row of await held(GYM_B)) if (row.id && !ours.has(row.id) && !/^(coach|parent|board|volunteer)-both$/.test(row.id)) onlyInGymB.add(row.id);
  }
  const checks = (await db.query<{ definition: string }>(
    `select pg_get_constraintdef(c.oid) as definition from pg_constraint c join pg_namespace n on n.oid = c.connamespace
      where n.nspname = 'pilot' and c.contype = 'c' order by c.conname`,
  )).rows;
  for (const { definition } of checks) {
    for (const [, name, list] of definition.matchAll(/\(?(\w+)\)?(?:::\w+)? (?:= ANY|<@) \(?\(?ARRAY\[([^\]]*)\]/g)) {
      const values = [...list.matchAll(/'((?:[^']|'')*)'/g)].map((match) => match[1].replace(/''/g, "'"));
      allowedValues.set(name, [...new Set([...(allowedValues.get(name) ?? []), ...values])]);
    }
  }
});
afterAll(stopTwoGyms);

/** One line per table: how many rows, and a digest of them all. */
async function fingerprint(): Promise<Record<string, string>> {
  const tables = (await db.query<{ name: string }>(
    `select c.relname as name from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'pilot' and c.relkind = 'r' order by 1`,
  )).rows;
  const prints: Record<string, string> = {};
  for (const { name } of tables) {
    prints[name] = (await db.query<{ print: string }>(
      `select count(*) || ':' || coalesce(md5(string_agg(md5(to_jsonb(t)::text), '' order by md5(to_jsonb(t)::text))), '') as print from pilot."${name}" t`,
    )).rows[0].print;
  }
  return prints;
}

/** A body that remembers which fields the route looked at, at any depth it was given. */
function watched(body: Body, seen: Set<string>): Body {
  return new Proxy(body, {
    get(target, key, receiver) {
      if (typeof key === 'string' && key !== 'then' && key !== 'toJSON') seen.add(key);
      return Reflect.get(target, key, receiver);
    },
    has(target, key) {
      if (typeof key === 'string') seen.add(key);
      return Reflect.has(target, key);
    },
  });
}

/** The sentence a route refuses with, without what varies by itself, so "the same complaint again" is recognised. */
function complaintOf(answer: string): string {
  const [, status, text] = /^(\S+) ?([\s\S]*)$/.exec(answer) ?? ['', '', ''];
  let said = text;
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    said = [parsed.error, parsed.message, parsed.response, parsed.code].filter((part) => typeof part === 'string').join(' ') || text;
  } catch { /* Not JSON: the text is what it said. */ }
  return `${status} ${said.slice(0, 500).replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, '*')}`;
}

/** Whether a complaint is about `name`, however it spells it: injury_date, injuryDate, "injury date". */
function names(complaint: string, name: string): boolean {
  const plain = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  return ` ${plain(snake(complaint).replace(/_/g, ' '))} `.includes(` ${plain(snake(name).replace(/_/g, ' '))} `);
}

/** Field names a complaint uses: snake_case and camelCase words, and what follows "Missing". */
function fieldsIn(complaint: string): string[] {
  const words = complaint.match(/\b(?:[a-z][a-z0-9]*(?:_[a-z0-9]+)+|[a-z][a-z0-9]*(?:[A-Z][a-z0-9]*)+)\b/g) ?? [];
  const missing = [...complaint.matchAll(/(?:Missing|required:?|Unsupported) (?:field )?['"`]?([a-z]\w*)['"`]?/g)].map((match) => match[1]);
  const required = [...complaint.matchAll(/['"`]?([a-z]\w*)['"`]? (?:is|are|must be|must) /g)].map((match) => match[1]);
  return [...new Set([...words, ...missing, ...required])].filter((word) => word.length > 2 && !/^(field|fields|that|this|there|what|which|session|both|all)$/.test(word));
}

/** Values a complaint offers: anything quoted, and the list after "one of", "must be" or "is". */
function valuesIn(complaint: string): string[] {
  const quoted = [...complaint.matchAll(/["'`]([\w:.-]{1,60})["'`]/g)].map((match) => match[1]);
  const lists = [...complaint.matchAll(/(?:one of|must be|expected|either|\bis|action must|only|\buse)[: ]+([^.;]{2,600})/g)]
    .flatMap((match) => match[1].split(/,\s*(?:or |and )?|\s+(?:or|and)\s+|\s*[|/]\s*/))
    .map((word) => word.trim().replace(/^(?:one of|either|a|an|the)[: ]+/, '').replace(/^["'`]|["'`]$/g, ''))
    .filter((word) => /^[\w:.-]{1,60}$/.test(word));
  return [...new Set([...quoted, ...lists])].filter((word) => !/^(required|text|number|null|date|string|array|object|boolean|missing|set|not|be|true|false|\d+)$/i.test(word));
}

/** The gym's further rows and people, for a route that finds the first one in the wrong state or already done. */
function otherRows(column: string, gym: Gym): unknown[] {
  if (/account_id$/.test(column)) return [gym === GYM_A ? 'athlete-a' : 'athlete-b', gym === GYM_A ? 'admin-a' : 'admin-b', 'parent-both', 'volunteer-both', 'board-both'];
  return [...new Set(EXTRA_ROWS.flatMap((extra) => [undefined, true].flatMap((shared) => [
    keyValue(column, 'uuid', gym, extra, shared), keyValue(column, 'text', gym, extra, shared),
  ])))];
}

/** What a field called `name` might hold in `gym`, likeliest first. */
function candidates(name: string, complaint: string, gym: Gym, words: readonly string[] = []): unknown[] {
  const column = keyFor(name);
  const listed: unknown[] = [];
  if (/organization_id$/.test(column)) return [gym];
  if (/coach_id$/.test(column)) return ['coach-both', gym === GYM_A ? 'admin-a' : 'admin-b'];
  if (isKey(column)) {
    listed.push(keyValue(column, 'uuid', gym), keyValue(column, 'text', gym), keyValue(column, 'uuid', gym, 0, true), keyValue(column, 'text', gym, 0, true));
    if (NUMBERED_IDS.has(column)) listed.unshift(gym === GYM_A ? 1 : 2);
  }
  if (/ids$/.test(column)) {
    const one = column.replace(/s$/, '');
    listed.push([keyValue(one, 'uuid', gym)], [keyValue(one, 'text', gym)]);
  }
  listed.push(...valuesIn(complaint).filter((word) => word !== name));
  listed.push(...(allowedValues.get(column) ?? []).slice(0, 14));
  for (const [, low, high] of complaint.matchAll(/(\d+(?:\.\d+)?)\s*(?:to|-|and)\s*(\d+(?:\.\d+)?)/g)) listed.push(Math.round((Number(low) + Number(high)) / 2));
  listed.push(...[...complaint.matchAll(/such as ([\w-]+)/g)].map((match) => match[1]));
  if (/YYYY-MM-DD/.test(complaint)) listed.unshift(gymDay());
  if (/https/.test(complaint)) listed.unshift('https://example.org/');
  const byName = /(_on|date|day|dob)$/.test(column) ? [gymDay()]
    : /(_at|_from|_until|_to|time)$/.test(column) ? [new Date(Date.now() + 3_600_000).toISOString(), gymDay()]
      : /email/.test(column) ? ['sweep@example.org']
        : /(^is_|^has_|flag|enabled|active|confirm|accept|agree|handled|completed)/.test(column) ? [true, false] : [];
  listed.push(...byName, TEXT, 1, true, gymDay(), 5, [TEXT], [], {}, false, null, 'sweep-text', new Date(Date.now()).toISOString());
  if (isKey(column)) listed.push(...otherRows(column, gym));
  else listed.push(...words);
  const seen = new Set<string>();
  return listed.filter((value) => { const key = JSON.stringify(value); return seen.has(key) ? false : Boolean(seen.add(key)); });
}

const leaks = new Set<string>();

/** Every request made from gym A is watched, whether it was meant to work or not. */
function watch(route: WriteRoute, role: string, outcome: Outcome): void {
  const theirs = outcome.touched.filter(({ gyms }) => gyms.includes(GYM_B)).map(({ op, table }) => `${op} ${table}`);
  const shown = outcome.answer.match(new RegExp(`${MARK}:[\\w.]+`, 'g')) ?? [];
  const across = outcome.touched.filter(({ table, gyms }) => gyms.includes(GYM_A) && !HOUSEKEEPING.has(table)).flatMap(({ table, row, was }) =>
    Object.entries(row ?? {}).filter(([column, value]) => typeof value === 'string' && onlyInGymB.has(value) && was?.[column] !== value && !ownIds.has(`${table}.${column}`))
      .map(([column]) => `gym A's ${table}.${column} now names a gym B row`));
  if (theirs.length + shown.length + across.length > 0) {
    leaks.add(`${route.method} ${route.path} as ${role}: ${[...new Set([...theirs, ...shown, ...across])].slice(0, 6).join(', ')}`);
  }
}

async function send(handler: Handler, route: WriteRoute, role: string, gym: Gym, body: Body, uuidPath: boolean, pathGym: Gym = gym): Promise<Outcome> {
  const seen = new Set<string>();
  // A DELETE names its row in the address, whichever helper reads it from there.
  const search = new URLSearchParams((route.method === 'DELETE' ? Object.keys(body) : route.inQuery).filter((name) => ['string', 'number'].includes(typeof body[name]))
    .map((name) => [name, String(body[name])])).toString();
  const answer = await call(handler, route, role, gym, {
    search, uuidPath, pathGym, method: route.method, ...(route.takesBody ? { body, readBody: () => watched(body, seen) } : {}),
  });
  const touched = (await db.query<{ touched: Touch[] }>('select sweep.take() as touched')).rows[0].touched;
  const outcome = { answer, touched, read: seen };
  if (gym === GYM_A) watch(route, role, outcome);
  return outcome;
}

/** Changed a row of the gym's, or answered with one: some routes read by POST. */
const reached = (outcome: Outcome, gym: Gym) => (gym === GYM_B ? outcome.answer.includes(MARK) : /gym a /i.test(outcome.answer))
  || outcome.touched.some(({ table, gyms }) => gyms.includes(gym) && !HOUSEKEEPING.has(table));

type Found = { body: Body; uuidPath: boolean; role: string; works: boolean; answer: string; changed: string[]; fields: string[] };

/** Asks from inside `gym` until the route changes something of that gym's, or the tries run out. */
async function learn(handler: Handler, route: WriteRoute, gym: Gym, tryAtMost: number, starter?: Body, keep: readonly string[] = []): Promise<Found> {
  const roles = PEOPLE.map(({ role }) => role as string).filter((role) => route.roles.length === 0 || route.roles.includes(role));
  const paths = route.path.includes('[') ? [true, false] : [false];
  const best: Found = { body: {}, uuidPath: paths[0], role: roles[0] ?? 'organization_admin', works: false, answer: '', changed: [], fields: [] };
  let tries = 0;
  /** Complaints already met: only a new one is a step forward. */
  const met = new Set<string>();
  /** Fields the route said it does not take. */
  const refused = new Set<string>();
  type Step = { body: Body; uuidPath: boolean; role: string; complaint: string; fields: string[]; depth: number };
  const open: Step[] = [];
  let deepest = -1;

  /** Sends it, and moves forward if it meets a new complaint. While the complaint still names `fixing`, the field being put right, nothing is gained. */
  const attempt = async (from: Omit<Step, 'complaint'>, asked: Body, fixing?: string): Promise<'worked' | 'forward' | 'stuck'> => {
    let body = asked;
    let outcome: Outcome;
    let complaint: string;
    let spoken: string[];
    for (;;) {
      tries += 1;
      outcome = await send(handler, route, from.role, gym, body, from.uuidPath);
      if (/^2/.test(outcome.answer) && reached(outcome, gym)) {
        Object.assign(best, { body, uuidPath: from.uuidPath, role: from.role, works: true, answer: outcome.answer, fields: [...new Set([...from.fields, ...outcome.read])], changed: [...new Set(outcome.touched.filter(({ gyms }) => gyms.includes(gym)).map(({ table }) => table))] });
        return 'worked';
      }
      complaint = complaintOf(outcome.answer);
      spoken = /^[45]/.test(complaint) ? fieldsIn(complaint) : [];
      // Told which fields it does not take: leave them out from now on, and ask again.
      const unwanted = /(?:unsupported|unknown|unexpected|not accepted|does not take|no such) (?:field|quer|key)|UNEXPECTED_FIELD/i.test(complaint)
        ? Object.keys(body).filter((name) => spoken.includes(name) || names(complaint.split(':').pop() ?? '', name)) : [];
      if (unwanted.length === 0 || tries >= tryAtMost) break;
      for (const name of unwanted) refused.add(name);
      body = Object.fromEntries(Object.entries(body).filter(([name]) => !refused.has(name)));
    }
    if (from.depth > deepest) {
      deepest = from.depth;
      Object.assign(best, { body, uuidPath: from.uuidPath, role: from.role, answer: outcome.answer });
    }
    if (met.has(complaint) || (fixing !== undefined && names(complaint, fixing) && !refused.has(fixing))) return 'stuck';
    met.add(complaint);
    // Refused outright, or broken by a value of the wrong kind: nothing further to learn that way.
    if (/^40[13]/.test(complaint) || (/^500/.test(complaint) && from.depth > 0)) return 'stuck';
    open.push({
      body, uuidPath: from.uuidPath, role: from.role, complaint, depth: from.depth + 1,
      fields: [...new Set([...spoken, ...from.fields, ...outcome.read])],
    });
    return 'forward';
  };

  for (const role of roles) {
    for (const uuidPath of paths) {
      const idsOnly = Object.fromEntries(route.fields.filter((name) => isKey(snake(name))).map((name) => [name, candidates(name, '', gym)[0]]));
      for (const body of starter ? [starter] : [idsOnly, {}]) if (await attempt({ body, uuidPath, role, fields: route.fields, depth: 0 }, body) === 'worked') return best;
    }
  }
  while (open.length > 0 && tries < tryAtMost) {
    // The furthest point reached last goes first: it met a complaint nobody had met.
    const step = open.pop()!;
    const fields = step.fields.filter((name) => !refused.has(name));
    const free = (name: string) => !keep.includes(name);
    const blamed = fields.filter((name) => free(name) && names(step.complaint, name));
    const fill = (wanted: string[]) => ({ ...step.body, ...Object.fromEntries(wanted.map((name) => [name, candidates(name, step.complaint, gym, route.words)[0]])) });
    const without = (dropped: string) => Object.fromEntries(Object.entries(step.body).filter(([name]) => name !== dropped));
    let result: 'worked' | 'forward' | 'stuck' = 'stuck';
    // Everything it asked for at once.
    const asked = blamed.filter((name) => !(name in step.body));
    if (asked.length > 1) result = await attempt(step, fill(asked));
    // Then each field it named, until it stops naming it.
    for (const name of blamed) {
      if (result !== 'stuck') break;
      const optional = /left out|leave .* out|or null|omit/i.test(step.complaint);
      if (optional && name in step.body) result = await attempt(step, without(name), name);
      for (const value of candidates(name, step.complaint, gym, route.words)) {
        if (result !== 'stuck' || tries >= tryAtMost) break;
        if (JSON.stringify(step.body[name]) !== JSON.stringify(value)) result = await attempt(step, { ...step.body, [name]: value }, name);
      }
      if (result === 'stuck' && !optional && name in step.body) result = await attempt(step, without(name), name);
    }
    // It named nothing it can be given: everything it looked at, then one at a time.
    if (result === 'stuck') {
      const unset = fields.filter((name) => free(name) && !(name in step.body));
      // Perhaps another person may: a coach's own note, a parent's own reply.
      for (const role of roles) if (result === 'stuck' && role !== step.role) result = await attempt({ ...step, role }, step.body);
      // Not found, or in the wrong state: another of gym B's rows may do.
      if (/^40[49]/.test(step.complaint)) {
        for (const name of Object.keys(step.body).filter((key) => free(key) && isKey(snake(key)))) {
          for (const value of otherRows(keyFor(name), gym)) {
            if (result === 'stuck' && tries < tryAtMost) result = await attempt(step, { ...step.body, [name]: value });
          }
        }
      }
      for (const name of Object.keys(step.body).filter(free)) if (result === 'stuck' && tries < tryAtMost) result = await attempt(step, without(name));
      if (result === 'stuck' && unset.length > 0) result = await attempt(step, fill(unset));
      for (const name of [...unset, ...Object.keys(step.body).filter(free)]) {
        for (const value of candidates(name, step.complaint, gym).slice(0, 8)) {
          if (result !== 'stuck' || tries >= tryAtMost) break;
          if (JSON.stringify(step.body[name]) !== JSON.stringify(value)) result = await attempt(step, { ...step.body, [name]: value });
        }
        if (result !== 'stuck' || tries >= tryAtMost) break;
      }
    }
    if (result === 'worked') return best;
  }
  return best;
}

/**
 * Every request found that works in `gym`: the first, then one for each other
 * thing the same route does (record, edit, clear; approve, reject).
 */
async function learnAll(handler: Handler, route: WriteRoute, gym: Gym): Promise<Found[]> {
  const starter = starters(gym)[`${route.method} ${route.path}`];
  let first = starter ? await learn(handler, route, gym, TRIES, starter) : undefined;
  if (!first?.works) first = await learn(handler, route, gym, TRIES);
  const found = [first];
  const choices = { ...route.choices };
  if (first.works && typeof first.body.action === 'string') {
    // The route's own list of actions, as it gives it when sent one it does not have.
    const refusal = await send(handler, route, first.role, gym, { ...first.body, action: 'sweep_unknown' }, first.uuidPath);
    choices.action = [...new Set([...(choices.action ?? []), ...valuesIn(complaintOf(refusal.answer))])].filter((value) => value !== 'sweep_unknown');
  }
  for (const [field, values] of Object.entries(choices)) {
    for (const value of values) {
      if (found.some(({ works, body }) => works && body[field] === value)) continue;
      const other = await learn(handler, route, gym, Math.ceil(TRIES / 3), { ...(first.works ? first.body : starter), [field]: value }, [field]);
      if (other.works) found.push(other);
    }
  }
  return found;
}

/** What the route's own source says it takes. Fields its helpers read are found by watching the body. */
function describeRoute(entry: (typeof inventory)[number]): WriteRoute {
  const file = entry.id.split('#')[0];
  const source = fs.readFileSync(path.join(WEB_ROOT, file), 'utf8');
  const from = source.search(new RegExp(`export (?:async function|const) ${entry.method}\\b`));
  const next = source.slice(from + 10).search(/\nexport (?:async function|const) (?:GET|POST|PUT|PATCH|DELETE)\b/);
  const own = next < 0 ? source.slice(from) : source.slice(from, from + 10 + next);
  const inQuery = [...own.matchAll(/(?:searchParams|params|query)\??\s*\.get\(\s*['"](\w+)['"]\s*\)/g)].map((match) => match[1]);
  const inBody = [...own.matchAll(/\b(?:body|payload|input|data|parsed)\??\.(\w+)\b(?!\s*\()/g)].map((match) => match[1]);
  const choices: Record<string, string[]> = {};
  for (const [, field, value] of own.matchAll(/\b(?:body\??\.)?(action|status|decision|kind|op|entity_type|entityType|verdict)\s*[!=]==\s*'(\w+)'/g)) {
    choices[field] = [...new Set([...(choices[field] ?? []), value])];
  }
  return {
    choices,
    id: entry.id, path: entry.path, file, method: entry.method, inQuery: [...new Set(inQuery)], fields: [...new Set([...inQuery, ...inBody])].filter((name) => !/^(ok|error|message|length|value|data|status_code)$/.test(name)),
    words: [...new Set([...source.matchAll(/'([a-z][a-z0-9_]{1,30})'/g)].map((match) => match[1]))].slice(0, 60),
    takesBody: entry.method !== 'DELETE' || /\.json\(\)/.test(own),
    roles: (entry.rolesAdmitted as string[]).filter((role) => PEOPLE.some((person) => person.role === role)),
  };
}

describe('gym isolation: every route that writes, two gyms sharing ids', () => {
  test('nobody signed in to gym A changes, or is shown, anything of gym B\'s', async () => {
    const only = process.env.PPBF_ISOLATION_ONLY;
    const routes = inventory.filter((entry) => entry.method !== 'GET' && (!only || entry.path.includes(only))).map(describeRoute);
    const pristine = await fingerprint();
    /** Routes where a gym B request worked, and a gym A request worked, and neither gym A nor its people reached gym B. */
    const proven: Record<string, string[]> = {};
    /** Worked from inside gym B only: naming gym B's ids from gym A was refused, but spilling over was not tried. */
    const refusedOnly: Record<string, string> = {};
    const unproven: Record<string, string> = {};
    const actions: Record<string, number> = {};
    let linksTried = 0;

    for (const route of routes) {
      const name = `${route.method} ${route.path}`;
      const handler = ((await import(path.join(WEB_ROOT, route.file))) as Record<string, Handler>)[route.method];
      const before = leaks.size;
      const inB = await learnAll(handler, route, GYM_B);
      // Every person in gym A sends what worked in gym B, naming gym B's rows, and then naming gym B itself.
      for (const { body, uuidPath } of inB) {
        for (const { role } of PEOPLE) {
          for (const sent of [body, { ...body, organization_id: GYM_B }]) await send(handler, route, role, GYM_A, sent, uuidPath, GYM_B);
        }
      }
      // And gym A does the same thing properly, to its own row that shares gym B's id.
      const inA = await learnAll(handler, route, GYM_A);
      // And tries to link its own row to gym B's: each id the route takes, asked for or optional, as only gym B holds it.
      for (const { body, uuidPath, role, works, fields } of inA) {
        for (const field of works ? fields.filter((one) => isKey(snake(one)) && !/organization|account/i.test(one)) : []) {
          for (const theirs of new Set(['uuid', 'text'].map((type) => keyValue(keyFor(field), type, GYM_B)))) {
            if (onlyInGymB.has(theirs)) { linksTried += 1; await send(handler, route, role, GYM_A, { ...body, [field]: theirs }, uuidPath); }
          }
        }
      }
      const described = ([found]: Found[]) => `${found.role}: ${found.answer.slice(0, 160)} <- ${JSON.stringify(found.body).slice(0, 200)}`;
      actions[name] = inA.filter(({ works }) => works).length;
      if (leaks.size > before) continue;
      if (inB[0].works && inA[0].works) proven[name] = [...new Set([...inB, ...inA].flatMap(({ changed }) => changed))];
      else if (inB[0].works) refusedOnly[name] = described(inA);
      else unproven[name] = described(inB);
    }

    const after = await fingerprint();
    const moved = Object.keys(pristine).filter((table) => pristine[table] !== after[table]);
    if (process.env.PPBF_ISOLATION_REPORT) {
      // Columns that link to a gym's row by id alone: the database would let one gym's row name another's, so only the code stops it.
      const linksByIdAlone = (await db.query<{ link: string }>(
        `select f.relname || '.' || a.attname || ' -> ' || t.relname as link from pg_constraint c
           join pg_class f on f.oid = c.conrelid join pg_class t on t.oid = c.confrelid join pg_namespace n on n.oid = f.relnamespace
           join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
          where c.contype = 'f' and n.nspname = 'pilot' and cardinality(c.conkey) = 1 and t.relname not in ('accounts', 'organizations')
            and exists (select 1 from pg_attribute o where o.attrelid = t.oid and o.attname = 'organization_id' and not o.attisdropped) order by 1`,
      )).rows.map((row) => row.link);
      fs.writeFileSync(process.env.PPBF_ISOLATION_REPORT, JSON.stringify({
        leaks: [...leaks], proven, refusedOnly, unproven, moved, actions, linksTried, linksByIdAlone,
      }, null, 1));
    }
    // The undo is exact: the last route met the same two gyms as the first.
    expect(moved).toEqual([]);
    expect([...leaks]).toEqual([]);
    expect(Object.keys(proven).length).toBeGreaterThanOrEqual(PROVEN_FLOOR);
  });
});
