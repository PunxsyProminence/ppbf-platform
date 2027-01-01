// Two gyms, every read route: nothing that belongs to gym B may come back to a
// person signed in to gym A.
//
// WHY. All gyms share one set of tables, told apart only by organization_id.
// OD-2026-10-06-018 left the gym-versus-gym checks out while there was one gym
// and called them "one more step" if a second ever joined. This is that step.
//
// HOW. src/testing/twoGyms.ts builds the two gyms on the full schema: the same
// ids in both wherever the keys allow, gym B's free text marked, a coach and a
// parent who belong to both. Each GET handler is then called, as written, with
// real session rows: no gate, query or session is mocked. Signed in to A, the
// coach and the parent must not be shown their own B records either.
//
// Then gym B's records are deleted and gym A asks again. A leaked count, date
// or flag carries no mark, but it cannot survive that: every answer to A must
// be the same, byte for byte, with and without gym B's records.
//
// THE POSITIVE CONTROL IS THE POINT. A route that answers 400 leaks nothing and
// proves nothing. So each request is also made from inside gym B. A route is
// proven only when B's answer changed with those records and A's did not, and
// only by a request B is answered the same way twice: one that varies by itself
// changes anyway. The rest are not proven either way.
//
// WATCHED TO FAIL, 2026-12-28, the organization filter taken out of one query at
// a time: listFamilyInjuries, listInjuriesForAthlete, listPainReportsForAthletes,
// listParentMessages, listFamilyThreadsForStaff, listRecentCheckIns,
// listLeagueSeasons and the board's planned-season count. The first two passed
// unnoticed until rows were seeded with their columns' own defaults. 2027-01-01:
// 18 more at once, all reported. Before a route's other views were asked for
// (modesIn) and the rows its readers need were seeded, none of them was.
//
// BLIND SPOTS. Reads only, not writes. Proof is per route, not per query: a
// figure withheld under five people can hide one leaking count behind another.
// A route that needs storage, an outside service or an id this file cannot
// guess is not proven. A view asked for in a way modesIn does not recognise is
// not asked for, or listed. One switch is stood in for, on two routes
// (STAGING_ONLY). platform_owner is cross-gym by design and is not swept.
// docs/current/GYM2_PLAN.md lists the routes and tables still open.
//
// Test data only. It NEVER connects to production or staging.

import fs from 'node:fs';
import path from 'node:path';

import type { Client } from 'pg';

import {
  ATHLETE, GYM_A, GYM_B, MARK, NUMBERED_IDS, PARAMETER_COLUMNS, PEOPLE, WEB_ROOT, athleteTables, call, gymDay, isKey, keyValue,
  seededTables, snake, startTwoGyms, stopTwoGyms, type DropRule, type Gym, type Handler, type Route,
} from '@/src/testing/twoGyms';

import inventory from './apiRouteInventory.json';
import openRoutes from './gymIsolationOpen.json';
import { resetGymTvReadBudget } from './gymTvs';
import { clearOrganizationProfileCache } from './organizationProfileStore';

jest.setTimeout(900_000);

/** The parts of an answer that are the time of asking, from the database's own clock. */
const TIME_OF_ASKING: Record<string, RegExp> = {
  '/api/pilot/shadow/medical-status': /"evaluatedAt":"[^"]*"/,
  // The TV's own reads move this stamp.
  '/api/pilot/gym-tvs': /"last_seen_at":"[^"]*"/g,
  '/api/pilot/tv/session': /"(?:server_time":"[^"]*"|elapsed_seconds":\d+)/g,
};

/**
 * Routes that answer on the staging server only, whatever the gym. That one
 * switch is opened for them alone: nothing about who is asking, or from which
 * gym, is stood in for. Production answers 403 before it reads a row.
 */
const STAGING_ONLY = /^\/api\/pilot\/coach\/behaviour-drafts/;
let onStaging = false;
jest.mock('./devSignIn', () => {
  const actual = jest.requireActual<typeof import('./devSignIn')>('./devSignIn');
  return { ...actual, isStagingRuntime: (env: NodeJS.ProcessEnv) => onStaging || actual.isStagingRuntime(env) };
});

/** Routes any visitor may read for any gym. Each needs its reason. */
const PUBLIC_BY_DESIGN: Record<string, string> = {
  '/api/public/store': 'addressed per gym, signed out; the same exception organizationScope.convention.test.ts records',
};

/**
 * The one page that shows a person of gym A something of gym B's: the list of
 * their own gyms, for the four people here who belong to both. In full, so that
 * anyone else's answer, or another page, is a leak. gymSwitch.pg.test.ts pins
 * what the list says: a gym's id and name, and the caller's own role there.
 */
const OWN_GYMS = ['coach', 'parent', 'volunteer', 'board'].map((role) => `/api/pilot/auth/gyms as ${role} ?`);

/** What is not proven yet, by name. A new route is proven or added here. */
const OPEN: Record<string, string[]> = openRoutes.read;
/** The same for a route's other views, each by the word that asks for it. */
const OPEN_VIEWS: Record<string, string[]> = openRoutes.readViews;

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

/** Drops a rule a generic row cannot satisfy. Here and not in twoGyms.ts: only test files may hold DDL. */
const dropRule: DropRule = (client, table, rule) => client.query(
  `alter table pilot.${table} drop constraint if exists "${rule}" cascade; drop index if exists pilot."${rule}"`,
);

let db: Client;
beforeAll(async () => { db = await startTwoGyms(dropRule); });
afterAll(stopTwoGyms);

/** How a route reads one field of the address. */
const FIELD = String.raw`(?:\.get\(|trimmedParam\(request,)\s*['"](\w+)['"]\s*\)`;

/** The other views a route offers: a field it compares with a fixed word, at once or through a name. */
function modesIn(source: string): Array<readonly [string, string]> {
  const word = String.raw`\s*[!=]==\s*'(\w+)'`;
  const atOnce = [...source.matchAll(new RegExp(`${FIELD}(?:\\??\\.\\w+\\(\\))*${word}`, 'g'))].map((match) => [match[1], match[2]] as const);
  const named = [...source.matchAll(new RegExp(String.raw`const (\w+) = [^;\n]*?${FIELD}`, 'g'))]
    .flatMap(([, name, field]) => [...source.matchAll(new RegExp(String.raw`\b${name}${word}`, 'g'))].map((match) => [field, match[1]] as const));
  return [...new Map([...atOnce, ...named].map((mode) => [mode.join('='), mode])).values()];
}

/** Lists read from a given point on, which no id or word alone asks for. */
const CURSORS: Record<string, ReadonlyArray<ReadonlyArray<readonly [string, string]>>> = {
  '/api/pilot/admin/video-compliance': ['waiting', 'drafts'].map((list) => [['list', list], ['after_at', '2000-01-01'], ['after_id', '0']] as const),
};

/** A route's own GET code: what its other methods compare is not a view of it. */
function readCode(route: Route): string {
  const source = fs.readFileSync(path.join(WEB_ROOT, route.file), 'utf8');
  const parts = source.split(/^(?=export async function [A-Z]+\()/m);
  return parts.filter((part, index) => index === 0 || part.startsWith('export async function GET(')).join('');
}

/** Every id a route reads, asked for as gym B holds it: none, the athlete alone, each alone, then all; and each other view it offers. */
function requestsFor(route: Route): string[] {
  const source = fs.readFileSync(path.join(WEB_ROOT, route.file), 'utf8');
  const names = [...new Set([...source.matchAll(new RegExp(FIELD, 'g'))].map((match) => match[1]))]
    .filter((name) => isKey(snake(name)));
  const modes = modesIn(readCode(route));
  const values = names.flatMap((name) => {
    const columns = [snake(name), PARAMETER_COLUMNS[snake(name)]].filter((column) => column !== undefined);
    const asked = columns.flatMap((column) => [
      keyValue(column, 'text', GYM_B), keyValue(column, 'uuid', GYM_B), keyValue(column, 'text', GYM_B, 0, true), keyValue(column, 'uuid', GYM_B, 0, true),
      ...(NUMBERED_IDS.has(column) ? ['1'] : [])]);
    return [...new Set(asked)].map((value) => [name, value] as const);
  });
  const athlete = names.filter((name) => /athlete/i.test(name)).map((name) => [name, ATHLETE] as const);
  const all = (pick: 0 | 1) => names.map((name) => {
    const options = values.filter(([other]) => other === name);
    return [name, (options[pick] ?? options[0])[1]] as const;
  });
  const days = [...new Set([...readCode(route).matchAll(new RegExp(FIELD, 'g'))].map((match) => match[1]))]
    .filter((name) => /^(from|to|date|day)$/.test(name)).map((name) => [name, gymDay()] as const);
  const queries = [
    [], athlete, ...values.map((pair) => [...athlete.filter(([name]) => name !== pair[0]), pair]), all(0), all(1),
    ...modes.flatMap((mode) => [[mode], [...athlete, mode], [...all(0), mode]]),
    // A view that needs a period, or another view's word beside its own.
    ...(days.length > 0 ? [days, ...modes.map((mode) => [...days, mode])] : []),
    ...modes.flatMap((mode, index) => modes.slice(index + 1).filter(([field]) => field !== mode[0]).map((other) => [...days, mode, other])),
    ...(CURSORS[route.path] ?? []),
  ];
  return [...new Set(queries.map((pairs) => new URLSearchParams(pairs.map(([name, value]) => [name, value])).toString()))];
}

type Answers = Map<string, string>;

/** Every route, request and role, answered as people signed in to `gym`. */
async function askAll(routes: readonly Route[], gym: Gym, people: ReadonlyArray<{ role: string }> = PEOPLE): Promise<Map<string, Answers>> {
  // A gym's profile is held for a minute (organizationProfileStore.ts): kept, it would outlive the rows it came from.
  clearOrganizationProfileCache();
  // The clock stands still, so a TV's minute of reads would never end.
  resetGymTvReadBudget();
  const byRoute = new Map<string, Answers>();
  for (const route of routes) {
    const handler = ((await import(path.join(WEB_ROOT, route.file))) as { GET: Handler }).GET;
    const answers: Answers = new Map();
    onStaging = STAGING_ONLY.test(route.path);
    for (const search of requestsFor(route)) {
      for (const uuidPath of route.path.includes('[') ? [false, true] : [false]) {
        for (const { role } of people) {
          const answer = await call(handler, route, role, gym, { search, uuidPath });
          answers.set(`${role} ?${search}${uuidPath ? ' (uuid path)' : ''}`, answer.replace(TIME_OF_ASKING[route.path] ?? '', ''));
        }
      }
    }
    byRoute.set(route.path, answers);
  }
  onStaging = false;
  return byRoute;
}

/**
 * What a guardian is told in gym A while linked to the child in gym B only. The
 * link in gym A is put back afterwards.
 */
async function askUnlinkedGuardian(routes: readonly Route[]): Promise<Map<string, Answers>> {
  await db.query('set session_replication_role = replica');
  const links = (await db.query<{ link: string }>(`delete from pilot.guardian_links t where organization_id = $1 returning to_jsonb(t)::text as link`, [GYM_A])).rows;
  const answers = await askAll(routes, GYM_A, [{ role: 'parent' }]);
  for (const { link } of links) await db.query('insert into pilot.guardian_links select * from jsonb_populate_record(null::pilot.guardian_links, $1::jsonb)', [link]);
  await db.query('set session_replication_role = origin');
  return answers;
}

const differences = (one: Answers, two: Answers) => [...one.keys()].filter((key) => one.get(key) !== two.get(key));
/**
 * What gym B's answers show about rows that were taken away: the requests whose
 * answer changed. One that gym B, asked twice, answered two ways would have
 * changed anyway, so it shows nothing.
 */
const movedInB = (twice: readonly [Answers, Answers], without: Answers) => {
  const varies = new Set(differences(...twice));
  return differences(twice[1], without).filter((key) => !varies.has(key));
};
/** The tables whose marked text is in an answer gym B got twice, the same both times. */
const markedTables = ([one, two]: readonly [Answers, Answers]) => [...two].filter(([key, answer]) => one.get(key) === answer)
  .flatMap(([, answer]) => [...answer.matchAll(new RegExp(`${MARK}:(\\w+)`, 'g'))].map((match) => match[1]));

/** Removes everything gym B recorded. Its organization, logins and sessions stay, so B can still ask. */
async function emptyGymB(tables: readonly string[] = [...seededTables, 'athletes']): Promise<void> {
  await db.query('set session_replication_role = replica');
  for (const table of tables) await db.query(`delete from pilot.${table} where organization_id = $1`, [GYM_B]);
  await db.query('set session_replication_role = origin');
}

/** One line per table: how many rows gym B has there, and a digest of them all. */
async function gymBPrints(): Promise<Record<string, string>> {
  const prints: Record<string, string> = {};
  for (const table of [...seededTables, 'athletes', 'organization_memberships', 'session_tokens']) {
    prints[table] = (await db.query<{ print: string }>(
      `select count(*) || ':' || coalesce(md5(string_agg(md5(to_jsonb(t)::text), '' order by md5(to_jsonb(t)::text))), '') as print
         from pilot."${table}" t where organization_id = $1`, [GYM_B],
    )).rows[0].print;
  }
  return prints;
}

test('an answer gym B does not get twice proves nothing', () => {
  const answers = (varying: string, still: string): Answers => new Map([['varies', varying], ['holds', still]]);
  const twice = [answers(`1 ${MARK}:waivers.a`, `x ${MARK}:athletes.a`), answers(`2 ${MARK}:waivers.a`, `x ${MARK}:athletes.a`)] as const;
  expect(movedInB(twice, answers('3', 'gone'))).toEqual(['holds']);
  expect(movedInB(twice, answers('3', `x ${MARK}:athletes.a`))).toEqual([]);
  expect(markedTables(twice)).toEqual(['athletes']);
});

describe('gym isolation: every GET route, two gyms sharing ids', () => {
  test('gym A\'s answers carry nothing of gym B\'s and do not change when gym B\'s records are gone', async () => {
    const routes: Route[] = inventory
      .filter((entry) => entry.method === 'GET' && !(entry.path in PUBLIC_BY_DESIGN))
      .map((entry) => ({ id: entry.id, path: entry.path, file: entry.id.split('#')[0] }));

    // A read may write (a "seen" stamp, a first-use default), so A is asked
    // until warm, then twice for the record: an answer that moves on its own is
    // noise, and is never counted as proof. Whatever it writes, it writes to gym A's
    // rows: opening a page in one gym may not close or expire anything in the other.
    const theirs = await gymBPrints();
    await askAll(routes, GYM_A);
    const touched = Object.entries(await gymBPrints()).filter(([table, print]) => theirs[table] !== print).map(([table]) => table);
    expect(touched).toEqual([]);
    await askAll(routes, GYM_B);
    const before = await askAll(routes, GYM_A);
    const again = await askAll(routes, GYM_A);
    const bAgain = await askAll(routes, GYM_B);
    const bFull = await askAll(routes, GYM_B);
    const unlinked = await askUnlinkedGuardian(routes);
    const unlinkedAgain = await askUnlinkedGuardian(routes);
    // Which athlete tables any answer to gym B is made of: by its marked text, or,
    // for a table of numbers and dates, by an answer that moves when it is emptied.
    // Either way, only by a request gym B was answered twice the same.
    const twice = (route: string) => [bAgain.get(route)!, bFull.get(route)!] as const;
    const surfaced = new Set(routes.flatMap(({ path: route }) => markedTables(twice(route))));
    const varies = new Map(routes.map(({ path: route }) => [route, new Set(differences(...twice(route)))]));
    const unread: string[] = [];
    let last = bFull;
    for (const table of athleteTables.filter((name) => !surfaced.has(name))) {
      if (!process.env.PPBF_ISOLATION_EVERY_TABLE && !NUMBERS_ONLY.includes(table)) continue;
      await emptyGymB([table]);
      const now = await askAll(routes, GYM_B);
      if (routes.some(({ path: route }) => differences(last.get(route)!, now.get(route)!).some((key) => !varies.get(route)!.has(key)))) surfaced.add(table);
      else unread.push(table);
      last = now;
    }
    await emptyGymB();
    const after = await askAll(routes, GYM_A);
    const unlinkedAfter = await askUnlinkedGuardian(routes);
    const bEmpty = await askAll(routes, GYM_B);

    const leaks: string[] = [];
    const proven: string[] = [];
    const unproven: string[] = [];
    const noisy: string[] = [];
    /** Not proven only because gym B, asked twice, was answered two ways. */
    const varied: string[] = [];
    /** Other views of a route that showed gym B none of its rows, whatever the route's first view showed. */
    const unprovenViews: string[] = [];
    const views: string[] = [];
    for (const { path: route, id, file } of routes) {
      const unstable = new Set(differences(before.get(route)!, again.get(route)!));
      const marked = [...before.get(route)!].filter(([, answer]) => answer.includes(MARK)).map(([key]) => key);
      const moved = differences(again.get(route)!, after.get(route)!).filter((key) => !unstable.has(key));
      for (const key of new Set([...marked, ...moved])) leaks.push(`${route} as ${key}`);
      // Linked in gym B only: if that link opened anything in gym A, the answer changes when the link goes.
      const wavering = new Set(differences(unlinked.get(route)!, unlinkedAgain.get(route)!));
      for (const key of differences(unlinkedAgain.get(route)!, unlinkedAfter.get(route)!)) if (!wavering.has(key)) leaks.push(`${route} as a guardian in gym B only: ${key}`);
      if (unstable.size > 0) noisy.push(route);
      // Proof needs a request whose answer is made of gym B's rows when B asks,
      // the same both times B asks, and whose answer to A held still while those rows went away.
      const sensitive = movedInB(twice(route), bEmpty.get(route)!).filter((key) => !unstable.has(key));
      if (marked.length + moved.length > 0) continue;
      (sensitive.length > 0 ? proven : unproven).push(route);
      if (sensitive.length === 0 && varies.get(route)!.size > 0) varied.push(route);
      for (const [field, word] of modesIn(readCode({ path: route, id, file }))) {
        views.push(`${route}?${field}=${word}`);
        // Made of gym B's rows, and not merely the first view's answer with the word ignored.
        const shown = sensitive.some((key) => {
          const plain = key.replace(new RegExp(`([?&])${field}=${word}(?:&|(?= |$))`), '$1').replace(/&(?= |$)/, '');
          return plain !== key && bFull.get(route)!.get(key) !== bFull.get(route)!.get(plain);
        });
        if (!shown) unprovenViews.push(`${route}?${field}=${word}`);
      }
    }

    if (process.env.PPBF_ISOLATION_REPORT) {
      fs.writeFileSync(process.env.PPBF_ISOLATION_REPORT, JSON.stringify({ seededTables, leaks, proven, unproven, views, unprovenViews, noisy, varied, surfaced: [...surfaced].sort(), athleteTables, unread }, null, 1));
    }
    expect([...leaks].sort()).toEqual([...OWN_GYMS].sort());
    expect(MUST_SURFACE.filter((table) => !surfaced.has(table))).toEqual([]);
    // Prove it, or add it to gymIsolationOpen.json. A listed route that no longer exists leaves the list.
    const listed = new Set(Object.values(OPEN).flat());
    expect(unproven.filter((route) => !listed.has(route))).toEqual([]);
    expect([...listed].filter((route) => !routes.some(({ path: known }) => known === route))).toEqual([]);
    const listedViews = Object.values(OPEN_VIEWS).flat();
    expect(unprovenViews.filter((view) => !listedViews.includes(view))).toEqual([]);
    expect(listedViews.filter((view) => !views.includes(view))).toEqual([]);
  });
});
