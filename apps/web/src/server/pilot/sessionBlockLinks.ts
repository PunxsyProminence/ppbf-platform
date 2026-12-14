import { hasBlockWriteMembership } from './athleteDevelopmentBlocks';
import { query, queryOne } from './db';
import { ForbiddenError } from './errors';
import { sessionRunNight } from './sessionRunNight';

// Which delivered session supported which athlete development block.
//
// THE LINK IS A COACH'S STATEMENT. Nothing in this module infers that a
// session served a block because their dates overlap, because the athlete was
// present, or because a drill name matched an emphasis string. A human says
// so and that saying is what is stored. An inferred link would be this
// platform asserting what a session was FOR -- which is coaching -- and every
// later read would inherit the guess.
//
// NOTHING IS COUNTED, SCORED OR DERIVED. No sessions-per-block total, no
// coverage or adherence percentage, no "on track" judgement. This is the
// module where that temptation actually arrives: once sessions are countable
// against a plan, "72% of planned sessions delivered" is one aggregate away,
// and it would be a compliance figure about a coach's work with a child
// assembled from links nobody validated. The reads below return rows; what
// they mean is the coach's to decide.
//
// AUTHORIZATION IS THE WHOLE PROBLEM HERE, and it runs the opposite way from
// the rest of this lane. A block is a record about ONE named minor. A
// delivered session is a gym-level record that names no athlete at all. So
// linking them creates a read -- "which blocks did this session support" --
// that turns a gym-level record into a list of children who have development
// plans. listBlocksForRun therefore takes the caller's permitted athlete ids
// as a REQUIRED argument and filters in SQL. It is not optional and there is
// no "null means unrestricted" mode: an organization admin's caller passes
// the organization's athlete ids explicitly, so the unrestricted case has to
// be constructed on purpose and cannot be reached by forgetting an argument.
// Whole-gym roster visibility is not athlete-record authorization, and this
// is exactly the surface where the two are easiest to confuse.
//
// THE WRITE FLOOR IS ENFORCED HERE; THE ATHLETE CHECK IS STILL THE CALLER'S.
// Those are two different questions and only one of them belongs in a data
// module. "May this actor reach this child" is the access contract's, and
// asking it here would be a second copy of it. "Does this account hold a role
// in THIS gym that may write at all" is a floor, and it is enforced beside
// the write for the same reason athleteDevelopmentBlocks.ts and
// coachDevelopment.ts enforce theirs there.
//
// It was missing, and the routes' requireRole did not cover it: requireRole
// compares principal.role, which resolvePrincipal reads from
// pilot.accounts.role -- the account's HOME role. The organization a session
// operates in is a different column, and the role that governs a write is the
// one on the membership row for that organization. An account homed as
// 'coach' whose membership here was demoted still passed, and if it was still
// named as athletes.coach_id it passed the athlete check too, which is the
// ordinary state after a demotion nobody unwound by hand. It could then
// create and delete links on a minor's development record.

export interface SessionBlockLinkRow {
  organization_id: string;
  run_id: string;
  block_id: string;
  linked_by_account_id: string;
  created_at: string;
}

/**
 * A session that supported a block, with the run's OWN recorded facts.
 *
 * The run's account of itself -- what the coach wrote in deviation_note,
 * what_worked and what_did_not -- is carried through verbatim rather than
 * summarised. It is the answer to the build order's "which actual activities
 * occurred", and it already exists on pilot.session_script_runs; this read
 * joins it rather than storing a second copy.
 */
export interface LinkedSessionRow {
  run_id: string;
  // NULL for a plain session (issue #1523); script_name then reads "Plain session".
  script_id: string | null;
  script_name: string;
  delivered_on: string;
  delivered_by_account_id: string;
  run_state: string | null;
  athletes_present: number | null;
  blocks_completed: number | null;
  deviation_note: string;
  what_worked: string;
  what_did_not: string;
  linked_by_account_id: string;
  linked_at: string;
}

/** A block a session supported, as the run-side read returns it. */
export interface LinkedBlockRow {
  block_id: string;
  athlete_id: string;
  title: string;
  training_emphasis: string;
  starts_on: string;
  ends_on: string;
  status: string;
  linked_by_account_id: string;
  linked_at: string;
}

/** A settled run, for the picker that offers sessions to link. */
export interface SelectableRunRow {
  run_id: string;
  // NULL for a plain session (issue #1523); script_name then reads "Plain session".
  script_id: string | null;
  script_name: string;
  delivered_on: string;
  run_state: string | null;
  // What tells two runs of one plan on one day apart (26C-F5): the start instant (null on a legacy
  // row, which is then shown with no time), the class it was tied to (null for open gym), and who
  // ran it. The account id is for the route only, which answers with a display name instead.
  started_at: string | null;
  class_title: string | null;
  delivered_by_account_id: string;
}

/** One page of the picker (26C-F6): has_more says an older page exists. */
export interface SelectableRunPage {
  runs: SelectableRunRow[];
  has_more: boolean;
}

export interface SelectableRunFilter {
  // Keyset paging: the last run of the page already shown. Looked up inside the organization, so a
  // run id from another gym matches nothing and the page is empty.
  before?: string;
  // Only runs delivered on or before this gym day (YYYY-MM-DD). Applied before the limit.
  onOrBefore?: string;
  limit?: number;
}

/**
 * Records that a session supported a block.
 *
 * Returns null when either side is not in this organization -- a hidden
 * not-found, so neither a run id nor a block id can be probed for through
 * this path. The caller is responsible for the athlete-access check on the
 * block's athlete BEFORE calling; this module deliberately does not reach for
 * the session principal, because a data module that authorized itself would
 * be a second copy of the access contract.
 *
 * Linking twice is a NO-OP that returns the existing link rather than an
 * error. The primary key already refuses the duplicate row; turning that into
 * a 409 would make an ordinary double-click look like a failure, and the
 * second click asked for a state that is already true.
 */
export async function linkSessionToBlock(input: {
  organizationId: string;
  runId: string;
  blockId: string;
  linkedByAccountId: string;
}): Promise<{ link: SessionBlockLinkRow; created: boolean } | null> {
  /* Checked FIRST, before either existence read, so a caller with no standing
     in this gym learns nothing about which run ids or block ids are real. */
  if (!(await hasBlockWriteMembership(input.linkedByAccountId, input.organizationId))) {
    throw new ForbiddenError(
      'This account holds no active membership in this organization that may write here.',
      'SESSION_BLOCK_LINK_NOT_A_WRITER',
    );
  }

  const run = await queryOne<{ run_id: string }>(
    `select run_id from pilot.session_script_runs
     where organization_id = $1 and run_id = $2`,
    [input.organizationId, input.runId],
  );
  if (!run) return null;

  const block = await queryOne<{ block_id: string }>(
    `select block_id from pilot.athlete_development_blocks
     where organization_id = $1 and block_id = $2`,
    [input.organizationId, input.blockId],
  );
  if (!block) return null;

  const inserted = await queryOne<SessionBlockLinkRow>(
    `insert into pilot.session_run_development_block_links
       (organization_id, run_id, block_id, linked_by_account_id)
     values ($1, $2, $3, $4)
     on conflict do nothing
     returning organization_id, run_id, block_id, linked_by_account_id, created_at`,
    [input.organizationId, input.runId, input.blockId, input.linkedByAccountId],
  );

  if (inserted) return { link: inserted, created: true };

  // The conflict path: the link already existed. Read it back rather than
  // synthesising one, so `linked_by_account_id` names whoever ACTUALLY said
  // it first -- not whoever clicked most recently.
  const existing = await queryOne<SessionBlockLinkRow>(
    `select organization_id, run_id, block_id, linked_by_account_id, created_at
     from pilot.session_run_development_block_links
     where organization_id = $1 and run_id = $2 and block_id = $3`,
    [input.organizationId, input.runId, input.blockId],
  );
  return existing ? { link: existing, created: false } : null;
}

/**
 * Removes a link. True when a row was removed, false when there was nothing
 * to remove -- which is also what a link in another organization returns.
 *
 * Unlinking deletes the statement, not the session and not the block. Both
 * survive: a coach who linked the wrong session is correcting a claim about
 * what a session was for, and neither record of what happened changes.
 */
export async function unlinkSessionFromBlock(
  organizationId: string,
  runId: string,
  blockId: string,
  accountId: string,
): Promise<boolean> {
  // Same floor as linking. Removing a coach's statement about a child's plan
  // is a write, and a demoted account may not make it either.
  if (!(await hasBlockWriteMembership(accountId, organizationId))) {
    throw new ForbiddenError(
      'This account holds no active membership in this organization that may write here.',
      'SESSION_BLOCK_LINK_NOT_A_WRITER',
    );
  }

  const removed = await queryOne<{ run_id: string }>(
    `delete from pilot.session_run_development_block_links
     where organization_id = $1 and run_id = $2 and block_id = $3
     returning run_id`,
    [organizationId, runId, blockId],
  );
  return removed !== null;
}

/**
 * The sessions a coach says supported this block, most recently delivered
 * first.
 *
 * Organization-scoped, and the caller must already have cleared the block's
 * athlete through the access contract -- a block id is only obtainable from a
 * read that did.
 */
export async function listSessionsForBlock(
  organizationId: string,
  blockId: string,
): Promise<LinkedSessionRow[]> {
  return query<LinkedSessionRow>(
    `select r.run_id,
            r.script_id,
            coalesce(s.name, 'Plain session') as script_name,
            ${sessionRunNight('r')}::text as delivered_on,
            r.delivered_by_account_id,
            r.run_state,
            r.athletes_present,
            r.blocks_completed,
            r.deviation_note,
            r.what_worked,
            r.what_did_not,
            l.linked_by_account_id,
            l.created_at as linked_at
     from pilot.session_run_development_block_links l
     join pilot.session_script_runs r
       on r.organization_id = l.organization_id and r.run_id = l.run_id
     -- left: a plain session (issue #1523) has no script and reads as "Plain session"
     left join pilot.session_scripts s
       on s.organization_id = r.organization_id and s.script_id = r.script_id
     where l.organization_id = $1 and l.block_id = $2
     order by ${sessionRunNight('r')} desc, r.created_at desc, r.run_id`,
    [organizationId, blockId],
  );
}

/**
 * The blocks a session supported -- FILTERED to athletes this caller may
 * reach.
 *
 * `allowedAthleteIds` is required and is applied in the WHERE clause. There
 * is deliberately no unrestricted mode: a delivered session names no athlete,
 * so an unfiltered version of this read would turn a gym-level record into a
 * list of which children have development plans, for anyone who could name a
 * run id. An organization admin's caller passes the organization's athlete
 * ids explicitly, which is the same answer arrived at deliberately.
 *
 * An empty list short-circuits to no rows rather than to `= any('{}')`, which
 * is the same result but goes to the database to find it out.
 */
export async function listBlocksForRun(
  organizationId: string,
  runId: string,
  allowedAthleteIds: readonly string[],
): Promise<LinkedBlockRow[]> {
  if (allowedAthleteIds.length === 0) return [];

  return query<LinkedBlockRow>(
    `select b.block_id,
            b.athlete_id,
            b.title,
            b.training_emphasis,
            b.starts_on::text as starts_on,
            b.ends_on::text as ends_on,
            b.status,
            l.linked_by_account_id,
            l.created_at as linked_at
     from pilot.session_run_development_block_links l
     join pilot.athlete_development_blocks b
       on b.organization_id = l.organization_id and b.block_id = l.block_id
     where l.organization_id = $1
       and l.run_id = $2
       and b.athlete_id = any($3::text[])
     order by l.created_at desc, b.block_id`,
    [organizationId, runId, [...allowedAthleteIds]],
  );
}

/**
 * The athlete ids this run's links name, and NOTHING ELSE about them.
 *
 * The candidate list for the access filter, and it exists so the filter can
 * be applied by the central contract rather than reimplemented here: a caller
 * feeds this to accessibleAthleteIds and passes the permitted subset back to
 * listBlocksForRun. Ids only, deliberately -- no title, no emphasis, no
 * athlete name -- so the one read that is unavoidably unfiltered carries
 * nothing a caller could learn anything from beyond ids they must then earn.
 */
export async function athleteIdsLinkedToRun(
  organizationId: string,
  runId: string,
): Promise<string[]> {
  const rows = await query<{ athlete_id: string }>(
    `select distinct b.athlete_id
     from pilot.session_run_development_block_links l
     join pilot.athlete_development_blocks b
       on b.organization_id = l.organization_id and b.block_id = l.block_id
     where l.organization_id = $1 and l.run_id = $2`,
    [organizationId, runId],
  );
  return rows.map((row) => row.athlete_id);
}

/**
 * Settled sessions in this organization, most recently delivered first, for
 * the picker.
 *
 * NOT athlete-gated, and deliberately: a delivered session carries no athlete
 * id -- only a head count and who delivered it -- so it is an organization
 * fixture in the same sense a competition is. Gating it would require an
 * athlete id this read has no business asking for. WHICH BLOCK a session may
 * be attached to is the athlete question, and the write path answers it.
 *
 * In-progress runs are excluded: a session still being delivered has not
 * finished being what it was, and linking one would be a claim about work
 * that has not happened yet.
 */
export async function listSelectableRuns(
  organizationId: string,
  filter: SelectableRunFilter = {},
): Promise<SelectableRunPage> {
  const limit = filter.limit ?? 50;
  // The order is (the run's night desc (sessionRunNight.ts), created_at desc, run_id asc); "before" keeps every row that
  // sorts strictly after the cursor run in that order. Reading limit + 1 answers has_more.
  const rows = await query<SelectableRunRow>(
    `select r.run_id,
            r.script_id,
            coalesce(s.name, 'Plain session') as script_name,
            ${sessionRunNight('r')}::text as delivered_on,
            r.run_state,
            r.started_at,
            c.title as class_title,
            r.delivered_by_account_id
     from pilot.session_script_runs r
     -- left: a plain session (issue #1523) has no script and reads as "Plain session"
     left join pilot.session_scripts s
       on s.organization_id = r.organization_id and s.script_id = r.script_id
     -- left: an open-gym session has no class (D4)
     left join pilot.scheduler_classes c
       on c.organization_id = r.organization_id and c.class_id = r.class_id
     left join pilot.session_script_runs cursor_run
       on cursor_run.organization_id = r.organization_id and cursor_run.run_id = $3
     where r.organization_id = $1
       and (r.run_state is null or r.run_state in ('completed', 'abandoned'))
       and ($4::date is null or ${sessionRunNight('r')} <= $4::date)
       and (
         $3::text is null
         or (cursor_run.run_id is not null
             and (${sessionRunNight('r')} < ${sessionRunNight('cursor_run')}
                  or (${sessionRunNight('r')} = ${sessionRunNight('cursor_run')} and r.created_at < cursor_run.created_at)
                  or (${sessionRunNight('r')} = ${sessionRunNight('cursor_run')} and r.created_at = cursor_run.created_at
                      and r.run_id > cursor_run.run_id)))
       )
     order by ${sessionRunNight('r')} desc, r.created_at desc, r.run_id
     limit $2`,
    [organizationId, limit + 1, filter.before ?? null, filter.onOrBefore ?? null],
  );
  return { runs: rows.slice(0, limit), has_more: rows.length > limit };
}
