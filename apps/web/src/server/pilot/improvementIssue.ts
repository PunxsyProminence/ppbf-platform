/**
 * Giving out an accepted option (docs/current/SHADOW_IMPROVE_DESIGN.md 7.2, "Issue the work"; slice 14b; App Overwatch's
 * GO 8302087470 on #3005): one piece of work for one acceptance. The work is the assignment a coach's own button makes
 * (progression.ts assignDrill when the list was asked for a gap, coachCards.ts issueCoachCard when it was not), and
 * pilot.improvement_issues names it. Called by app/api/pilot/shadow/options/issue, and by no page yet.
 *
 * ONCE. The acceptance's row is locked first, so two requests for one acceptance come one after the other, and the second
 * gets the work the first one made. That is why the request has no key of its own: the acceptance is one.
 *
 * WHO. As improvementOutcomes.ts: the gate of the list's read, on the athlete stored on the acceptance, asked before the
 * transaction, and in it after everything that may have waited. What is not there and what is not theirs: one answer.
 *
 * READ AGAIN. After the locks of section 7.2, in its order (improvementOutcomes.ts lockOption): the version, whether the gym
 * runs it, the level, the athlete's medical restrictions and every limit. What was shown and answered at the acceptance still
 * counts, for whoever gives it out, while that limit's row is the same. A limit set, changed or ended since the acceptance,
 * or that this request says was shown as another row, or one the option passes only now, comes back with nothing written,
 * and the same request with the coach's answers gives the work out. Seeing that a limit changed is not seeing that the
 * option passes it: the request says which it was shown as passed. Being past a
 * limit refuses nothing (OD-2026-10-10-004, ruling 2). A medical restriction does (medicalRestrictions.ts), at a sparring
 * level of the drill or of the level.
 *
 * NOTHING IS ADOPTED HERE (8299224777): a version the gym does not run is refused, and the words say where to adopt it.
 *
 * WHAT IS STORED. The assignment, with its level, and the link: who, when, each limit's row in force and the answers as
 * codes. Together or not at all. No audit row, as for any assignment: one that named the acceptance beside the athlete would
 * lead from the acceptance, which the final purge keeps under a token, back to a child.
 */
import type { ActorIdentity } from './access';
import { issueCoachCard } from './coachCards';
import { queryOne, readOnClient, withTransaction } from './db';
import { ConflictError, ValidationError } from './errors';
import { hidden, limitRowsOf, reaches } from './improvementDrafts';
import { gatherOptionKey, type GymStanding, type OptionIdentity } from './improvementGather';
import {
  checkImprovementLimits, type ConfirmedLimit, type ImprovementLimitsResult, LIMIT_NAMES, type LimitName, optionContactLevel, type PastLimit, type ScaleLevel,
} from './improvementLimits';
import { loadImprovementLimits } from './improvementLimitsLoader';
import {
  asAnswer, assertLimitAnswers, draftIdOf, isHidden, type LimitAnswers, lockOption, onlyThese, type OptionToday, optionToday, type StoredList,
} from './improvementOutcomes';
import { assertDrillClearOfMedicalRestriction, medicalRestrictionNote, type MedicalRestrictionNote } from './medicalRestrictions';
import { assertNewAssignmentMeetsCueRule, assignDrill, type DrillAssignment } from './progression';

type Answer = { limit: LimitName; answer: 'fits' | 'does_not_fit' | 'confirmed' };
type LimitRows = Record<LimitName, string>;

export interface IssueOptionRequest {
  acceptanceId: string;
  /** The limit rows the coach last saw: the acceptance's, or those of the last `to_confirm` answer. */
  limitRows: LimitRows;
  /** Heat and supervision, for a minor: fits or does_not_fit. Anything else that changed, or that the option passes: confirmed. */
  confirmations: Answer[];
  /** The limits the coach was shown this option passes, in the last `to_confirm` answer; none at first. */
  shownAsPassed: LimitName[];
}

export type IssueAnswer =
  | { kind: 'stopped'; stop: Extract<ImprovementLimitsResult, { kind: 'stopped' }> }
  | {
      /** Nothing was written: the same request with these answers gives the work out. */
      kind: 'to_confirm';
      limitRows: LimitRows;
      /** Set, changed or ended since the option was accepted. */
      changed: LimitName[];
      /** Limits this option passes today that the coach has not been shown for it. */
      pastLimits: PastLimit[];
      /** Limits only the coach can say the option fits. */
      toAnswer: ConfirmedLimit[];
      /** A minor, work at a sparring level, and no 7-day number set, which the coach has not been shown. */
      noSevenDayNumber: boolean;
    }
  | {
      kind: 'issued';
      /** False when the acceptance already had its work: nothing was written. */
      created: boolean;
      acceptanceId: string;
      assignmentId: string;
      /** The work's own, now. Cancelled work stays the answer to its acceptance. */
      status: DrillAssignment['status'];
      /** For the notes of whoever gives work out. */
      athleteId: string;
      drillId: string;
      demandLevel: ScaleLevel;
      restrictionNote: MedicalRestrictionNote | null;
    };

interface Acceptance {
  draft_id: string; athlete_id: string; option_kind: OptionIdentity['kind']; option_lineage: string; option_version: number; option_demand_level: ScaleLevel | null;
  limit_rows: LimitRows; confirmations: Answer[]; without_7_day_number: boolean | null;
}
const ACCEPTANCE = `from pilot.improvement_drafts
  where organization_id = $1 and row_id = $2::uuid and row_kind = 'outcome' and outcome = 'accepted' and deidentified_at is null`;

const ALLOWED: LimitAnswers = {
  heat_exposure_minutes_per_session: ['fits', 'does_not_fit', 'confirmed'], supervision: ['fits', 'does_not_fit', 'confirmed'],
  weight_cut_max_percent_body_weight: ['confirmed'], highest_allowed_stage: ['confirmed'], max_hard_open_sessions_per_7_days: ['confirmed'],
};
const SEVEN_DAYS = 'max_hard_open_sessions_per_7_days';

const refused = (why: string, code: string) => new ConflictError(`${why} Nothing was given out.`, code);
const ASK_AGAIN = ' Ask for a new list.';
const gone = (why: string, code: string) => new ConflictError(`${why} Nothing was given out.${ASK_AGAIN}`, code);
/** The gym does not run this version: where a coach makes it so, by the buttons' own words. */
const NOT_RUN: Readonly<Record<Exclude<GymStanding, 'runs_this_version' | 'cannot_be_picked'>, string>> = {
  not_in_gym_drills_yet: "This drill is not in the gym's own drills yet. To give it out, adopt it in the Drill Library first, with Promote.",
  runs_another_version: 'The gym runs an older version of this drill. To give this one out, press Update to newer version on it in the Drill Library first.',
  retired_by_gym: 'The gym has retired this drill. To give it out, bring it back in the Drill Library first, with Restore, and then press Update to newer version if that is there.',
};

/** The gym's own drill to assign; throws when the option is not what was accepted any more, or the gym does not run it. */
function drillToGiveOut(list: StoredList, option: OptionIdentity, today: OptionToday | null): { drillId: string; listedPast: LimitName[] } {
  const key = gatherOptionKey(option);
  const listed = [...list.options, ...list.pastALimit].find((row) => row.key === key);
  const nowHidden = isHidden(option.lineage);
  // A hidden drill the gym runs can be given out, as from today's own button (parkedDrills.ts).
  if (nowHidden && !today?.gymDrillId) throw gone('This drill is hidden in the app for now.', 'IMPROVEMENT_ISSUE_DRILL_HIDDEN');
  // The version in use then and now. A list keeps none for a drill that was hidden when it was made, so while it is hidden nothing can be compared.
  const versionThen = listed ? listed.currentVersion : option.version;
  if (!today || (today.newestVersion !== versionThen && !(nowHidden && versionThen === null))) {
    throw gone('This drill has been changed or withdrawn since it was accepted.', 'IMPROVEMENT_ISSUE_REPLACED');
  }
  const level = optionContactLevel(today.contact);
  if (level === null || level === 'not_known') throw gone('This drill no longer has the level that was accepted.', 'IMPROVEMENT_ISSUE_LEVEL_GONE');
  if (!today.gymDrillId) {
    const { gym } = today.standing[0];
    // An older version, which the list had because the gym ran it then, cannot be adopted any more.
    if (option.version !== today.currentVersion || !(gym in NOT_RUN)) throw gone('The gym does not run this version of the drill any more.', 'IMPROVEMENT_ISSUE_REPLACED');
    throw refused(NOT_RUN[gym as keyof typeof NOT_RUN], 'IMPROVEMENT_ISSUE_NOT_IN_GYM_DRILLS');
  }
  return { drillId: today.gymDrillId, listedPast: listed?.limits.pastLimits.map((past) => past.limit) ?? [] };
}

/** Gives the accepted option out, once. The same acceptance again returns the work it has, and writes nothing. */
export async function issueImprovementOption(actor: ActorIdentity, request: IssueOptionRequest): Promise<IssueAnswer> {
  onlyThese(request, ['acceptanceId', 'limitRows', 'confirmations', 'shownAsPassed']);
  assertLimitAnswers(request.limitRows, request.confirmations, ALLOWED);
  if (!Array.isArray(request.shownAsPassed) || request.shownAsPassed.some((name) => !LIMIT_NAMES.includes(name))) {
    throw new ValidationError('Send the limits the coach was shown that this option passes.', 'IMPROVEMENT_ISSUE_SHOWN_AS_PASSED_INVALID');
  }
  const acceptanceId = draftIdOf(request.acceptanceId);
  const org = actor.organizationId;
  const asked = await queryOne<{ athlete_id: string }>(`select athlete_id ${ACCEPTANCE}`, [org, acceptanceId]);
  if (!asked || !(await reaches(actor, asked.athlete_id))) throw hidden();
  const athleteId = asked.athlete_id;
  return withTransaction(async (client): Promise<IssueAnswer> => {
    const on = <T>(read: () => Promise<T>) => readOnClient(client, read);
    const stillReaches = async () => { if (!(await on(() => reaches(actor, athleteId)))) throw hidden(); };
    await client.query(`set local lock_timeout = '2s'`);
    const acceptance = (await client.query<Acceptance>(
      `select draft_id::text as draft_id, athlete_id, option_kind, option_lineage, option_version, option_demand_level, limit_rows, confirmations, without_7_day_number
         ${ACCEPTANCE} for update`, [org, acceptanceId])).rows[0];
    if (acceptance?.athlete_id !== athleteId) throw hidden();
    await stillReaches();
    const noteFor = () => medicalRestrictionNote({ organizationId: org, athleteId, client });

    const given = (await client.query<{ assignment_id: string; status: DrillAssignment['status']; drill_id: string; demand_level: ScaleLevel }>(
      `select w.assignment_id, w.status, w.drill_id, w.demand_level from pilot.improvement_issues i
         join pilot.drill_assignments w on w.organization_id = i.organization_id and w.assignment_id = i.assignment_id
        where i.organization_id = $1 and i.acceptance_id = $2::uuid`, [org, acceptanceId])).rows[0];
    const answerFor = (work: typeof given, created: boolean, restrictionNote: MedicalRestrictionNote | null): IssueAnswer => ({
      kind: 'issued', created, acceptanceId, assignmentId: work.assignment_id, status: work.status, athleteId, drillId: work.drill_id, demandLevel: work.demand_level, restrictionNote,
    });
    if (given) return answerFor(given, false, await noteFor());
    if (acceptance.option_kind === 'workout') throw refused('A workout from a list cannot be given out from here yet.', 'IMPROVEMENT_ISSUE_WORKOUT_NOT_YET');

    const option: OptionIdentity = {
      kind: acceptance.option_kind, lineage: acceptance.option_lineage, version: acceptance.option_version, demandLevel: acceptance.option_demand_level,
    };
    await lockOption(client, org, athleteId, option, [option.lineage]);
    await stillReaches();
    // Written once with the list, and emptied only by the purge, which takes no athlete this person can still reach.
    const list = (await client.query<{ list: StoredList; limit_rows: LimitRows; gap_id: string | null }>(
      'select list, limit_rows, gap_id from pilot.improvement_drafts where organization_id = $1 and row_id = $2::uuid', [org, acceptance.draft_id])).rows[0];
    const today = await on(() => optionToday(org, option));
    const { drillId, listedPast } = drillToGiveOut(list.list, option, today);
    const demandLevel = option.demandLevel as ScaleLevel;
    // Before anything is asked about a limit: no answer changes either. The writers below ask both again.
    await assertNewAssignmentMeetsCueRule(org, drillId, client);
    await assertDrillClearOfMedicalRestriction({ organizationId: org, athleteId, drillId, demandLevel, client });

    const reading = await on(() => loadImprovementLimits(actor, athleteId));
    // The loaders turn a read that failed into "unavailable". On a transaction it has also ended it: this then throws.
    await client.query('select 1');
    const limitRows = limitRowsOf(reading);
    const changed = LIMIT_NAMES.filter((name) => acceptance.limit_rows[name] !== limitRows[name]);
    // Another row than this coach was shown: nothing about that limit counts until they have seen the one in force.
    const notSeen = LIMIT_NAMES.filter((name) => request.limitRows[name] !== limitRows[name]);
    // An answer is for the row the coach saw: this request's for the rows it names, the acceptance's for one that is still in force.
    const answers = request.confirmations.filter(({ limit }) => !notSeen.includes(limit));
    const answered = (limit: LimitName) => answers.some((c) => c.limit === limit);
    const stands = (limit: LimitName) => !changed.includes(limit) && !notSeen.includes(limit);
    const before = acceptance.confirmations.filter(({ limit }) => stands(limit) && !answered(limit));
    const contact = (today as OptionToday).contact;
    const checked = checkImprovementLimits({
      reading: reading.reading, hardOpenDaysIn7: reading.hardOpenDaysIn7, options: [contact],
      confirmations: [...before, ...answers].flatMap((c) => (c.answer === 'confirmed' ? []
        : [{ optionKey: contact.key, limitType: c.limit as ConfirmedLimit, limitId: limitRows[c.limit], answer: c.answer }])),
    });
    if (checked.kind === 'stopped') return { kind: 'stopped', stop: checked };
    const limits = checked.options[0];
    const shown = (limit: LimitName) => answers.some((c) => c.limit === limit && (c.answer === 'does_not_fit' || request.shownAsPassed.includes(limit)))
      || before.some((c) => c.limit === limit) || (stands(limit) && limitRows[limit] === list.limit_rows[limit] && listedPast.includes(limit));
    const noNumber = limits.notOrdered.some((why) => why.reason === 'no_7_day_number');
    const open = {
      changed: LIMIT_NAMES.filter((limit) => !stands(limit) && !answered(limit)),
      pastLimits: limits.pastLimits.filter((past) => !shown(past.limit)),
      toAnswer: checked.athleteIsMinor ? limits.toConfirm.map((ask) => ask.limit) : [],
      noSevenDayNumber: noNumber && !answered(SEVEN_DAYS) && !(acceptance.without_7_day_number && stands(SEVEN_DAYS)),
    };
    if (open.changed.length + open.pastLimits.length + open.toAnswer.length > 0 || open.noSevenDayNumber) return { kind: 'to_confirm', limitRows, ...open };

    const restrictionNote = await noteFor();
    const work = { organizationId: org, athleteId, assignedByAccountId: actor.accountId, drillId, demandLevel };
    const assignment = list.gap_id ? await assignDrill({ ...work, gapId: list.gap_id }, client) : await issueCoachCard(work, client);
    // Only the answers that were about something: a limit that changed, one this option passes, or one in force that the coach says it fits.
    const about = ({ limit, answer }: Answer) => changed.includes(limit) || limits.pastLimits.some((past) => past.limit === limit)
      || (answer === 'confirmed' ? noNumber && limit === SEVEN_DAYS : limitRows[limit] !== 'not_set');
    await client.query(
      `insert into pilot.improvement_issues (organization_id, acceptance_id, athlete_id, assignment_id, issued_by_account_id, limit_rows, confirmations)
       values ($1, $2::uuid, $3, $4, $5, $6::jsonb, $7::jsonb)`,
      [org, acceptanceId, athleteId, assignment.assignment_id, actor.accountId, JSON.stringify(limitRows),
        JSON.stringify(answers.filter(about).map(({ limit, answer }) => ({ limit, answer })))]);
    await stillReaches();
    return answerFor({ assignment_id: assignment.assignment_id, status: assignment.status, drill_id: drillId, demand_level: demandLevel }, true, restrictionNote);
  }).catch((error: unknown) => { throw asAnswer(error); });
}
