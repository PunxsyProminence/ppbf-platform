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
// A route is proven only when both a gym B and a gym A request really worked,
// which means a row of that gym's changed, and each was answered the same way
// when sent again. A route that only reads by POST is named in READS_BY_POST.
//
// Then, over everything that worked in gym A:
//   - a parent's requests again, with the parent linked to the child in gym B only;
//   - every request again with gym B's rows gone. What gym A wrote and was told
//     must be the same, or a count or a status came from gym B. What is not
//     steady by itself is left out: every time of day, and some whole answers.
//
// WATCHED TO FAIL, 2026-12-28, one organization filter at a time: 27 of 30
// caught, among them consent withdrawal, medical restrictions, head symptoms,
// return to training and the guardian check. The other three did no harm
// without it (GYM2_PLAN.md, 1b, names them). Each link check in
// gymReferences.ts, taken out, is caught too.
//
// BLIND SPOTS. Proof is per route and per action found, not per statement.
// Uploads, outside services and platform_owner are not driven. Everyone holds
// the same role in both gyms. Whether an id belongs to another child of the
// SAME gym is not asked here. The routes still open are named in
// gymIsolationOpen.json; every one was asked, but none was seen to work, and a
// new one fails this suite until it is proven or listed. So are the actions the
// suite knows of: those the route's own text compares or its refusal names, and
// those started from below. One hidden in a helper is neither run nor listed.
//
// Test data only. It NEVER connects to production or staging.

import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import type { Client } from 'pg';

import {
  ATHLETE, EXTRA_ROWS, GYM_A, GYM_B, MARK, NUMBERED_IDS, ONLY_GYM_B, PEOPLE, WEB_ROOT, call, gymDay, isKey, keyFor, keyValue, seededTables, snake,
  startTwoGyms, stopTwoGyms, type DropRule, type Gym, type Handler, type Route,
} from '@/src/testing/twoGyms';

import inventory from './apiRouteInventory.json';
import openRoutes from './gymIsolationOpen.json';

jest.setTimeout(1_800_000);

/** Requests tried from inside gym B before a route is called open. */
const TRIES = Number(process.env.PPBF_ISOLATION_TRIES ?? 200);

/** What is not proven yet, by name. */
const OPEN: { write: Record<string, string[]>; writeActions: string[] } = openRoutes;

/** Routes that read by POST: answering with the gym's own rows is all they do. Read in source, 2026-12-28. */
const READS_BY_POST = new Set([
  'announcements/get', 'athletes/get', 'audit/get', 'coach-reviews/get', 'feedback/list', 'goals/get', 'intake/cases/get', 'intake/domain-get',
  'intake/review-queue', 'rabbit-holes/get', 'sessions/get', 'shadow/authority', 'shadow/events', 'shadow/knowledge-projection',
  'shadow/observation-projection', 'shadow/review-projection', 'shadow/telemetry',
].map((route) => `POST /api/pilot/${route}`));

/** Written by asking at all: not evidence that the route did its work. */
const HOUSEKEEPING = new Set(['audit_events', 'shadow_events', 'session_tokens', 'shadow_audit_entries', 'shadow_authority_checks', 'shadow_telemetry_events', 'shadow_rate_limit_buckets']);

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
  'POST /api/pilot/athlete/sparring-symptoms': { context: 'after_sparring', symptoms: ['dizzy'] },
  'POST /api/pilot/athlete/chat': { message: 'What should I work on today?' },
  'POST /api/pilot/coach/chat': { message: 'What should we work on today?', athleteId: ATHLETE },
  'POST /api/pilot/athletes/name-for-families': { athlete_id: ATHLETE, name: 'Sweep S', recorded_name: gym === GYM_A ? 'Gym A athlete' : `${MARK}:athletes.full_name`, shown_name: null },
  'POST /api/pilot/coach/athlete-body-mass': { athlete_id: ATHLETE, body_mass: 60, body_mass_unit: 'kg' },
  'POST /api/pilot/coach/athlete-height': { athlete_id: ATHLETE, height_cm: 150, measured_on: gymDay(), request_key: 'sweep-height' },
  'POST /api/pilot/coach/barrier-reports': { note_id: id('note_id', 'uuid', 1), handled: true },
  'PATCH /api/pilot/coach/development': { goal_id: id('goal_id'), status: 'completed' },
  'PATCH /api/pilot/coach/return-to-training': { athlete_id: ATHLETE, plan_id: id('plan_id', 'text'), step_id: id('step_id', 'text'), advancement_note: TEXT },
  'POST /api/pilot/coach/test-day': {
    expected_organization_id: gym, expected_account_id: 'coach-both', administered_on: gymDay(), request_key: id('request_key'), rows: [{ athlete_id: ATHLETE, height_cm: 150 }],
  },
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
  'POST /api/pilot/shadow/options': { athleteId: ATHLETE, target: { kind: 'energy' }, gapId: null, harderThan: null, requestKey: 'sweep-ask' },
  // Its neighbour, options/accept, is named open in gymIsolationOpen.json: it needs a whole stored list first. Both gyms are tried in improvementOutcomeRoutes.pg.test.ts.
  'POST /api/pilot/shadow/options/close': { made_by_account_id: 'coach-both', draftId: id('row_id'), requestKey: 'sweep-close', closedAs: 'none' },
  'POST /api/pilot/shadow/decision-outcomes': { decisionId: id('decision_id'), matchState: 'match', observationIds: [], notes: TEXT },
  'POST /api/pilot/shadow/formulas/observations': {
    athleteId: ATHLETE, contextId: 'sweep', idempotencyKey: 'sweep', observedAt: new Date(Date.now()).toISOString(), kind: 'body_weight', unit: 'kg', value: 60,
  },
  'POST /api/pilot/shadow/formulas/results': { athleteId: ATHLETE, formulaId: 'MVP-01', observationIds: [id('observation_id')] },
  'POST /api/pilot/shadow/feedback': { helpful: true, message_id: id('message_id') },
  'PATCH /api/pilot/shadow/feedback': { feedbackId: gym === GYM_B ? 1 : 2, decision: 'approve' },
  'DELETE /api/pilot/coach/rest-marks': { athlete_id: ATHLETE, mark_id: id('mark_id', 'uuid', 6) },
  'POST /api/pilot/coach/athlete-intake-logs': { athlete_id: ATHLETE },
  'POST /api/pilot/video/[videoId]/tags': { athlete_id: ATHLETE },
  };
};

/** Further things a route does that its refusals do not lead to. Each is learned from here, holding on to the field that chooses it. */
const furtherStarters = (gym: Gym): Record<string, Body[]> => {
  const id = (column: string, type: 'uuid' | 'text' = 'uuid', extra = 0) => keyValue(column, type, gym, extra);
  const upsert = (entity_type: string, payload: Body): Body => ({ entity_type, athlete_id: ATHLETE, payload });
  const athleteOf = (extra: number) => keyValue('athlete_id', 'text', gym, extra);
  /** The same thing asked of each further row, for what only a row in the right state takes. */
  const ofEach = (make: (extra: number) => Body): Body[] => [0, ...EXTRA_ROWS].map(make);
  return {
    'DELETE /api/pilot/admin/data-deletion': [{ entityType: 'guardian', entityId: 'parent-both', reason: TEXT }],
    'PATCH /api/pilot/admin/memberships': [{ status: 'ended', membership_id: id('membership_id', 'text') }],
    'POST /api/pilot/admin/athlete-consent': [{ decision: 'withdraw', athlete_id: ATHLETE, parent_id: 'parent-both' }],
    'POST /api/pilot/athlete/cycle': [{ action: 'turn_on' }],
    'POST /api/pilot/athlete/media-consent': [{ decision: 'withdraw' }],
    'POST /api/pilot/parent/consent': [{ decision: 'withdraw', athlete_id: ATHLETE }],
    'POST /api/pilot/escalations': ofEach((extra) => ({ action: 'resolve', escalation_id: id('escalation_id', 'uuid', extra), resolution_note: TEXT })),
    'POST /api/pilot/coach/floor-groups': [
      { action: 'place', plan_id: id('plan_id', 'text'), group_id: id('group_id', 'text'), athlete_id: `${ATHLETE}-1` },
      { action: 'remove', plan_id: id('plan_id', 'text'), group_id: id('group_id', 'text'), athlete_id: ATHLETE },
    ],
    'POST /api/pilot/coach/behavior-standards': [{ action: 'recognize', standard_id: id('standard_id', 'text'), athlete_id: ATHLETE, note: TEXT }],
    'POST /api/pilot/coach/bout-records': [
      ...ofEach((extra) => ({ action: 'answer_restriction', bout_id: id('bout_id', 'uuid', extra), restriction_issued: 'yes' })),
      ...ofEach((extra) => ({ action: 'link_restriction', bout_id: id('bout_id', 'uuid', extra), restriction_id: id('restriction_id', 'uuid', 6) })),
    ],
    'POST /api/pilot/coach/return-to-training': ofEach((extra) => ({ action: 'complete_plan', plan_id: id('plan_id', 'text', extra), athlete_id: athleteOf(extra) })),
    'POST /api/pilot/coach/one-percent-club': ofEach((extra) => ({ action: 'vote', nomination_id: id('nomination_id', 'text', extra), vote: 'yes' })),
    'POST /api/pilot/coach/sparring-incidents': [{ action: 'follow_up', incident_id: id('incident_id'), time_loss_from: gymDay(86_400_000), fully_available_on: null, follow_up_note: TEXT }],
    'PATCH /api/pilot/coach/family-goals': ofEach((extra) => ({ action: 'done', goal_id: id('goal_id', 'uuid', extra) })),
    'POST /api/pilot/progression/gaps/status': ofEach((extra) => ({ action: 'reopen', gap_id: id('gap_id', 'text', extra), athlete_id: athleteOf(extra) })),
    // Contact above 0 makes the answer to staff name the athlete's contact cap, and gym B holds the newest one for this
    // athlete. Two days ago, because a medical restriction starts today in both gyms and refuses contact from then on.
    'POST /api/pilot/shadow/formulas/observations': [{
      athleteId: ATHLETE, contextId: 'sparring-sweep', idempotencyKey: 'sweep-contact', observedAt: new Date(Date.now() - 2 * 86_400_000).toISOString(),
      kind: 'contact_level', unit: 'level_0_3', value: 2,
    }],
    'POST /api/pilot/video/capture-session': [
      { action: 'join', join_code: id('join_code', 'text') },
      { action: 'advance_take', recording_session_id: id('recording_session_id', 'text') },
      { action: 'leave', recording_session_id: id('recording_session_id', 'text') },
      { action: 'close', recording_session_id: id('recording_session_id', 'text') },
      { action: 'set_file_marks', video_session_id: id('video_session_id', 'text'), camera_angle: 'front' },
    ],
    'POST /api/pilot/intake/domain-upsert': [
      upsert('emergency_contact', { name: TEXT, relationship: 'aunt', phone: '555-0100' }),
      upsert('medical', { conditions: TEXT, clearance_status: 'pending' }),
      upsert('waiver', { waiver_type: 'general', status: 'signed', signed_by: TEXT, signed_at: gymDay() }),
      upsert('assessment', { assessment_type: 'baseline', result: { note: TEXT } }),
      upsert('readiness', { score: 5, category: 'general' }),
      upsert('coach_note', { note: TEXT, note_type: 'coach_note' }),
      upsert('guardian_link', { parent_id: 'parent-both', full_name: TEXT, relationship: 'mother' }),
    ],
  };
};
/** Fields that choose what a route does. */
const CHOOSES = /^(action|decision|entity_type|entityType|kind|op|verdict|status)$/;

/**
 * The two places one login shared by two gyms reaches across, in full: anything
 * more is a new finding. The suite fails if one stops happening, so its entry
 * leaves with the change. No guardian can be in two gyms until step 1c ships.
 * See GYM2_PLAN.md, 1c.
 */
const KNOWN_ACROSS = [
  // A GAP, waiting on an owner decision: deleting a guardian who is in both gyms ends the login in both.
  'DELETE /api/pilot/admin/data-deletion as organization_admin: UPDATE session_tokens',
  // As ruled: the old login stays on while it backs a guardian record in any gym (guardianLoginMove.ts), so the answer depends on gym B's.
  'POST /api/pilot/admin/guardian-login as organization_admin: differs without gym B\'s rows: '
    + 'INSERT audit_events, INSERT shadow_events, UPDATE accounts, UPDATE organization_memberships, UPDATE parents, UPDATE session_tokens, answer',
];
const known = (leak: string) => KNOWN_ACROSS.includes(leak);

/**
 * Columns named like a link that are words, not one (read in source,
 * 2026-12-28). No reader follows any of them into another gym.
 */
const UNCHECKED_LINKS = new Set([
  // Names no table: `detected_from` beside it is free text, and no screen sends it.
  'progression_gaps.detected_from_id',
  // The published research registry's numbers, the same for every gym.
  'local_findings.related_claim_ids',
  // A label that groups observations, checked against fixed prefixes.
  'shadow_formula_observations.context_id',
  // The same label, on the safety check of a contact entry (read in source, 2027-01-02).
  'safety_gate_evaluations.context_id',
  // Names whatever its free-text source_entity_type says. The export looks it up among the gym's own rules.
  'shadow_research_requirements.source_entity_id',
]);

/** The same label again, in the note of a contact entry's near miss. The other ids in that note are checked. */
const labelIn = (table: string, value: unknown) => (table === 'shadow_near_misses' ? (value as { context_id?: unknown } | null)?.context_id : undefined);

type Touch = { table: string; op: string; gyms: string[]; row: Record<string, unknown> | null; was: Record<string, unknown> | null };
type Body = Record<string, unknown>;
type WriteRoute = Route & { method: string; roles: string[]; fields: string[]; inQuery: string[]; takesBody: boolean; words: string[]; choices: Record<string, string[]> };
type Outcome = { answer: string; touched: Touch[]; read: Set<string>; sent: string };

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
    -- Takes one gym's rows out of these tables, and puts every row back in the order it stood:
    -- a query that takes the first row it meets must meet the same one again.
    create table sweep.kept (id bigserial primary key, tbl text not null, held jsonb not null);
    create function sweep.remove_gym(tables text[], gym text) returns void language plpgsql as $$
    declare t text; begin
      foreach t in array tables loop
        execute format('insert into sweep.kept (tbl, held) select %1$L, to_jsonb(t) from pilot.%1$I t order by t.ctid', t);
        execute format('delete from pilot.%I where organization_id = $1', t) using gym;
      end loop;
    end $$;
    create function sweep.restore() returns void language plpgsql as $$
    declare entry record; cols text; begin
      for entry in select tbl, array_agg(held order by id) as held from sweep.kept group by tbl loop
        select string_agg(quote_ident(attname), ', ') into cols from pg_attribute
         where attrelid = format('pilot.%I', entry.tbl)::regclass and attnum > 0 and not attisdropped and attgenerated = '';
        execute format('delete from pilot.%I', entry.tbl);
        execute format('insert into pilot.%1$I (%2$s) overriding system value select %2$s from unnest($1) h, jsonb_populate_record(null::pilot.%1$I, h)', entry.tbl, cols) using entry.held;
      end loop;
      delete from sweep.kept;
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
  const gymKeys = (await db.query<{ table: string; column: string }>(
    `select distinct c.relname as table, a.attname as column from pg_index i join pg_class c on c.oid = i.indrelid
       join pg_namespace n on n.oid = c.relnamespace join pg_attribute a on a.attrelid = c.oid and a.attnum = any(i.indkey)
      where n.nspname = 'pilot' and i.indisunique and i.indnkeyatts = 2 and a.attname <> 'organization_id' and format_type(a.atttypid, null) in ('text', 'uuid')
        and exists (select 1 from pg_attribute o where o.attrelid = c.oid and o.attname = 'organization_id' and o.attnum = any(i.indkey))`,
  )).rows.filter(({ column }) => /_id$/.test(column));
  for (const { table, column } of [...platformKeys, ...gymKeys]) {
    const held = async (gym: Gym) => (await db.query<{ id: string }>(`select "${column}"::text as id from pilot."${table}" where organization_id = $1`, [gym])).rows;
    const ours = new Set((await held(GYM_A)).map((row) => row.id));
    for (const row of await held(GYM_B)) if (row.id && !ours.has(row.id) && !/-both$|^parent-duplicate|^ath-shared/.test(row.id)) onlyInGymB.add(row.id);
  }
  // Two logins that are in gym B only.
  onlyInGymB.add('athlete-b').add('admin-b');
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
  const lists = [...complaint.matchAll(/(?:one of|action must be|must be|expected|either|\bis|only|\buse)[: ]+([^.;]{2,600})/g)]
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
    if (NUMBERED_IDS.has(column)) listed.unshift(gym === GYM_B ? 1 : 2);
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

/** Every piece of text in a value, at any depth: a list of ids, a JSON note. */
function wordsIn(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  return value && typeof value === 'object' ? Object.values(value).flatMap(wordsIn) : [];
}

/** Every request made from gym A is watched, whether it was meant to work or not. */
function watch(route: WriteRoute, role: string, outcome: Outcome): void {
  const theirs = outcome.touched.filter(({ gyms }) => gyms.includes(GYM_B)).map(({ op, table }) => `${op} ${table}`);
  const shown = outcome.answer.match(new RegExp(`${MARK}:[\\w.]+`, 'g')) ?? [];
  const across = outcome.touched.filter(({ gyms }) => gyms.includes(GYM_A)).flatMap(({ table, row, was }) => Object.entries(row ?? {}).flatMap(([column, value]) => {
    const held = new Set(wordsIn(was?.[column]));
    const fresh = wordsIn(value).filter((word) => !held.has(word));
    // An audit row may name what was asked for; a record may not link to it.
    const links = !HOUSEKEEPING.has(table) && !ownIds.has(`${table}.${column}`) && !UNCHECKED_LINKS.has(`${table}.${column}`) && fresh.some((word) => onlyInGymB.has(word) && word !== labelIn(table, value));
    // Gym B's words, which the request itself did not bring.
    const copied = fresh.flatMap((word) => word.match(new RegExp(`${MARK}:[\\w.]+`, 'g')) ?? []).filter((mark) => !outcome.sent.includes(mark));
    return [...(links ? [`gym A's ${table}.${column} now names a gym B row`] : []), ...copied.map((mark) => `gym A's ${table}.${column} now holds ${mark}`)];
  }));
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
  const outcome = { answer, touched, read: seen, sent: JSON.stringify(body) };
  if (gym === GYM_A) watch(route, role, outcome);
  return outcome;
}

/** Changed a row of the gym's, or, for a route that only reads, answered with one. */
const reached = (route: WriteRoute, outcome: Outcome, gym: Gym) => outcome.touched.some(({ table, gyms }) => gyms.includes(gym) && !HOUSEKEEPING.has(table))
  || (READS_BY_POST.has(`${route.method} ${route.path}`) && (gym === GYM_B ? outcome.answer.includes(MARK) : /gym a /i.test(outcome.answer)));

/** The tables where a row of the gym's changed. */
const changedIn = (outcome: Outcome, gym: Gym) => [...new Set(outcome.touched.filter(({ gyms }) => gyms.includes(gym)).map(({ table }) => table))];

type Found = { body: Body; uuidPath: boolean; role: string; works: boolean; steady: boolean; varies: string; answer: string; changed: string[]; fields: string[]; read: string[] };

/** Asks from inside `gym` until the route changes something of that gym's, or the tries run out. */
async function learn(handler: Handler, route: WriteRoute, gym: Gym, tryAtMost: number, starter?: Body, keep: readonly string[] = []): Promise<Found> {
  const roles = PEOPLE.map(({ role }) => role as string).filter((role) => route.roles.length === 0 || route.roles.includes(role));
  const paths = route.path.includes('[') ? [true, false] : [false];
  const best: Found = { body: {}, uuidPath: paths[0], role: roles[0] ?? 'organization_admin', works: false, steady: false, varies: '', answer: '', changed: [], fields: [], read: [] };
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
      if (/^2/.test(outcome.answer) && reached(route, outcome, gym)) {
        Object.assign(best, { body, uuidPath: from.uuidPath, role: from.role, works: true, answer: outcome.answer, read: [...outcome.read], fields: [...new Set([...from.fields, ...outcome.read])], changed: changedIn(outcome, gym) });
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
 * What a request makes new each time it is sent is not an answer that wavers: an
 * id minted from the clock or at random, a one-time code, the number of the row
 * it wrote. This cannot tell new from old: ids, one-time codes, row numbers and
 * times are left out whether new or not, so an answer that differs only there
 * counts as steady (GYM2_PLAN.md, open list). Only for asking twice: the
 * comparison with gym B's rows gone leaves out only uuids and times (steadyText).
 */
const withoutNew = (text: string) => steadyText(text)
  .replace(/\b[a-z]+_\d{13}_[0-9a-f]{8}\b/g, '*').replace(/\b(?:bk_|ppbf-mobility-c-)[0-9a-f]{16}\b/g, '*')
  .replace(/"(activation_code|join_code|code|auditEventId|row_version|researchRequirementId|research_requirement_id)":"?[\w-]+"?/g, '"$1":*');
/** An answer without its uuids and times, new or not: they differ each time by themselves. */
const steadyText = (text: string) => text.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, '*').replace(/\d{4}-\d\d-\d\d[T ][\d:.]+(?:Z|[+-]\d\d(?::?\d\d)?)?/g, '*');

/** How a second answer to the same request differs from the first, or '' when it does not: the same words, and the same tables changed. */
function variesFrom(first: Pick<Found, 'answer' | 'changed'>, second: Pick<Found, 'answer' | 'changed'>): string {
  const [one, two] = [withoutNew(first.answer), withoutNew(second.answer)];
  if (one !== two) {
    const at = [...one].findIndex((letter, index) => letter !== two[index]);
    return `answered ${one.slice(Math.max(0, at - 40), at + 40)} and then ${two.slice(Math.max(0, at - 40), at + 40)}`;
  }
  const [then, now] = [first, second].map(({ changed }) => [...changed].sort().join(', '));
  return then === now ? '' : `changed ${then} and then ${now}`;
}

/** Seen to work in the gym: one of these did, the same way twice. */
const worked = (requests: Found[]) => requests.some(({ works, steady }) => works && steady);

/** Learns a request that works, then sends it once more: it is evidence only when the gym is answered the same way twice. */
async function learnTwice(handler: Handler, route: WriteRoute, gym: Gym, ...how: [number, Body?, (readonly string[])?]): Promise<Found> {
  const found = await learn(handler, route, gym, ...how);
  if (!found.works) return found;
  const again = await send(handler, route, found.role, gym, found.body, found.uuidPath);
  const varies = variesFrom(found, { answer: again.answer, changed: changedIn(again, gym) });
  return { ...found, varies, steady: varies === '' };
}

/**
 * Every request found that works in `gym`: the first, then one for each other
 * thing the same route does (record, edit, clear; approve, reject).
 */
async function learnAll(handler: Handler, route: WriteRoute, gym: Gym): Promise<{ found: Found[]; missed: Record<string, string> }> {
  const starter = starters(gym)[`${route.method} ${route.path}`];
  let first = starter ? await learnTwice(handler, route, gym, TRIES, starter) : undefined;
  if (!first?.works) first = await learnTwice(handler, route, gym, TRIES);
  const found = [first];
  // A field is spelled as the route reads it, not as its code compares it: entityType in the source, entity_type in the body.
  const spelled = (field: string) => [...Object.keys(first.body), ...first.read].find((name) => snake(name) === snake(field)) ?? field;
  const choices = Object.fromEntries(Object.entries(route.choices).map(([field, values]) => [spelled(field), values]));
  if (typeof first.body.action === 'string') {
    // The route's own list of actions, as it gives it when sent one it does not have.
    const refusal = await send(handler, route, first.role, gym, { ...first.body, action: 'sweep_unknown' }, first.uuidPath);
    choices.action = [...new Set([...(choices.action ?? []), ...valuesIn(complaintOf(refusal.answer))])].filter((value) => value !== 'sweep_unknown');
  }
  /** The route took it, the same way twice, and looked at the field that says so. */
  const did = (field: string, value: string) => found.some(({ steady, body, read }) => steady && body[field] === value && (!route.takesBody || read.includes(field)));
  for (const body of furtherStarters(gym)[`${route.method} ${route.path}`] ?? []) {
    const chosen = Object.keys(body).filter((name) => CHOOSES.test(name));
    if (chosen.every((name) => did(name, String(body[name])))) continue;
    found.push(await learnTwice(handler, route, gym, Math.ceil(TRIES / 5), body, chosen));
    for (const name of chosen) choices[name] = [...new Set([...(choices[name] ?? []), String(body[name])])];
  }
  for (const [field, values] of Object.entries(choices)) {
    for (const value of values) {
      if (did(field, value)) continue;
      const other = await learnTwice(handler, route, gym, Math.ceil(TRIES / 3), { ...(first.works ? first.body : starter), [field]: value }, [field]);
      found.push(other);
    }
  }
  const missed = Object.fromEntries(Object.entries(choices).flatMap(([field, values]) => values.filter((value) => !did(field, value)).map((value) => {
    const asked = found.find(({ body }) => body[field] === value);
    return [`${field}=${value}`, asked ? `${asked.varies}${asked.role}: ${asked.answer.slice(0, 200)} <- ${JSON.stringify(asked.body).slice(0, 300)}` : ''];
  })));
  return { found: [first, ...found.slice(1).filter(({ works }) => works)], missed };
}

/** The key column a link field stands for: supporting_activity_ids and source_activity_id are both an activity_id. */
function linkKey(field: string): string {
  const name = snake(field).replace(/_ids$/, '_id');
  const parts = name.split('_');
  const known = parts.map((_, index) => parts.slice(index).join('_')).filter((part) => part !== 'id')
    .find((part) => ['uuid', 'text'].some((type) => onlyInGymB.has(keyValue(part, type, GYM_B, ONLY_GYM_B, true)) || onlyInGymB.has(keyValue(part, type, GYM_B))));
  return known ?? keyFor(name);
}

/** Gym B ids to put in a link field. A field that names no known key gets another table's: storing it at all is the finding. */
function idsAcross(field: string): string[] {
  if (/account|coach_id/i.test(field)) return ['athlete-b', 'admin-b'];
  const as = (key: string) => ['uuid', 'text'].flatMap((type) => [keyValue(key, type, GYM_B), keyValue(key, type, GYM_B, ONLY_GYM_B, true), keyValue(key, type, GYM_B, ONLY_GYM_B)]);
  const own = [...new Set(as(linkKey(field)))].filter((value) => onlyInGymB.has(value));
  return own.length > 0 ? own : ['uuid', 'text'].map((type) => keyValue('incident_id', type, GYM_B, ONLY_GYM_B, true)).filter((value) => onlyInGymB.has(value));
}

/** What gym A wrote and was told, cell by cell, without what is new each time by itself. */
function shapeOf({ answer, touched }: Outcome): Map<string, string> {
  const cells = new Map([['answer', steadyText(answer)]]);
  // Sorted, because rows read without an order are written in any order.
  touched.filter(({ gyms }) => !gyms.includes(GYM_B)).map(({ table, op, row }) => ({
    name: `${op} ${table}`, values: Object.entries(row ?? { row: 'gone' }).map(([column, value]) => [column, steadyText(JSON.stringify(value))]),
  })).sort((one, two) => (JSON.stringify(one) < JSON.stringify(two) ? -1 : 1)).forEach(({ name, values }, index) => {
    for (const [column, value] of values) cells.set(`${index} ${name}.${column}`, value);
  });
  return cells;
}
const differing = (one: Map<string, string>, two: Map<string, string>) => [...new Set([...one.keys(), ...two.keys()])].filter((key) => one.get(key) !== two.get(key));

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
  for (const [, field, value] of own.matchAll(/(?<!typeof (?:\w+\??\.)?)\b(?:body\??\.)?(action|status|decision|kind|op|entity_type|entityType|verdict)\s*[!=]==\s*'(\w+)'/g)) {
    if (value !== 'string') choices[field] = [...new Set([...(choices[field] ?? []), value])];
  }
  return {
    choices,
    id: entry.id, path: entry.path, file, method: entry.method, inQuery: [...new Set(inQuery)], fields: [...new Set([...inQuery, ...inBody])].filter((name) => !/^(ok|error|message|length|value|data|status_code)$/.test(name)),
    words: [...new Set([...source.matchAll(/'([a-z][a-z0-9_]{1,30})'/g)].map((match) => match[1]))].slice(0, 60),
    takesBody: entry.method !== 'DELETE' || /\.json\(\)/.test(own),
    roles: (entry.rolesAdmitted as string[]).filter((role) => PEOPLE.some((person) => person.role === role)),
  };
}

test('a request that is not answered the same way twice is no evidence', async () => {
  // A route that reads by POST and answers with gym B's words each time: what it says around them holds still, or does not.
  const route = describeRoute(inventory.find(({ method, path: known }) => method === 'POST' && known === '/api/pilot/goals/get')!);
  let asked = 0;
  const answering = (more: () => string): Handler => async () => new Response(JSON.stringify({ title: `${MARK}:goals.title`, more: more() }));
  const varying = await learnAll(answering(() => `${asked += 1} asked`), route, GYM_B);
  expect(varying.found[0]).toMatchObject({ works: true, steady: false, varies: expect.stringContaining('and then') });
  expect(worked(varying.found)).toBe(false);
  // A new id and the time of day are new each time by themselves.
  const still = await learnAll(answering(() => `${randomUUID()} ${new Date(Date.now() + (asked += 1)).toISOString()}`), route, GYM_B);
  expect(worked(still.found)).toBe(true);
  // The same words, but another table changed.
  expect(variesFrom({ answer: '200 ok', changed: ['goals'] }, { answer: '200 ok', changed: ['goals', 'waivers'] })).toBe('changed goals and then goals, waivers');
  expect(variesFrom({ answer: '200 ok', changed: ['goals', 'waivers'] }, { answer: '200 ok', changed: ['waivers', 'goals'] })).toBe('');
});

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
    /** Requests that worked, but not the same way twice, so they are no evidence. */
    const varied: Record<string, string> = {};
    /** Things a route does that were not seen to work in both gyms. */
    const missedActions: Record<string, string> = {};
    const actions: Record<string, number> = {};
    /** Every request that worked in gym A, to be sent again. */
    const working: Array<{ name: string; route: WriteRoute; handler: Handler; found: Found }> = [];
    let linksTried = 0;

    for (const route of routes) {
      const name = `${route.method} ${route.path}`;
      const handler = ((await import(path.join(WEB_ROOT, route.file))) as Record<string, Handler>)[route.method];
      const before = leaks.size;
      const { found: inB, missed: missedInB } = await learnAll(handler, route, GYM_B);
      // Every person in gym A sends what worked in gym B, naming gym B's rows, and then naming gym B itself.
      for (const { body, uuidPath } of inB) {
        for (const { role } of PEOPLE) {
          for (const sent of [body, { ...body, organization_id: GYM_B }]) await send(handler, route, role, GYM_A, sent, uuidPath, GYM_B);
        }
      }
      // And gym A does the same thing properly, to its own row that shares gym B's id.
      const { found: inA, missed: missedInA } = await learnAll(handler, route, GYM_A);
      // And tries to link its own row to gym B's: each id the route takes, asked for or optional, as only gym B holds it.
      for (const { body, uuidPath, role, works, fields } of inA) {
        for (const field of works ? fields.filter((one) => /(^|_)ids?$/.test(snake(one)) && !/organization/i.test(one)) : []) {
          for (const theirs of idsAcross(field)) {
            linksTried += 1;
            await send(handler, route, role, GYM_A, { ...body, [field]: /ids$/i.test(field) ? [theirs] : theirs }, uuidPath);
          }
        }
      }
      for (const found of inA.filter(({ works }) => works)) working.push({ name, route, handler, found });
      for (const [choice, why] of Object.entries({ ...missedInA, ...missedInB })) missedActions[`${name} ${choice}`] = why;
      const described = ([found]: Found[]) => `${found.role}: ${found.answer.slice(0, 160)} <- ${JSON.stringify(found.body).slice(0, 200)}`;
      actions[name] = inA.filter(({ works }) => works).length;
      if ([...leaks].slice(before).some((leak) => !known(leak))) continue;
      const varying = [...inB, ...inA].filter(({ varies }) => varies);
      if (varying.length > 0) varied[name] = varying.map(({ role, varies }) => `${role}: ${varies}`).join(' | ');
      if (worked(inB) && worked(inA)) proven[name] = [...new Set([...inB, ...inA].filter(({ works, steady }) => works && steady).flatMap(({ changed }) => changed))];
      else if (worked(inB)) refusedOnly[name] = described(inA);
      else unproven[name] = described(inB);
    }

    // A guardian of the child in gym B only: the same person, in gym A, may do nothing to the child who shares the id.
    await db.query('select sweep.remove_gym($1, $2)', [['guardian_links'], GYM_A]);
    let unlinkedTried = 0;
    for (const { name, route, handler, found } of working.filter(({ found: { role } }) => role === 'parent')) {
      const outcome = await send(handler, route, 'parent', GYM_A, found.body, found.uuidPath);
      const reachedChild = outcome.touched.filter(({ table, gyms, row, was }) => gyms.includes(GYM_A) && !HOUSEKEEPING.has(table) && (row ?? was)?.athlete_id === ATHLETE);
      unlinkedTried += 1;
      if (reachedChild.length > 0) leaks.add(`${name} as a guardian in gym B only: ${reachedChild.map(({ op, table }) => `${op} ${table}`).join(', ')}`);
    }
    await db.query('select sweep.restore()');

    const after = await fingerprint();
    const changedFrom = (then: Record<string, string>, now: Record<string, string>) => Object.keys(then).filter((table) => then[table] !== now[table]);
    const moved = changedFrom(pristine, after);

    // Gym B's rows go. Whatever gym A writes or is told that was steady before and is not now was made from them.
    const resend = async () => {
      const shapes: Array<Map<string, string>> = [];
      for (const { route, handler, found } of working) shapes.push(shapeOf(await send(handler, route, found.role, GYM_A, found.body, found.uuidPath)));
      return shapes;
    };
    const [first, second] = [await resend(), await resend()];
    await db.query('select sweep.remove_gym($1, $2)', [[...seededTables, 'athletes', 'session_tokens', 'organization_memberships'], GYM_B]);
    const alone = await resend();
    // And back again: a note stamped with the minute it was written changes too, but does not change back.
    await db.query('select sweep.restore()');
    const restored = await resend();
    working.forEach(({ name, found }, index) => {
      const unsteady = new Set([...differing(first[index], second[index]), ...differing(second[index], restored[index])]);
      const swayed = differing(second[index], alone[index]).filter((cell) => !unsteady.has(cell));
      if (swayed.length > 0) leaks.add(`${name} as ${found.role}: differs without gym B's rows: ${[...new Set(swayed.map((cell) => cell.replace(/^\d+ /, '').replace(/\.\w+$/, '')))].sort().join(', ')}`);
    });
    // Gym B came back exactly as it was.
    expect(changedFrom(pristine, await fingerprint())).toEqual([]);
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
        leaks: [...leaks], proven, refusedOnly, unproven, varied, missedActions, moved, actions, resent: working.length, unlinkedTried, linksTried, linksByIdAlone,
      }, null, 1));
    }
    // The undo is exact: the last route met the same two gyms as the first.
    expect(moved).toEqual([]);
    expect([...leaks].filter((leak) => !known(leak))).toEqual([]);
    const asked = (entry: string) => routes.some(({ method, path: route }) => entry === `${method} ${route}` || entry.startsWith(`${method} ${route} `));
    expect(KNOWN_ACROSS.filter((leak) => routes.some(({ method, path: route }) => leak.startsWith(`${method} ${route} `)) && !leaks.has(leak))).toEqual([]);
    // Prove it, or add it to gymIsolationOpen.json.
    const listed = new Set(Object.values(OPEN.write).flat());
    expect([...Object.keys(unproven), ...Object.keys(refusedOnly)].filter((name) => !listed.has(name))).toEqual([]);
    expect(Object.keys(missedActions).filter((action) => !OPEN.writeActions.includes(action))).toEqual([]);
    // A listed route that no longer exists leaves the list.
    if (!only) expect([...listed, ...OPEN.writeActions].filter((entry) => !asked(entry))).toEqual([]);
  });
});
