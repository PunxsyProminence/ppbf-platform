/**
 * Giving out an accepted option (docs/current/SHADOW_IMPROVE_DESIGN.md 7.2, "Issue the work"; slice 14b; App Overwatch's
 * GO 8302087470 on #3005): one piece of work for one acceptance. The work is what a coach's own button makes: for a drill an
 * assignment (progression.ts assignDrill when the list was asked for a gap, coachCards.ts issueCoachCard when it was not),
 * for a workout the issued workout (workoutTemplates.ts issueWorkoutTemplate). pilot.improvement_issues names it. Called by
 * app/api/pilot/shadow/options/issue, and by no page yet. Before that press, the list of what was accepted and not given out
 * asks the same checks here (improvementOpenChoices.ts).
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
 * A SINGLE DRILL IS NEVER ADOPTED HERE (8299224777): a version the gym does not run is refused, and the words say where to
 * adopt it. A WORKOUT brings in the drills it needs, as the button of today does (8302087470, 14b-2 answer A), and the
 * answer names them, and the steps' drills nobody here has floor-tested (OD-2026-10-11-005, ruling 1).
 *
 * NEVER IN THE WAY OF TODAY'S BUTTONS. They take the same rows in another order, so one of them can wait for this request
 * while this one would wait for it, and the database then ends one of the two, often theirs. So while this request holds
 * the gym's drills it waits for nothing that an issue writes: it says try again at once.
 *
 * WHAT IS STORED. The work, with its level, and the link: who, when, each limit's row in force and the answers as codes.
 * Together or not at all. No audit row of its own: one that named the acceptance beside the athlete would lead from the
 * acceptance, which the final purge keeps under a token, back to a child. A workout writes those of today's button, which
 * name no acceptance.
 */
import type { PoolClient } from 'pg';

import type { ActorIdentity } from './access';
import type { PilotRole } from './contracts';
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
  asAnswer, assertLimitAnswers, draftIdOf, isAsListed, isHidden, type LimitAnswers, lineagesOf, lockOption, onlyThese, type OptionToday, optionToday, type StoredList, tryAgain,
} from './improvementOutcomes';
import { assertDrillClearOfMedicalRestriction, assertNoMedicalRestriction, isGatedContactLevel, medicalRestrictionNote, type MedicalRestrictionNote } from './medicalRestrictions';
import { assertNewAssignmentMeetsCueRule, assignDrill, type DrillAssignment } from './progression';
import { getWorkoutTemplateWithItems, issueWorkoutTemplate, planTemplateIssue } from './workoutTemplates';

type Answer = { limit: LimitName; answer: 'fits' | 'does_not_fit' | 'confirmed' };
type LimitRows = Record<LimitName, string>;
/** A drill by its name, in the shape of today's own answer (workout-templates/issue/route.ts). */
type Named = { name: string };
const named = (drills: readonly Named[]): Named[] => drills.map(({ name }) => ({ name }));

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
      /** Cancelled work stays the answer to its acceptance. A workout is cancelled when every step is. */
      work: { kind: 'drill'; assignmentId: string; status: DrillAssignment['status'] } | { kind: 'workout'; workoutIssueId: string; steps: number; status: 'given_out' | 'cancelled' };
      /** The drills a workout brought into the gym's own, or up to a newer version, by name; null on a repeat and for a drill. */
      broughtIn: { adopted: Named[]; updated: Named[]; untested: Named[] } | null;
      /** For the notes of whoever gives work out; null on a repeat. */
      atSparringLevel: boolean | null;
      athleteId: string;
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

/** Why an option cannot be given out as it was accepted. `over`: what was accepted is not there as it was, and the way on is a new list. Otherwise: not as
 * things stand, for a reason it names. Seeing to that may make it possible, and may make a new version, which ends it. */
class NotToGiveOut extends ConflictError {
  constructor(readonly why: string, code: string, readonly over: boolean) {
    super(`${why} Nothing was given out.${over ? ' Ask for a new list.' : ''}`, code);
  }
}
const refused = (why: string, code: string) => new NotToGiveOut(why, code, false);
const gone = (why: string, code: string) => new NotToGiveOut(why, code, true);
/** What a workout's own plan refuses (workoutTemplates.ts planTemplateIssue), each drill with its reason. */
const workoutRefused = (drills: ReadonlyArray<{ name: string; reason: string }>) => refused(
  `This workout cannot be given out as it stands. ${drills.map((drill) => `${drill.name}: ${drill.reason}`).join(' ')}`, 'IMPROVEMENT_ISSUE_WORKOUT_REFUSED');
/** The gym does not run this version: where a coach makes it so, by the buttons' own words. */
const NOT_RUN: Readonly<Record<Exclude<GymStanding, 'runs_this_version' | 'cannot_be_picked'>, string>> = {
  not_in_gym_drills_yet: "This drill is not in the gym's own drills yet. To give it out, adopt it in the Drill Library first, with Promote.",
  runs_another_version: 'The gym runs an older version of this drill. To give this one out, press Update to newer version on it in the Drill Library first.',
  retired_by_gym: 'The gym has retired this drill. To give it out, bring it back in the Drill Library first, with Restore, and then press Update to newer version if that is there.',
};

/** An issue brings the gym's own drill up to the version a step names, and never down: the gym is past it. */
const gymIsPastIt = () => refused('The gym runs a newer version of one of these drills than this workout names, and the limits were not checked for that one, so it cannot be given out from a list of options. It can be given out from Workout Templates.', 'IMPROVEMENT_ISSUE_GYM_RUNS_NEWER');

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

/** The template to issue; throws when the workout is not what was accepted any more. */
function workoutToGiveOut(list: StoredList, option: OptionIdentity, today: OptionToday | null): { templateId: string; listedPast: LimitName[] } {
  const key = gatherOptionKey(option);
  const listed = [...list.options, ...list.pastALimit].find((row) => row.key === key);
  if (!listed || !today?.templateId || !isAsListed(listed, today)) throw gone('This workout, one of its drills, or the way the gym runs one of them has changed since it was accepted.', 'IMPROVEMENT_ISSUE_REPLACED');
  if (option.version !== today.currentVersion) throw gone('This is an older version of the workout, and only the one in use can be given out.', 'IMPROVEMENT_ISSUE_REPLACED');
  return { templateId: today.templateId, listedPast: listed.limits.pastLimits.map((past) => past.limit) };
}

/** The gym's cue rule, as it stands at today's own button. */
async function assertHasCue(org: string, drillId: string, client?: PoolClient): Promise<void> {
  await assertNewAssignmentMeetsCueRule(org, drillId, client)
    .catch((error: unknown) => { throw error instanceof ConflictError && error.code === 'DRILL_CUE_REQUIRED' ? refused(error.message, error.code) : error; });
}

export interface ToGiveOut {
  /** Why an accepted option cannot be given out today, in the words of the refusal. Null: nothing was found, and with `untested` null too, not everything was looked at. */
  not: { why: string; code: string; over: boolean } | null;
  /** A workout's drills nobody here has floor-tested, which nobody looks up once `not` says why. Null: its steps could not be checked. */
  untested: string[] | null;
}
/**
 * For the list of what was accepted and not given out (improvementOpenChoices.ts), before a coach presses anything: the same
 * checks as below, by the same functions, so that the list and the press cannot say two things. What depends on the athlete,
 * their limits and restrictions, is asked at the press. `reads` is one request's: an option that was chosen twice is read once.
 */
export async function toGiveOutToday(org: string, list: StoredList, option: OptionIdentity, reads: Map<string, Promise<unknown>>): Promise<ToGiveOut> {
  const once = <T>(what: string, read: () => Promise<T>): Promise<T> => {
    const key = JSON.stringify([what, option.kind, option.lineage, option.version, option.demandLevel]);
    if (!reads.has(key)) reads.set(key, read());
    return reads.get(key) as Promise<T>;
  };
  const notFor = (error: unknown): ToGiveOut => {
    if (!(error instanceof NotToGiveOut)) throw error;
    return { not: { why: error.why, code: error.code as string, over: error.over }, untested: [] };
  };
  const today = await once('today', () => optionToday(org, option));
  let templateId: string;
  try {
    if (option.kind === 'drill') {
      const { drillId } = drillToGiveOut(list, option, today);
      await once('cue', () => assertHasCue(org, drillId));
      return { not: null, untested: [] };
    }
    templateId = workoutToGiveOut(list, option, today).templateId;
  } catch (error) {
    return notFor(error);
  }
  // As the workout page says it before today's own button: when the plan cannot be read, no drill is said to be untested or not.
  const plan = await once('plan', () => planOf(org, templateId));
  if (!plan) return { not: null, untested: null };
  if (plan.refused.length > 0) return notFor(workoutRefused(plan.refused));
  if (plan.adoptions.filter((drill) => drill.update).length !== new Set(toLock(today).bringUp).size) return notFor(gymIsPastIt());
  return { not: null, untested: plan.untested.map((drill) => drill.name) };
}
async function planOf(org: string, templateId: string): Promise<Awaited<ReturnType<typeof planTemplateIssue>> | null> {
  try {
    const template = await getWorkoutTemplateWithItems(org, templateId);
    return template && await planTemplateIssue(org, template.items);
  } catch (error) {
    console.error({ event: 'improvement-open-choices-plan-not-read', name: error instanceof Error ? error.name : 'unknown' });
    return null;
  }
}

/** The steps' drills, and those whose own drill an issue may bring up to a newer version: what to lock. */
const toLock = (facts: OptionToday | null) => ({ lineages: lineagesOf(facts), bringUp: (facts?.standing ?? []).filter((drill) => drill.gym === 'runs_another_version').map((drill) => drill.lineage).sort() });

/**
 * A step's level that nobody has picked counts for the limits, where the coach decides, and not for the medical refusal or the
 * notes (design section 6): with none picked, the drill's own level is what there is, as for today's button.
 */
const asPicked = (contact: OptionToday['contact']): OptionToday['contact'] => (contact.kind !== 'workout' ? contact
  : { ...contact, items: contact.items.map((step) => (step.scaleLevel === null ? { ...step, demandLevels: {} } : step)) });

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
    const stillReaches = async (): Promise<PilotRole> => {
      const role = await on(() => reaches(actor, athleteId));
      if (!role) throw hidden();
      return role;
    };
    await client.query(`set local lock_timeout = '2s'`);
    const acceptance = (await client.query<Acceptance>(
      `select draft_id::text as draft_id, athlete_id, option_kind, option_lineage, option_version, option_demand_level, limit_rows, confirmations, without_7_day_number
         ${ACCEPTANCE} for update`, [org, acceptanceId])).rows[0];
    if (acceptance?.athlete_id !== athleteId) throw hidden();
    await stillReaches();
    const noteFor = () => medicalRestrictionNote({ organizationId: org, athleteId, client });

    const given = (await client.query<{ workout_issue_id: string | null; assignment_id: string; status: DrillAssignment['status'] }>(
      `select i.workout_issue_id::text as workout_issue_id, w.assignment_id, w.status from pilot.improvement_issues i
         left join pilot.workout_issue_steps s on s.organization_id = i.organization_id and s.issue_id = i.workout_issue_id
         join pilot.drill_assignments w on w.organization_id = i.organization_id and w.assignment_id = coalesce(i.assignment_id, s.assignment_id)
        where i.organization_id = $1 and i.acceptance_id = $2::uuid`, [org, acceptanceId])).rows;
    if (given.length > 0) {
      const [{ workout_issue_id: workoutIssueId, assignment_id: assignmentId, status }] = given;
      return {
        kind: 'issued', created: false, acceptanceId, athleteId, broughtIn: null, atSparringLevel: null, restrictionNote: await noteFor(),
        work: workoutIssueId === null ? { kind: 'drill', assignmentId, status }
          : { kind: 'workout', workoutIssueId, steps: given.length, status: given.every((step) => step.status === 'cancelled') ? 'cancelled' : 'given_out' },
      };
    }

    const option: OptionIdentity = {
      kind: acceptance.option_kind, lineage: acceptance.option_lineage, version: acceptance.option_version, demandLevel: acceptance.option_demand_level,
    };
    const read = () => on(() => optionToday(org, option));
    // A workout's drills are known from its steps, which may change until they are locked.
    const planned = option.kind === 'workout' ? toLock(await read()) : { lineages: [option.lineage], bringUp: [] };
    await lockOption(client, org, athleteId, option, planned.lineages, planned.bringUp);
    const role = await stillReaches();
    // Written once with the list, and emptied only by the purge, which takes no athlete this person can still reach.
    const list = (await client.query<{ list: StoredList; limit_rows: LimitRows; gap_id: string | null }>(
      'select list, limit_rows, gap_id from pilot.improvement_drafts where organization_id = $1 and row_id = $2::uuid', [org, acceptance.draft_id])).rows[0];
    const today = await read();
    if (option.kind === 'workout' && JSON.stringify(toLock(today)) !== JSON.stringify(planned)) throw tryAgain();
    const toGive = option.kind === 'workout' ? { kind: 'workout' as const, ...workoutToGiveOut(list.list, option, today) } : { kind: 'drill' as const, ...drillToGiveOut(list.list, option, today) };
    const { listedPast } = toGive;
    const demandLevel = option.demandLevel as ScaleLevel;
    // The highest of every step's drill, level and own contact, or of the drill and its level.
    const atSparringLevel = isGatedContactLevel(optionContactLevel(asPicked((today as OptionToday).contact)));
    // Before anything is asked about a limit: no answer changes either. The writers below ask all of it again.
    if (toGive.kind === 'drill') {
      await assertHasCue(org, toGive.drillId, client);
      await assertDrillClearOfMedicalRestriction({ organizationId: org, athleteId, drillId: toGive.drillId, demandLevel, client });
    } else if (atSparringLevel) await assertNoMedicalRestriction({ organizationId: org, athleteId, client });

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
    const giveOut = async (): Promise<Pick<Extract<IssueAnswer, { kind: 'issued' }>, 'work' | 'broughtIn'>> => {
      if (toGive.kind === 'drill') {
        const drill = { organizationId: org, athleteId, assignedByAccountId: actor.accountId, drillId: toGive.drillId, demandLevel };
        const made = list.gap_id ? await assignDrill({ ...drill, gapId: list.gap_id }, client) : await issueCoachCard(drill, client);
        return { work: { kind: 'drill', assignmentId: made.assignment_id, status: made.status }, broughtIn: null };
      }
      // A drill new to the gym is an insert, which waits for another's of the same drill: NOWAIT on the rows cannot see that.
      await client.query(`set local lock_timeout = '1ms'`);
      // No key: the acceptance, locked, is this request's. Each step's own rules are asked there, its level's contact too.
      const made = await issueWorkoutTemplate({ organizationId: org, templateId: toGive.templateId, athleteId, actorAccountId: actor.accountId, actorRole: role }, client);
      if (made.outcome === 'refused') throw workoutRefused(made.drills);
      if (made.outcome !== 'issued') throw new Error('improvement_issue_workout_not_issued');
      // Not brought up: the gym is past the version the step names, and the writer gives out the gym's. The limits were asked about the step's.
      if (made.updated.length !== new Set(planned.bringUp).size) throw gymIsPastIt();
      await client.query(`set local lock_timeout = '2s'`);
      return {
        work: { kind: 'workout', workoutIssueId: made.issue_id, steps: made.steps.length, status: 'given_out' },
        broughtIn: { adopted: named(made.adopted), updated: named(made.updated), untested: named(made.untested) },
      };
    };
    const { work, broughtIn } = await giveOut();
    // Only the answers that were about something: a limit that changed, one this option passes, or one in force that the coach says it fits.
    const about = ({ limit, answer }: Answer) => changed.includes(limit) || limits.pastLimits.some((past) => past.limit === limit)
      || (answer === 'confirmed' ? noNumber && limit === SEVEN_DAYS : limitRows[limit] !== 'not_set');
    await client.query(
      `insert into pilot.improvement_issues (organization_id, acceptance_id, athlete_id, assignment_id, workout_issue_id, issued_by_account_id, limit_rows, confirmations)
       values ($1, $2::uuid, $3, $4, $5::uuid, $6, $7::jsonb, $8::jsonb)`,
      [org, acceptanceId, athleteId, work.kind === 'drill' ? work.assignmentId : null, work.kind === 'workout' ? work.workoutIssueId : null, actor.accountId, JSON.stringify(limitRows),
        JSON.stringify(answers.filter(about).map(({ limit, answer }) => ({ limit, answer })))]);
    await stillReaches();
    return { kind: 'issued', created: true, acceptanceId, athleteId, work, broughtIn, atSparringLevel, restrictionNote };
  }).catch((error: unknown) => { throw asAnswer(error); });
}
