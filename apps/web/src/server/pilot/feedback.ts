import { FEEDBACK_ACKNOWLEDGEMENT } from '@/lib/feedbackWording';
import { GYM_TIME_ZONE } from '../../lib/gymTime';

import type { PilotRole } from './contracts';
import { query } from './db';
import { submissionWriterNotDeletedSql } from './deletedAthletes';
import { scanForSafetyLanguage } from './feedbackSafetyScan';

/**
 * The comment box: what any signed-in person tells the gym is broken,
 * frustrating, missing, or worth building.
 *
 * pilot.feedback_submissions is owned by
 * infra/azure/pilot_slice_postgres_feedback_migration.sql and applied through
 * the migration runner. Nothing here creates schema.
 *
 * TWO THINGS IN THIS FILE ARE LOAD-BEARING.
 *
 * 1. THE ROUTE IS DECIDED ONCE, AT WRITE TIME. decideFeedbackRoute runs in
 *    createFeedbackSubmission and the answer is stored. No read path re-derives
 *    it, and the database's freeze trigger refuses to let anything rewrite it.
 *    Detection rules are meant to be edited; a child who was told a person
 *    would read their words does not get reclassified out of that queue months
 *    later because a regex moved.
 *
 * 2. DE-IDENTIFICATION LIVES IN THE QUERY. The platform owner reads every
 *    gym's submissions in order to see whether a frustration is one person or a
 *    pattern; that needs the role and the gym and nothing else. So the owner's
 *    statement does not select an account column, does not join pilot.accounts,
 *    and cannot be refactored into leaking one -- rather than a component that
 *    happens not to render a name today.
 */

export const FEEDBACK_KINDS = ['bug', 'idea', 'frustration', 'other'] as const;
export type FeedbackKind = (typeof FEEDBACK_KINDS)[number];

export const FEEDBACK_ROUTES = ['product', 'safeguarding'] as const;
export type FeedbackRoute = (typeof FEEDBACK_ROUTES)[number];

export const FEEDBACK_TRIAGE_STATUSES = ['new', 'triaged', 'planned', 'declined', 'done'] as const;
export type FeedbackTriageStatus = (typeof FEEDBACK_TRIAGE_STATUSES)[number];

export const FEEDBACK_BODY_MAX_LENGTH = 4000;
export const FEEDBACK_NOTE_MAX_LENGTH = 2000;
const FEEDBACK_LIST_MAX_LIMIT = 200;
const FEEDBACK_LIST_DEFAULT_LIMIT = 50;

export function isFeedbackKind(value: unknown): value is FeedbackKind {
  return FEEDBACK_KINDS.includes(value as FeedbackKind);
}

export function isFeedbackRoute(value: unknown): value is FeedbackRoute {
  return FEEDBACK_ROUTES.includes(value as FeedbackRoute);
}

export function isFeedbackTriageStatus(value: unknown): value is FeedbackTriageStatus {
  return FEEDBACK_TRIAGE_STATUSES.includes(value as FeedbackTriageStatus);
}

/**
 * One gym's submission, with the person who wrote it named. Only that gym's own
 * administrators read this shape.
 *
 * submitter_name is null when the account has been removed, or when the account
 * carries no email and no athlete record. A reader shows the role in that case;
 * it never invents a stand-in name.
 */
export interface OrganizationFeedbackItem {
  submission_id: string;
  organization_id: string;
  submitted_by_account_id: string | null;
  submitted_by_role: PilotRole;
  submitter_name: string | null;
  kind: FeedbackKind;
  body: string;
  route: FeedbackRoute;
  triage_status: FeedbackTriageStatus;
  triage_note: string | null;
  triaged_at: string | null;
  created_at: string;
}

/**
 * The same submission as the platform owner sees it, across every gym: the
 * capacity the writer was in and the gym they were in, and no way back to the
 * person. There is no account id on this type because there is none in the
 * statement that builds it.
 */
export interface PlatformFeedbackItem {
  submission_id: string;
  organization_id: string;
  organization_name: string;
  submitted_by_role: PilotRole;
  kind: FeedbackKind;
  // NULL for every safeguarding row. PLATFORM_FEEDBACK_SQL withholds the body
  // on purpose -- what a child disclosed belongs to the gym handling it -- and
  // this type said `string`, so every consumer was written believing there was
  // always text to render. The admin queue drew an empty card because of it.
  body: string | null;
  route: FeedbackRoute;
  triage_status: FeedbackTriageStatus;
  created_at: string;
}

export interface FeedbackQueueFilter {
  route?: FeedbackRoute | null;
  triageStatus?: FeedbackTriageStatus | null;
  limit?: number;
}

// Both statements order safeguarding first regardless of age, then newest. An
// ordering that buried a child's disclosure under a week of feature requests
// would be a response-time problem, not a cosmetic one.
//
// A DELETED WRITER'S SUBMISSION LEAVES THE GYM'S QUEUE ONCE IT IS CLOSED --
// 'done' or 'declined' -- and stays until then (Jason, 2026-09-30,
// OD-2026-09-30-004 "B"). A safeguarding disclosure from a child who has since
// been deleted is still somebody's to deal with; 'triaged' only means somebody
// looked. "Deleted writer" is decided from the submission's own frozen role
// and gym, and means the PERSON, not the login; where the account no longer
// proves who wrote the row, the row stays (submissionWriterNotDeletedSql,
// which also covers a reference the retention purge has cleared). The NAME
// comes from the athlete the login names today; the purge clears that link
// when it removes the athlete, so a purged child's rows carry no athlete name
// and a new child given the same athlete_id is never put on them. The owner's
// de-identified statement below is unchanged.
const ORGANIZATION_FEEDBACK_SELECT = `
  select s.submission_id,
         s.organization_id,
         s.submitted_by_account_id,
         s.submitted_by_role,
         coalesce(athlete.full_name, account.login_email) as submitter_name,
         s.kind,
         s.body,
         s.route,
         s.triage_status,
         s.triage_note,
         s.triaged_at,
         s.created_at
  from pilot.feedback_submissions s
  left join pilot.accounts account
    on account.account_id = s.submitted_by_account_id
   and (account.organization_id = s.organization_id
        or exists (select 1 from pilot.organization_memberships om
                    where om.account_id = account.account_id and om.organization_id = s.organization_id and om.active_flag))
  -- The login's athlete_id belongs to its home gym: in another gym the same id is another child.
  left join pilot.athletes athlete
    on athlete.athlete_id = account.athlete_id
   and athlete.organization_id = account.organization_id
   and athlete.organization_id = s.organization_id
`;

const ORGANIZATION_FEEDBACK_SQL = `${ORGANIZATION_FEEDBACK_SELECT}  where s.organization_id = $1
    and ($2::text is null or s.route = $2)
    and ($3::text is null or s.triage_status = $3)
    and (s.triage_status not in ('done', 'declined')
         or ${submissionWriterNotDeletedSql('s', 'submitted_by_account_id', 'submitted_by_role')})
  order by case when s.route = 'safeguarding' then 0 else 1 end, s.created_at desc
  limit $4`;

/**
 * The owner's cross-gym statement, for seeing whether a frustration is one
 * person or a pattern.
 *
 * It selects no account column and joins no table holding a name, an email, or
 * an athlete record, so there is no submitter identity for a later reader to
 * render by accident.
 *
 * A SAFEGUARDING BODY IS NEVER RETURNED HERE. De-identifying the columns is not
 * enough for those: a child's disclosure is about their own gym and routinely
 * names the adult in it, so the text re-identifies both of them however
 * anonymous the metadata is. The row still appears -- gym, role, date, triage
 * status -- because the owner is owed knowing a gym has safeguarding reports
 * open. The words belong to that gym's admin, who is the person who can act on
 * them. Product bodies pass through: those are feature complaints, and reading
 * them across gyms is the entire point of this query.
 *
 * Exported so a test can assert both properties against the SQL itself.
 */
export const PLATFORM_FEEDBACK_SQL = `
  select s.submission_id,
         s.organization_id,
         organization.organization_name,
         s.submitted_by_role,
         s.kind,
         case when s.route = 'safeguarding' then null else s.body end as body,
         s.route,
         s.triage_status,
         s.created_at
  from pilot.feedback_submissions s
  join pilot.organizations organization
    on organization.organization_id = s.organization_id
  where ($1::text is null or s.route = $1)
    and ($2::text is null or s.triage_status = $2)
  order by case when s.route = 'safeguarding' then 0 else 1 end, s.created_at desc
  limit $3`;

function clampLimit(limit: number | undefined): number {
  if (!Number.isFinite(limit)) {
    return FEEDBACK_LIST_DEFAULT_LIMIT;
  }

  return Math.max(1, Math.min(Math.trunc(limit as number), FEEDBACK_LIST_MAX_LIMIT));
}

/**
 * Where a submission goes, decided from the capacity its writer was in and the
 * words they used.
 *
 * An athlete's submission is scanned, because the athlete is the minor. Every
 * other role's goes to the product queue. The database deliberately places no
 * role constraint on `route`, so the safeguarding lane stays reachable if the
 * gym later decides another role's words should be scanned too.
 */
export function decideFeedbackRoute(params: { role: PilotRole; body: string }): FeedbackRoute {
  if (params.role !== 'athlete') {
    return 'product';
  }

  return scanForSafetyLanguage(params.body).safeguarding ? 'safeguarding' : 'product';
}

/**
 * What the writer is told once their words are stored.
 *
 * ONE message, whatever the route. Two messages made the confirmation a
 * classifier: anyone could submit throwaway text and read the reply to learn
 * which phrasings reach a human -- including an adult a child might be
 * disclosing about, sitting beside them while they type. The route is a fact
 * about where the submission went, never a fact the submitter is handed back.
 *
 * It also drops a promise the platform cannot keep. Nothing here schedules a
 * conversation, so telling a child someone will come and talk with them was an
 * assurance no code backed. What is true of every submission is that a person
 * reads it, and that is what it says.
 *
 * The text itself lives in lib/feedbackWording so the admin queue can quote it
 * rather than restate it. Restating it is how the responder's screen came to
 * promise a conversation months after the child stopped being promised one.
 */
export function feedbackAcknowledgement(): string {
  return FEEDBACK_ACKNOWLEDGEMENT;
}

export interface CreatedFeedbackSubmission {
  submission_id: string;
  route: FeedbackRoute;
}

export async function createFeedbackSubmission(params: {
  organizationId: string;
  accountId: string;
  role: PilotRole;
  kind: FeedbackKind;
  body: string;
}): Promise<CreatedFeedbackSubmission> {
  const route = decideFeedbackRoute({ role: params.role, body: params.body });

  const rows = await query<{ submission_id: string }>(
    `insert into pilot.feedback_submissions
       (organization_id, submitted_by_account_id, submitted_by_role, kind, body, route)
     values ($1,$2,$3,$4,$5,$6)
     returning submission_id`,
    [params.organizationId, params.accountId, params.role, params.kind, params.body, route],
  );

  if (!rows[0]) {
    throw new Error('Feedback write verification failed');
  }

  return { submission_id: rows[0].submission_id, route };
}

// One gym's queue, submitters named, scoped by the organization the caller's
// session is in. There is no parameter for reading another gym's queue.
export async function listOrganizationFeedback(
  organizationId: string,
  filter: FeedbackQueueFilter = {},
): Promise<OrganizationFeedbackItem[]> {
  return query<OrganizationFeedbackItem>(ORGANIZATION_FEEDBACK_SQL, [
    organizationId,
    filter.route ?? null,
    filter.triageStatus ?? null,
    clampLimit(filter.limit),
  ]);
}

/* THE GYM'S OWN QUEUE, AS ITS PAGE SHOWS IT (SAFEQUEUE-1). Open reports come
   whole, so an older open safeguarding report can never be pushed off by closed
   ones; closed reports come after, newest first, cut at a number the caller
   gives, with one row more read so the page can say there are more. The
   deleted-writer rule applies to closed rows exactly as in
   ORGANIZATION_FEEDBACK_SQL (OD-2026-09-30-004). Same columns, same joins. */
export const FEEDBACK_CLOSED_LIST_LIMIT = 100;

// One statement, so the open and the closed part are one snapshot: a report
// closed or re-opened while the page reads is in exactly one of them.
const ORGANIZATION_FEEDBACK_QUEUE_SQL = `
  select * from (
    select q.*, 0 as queue_part,
           row_number() over (
             order by case when q.route = 'safeguarding' then 0 else 1 end, q.created_at desc, q.submission_id
           ) as queue_position
    from (${ORGANIZATION_FEEDBACK_SELECT}  where s.organization_id = $1
        and s.triage_status in ('new', 'triaged', 'planned')) q
    union all
    select q.*, 1 as queue_part,
           row_number() over (order by q.created_at desc, q.submission_id) as queue_position
    from (${ORGANIZATION_FEEDBACK_SELECT}  where s.organization_id = $1
        and s.triage_status in ('done', 'declined')
        and ${submissionWriterNotDeletedSql('s', 'submitted_by_account_id', 'submitted_by_role')}) q
  ) queue
  where queue_part = 0 or queue_position <= $2
  order by queue_part, queue_position`;

export async function listOrganizationFeedbackQueue(
  organizationId: string,
): Promise<{ open: OrganizationFeedbackItem[]; closed: OrganizationFeedbackItem[]; closedMore: boolean }> {
  const rows = await query<OrganizationFeedbackItem & { queue_part: number; queue_position: string | number }>(
    ORGANIZATION_FEEDBACK_QUEUE_SQL,
    [organizationId, FEEDBACK_CLOSED_LIST_LIMIT + 1],
  );
  const strip = (row: (typeof rows)[number]): OrganizationFeedbackItem => {
    const item: Partial<(typeof rows)[number]> = { ...row };
    delete item.queue_part;
    delete item.queue_position;
    return item as OrganizationFeedbackItem;
  };
  const open = rows.filter((row) => row.queue_part === 0).map(strip);
  const closed = rows.filter((row) => row.queue_part === 1).map(strip);
  return {
    open,
    closed: closed.slice(0, FEEDBACK_CLOSED_LIST_LIMIT),
    closedMore: closed.length > FEEDBACK_CLOSED_LIST_LIMIT,
  };
}

// Every gym's queue, de-identified. Reserved for the platform owner.
export async function listPlatformFeedback(
  filter: FeedbackQueueFilter = {},
): Promise<PlatformFeedbackItem[]> {
  return query<PlatformFeedbackItem>(PLATFORM_FEEDBACK_SQL, [
    filter.route ?? null,
    filter.triageStatus ?? null,
    clampLimit(filter.limit),
  ]);
}

export interface FeedbackTriageResult {
  submission_id: string;
  triage_status: FeedbackTriageStatus;
  triage_note: string | null;
  triaged_at: string | null;
}

/**
 * Whether a typed line could read as a signature ("... by <name>:"). Tested
 * after invisible characters go and look-alike forms are folded (a zero-width
 * space, a full-width colon), and on any line with " by " ending in a colon,
 * not only one starting "Added": the mark costs nothing, a forged signature
 * on a safeguarding record does.
 */
export function readsLikeSignature(line: string): boolean {
  // Line and paragraph separators and carriage returns go too: the page splits on \n alone.
  const plain = line.normalize('NFKC').replace(/[\p{Cf}\p{Zl}\p{Zp}\r]/gu, '').trim();
  return /\bby\b[\s\S]*:$/iu.test(plain);
}

/** The typed words, with any line that could read as a signature marked as typed. Nothing is cut. */
function unsignedTypedNote(note: string): string {
  return note.split('\n').map((line) => (readsLikeSignature(line) ? `Typed: ${line}` : line)).join('\n');
}

/** The gym time an added entry starts with, as SQL: "Dec 14, 2026, 3:05 PM". */
const NOTE_TIME_FORMAT = `'Mon FMDD, YYYY, FMHH12:MI AM'`;

/** Who an added note is signed by when the writer has no name the admin pages could show. */
export const FEEDBACK_NOTE_AUTHOR_FLOOR = 'A gym admin';

/**
 * Triage is the only part of a submission that moves. The body, the route and
 * the capacity the writer was in are frozen by the database.
 *
 * A typed note is ADDED under the notes already there, never in their place
 * (SAFEQUEUE-1 b): on a safeguarding report the first person's record of what
 * was done is the thing a second note must not wipe. Each added entry starts
 * "Added <gym date and time> by <name>:"; the time is the database's own, in
 * the gym's zone, and the append happens inside this one UPDATE, so two people
 * saving at once both land. A note written before this carries no such line
 * and stays exactly as it is: nobody knows its time or its writer.
 *
 * The same entry is not added twice. After a lost answer the page offers Save
 * again with the same words; if the record already ends with this writer's
 * entry with these words, and the newest audit row for this report that
 * wrote a note names this same account and is less than 15 minutes old,
 * nothing is added and the save still answers. Older than 15 minutes, the
 * same words are a new entry: "Called, no answer." one Monday and again the
 * next are two calls. A name alone is not a person: two admins can read the same, so
 * the account is checked. The audit row, not the row's last triager, because
 * a status-only save by someone else in between wrote no note. With no such
 * audit row the entry is added: a doubled note is recoverable, a lost one is not.
 *
 * A typed line that reads like the line an entry starts with is written as
 * "Typed: Added ...", so no typed words can look signed by someone else.
 *
 * `authorName` is the name the admin pages show for the writer, or the floor;
 * never an email or an account id. A null note leaves the notes as they are.
 * Returns null when no row in this organization carries that id, so the caller
 * reports "nothing changed" rather than a silent success -- and an admin
 * cannot touch another gym's row by pasting its id.
 */
export async function setFeedbackTriage(params: {
  organizationId: string;
  submissionId: string;
  triageStatus: FeedbackTriageStatus;
  note: string | null;
  authorName: string;
  triagedByAccountId: string;
}): Promise<FeedbackTriageResult | null> {
  // Everything after the time: the part a repeat of the same save would match.
  const signedNote = params.note === null
    ? null
    : ` by ${params.authorName.replace(/\s+/g, ' ').trim() || FEEDBACK_NOTE_AUTHOR_FLOOR}:\n${unsignedTypedNote(params.note)}`;
  const rows = await query<FeedbackTriageResult>(
    `update pilot.feedback_submissions
     set triage_status = $3,
         triage_note = case
           when $4::text is null then triage_note
           when triage_note is not null
             and right(triage_note, length($4::text)) = $4::text
             -- ... right after a real entry's first words, never after typed look-alike text.
             and left(triage_note, length(triage_note) - length($4::text))
               ~ E'(^|\\n\\n)Added [A-Z][a-z]{2} [0-9]{1,2}, [0-9]{4}, [0-9]{1,2}:[0-9]{2} [AP]M$'
             and (select note_audit.actor_account_id
                  from pilot.audit_events note_audit
                  where note_audit.organization_id = $1
                    and note_audit.entity_type = 'feedback_submission'
                    and note_audit.entity_id = $2::text
                    and note_audit.details->>'note_written' = 'true'
                    and note_audit.created_at > now() - interval '15 minutes'
                  order by note_audit.audit_id desc
                  limit 1) = $5 then triage_note
           else concat_ws(E'\n\n', nullif(triage_note, ''),
             'Added ' || to_char(now() at time zone $6::text, ${NOTE_TIME_FORMAT}) || $4::text)
         end,
         triaged_by_account_id = $5,
         triaged_at = now(),
         updated_at = now()
     where organization_id = $1 and submission_id = $2
     returning submission_id, triage_status, triage_note, triaged_at`,
    [
      params.organizationId,
      params.submissionId,
      params.triageStatus,
      signedNote,
      params.triagedByAccountId,
      GYM_TIME_ZONE,
    ],
  );

  return rows[0] ?? null;
}
