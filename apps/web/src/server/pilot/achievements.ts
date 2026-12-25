import { randomUUID } from 'node:crypto';

import {
  DEFAULT_PROGRAM,
  RECOGNITION_NOTE_MAX,
  isMilestoneKey,
  isProgram,
  isRecognitionKind,
  type Program,
  type RecognitionKind,
} from '@/src/shared/achievementPaths';
import {
  coachDisplayNameFor,
  deriveCoachDisplayName,
  readStoredCoachSignature,
  staffDisplayNameFor,
} from '@/src/shared/coachDisplayName';

import { query, queryOne } from './db';
import { ConflictError } from './errors';
import type { PoolClient, QueryResultRow } from 'pg';
import { accountDeletedSql } from './deletedAccountSignIn';
import { storedStaffNameSql } from './staffDisplayNameRead';

/**
 * ACHIEVEMENT PERSISTENCE — goals somebody set for themselves, a coach catching
 * somebody being good, non-fight milestones, and who mentors whom.
 *
 * The tables are owned by
 * infra/azure/pilot_slice_postgres_achievements_migration.sql and applied
 * through the apply-migrations workflow. Nothing here issues DDL: a missing
 * table means the migration has not run, and the query should say so loudly
 * rather than create schema from inside a request.
 *
 * ---------------------------------------------------------------------------
 * WHAT THIS MODULE DELIBERATELY CANNOT DO
 * ---------------------------------------------------------------------------
 *
 * IT CANNOT RANK ATHLETES. Every read below takes exactly one athlete_id and
 * returns that athlete's own rows. There is no function here that groups by
 * athlete, counts per athlete, orders athletes, or returns more than one
 * athlete's achievements in a single call — not because a caller is trusted not
 * to ask, but because there is nothing to call. A leaderboard between kids
 * needs a comparable number per athlete and this module refuses to compute one.
 * achievementsNoRanking.test.ts reads this file and fails on the SQL shapes that
 * would produce one.
 *
 * IT CANNOT RECORD A NEGATIVE. Recognition takes a `kind` from a closed
 * positive vocabulary, checked here and checked again by the database. There is
 * no severity, no rating, no numeric column, no "concern" value, and no
 * coach-private visibility flag — the athlete sees every row written about
 * them, which is what stops a record of good things becoming a file kept on
 * somebody.
 *
 * IT CANNOT PUNISH AN ABSENCE. Nothing here reads a last-seen date, computes a
 * gap, expires an award, or writes a decay. Every write is append-only and
 * every award, once written, stays written. See TrainingCard.tsx lines 19-24
 * for why that is load-bearing rather than merely kind.
 *
 * IT CANNOT UN-SAY SOMETHING. There is no update and no delete for a
 * recognition, and no delete for a milestone award. A rescindable compliment
 * is a lever, and the platform should not hand anybody one. The one take-back
 * is an athlete's own "I did it", for ten minutes (undoSelfMilestone, and
 * undoPersonalGoalReached for goals): a slip of their own hand, never a
 * coach's word.
 */

/* ------------------------------------------------------------------------- */
/* A. PERSONAL GOALS — the athlete's own words                                */
/* ------------------------------------------------------------------------- */

export interface PersonalGoal {
  goal_id: string;
  athlete_id: string;
  /** What they wrote. The goal, in their words, unedited. */
  title: string;
  /** Why it matters to them. Optional — a goal does not owe anyone a reason. */
  why_it_matters: string;
  /**
   * Optional. "Show up on the days I don't want to" has no date, and requiring
   * one would turn a goal into something that can be failed on a calendar.
   */
  target_date: string | null;
  set_by_role: string;
  /** null means still working. There is no failed state and no column for one. */
  reached_at: string | null;
  created_at: string;
  updated_at: string;
}

const PERSONAL_GOAL_FIELDS = `goal_id, athlete_id, title, why_it_matters, target_date,
  set_by_role, reached_at, created_at, updated_at`;

/** Long enough for a real sentence, short enough that it stays a goal and not an essay. */
export const GOAL_TITLE_MAX = 160;
export const GOAL_WHY_MAX = 240;

export class InvalidAchievementInput extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidAchievementInput';
  }
}

function requireOwnWords(raw: string, max: number, field: string): string {
  const value = raw.trim();
  if (!value) {
    throw new InvalidAchievementInput(`Missing ${field}`);
  }
  if (value.length > max) {
    throw new InvalidAchievementInput(`Unsupported ${field}: at most ${max} characters`);
  }
  return value;
}

/**
 * A goal the athlete wrote themselves.
 *
 * Written into pilot.goals rather than a second table: one athlete's goals
 * belong in one place, and the SMART-goal path already there keeps working
 * untouched. `goal_kind = 'own_words'` is what tells the two apart on the way
 * back out.
 *
 * `metric` is written as the empty string on purpose. The existing column is
 * NOT NULL and the whole point of this path is that nobody has to invent a
 * measurable proxy for "be a better training partner" before they are allowed
 * to want it.
 */
export async function createPersonalGoal(params: {
  organizationId: string;
  athleteId: string;
  ownWords: string;
  whyItMatters?: string;
  targetDate?: string | null;
  setByRole: string;
}): Promise<PersonalGoal> {
  const title = requireOwnWords(params.ownWords, GOAL_TITLE_MAX, 'goal');
  const why = (params.whyItMatters ?? '').trim().slice(0, GOAL_WHY_MAX);
  const goalId = `goal_${Date.now()}_${randomUUID().substring(0, 8)}`;
  const now = new Date().toISOString();

  const rows = await query<PersonalGoal>(
    `insert into pilot.goals (
       organization_id, goal_id, athlete_id, title, target_date, metric, status,
       goal_kind, own_words, why_it_matters, set_by_role, created_at, updated_at
     ) values ($1,$2,$3,$4,$5,'','active','own_words',$4,$6,$7,$8,$8)
     returning ${PERSONAL_GOAL_FIELDS}`,
    [
      params.organizationId,
      goalId,
      params.athleteId,
      title,
      params.targetDate || null,
      why,
      params.setByRole,
      now,
    ],
  );

  return rows[0];
}

/** One athlete's own-words goals, newest first. Athlete-scoped, like everything here. */
export async function listPersonalGoals(
  organizationId: string,
  athleteId: string,
): Promise<PersonalGoal[]> {
  return query<PersonalGoal>(
    `select ${PERSONAL_GOAL_FIELDS}
     from pilot.goals
     where organization_id = $1 and athlete_id = $2 and goal_kind = 'own_words'
     order by reached_at is null desc, created_at desc`,
    [organizationId, athleteId],
  );
}

/**
 * Reached. Idempotent: `reached_at is null` in the predicate means a second
 * call returns the row unchanged rather than moving the date, so a double-tap
 * on a gym tablet cannot rewrite the day somebody got there.
 *
 * The only un-reach is the athlete's own, for ten minutes, to take back a slip
 * (undoPersonalGoalReached, below). A goal somebody set for themselves and got
 * to is not otherwise something the platform takes back.
 *
 * `athleteId` IS THE AUTHORIZATION, NOT A FILTER. The caller has already
 * decided this athlete is one the actor may act for; naming it in the WHERE
 * clause is what makes the check and the write a single statement. Keyed on
 * goal_id alone -- as this was -- the row was mutated first and its owner
 * compared afterwards, which can only ever report a write that has already
 * committed: an actor authorized for their own athlete could name any other
 * athlete's goal_id and permanently stamp that child's goal reached. The only
 * un-reach (undoPersonalGoalReached, below) is the athlete's own and lasts ten
 * minutes, so a falsified record would not be recoverable through the API, and
 * the guardian-facing read shows a linked guardian their child reaching
 * something they did not.
 *
 * The read-back carries the same predicate for the same reason -- it returns
 * own_words and why_it_matters, a child's goal in their own language, and an
 * unscoped read hands it to whoever guessed the id.
 *
 * Same shape the SMART-goal create path on this table already uses (see
 * app/api/pilot/goals/route.ts, which resolves and authorizes the STORED
 * owner before its upsert): authorize the row you are about to write, not the
 * one the payload names.
 */
export async function markPersonalGoalReached(
  organizationId: string,
  goalId: string,
  athleteId: string,
): Promise<PersonalGoal | null> {
  const now = new Date().toISOString();
  const updated = await query<PersonalGoal>(
    `update pilot.goals
     set reached_at = $3, status = 'completed', updated_at = $3
     where organization_id = $1 and goal_id = $2 and athlete_id = $4
       and goal_kind = 'own_words' and reached_at is null
     returning ${PERSONAL_GOAL_FIELDS}`,
    [organizationId, goalId, now, athleteId],
  );

  if (updated.length > 0) {
    return updated[0];
  }

  return queryOne<PersonalGoal>(
    `select ${PERSONAL_GOAL_FIELDS}
     from pilot.goals
     where organization_id = $1 and goal_id = $2 and athlete_id = $3
       and goal_kind = 'own_words'`,
    [organizationId, goalId, athleteId],
  );
}

/** How long an athlete may take back their own "I did it" (Overwatch, lane U3 L5b, on the UXB Q1 B ruling). */
export const PERSONAL_GOAL_UNDO_WINDOW_MS = 10 * 60 * 1000;

export interface UndonePersonalGoal extends PersonalGoal {
  /** When the mark that was taken back had been made: the audit event carries it. */
  undone_reached_at: string;
}

/**
 * Takes back an athlete's own "I did it" on an own-words goal, within ten
 * minutes of the mark (UXB Q1 B: "one tap plus a short Undo line").
 *
 * Every condition is in the statement, not in the button:
 *   - THE OWNER. `athleteId` is the athlete the route has cleared, and only an
 *     athlete may write here (GOAL_WRITER_ROLES); a goal of anyone else's
 *     matches nothing.
 *   - THE WINDOW. `reached_at >= cutoff` against the server's clock: a mark older
 *     than ten minutes stands, whatever the screen still shows.
 *   - OWN WORDS ONLY. A SMART goal, which a coach may set and track, is never
 *     reached here and never un-reached here.
 * It is a reversal, not a delete: the row stays, `reached_at` goes back to null
 * and `status` to 'active', and the caller writes an audit event that carries
 * the mark it reversed (undone_reached_at).
 */
export async function undoPersonalGoalReached(
  organizationId: string,
  goalId: string,
  athleteId: string,
  now: Date = new Date(),
  /** The caller's transaction, so the reversal and its audit event commit together. */
  client?: PoolClient,
): Promise<UndonePersonalGoal | null> {
  const cutoff = new Date(now.getTime() - PERSONAL_GOAL_UNDO_WINDOW_MS).toISOString();
  const run = async (text: string, params: unknown[]): Promise<UndonePersonalGoal[]> => (
    client ? (await client.query(text, params)).rows as UndonePersonalGoal[] : query<UndonePersonalGoal>(text, params)
  );
  const rows = await run(
    `with prior as (
       select goal_id, reached_at
       from pilot.goals
       where organization_id = $1 and goal_id = $2 and athlete_id = $3
         and goal_kind = 'own_words' and reached_at is not null and reached_at >= $5
       for update
     )
     update pilot.goals g
     set reached_at = null, status = 'active', updated_at = $4
     from prior
     where g.organization_id = $1 and g.goal_id = prior.goal_id and g.athlete_id = $3
     returning g.goal_id, g.athlete_id, g.title, g.why_it_matters, g.target_date,
       g.set_by_role, g.reached_at, g.created_at, g.updated_at,
       prior.reached_at as undone_reached_at`,
    [organizationId, goalId, athleteId, now.toISOString(), cutoff],
  );
  return rows[0] ?? null;
}

/* ------------------------------------------------------------------------- */
/* B. RECOGNITION — a coach catching somebody being good                      */
/* ------------------------------------------------------------------------- */

export interface Recognition {
  recognition_id: string;
  athlete_id: string;
  coach_display_name: string;
  kind: RecognitionKind;
  note: string;
  created_at: string;
}

/**
 * coach_account_id is written but NOT returned.
 *
 * The athlete is told who said it, by name, because an unsigned compliment is
 * a system notification and this is supposed to be a person. The account
 * identifier behind that name is an internal fact with no reason to reach a
 * client, and it is the one field that would make a recognition feed joinable
 * against anything else.
 */
const RECOGNITION_FIELDS = 'recognition_id, athlete_id, coach_display_name, kind, note, created_at';

/** Nothing calls for more than this at once; the cap keeps one athlete's wall bounded. */
export const RECOGNITION_PAGE_MAX = 100;

// The name a recognition is signed with: one function, shared with the
// client (src/shared/coachDisplayName.ts carries its reasoning).
export { deriveCoachDisplayName };

export async function getCoachDisplayName(
  organizationId: string,
  accountId: string,
): Promise<string> {
  const member = await memberName(organizationId, accountId);
  return coachDisplayNameFor(member?.staff_display_name, member?.login_email, accountId);
}

/**
 * The coach's titled name ("Coach Jordan", as getCoachDisplayName), or NULL when nobody can be named (no typed name and no usable login). ONE read of the member, where calling getCoachDisplayName and
 * getStaffDisplayName would be two. For the coach readers' writer name only (coachWriterNames.ts): a writer who cannot be named is null there, never the floor phrase "Your coach", which on a coach's own
 * screen reads as the viewer. The null test is exactly staffDisplayNameFor's, so it agrees with getStaffDisplayName (null exactly when the floor would be printed).
 */
export async function getCoachDisplayNameOrNull(
  organizationId: string,
  accountId: string,
): Promise<string | null> {
  const member = await memberName(organizationId, accountId);
  if (staffDisplayNameFor(member?.staff_display_name, member?.login_email) === null) return null;
  return coachDisplayNameFor(member?.staff_display_name, member?.login_email);
}

/**
 * The same person named without the "Coach" title, or null when they cannot
 * be named. For a record a non-coach can author (a training hold placed by an
 * organization admin, #1558 item three): calling an admin "Coach" points a
 * family at the wrong person.
 */
export async function getStaffDisplayName(
  organizationId: string,
  accountId: string,
): Promise<string | null> {
  const member = await memberName(organizationId, accountId);
  return staffDisplayNameFor(member?.staff_display_name, member?.login_email);
}

/** The floor for a staff note's author who is not a coach and cannot be named (F-058; wording PROPOSED). */
export const STAFF_AUTHOR_NAME_FLOOR = 'Gym office';

/**
 * Who wrote a staff note, by the role the note was written in. A coach reads
 * as getCoachDisplayName does; an organization admin (or the legacy 'admin'
 * spelling) by name without the "Coach" title, or the office floor. F-058: the
 * admin's own capacity note was signed "Coach Ppbf".
 */
export async function getStaffAuthorName(
  organizationId: string,
  accountId: string,
  authorRole: string,
): Promise<string> {
  if (authorRole === 'coach') return getCoachDisplayName(organizationId, accountId);
  return (await getStaffDisplayName(organizationId, accountId)) ?? STAFF_AUTHOR_NAME_FLOOR;
}

async function memberName(
  organizationId: string,
  accountId: string,
): Promise<{ login_email: string | null; staff_display_name: string | null } | null> {
  /* HOMED HERE, *OR* ACTIVELY A MEMBER HERE.
   *
   * pilot.accounts holds ONE row per account with ONE home organization_id, so
   * filtering on it alone answers "is this the account's home gym" -- which is
   * not the question. A coach whose home gym is elsewhere can hold an active
   * membership here and author perfectly ordinary records: that is the case
   * hasBlockWriteMembership exists for, and athleteDevelopmentBlocks.pg.test.ts
   * has a case named for it ("a coach whose home organization is elsewhere may
   * still author here, if their membership is active").
   *
   * With the home-org filter alone that coach resolved to NO ROW, and every
   * surface fell back to the phrase "Your coach" -- silently, and precisely
   * for the multi-gym coaches the membership model exists to support. It hit
   * all five callers: recognitions, behavior standards, the One Percent Club
   * and both development-block surfaces, including the family page, where
   * naming the coach is the entire point.
   *
   * TENANCY IS NOT WIDENED BY THIS. The membership must be in the ASKING
   * organization and must be ACTIVE, so a caller can still only name people
   * who are actually in their gym. An account with neither claim on this
   * organization returns no row and still falls back to the phrase -- which
   * is the right answer, not a bug: you should not be able to name a stranger
   * by holding their account id.
   */
  /* A DELETED ACCOUNT IS NOT NAMED. deleted_at is the one mark of deletion
   * (deletedAccountSignIn.ts); an account carrying it falls to the floor
   * phrase on every surface that names a coach, the same answer as a lapsed
   * membership. The app's deletion routes mark guardian and athlete logins
   * only (dataDeletion.ts); a staff login gets the mark from the account
   * cleanup script (scripts/lib/account-cleanup-plan.mjs) or by hand. The
   * family screens read this function (OD-2026-10-06-025 ruling 2), and a
   * name is not something a deleted person keeps lending to records. */
  /* THE NAME THE GYM TYPED (Q1 part B) is read for THIS organization only,
   * and storedStaffNameSql narrows further: an active membership here in a
   * role that may carry a name. A coach homed here with no membership row
   * keeps the name from the login. */
  return queryOne<{ login_email: string | null; staff_display_name: string | null }>(
    `select a.login_email, ${storedStaffNameSql('$1', 'a.account_id')} as staff_display_name
     from pilot.accounts a
     where a.account_id = $2
       and not ${accountDeletedSql('a')}
       and (
         a.organization_id = $1
         or exists (
           select 1 from pilot.organization_memberships om
           where om.account_id = a.account_id
             and om.organization_id = $1
             and om.active_flag = true
         )
       )`,
    [organizationId, accountId],
  );
}

export async function createRecognition(params: {
  organizationId: string;
  athleteId: string;
  coachAccountId: string;
  coachDisplayName: string;
  kind: string;
  note?: string;
}, client?: PoolClient): Promise<Recognition> {
  const { recognition } = await insertRecognition(params, undefined, client);
  return recognition;
}

/**
 * createRecognition for a send the page may repeat (LOSTREPLY-1, 23F-F10).
 *
 * The page makes one UUID per intended send and reuses it on a retry after a
 * lost reply. The row's id is `recog_<uuid>` and pilot.recognitions is already
 * primary key (organization_id, recognition_id), so the insert skips a repeat
 * and the schema is unchanged. A repeat is the SAME recognition only for the
 * same athlete, author, kind and note; anything else under that id is a
 * conflict, so an id cannot overwrite or probe another record. `replayed`
 * tells the caller the first send already wrote its audit row.
 */
export async function createRecognitionOnce(params: {
  organizationId: string;
  athleteId: string;
  coachAccountId: string;
  coachDisplayName: string;
  kind: string;
  note?: string;
  requestId: string;
}, client?: PoolClient): Promise<{ recognition: Recognition; replayed: boolean }> {
  return insertRecognition(params, `recog_${params.requestId.toLowerCase()}`, client);
}

async function insertRecognition(
  params: {
    organizationId: string;
    athleteId: string;
    coachAccountId: string;
    coachDisplayName: string;
    kind: string;
    note?: string;
  },
  fixedId: string | undefined,
  client?: PoolClient,
): Promise<{ recognition: Recognition; replayed: boolean }> {
  // Checked here and by pilot_recognitions_kind_check. Both, deliberately: the
  // constraint is the thing that cannot be bypassed, and this is the thing that
  // gives the coach a sentence instead of SQLSTATE 23514.
  if (!isRecognitionKind(params.kind)) {
    throw new InvalidAchievementInput('Unsupported recognition');
  }

  // Truncated rather than rejected. A coach with taped hands who runs long
  // should not lose what they typed to a validation error — and the cap is what
  // keeps this a sentence rather than a report.
  const note = (params.note ?? '').trim().slice(0, RECOGNITION_NOTE_MAX);
  const recognitionId = fixedId ?? `recog_${Date.now()}_${randomUUID().substring(0, 8)}`;
  const run = async <T extends QueryResultRow>(text: string, values: unknown[]): Promise<T[]> =>
    client ? (await client.query<T>(text, values)).rows : query<T>(text, values);

  const rows = await run<Recognition>(
    `insert into pilot.recognitions (
       organization_id, recognition_id, athlete_id, coach_account_id,
       coach_display_name, kind, note
     ) values ($1,$2,$3,$4,$5,$6,$7)
     ${fixedId ? 'on conflict (organization_id, recognition_id) do nothing' : ''}
     returning ${RECOGNITION_FIELDS}`,
    [
      params.organizationId,
      recognitionId,
      params.athleteId,
      params.coachAccountId,
      params.coachDisplayName.trim() || 'Your coach',
      params.kind,
      note,
    ],
  );
  if (rows.length > 0) {
    return { recognition: rows[0], replayed: false };
  }

  const stored = await run<Recognition & { coach_account_id: string }>(
    `select ${RECOGNITION_FIELDS}, coach_account_id
     from pilot.recognitions
     where organization_id = $1 and recognition_id = $2`,
    [params.organizationId, recognitionId],
  );
  const row = stored[0];
  if (
    !row
    || row.athlete_id !== params.athleteId
    || row.coach_account_id !== params.coachAccountId
    || row.kind !== params.kind
    || row.note !== note
  ) {
    throw new ConflictError('That recognition id is already used for a different recognition.');
  }
  // Never returns the coach account id (see Recognition): only the fields of
  // RECOGNITION_FIELDS are copied out.
  return {
    recognition: {
      recognition_id: row.recognition_id,
      athlete_id: row.athlete_id,
      coach_display_name: row.coach_display_name,
      kind: row.kind,
      note: row.note,
      created_at: row.created_at,
    } as Recognition,
    replayed: true,
  };
}

/**
 * Where the next page of one athlete's recognitions starts: the last row of
 * the page before. `created_at` is the database's own text for the instant
 * (`created_at::text`, microseconds and all), never the JavaScript date the
 * rows carry, which keeps only milliseconds: a position built from that date
 * could skip or repeat a recognition filed in the same millisecond.
 */
export interface RecognitionCursor {
  created_at: string;
  recognition_id: string;
}

/**
 * One athlete's recognitions, newest first, a page at a time.
 *
 * Takes exactly one athlete_id and has no variant that takes a list. That is
 * the point: this is the only read of pilot.recognitions in the codebase, so
 * there is no query anywhere that can put two athletes' recognitions side by
 * side, and therefore none that can order them.
 *
 * `after` is a position in the order (`created_at desc, recognition_id desc`),
 * not an offset, so a recognition filed between two pages neither skips a row
 * nor repeats one. One row past the page is read, so `next` is set only when
 * there really is an older one. Never a count, and never the coach's account
 * id.
 */
export async function listRecognitionsForAthlete(
  organizationId: string,
  athleteId: string,
  limit = 50,
  after: RecognitionCursor | null = null,
): Promise<{ items: Recognition[]; next: RecognitionCursor | null }> {
  const bounded = Math.min(Math.max(Math.trunc(limit) || 0, 1), RECOGNITION_PAGE_MAX);
  const rows = await query<Recognition & { cursor_at: string }>(
    `select ${RECOGNITION_FIELDS}, created_at::text as cursor_at
     from pilot.recognitions
     where organization_id = $1 and athlete_id = $2
       and ($4::timestamptz is null or (created_at, recognition_id) < ($4::timestamptz, $5::text))
     order by created_at desc, recognition_id desc
     limit $3`,
    [organizationId, athleteId, bounded + 1, after?.created_at ?? null, after?.recognition_id ?? null],
  );
  const page = rows.slice(0, bounded);
  const last = page[page.length - 1];
  const next: RecognitionCursor | null = rows.length > bounded && last
    ? { created_at: last.cursor_at, recognition_id: last.recognition_id }
    : null;
  // A signature stored before the role-word rule reads as the rule writes it
  // now (readStoredCoachSignature); the stored text is left as it is.
  return {
    items: page.map((row) => ({
      recognition_id: row.recognition_id,
      athlete_id: row.athlete_id,
      coach_display_name: readStoredCoachSignature(row.coach_display_name),
      kind: row.kind,
      note: row.note,
      created_at: row.created_at,
    })),
    next,
  };
}

/* ------------------------------------------------------------------------- */
/* C. NON-FIGHT MILESTONES                                                    */
/* ------------------------------------------------------------------------- */

export interface MilestoneAward {
  athlete_id: string;
  milestone_key: string;
  awarded_by_role: string;
  note: string;
  awarded_at: string;
}

const MILESTONE_FIELDS = 'athlete_id, milestone_key, awarded_by_role, note, awarded_at';

const AWARDER_ROLES = ['coach', 'self', 'parent'] as const;
type AwarderRole = (typeof AWARDER_ROLES)[number];

function isAwarderRole(value: unknown): value is AwarderRole {
  return AWARDER_ROLES.includes(value as AwarderRole);
}

/**
 * Marks a milestone. Idempotent by the primary key: awarding the same milestone
 * twice keeps the FIRST date, because the day it happened is the fact and a
 * second tap is not a second achievement.
 *
 * That idempotence is also what keeps the table from ever holding a per-athlete
 * count worth ranking — one row per milestone per athlete, maximum.
 *
 * AN UNDONE ROW COMES BACK. When the athlete took their own mark back
 * (undoSelfMilestone), the row stays with undone_at set; marking it again --
 * the real reach, or a coach's award -- brings that same row back with this
 * mark's role, account, note and date.
 *
 * A COACH'S MARK ON THE ATHLETE'S FRESH AWARD MAKES IT THE COACH'S. A coach
 * whose screen was read before the athlete tapped "I did it" can mark the same
 * milestone a minute later. Left as the athlete's, the athlete's Undo would
 * then take away a milestone the coach marked (OD-2026-10-17-003: "never
 * touches a coach's mark"). So, while the athlete could still undo it (the
 * same ten minutes), it becomes the coach's award -- the FIRST date kept, the
 * coach's note only if one was given -- and the database refuses any undo of
 * it (pilot_athlete_milestones_undo_self_only). An older self award is past
 * any undo, so it stays the athlete's: a certificate does not say a coach
 * watched a day the coach did not see.
 *
 * Nothing else is rewritten: the `where` on the conflict leaves every other
 * standing award, and its first date, alone. An athlete marking a coach's
 * award changes nothing.
 */
export async function awardMilestone(params: {
  organizationId: string;
  athleteId: string;
  milestoneKey: string;
  awardedByRole: string;
  awardedByAccountId?: string | null;
  note?: string;
}): Promise<MilestoneAward | null> {
  if (!isMilestoneKey(params.milestoneKey)) {
    throw new InvalidAchievementInput('Unsupported milestone');
  }
  if (!isAwarderRole(params.awardedByRole)) {
    throw new InvalidAchievementInput('Unsupported awarded_by_role');
  }

  await query(
    `insert into pilot.athlete_milestones (
       organization_id, athlete_id, milestone_key, awarded_by_role,
       awarded_by_account_id, note
     ) values ($1,$2,$3,$4,$5,$6)
     on conflict (organization_id, athlete_id, milestone_key) do update
       set awarded_by_role = excluded.awarded_by_role,
           awarded_by_account_id = excluded.awarded_by_account_id,
           note = case when pilot.athlete_milestones.undone_at is not null then excluded.note
                       else coalesce(nullif(excluded.note, ''), pilot.athlete_milestones.note) end,
           awarded_at = case when pilot.athlete_milestones.undone_at is not null then now()
                             else pilot.athlete_milestones.awarded_at end,
           undone_at = null
       where pilot.athlete_milestones.undone_at is not null
          or (pilot.athlete_milestones.awarded_by_role = 'self' and excluded.awarded_by_role <> 'self'
              and pilot.athlete_milestones.awarded_at >= now() - $7 * interval '1 minute')`,
    [
      params.organizationId,
      params.athleteId,
      params.milestoneKey,
      params.awardedByRole,
      params.awardedByAccountId ?? null,
      (params.note ?? '').trim().slice(0, RECOGNITION_NOTE_MAX),
      MILESTONE_UNDO_WINDOW_MINUTES,
    ],
  );

  // Read back rather than returning the insert: on a conflict the insert
  // returns nothing, and the caller still needs the award that already exists.
  return queryOne<MilestoneAward>(
    `select ${MILESTONE_FIELDS}
     from pilot.athlete_milestones
     where organization_id = $1 and athlete_id = $2 and milestone_key = $3
       and undone_at is null`,
    [params.organizationId, params.athleteId, params.milestoneKey],
  );
}

/** How long an athlete may take back their own milestone "I did it" (OD-2026-10-17-003). */
export const MILESTONE_UNDO_WINDOW_MINUTES = 10;

export interface UndoneMilestone {
  athlete_id: string;
  milestone_key: string;
  /** When the mark that was taken back had been made: the audit event carries it. */
  undone_awarded_at: string;
  undone_at: string;
}

/**
 * Takes back an athlete's own "I did it" on a milestone, within ten minutes of
 * the mark (OD-2026-10-17-003: "10-minute undo of their own mark; never touches
 * a coach's mark; history kept").
 *
 * Every condition is in the statement, not in the button:
 *   - THE OWNER. `athleteId` is the athlete the route has cleared, and only an
 *     athlete may undo; `actorAccountId` must be the account that made the
 *     mark. Another athlete's award, or one made from another account,
 *     matches nothing.
 *   - THEIR OWN MARK ONLY. `awarded_by_role = 'self'`: a coach's award is never
 *     taken back here -- and the database refuses it too
 *     (pilot_athlete_milestones_undo_self_only).
 *   - THE WINDOW, BY THE DATABASE'S CLOCK. awarded_at was written by the
 *     database's now(), so the window is measured on the same clock: a mark
 *     older than ten minutes stands, whatever the screen still shows.
 *   - ONCE. An award already undone matches nothing.
 * It is a reversal, not a delete: the row stays with undone_at set, every read
 * that shows or counts awards leaves it out, and the caller writes an audit
 * event carrying the mark it reversed (undone_awarded_at).
 */
export async function undoSelfMilestone(params: {
  organizationId: string;
  athleteId: string;
  milestoneKey: string;
  actorAccountId: string;
  /** The caller's transaction, so the reversal and its audit event commit together. */
  client?: PoolClient;
}): Promise<UndoneMilestone | null> {
  const text = `update pilot.athlete_milestones
     set undone_at = now()
     where organization_id = $1 and athlete_id = $2 and milestone_key = $3
       and awarded_by_role = 'self' and awarded_by_account_id = $4
       and undone_at is null
       and awarded_at >= now() - $5 * interval '1 minute'
     returning athlete_id, milestone_key, awarded_at as undone_awarded_at, undone_at`;
  const values = [
    params.organizationId,
    params.athleteId,
    params.milestoneKey,
    params.actorAccountId,
    MILESTONE_UNDO_WINDOW_MINUTES,
  ];
  const rows = params.client
    ? (await params.client.query(text, values)).rows as UndoneMilestone[]
    : await query<UndoneMilestone>(text, values);
  return rows[0] ?? null;
}

/**
 * The cumulative number of completed sessions, which is what the consistency
 * track is computed from.
 *
 * A COUNT, and only a count. It cannot see a date, a gap, or an ordering, so
 * nothing derived from it can punish an absence — the same property the
 * training card's own count has, and the reason both are safe.
 *
 * It lives here rather than being read from the sessions list because the
 * family-facing surface needs it and a parent is not admitted to
 * /api/pilot/sessions/list, which returns every session's date, RPE and notes.
 * A number is the whole of what a progression needs; the session log is not.
 */
export async function countCompletedSessions(
  organizationId: string,
  athleteId: string,
): Promise<number> {
  const row = await queryOne<{ completed: string }>(
    `select count(*)::text as completed
     from pilot.sessions
     where organization_id = $1 and athlete_id = $2 and completed_flag = true`,
    [organizationId, athleteId],
  );

  const parsed = Number(row?.completed ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

export async function listMilestoneAwards(
  organizationId: string,
  athleteId: string,
): Promise<MilestoneAward[]> {
  return query<MilestoneAward>(
    `select ${MILESTONE_FIELDS}
     from pilot.athlete_milestones
     where organization_id = $1 and athlete_id = $2 and undone_at is null
     order by awarded_at desc`,
    [organizationId, athleteId],
  );
}

/* ------------------------------------------------------------------------- */
/* D. MENTORSHIP                                                              */
/* ------------------------------------------------------------------------- */

export interface Mentorship {
  mentorship_id: string;
  mentor_athlete_id: string;
  mentor_name: string;
  mentee_athlete_id: string;
  mentee_name: string;
  started_on: string;
  ended_on: string | null;
  note: string;
}

// Names are joined in because a mentorship is only useful as two people, and a
// client that had to resolve two athlete_ids to names would need a roster read
// it is not entitled to.
const MENTORSHIP_SELECT = `select m.mentorship_id, m.mentor_athlete_id,
    coalesce(mentor.full_name, '') as mentor_name,
    m.mentee_athlete_id, coalesce(mentee.full_name, '') as mentee_name,
    m.started_on, m.ended_on, m.note
  from pilot.mentorships m
  left join pilot.athletes mentor
    on mentor.organization_id = m.organization_id and mentor.athlete_id = m.mentor_athlete_id
  left join pilot.athletes mentee
    on mentee.organization_id = m.organization_id and mentee.athlete_id = m.mentee_athlete_id`;

/**
 * Both directions for one athlete: who they mentor, and who mentors them.
 *
 * One call rather than two, because the point of the feature is that the
 * relationship is visible on BOTH sides — a mentee who could only see up, or a
 * mentor who could only see down, would be half a community structure.
 *
 * Open pairings first; a closed one is history, never a failure.
 */
export async function listMentorshipsForAthlete(
  organizationId: string,
  athleteId: string,
): Promise<Mentorship[]> {
  return query<Mentorship>(
    `${MENTORSHIP_SELECT}
     where m.organization_id = $1
       and (m.mentor_athlete_id = $2 or m.mentee_athlete_id = $2)
       -- Scope B: a pairing with an athlete who has been deleted is marked
       -- deleted with them; the other side no longer sees it. (Left joins:
       -- a missing athlete row reads as not deleted, as before.)
       and mentor.deleted_at is null
       and mentee.deleted_at is null
     order by m.ended_on is null desc, m.started_on desc`,
    [organizationId, athleteId],
  );
}

/**
 * WHAT A FAMILY IS SENT ABOUT A PAIRING (audit F-11).
 *
 * A pairing row names two children. An athlete or parent reading one of them
 * is entitled to that child, not the other (ORGANIZATION_ROLE_MODEL.md: an
 * athlete is denied other athlete records, a parent unrelated ones). So the
 * other child's athlete id is not sent, and neither is the coach's note on the
 * pairing. The other child's name is sent short, first name and last initial
 * (Jason 2026-12-24, F-11: "B: First + last initial"; familyPartnerName
 * below), so the full name never reaches a family's browser. The dates stay.
 * The asked-about child keeps its own id and its own name, unchanged, in
 * whichever columns are theirs, which is how the screen tells which side of
 * the pairing it is on.
 *
 * Named fields, never a spread (the contract familyRecordView.ts states): a
 * column a later change adds to the row reaches a family only if it is
 * written in here.
 */
export interface FamilyMentorship {
  mentorship_id: string;
  mentor_athlete_id: string | null;
  mentor_name: string;
  mentee_athlete_id: string | null;
  mentee_name: string;
  started_on: string;
  ended_on: string | null;
  note: null;
}

// One word of a name that can be shown: letters and their combining marks,
// with at most one hyphen or apostrophe between letters ("Ana-Rose",
// "O'Testa", "O’Testa"), or a one-letter initial with a period ("S.").
const PLAIN_NAME_WORD = /^(?:(?:\p{L}\p{M}*)+(?:['\u2019-](?:\p{L}\p{M}*)+)?|\p{L}\p{M}*\.)$/u;
// Characters that render as nothing, some of which are letters or marks (the
// Hangul fillers U+3164, U+FFA0, U+115F, U+1160; U+034F): they would join a
// first name to the surname on screen (Claude review P1 on 57452a20).
const INVISIBLE = /\p{Default_Ignorable_Code_Point}/u;
// A one-character Han or Hangul surname is the whole surname, not an initial
// (Claude review P2 on 57452a20).
const WHOLE_SURNAME_SCRIPT = /\p{Script=Han}|\p{Script=Hangul}/u;

/**
 * The first word of the recorded name, a space, the first letter of the last
 * word and a period: "Rowan Sampleton" is "Rowan S.", "Mira Lee Fixturely" is
 * "Mira F.". Only the name comes in, so nothing here can fall back to a login,
 * an email or an id.
 *
 * ONLY WHEN THE RECORD IS SAFE TO SHORTEN (CHATGPT CHANGES F1 on ad9cebb8;
 * allowlist from Claude review N1 on b5651804; App Overwatch 2026-12-24).
 * pilot.athletes keeps one full_name and no name parts
 * (infra/azure/pilot_slice_postgres.sql:87), and the roster import takes any
 * non-empty name (rosterImport.ts:342). So "First L." is sent only when the
 * trimmed name is two or more words split by plain spaces, and every word, as
 * recorded and after NFKC, is a PLAIN_NAME_WORD with nothing INVISIBLE in
 * it. Any other character gives '': punctuation (";", ":", "(", "/", any
 * comma), symbols, digits, "@" in any width, format or control characters
 * (zero-width space, soft hyphen, word joiner, tab, line break), invisible
 * fillers, and any space other than a plain one. The initial is the first
 * letter of the last word after NFKC; it is '' when that folds to more than
 * one letter (a ligature such as U+FB00 "ff") or is Han or Hangul, where one
 * character is the whole surname. '' is the fallback the screen already shows
 * for an unnamed child, never the raw name.
 *
 * LIMIT: one free-text full_name cannot say which word is the surname, so a
 * surname written first without punctuation ("Sampleton Rowan") still shows
 * "Sampleton R.". Only stored name parts could tell them apart.
 */
export function familyPartnerName(name: string | null | undefined): string {
  const words = (name ?? '').trim().split(/ +/).filter(Boolean);
  const plain = (word: string) =>
    [word, word.normalize('NFKC')].every((form) => PLAIN_NAME_WORD.test(form) && !INVISIBLE.test(form));
  if (words.length < 2 || !words.every(plain)) return '';
  const initial = (words[words.length - 1].match(/^\p{L}\p{M}*/u)?.[0] ?? '').normalize('NFKC');
  if (!/^\p{L}\p{M}*$/u.test(initial) || WHOLE_SURNAME_SCRIPT.test(initial)) return '';
  return `${words[0]} ${initial}.`;
}

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The short form of every other child in ONE family response, by athlete id.
 *
 * COLLISION RULE (App Overwatch 2026-12-24, within "B: First + last initial"):
 * letters are never added. Different children (different athlete ids) whose
 * short forms match keep that short form and each get a neutral number, in
 * the order of their pairing start date, oldest first: "Rowan T. (1)", "Rowan
 * T. (2)". A child in more than one pairing goes by its oldest start date. A
 * tie breaks on athlete id order (the id is never sent). The same child keeps
 * one number within a response. The numbering is per response: another
 * response, with other pairings in it, can number the same child differently.
 * A missing name ('') is never numbered, so the screen keeps its fallback. A
 * numbered form cannot equal an unnumbered one (those end in "."), so the
 * forms that come out are distinct.
 */
export function familyPartnerNames(
  partners: readonly { id: string; name: string; startedOn: string }[],
): Map<string, string> {
  const children = new Map<string, { short: string; since: string }>();
  for (const { id, name, startedOn } of partners) {
    const seen = children.get(id);
    if (!seen) children.set(id, { short: familyPartnerName(name), since: startedOn });
    else if (startedOn < seen.since) seen.since = startedOn;
  }
  const sameShort = new Map<string, string[]>();
  for (const [id, { short }] of children) sameShort.set(short, [...(sameShort.get(short) ?? []), id]);
  const names = new Map<string, string>();
  for (const [short, ids] of sameShort) {
    if (ids.length < 2 || short === '') {
      for (const id of ids) names.set(id, short);
      continue;
    }
    const since = (id: string) => children.get(id)?.since ?? '';
    ids.sort((a, b) => byText(since(a), since(b)) || byText(a, b));
    ids.forEach((id, at) => names.set(id, `${short} (${at + 1})`));
  }
  return names;
}

function otherChildren(
  rows: readonly Mentorship[],
  athleteId: string,
): { id: string; name: string; startedOn: string }[] {
  return rows.flatMap((row) =>
    [
      { id: row.mentor_athlete_id, name: row.mentor_name, startedOn: row.started_on },
      { id: row.mentee_athlete_id, name: row.mentee_name, startedOn: row.started_on },
    ].filter((side) => side.id !== athleteId),
  );
}

/** One row. A missing short form is '' (the screen's fallback), never the full name. */
export function toFamilyMentorship(
  row: Mentorship,
  athleteId: string,
  shortNames: ReadonlyMap<string, string> = familyPartnerNames(otherChildren([row], athleteId)),
): FamilyMentorship {
  const own = (id: string) => id === athleteId;
  return {
    mentorship_id: row.mentorship_id,
    mentor_athlete_id: own(row.mentor_athlete_id) ? row.mentor_athlete_id : null,
    mentor_name: own(row.mentor_athlete_id) ? row.mentor_name : (shortNames.get(row.mentor_athlete_id) ?? ''),
    mentee_athlete_id: own(row.mentee_athlete_id) ? row.mentee_athlete_id : null,
    mentee_name: own(row.mentee_athlete_id) ? row.mentee_name : (shortNames.get(row.mentee_athlete_id) ?? ''),
    started_on: row.started_on,
    ended_on: row.ended_on,
    note: null,
  };
}

/** A whole family response: the collision numbering runs over every row in it. */
export function toFamilyMentorships(rows: readonly Mentorship[], athleteId: string): FamilyMentorship[] {
  const shortNames = familyPartnerNames(otherChildren(rows, athleteId));
  return rows.map((row) => toFamilyMentorship(row, athleteId, shortNames));
}

const UNIQUE_VIOLATION = '23505';

export class MentorshipAlreadyOpenError extends Error {
  constructor() {
    super('These two are already paired up.');
    this.name = 'MentorshipAlreadyOpenError';
  }
}

export async function createMentorship(params: {
  organizationId: string;
  mentorAthleteId: string;
  menteeAthleteId: string;
  createdByAccountId: string;
  note?: string;
}): Promise<Mentorship> {
  if (params.mentorAthleteId === params.menteeAthleteId) {
    throw new InvalidAchievementInput('An athlete cannot mentor themselves');
  }

  const mentorshipId = `mentor_${Date.now()}_${randomUUID().substring(0, 8)}`;

  try {
    await query(
      `insert into pilot.mentorships (
         organization_id, mentorship_id, mentor_athlete_id, mentee_athlete_id,
         created_by_account_id, note
       ) values ($1,$2,$3,$4,$5,$6)`,
      [
        params.organizationId,
        mentorshipId,
        params.mentorAthleteId,
        params.menteeAthleteId,
        params.createdByAccountId,
        (params.note ?? '').trim().slice(0, RECOGNITION_NOTE_MAX),
      ],
    );
  } catch (error) {
    // Only the partial unique index can hold "one open pairing per couple" --
    // two concurrent creates each read no existing row and both write.
    const { code } = (error ?? {}) as { code?: unknown };
    if (code === UNIQUE_VIOLATION) {
      throw new MentorshipAlreadyOpenError();
    }
    throw error;
  }

  const created = await queryOne<Mentorship>(
    `${MENTORSHIP_SELECT} where m.organization_id = $1 and m.mentorship_id = $2`,
    [params.organizationId, mentorshipId],
  );

  if (!created) {
    throw new Error('Mentorship was not written');
  }

  return created;
}

export interface MentorshipAthleteIds {
  mentor_athlete_id: string;
  mentee_athlete_id: string;
}

/**
 * The two athletes a mentorship is bound to, for authorizing an action on it
 * BEFORE mutating the row. Deliberately minimal: it reads only the ids the
 * access checks need, straight from pilot.mentorships with no join, so no
 * mentor/mentee name or other PII is loaded before the caller is authorized.
 * Both ids are set at creation and never reassigned. BOTH are returned
 * because ending a pairing changes both kids' screens, so the caller must
 * reach both -- the same rule POST applies when it creates one.
 */
export async function getMentorshipAthleteIds(
  organizationId: string,
  mentorshipId: string,
): Promise<MentorshipAthleteIds | null> {
  return queryOne<MentorshipAthleteIds>(
    'select mentor_athlete_id, mentee_athlete_id from pilot.mentorships where organization_id = $1 and mentorship_id = $2',
    [organizationId, mentorshipId],
  );
}

/**
 * Closes a pairing. There is no outcome and no reason: people move on, and the
 * schema has nowhere to record that a mentorship "did not work out".
 */
export async function endMentorship(
  organizationId: string,
  mentorshipId: string,
): Promise<Mentorship | null> {
  await query(
    `update pilot.mentorships
     set ended_on = current_date
     where organization_id = $1 and mentorship_id = $2 and ended_on is null`,
    [organizationId, mentorshipId],
  );

  return queryOne<Mentorship>(
    `${MENTORSHIP_SELECT} where m.organization_id = $1 and m.mentorship_id = $2`,
    [organizationId, mentorshipId],
  );
}

/* ------------------------------------------------------------------------- */
/* E. THE PROGRAM SOMEBODY CAME FOR                                           */
/* ------------------------------------------------------------------------- */

/**
 * Which progression this athlete sees. A missing row is not an error and not a
 * gap in the data — it is somebody who has not been asked yet, and they get the
 * general path, which is complete on its own.
 */
export async function getAthleteProgram(
  organizationId: string,
  athleteId: string,
): Promise<Program> {
  const row = await queryOne<{ program: string }>(
    `select program from pilot.athlete_programs
     where organization_id = $1 and athlete_id = $2`,
    [organizationId, athleteId],
  );

  return isProgram(row?.program) ? row.program : DEFAULT_PROGRAM;
}

export async function setAthleteProgram(params: {
  organizationId: string;
  athleteId: string;
  program: string;
}): Promise<Program> {
  if (!isProgram(params.program)) {
    throw new InvalidAchievementInput('Unsupported program');
  }

  await query(
    `insert into pilot.athlete_programs (organization_id, athlete_id, program, updated_at)
     values ($1,$2,$3, now())
     on conflict (organization_id, athlete_id) do update set
       program = excluded.program,
       updated_at = excluded.updated_at`,
    [params.organizationId, params.athleteId, params.program],
  );

  return params.program;
}
