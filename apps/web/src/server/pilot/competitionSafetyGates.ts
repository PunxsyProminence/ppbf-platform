import type { PoolClient } from 'pg';

import { assertActorCanAccessAthlete, type ActorIdentity } from './access';
import { lockCompetitionSafety } from './competitionSafetyLock';
import { withTransaction } from './db';
import { ConflictError, ForbiddenError } from './errors';
import { assertCompetitionClearOfMedicalRestriction } from './medicalRestrictions';
import { getSafetyGateDefinition, recordSafetyGateEvaluation, type SafetyGateDefinition } from './safetyGateMatrix';
import { findContactEventBlockingHold } from './trainingHolds';
import { getAthleteWaiverStatus, type TrackedWaiverType, type WaiverStatus } from './waiverCompliance';

/**
 * The gate every competition capability runs before a child is linked to a
 * competitive event.
 *
 * WHY THIS MODULE EXISTS AT ALL. wrestlingLeague.ts and externalCompetition.ts
 * were both built deliberately skeletal (owner decision 2026-08-15) and both
 * shipped with the same three holes, because "skeletal" was applied to the
 * safety surface as well as the feature surface. They are the only two
 * athlete-linking capabilities in the app that consulted nothing about the
 * child before writing the link: not who the actor is to that child, not
 * whether that child is currently held out of contact, not whether a guardian
 * has consented to them travelling. The two capabilities need the identical
 * three checks, so the checks live here once. Duplicating them into two route
 * files is how one of the copies later stops matching the other.
 *
 * The modules themselves stay pure data access, which is the shape they and
 * trainingHolds.ts already document ("Role checks live at the route layer ...
 * this module records who acted"). Gate 1 needs the actor's identity, which a
 * data-access module has no business holding, so all three gates run together
 * at the route layer through this function.
 *
 * WHY ALL THREE REFUSE, RATHER THAN RECORDING A WARNING.
 *
 * The repo already has a written test for block-versus-flag, and it is not
 * "how bad is it": safetyGateSeeds.ts chose 'block' for the training-hold gate
 * because "it guards a PRE-action (class registration), where refusing loses
 * nothing; post-action records stay flag-only", and contactClearanceGate.ts is
 * a 'flag' gate for the mirror-image reason -- it records contact that ALREADY
 * HAPPENED, so refusing the write would destroy the only evidence it occurred
 * and teach whoever is logging to leave the fields blank next time.
 *
 * Adding an athlete to a season roster, and entering an athlete into a
 * competition, are both pre-actions. Nothing has happened yet; no record of
 * anything is lost by refusing; the under-reporting failure mode that governs
 * contactClearanceGate cannot apply here because there is nothing to
 * under-report. Both fall on the 'block' side of the repo's own line, so both
 * refuse -- and the scheduler's identical situation (an all-training hold
 * versus a class registration) already refuses with a 403.
 *
 * The travel waiver gets the same answer for one further reason. A training
 * hold is a judgement a person in the gym made and can lift. A travel waiver
 * is a legal consent document a guardian either signed or did not, and no
 * amount of warning-plus-proceed makes a gym lawfully able to put a child in a
 * van. There is no defensible "recorded warning" version of transporting a
 * minor without their guardian's consent on file, so this refuses too.
 *
 * WHY GATE 2 RECORDS ITS CLEARANCES, NOT ONLY ITS REFUSALS.
 *
 * The training-hold gate is the one gate here with a row in
 * pilot.safety_gates, so it is the one gate here that reaches a reader. This
 * module originally recorded only the 'blocked' outcome, which made that
 * reader lie in two ways.
 *
 * getGuardianGateSummary shows a guardian ONE outcome per gate: the most
 * recent one. With refusals the only rows ever written, a child held out in
 * March, cleared in April, and entered in every competition since still shows
 * `training_hold: blocked` to their guardian -- forever, because the March
 * refusal stays the newest row there will ever be. The full history
 * (listSafetyGateEvaluationsForAthlete) fails the same way more quietly: it
 * reads as an unbroken column of refusals for a child the gym has in fact
 * cleared repeatedly, and "always blocked, never passed" is a fair thing for a
 * guardian or an admin to read as "this child has never been cleared."
 *
 * So the pass is recorded too, which is also what the substrate already asked
 * for -- safetyGateMatrix.ts: "Every evaluation this module records carries the
 * outcome, not only refusals -- the plan's 'teaching moment' doctrine wants an
 * audit trail of 'was this athlete evaluated,' not only 'was this athlete
 * stopped.'" Gates 1 and 3 stay unrecorded here: neither has a gate row to
 * record against, and inventing one means a new seed and a new migration.
 *
 * WHAT IS NOT HERE. No override parameter, on purpose -- safetyGateMatrix.ts
 * states the rule for every gate wired through it: "only the underlying
 * condition a gate reads can change its outcome ... A coach/admin override
 * parameter is not something to add later -- it is something this module must
 * keep refusing to have." Lifting the hold, or collecting the waiver, is the
 * way through this gate. There is no second way.
 */

/**
 * Which competition capability is asking. Used only to word the refusal in
 * terms of the thing the caller was actually trying to do -- a refusal that
 * names the wrong event is a refusal an admin cannot act on.
 */
export type CompetitionEventKind = 'wrestling_league_season' | 'external_competition';

const EVENT_DESCRIPTION: Record<CompetitionEventKind, string> = {
  wrestling_league_season: 'a wrestling league season roster',
  external_competition: 'an external competition',
};

/**
 * The gate_key the training-hold refusal is recorded under. Reused, not
 * invented: pilot.safety_gates already carries a 'training_hold' row seeded
 * both by the safety-gate-matrix migration and by safetyGateSeeds.ts, and
 * safetyGateSeedsOwnership.test.ts fails the build if the two ever disagree.
 * A competition-specific gate row would mean a new seed AND a new migration,
 * which is not in this change's scope -- and the condition being read is the
 * same condition that row already describes.
 */
const TRAINING_HOLD_GATE_KEY = 'training_hold';

/** The waiver type that covers taking a minor off-site. */
const TRAVEL_WAIVER: TrackedWaiverType = 'travel';

/**
 * The refusal text for each non-signed travel status, worded from what the
 * status actually means.
 *
 * 'declined' and 'withdrawn' are not gaps in the paperwork -- a guardian made
 * a decision and the decision was no. Telling an admin to "collect the waiver"
 * in that case invites them to go back and press a parent who has already
 * answered, so those two say plainly that a new signature is the only route
 * and leave the asking to a human conversation, not a to-do item.
 */
// Each refusal is written as two sentences -- what is true, then what the
// reader can do about it -- and joined here so the inter-sentence space lives
// in exactly one place. The previous version ended each first sentence with a
// trailing space inside the template literal, which is invisible in review and
// double-spaces the moment somebody adds one at the join.
function joinSentences(...sentences: readonly string[]): string {
  return sentences.join(' ');
}

/**
 * Writes one training-hold gate evaluation, pass or refusal.
 *
 * Recording is best-effort and gated on the gate row existing -- copied
 * wholesale from the scheduler's training_hold branch, which copied it from
 * contactClearanceGate. pilot.safety_gate_evaluations has a foreign key onto
 * (organization_id, gate_key) in pilot.safety_gates, and both of those tables
 * arrive by operator-applied migration on their own schedule, so an
 * organization can have holds placeable before it has anywhere to record an
 * evaluation. Neither the refusal nor the entry may depend on whether the gym
 * has anywhere to record yet: a gym whose migration has not run yet must still
 * be able to refuse a held child, and must still be able to enter a cleared
 * one. Once the gate row exists, an entry's 'passed' row is written in the
 * entry's own transaction (runCompetitionEntryUnderSafetyLock), so the two
 * save together or not at all.
 *
 * Both outcomes go through this one function rather than through two copies of
 * the same six lines, for the reason this module exists at all -- two copies of
 * a check are how one of them later stops matching the other. The asymmetry
 * that was there before (the refusal recorded, the clearance not) is exactly
 * that failure, one branch at a time.
 */
async function recordTrainingHoldEvaluation(input: {
  organizationId: string;
  actor: ActorIdentity;
  athleteId: string;
  outcome: 'passed' | 'blocked';
  reason: string;
  contextId: string;
  metadata: Record<string, unknown>;
  evaluatedAt: string;
}): Promise<void> {
  if (!(await findTrainingHoldGate(input.organizationId))) {
    return;
  }

  await writeTrainingHoldEvaluation(input);
}

/**
 * The organization's training_hold gate row, or null when it has none -- either
 * never seeded, or the safety-gate tables not migrated yet (42P01). Any other
 * database fault is thrown, not read as "nothing to record".
 */
async function findTrainingHoldGate(organizationId: string): Promise<SafetyGateDefinition | null> {
  try {
    return await getSafetyGateDefinition(organizationId, TRAINING_HOLD_GATE_KEY);
  } catch (error) {
    if ((error as { code?: unknown }).code !== '42P01') {
      throw error;
    }
    return null;
  }
}

/**
 * The evaluation insert itself, on `client` when given (the entry's
 * transaction) or through the pool. Callers have already found the gate row.
 */
async function writeTrainingHoldEvaluation(input: HoldEvaluation, client?: PoolClient): Promise<void> {
  const evaluation = {
    organizationId: input.organizationId,
    gateKey: TRAINING_HOLD_GATE_KEY,
    athleteId: input.athleteId,
    outcome: input.outcome,
    reason: input.reason,
    evaluatedByAccountId: input.actor.accountId,
    evaluatedByRole: input.actor.role,
    contextId: input.contextId,
    metadata: input.metadata,
    evaluatedAt: input.evaluatedAt,
  };
  // The pool path calls with one argument, exactly as before this change.
  await (client ? recordSafetyGateEvaluation(evaluation, client) : recordSafetyGateEvaluation(evaluation));
}

function travelWaiverRefusal(status: WaiverStatus, event: string): string {
  if (status === 'declined') {
    return joinSentences(
      `Travel waiver declined: this athlete's guardian declined the travel waiver, so the athlete cannot be added to ${event}.`,
      'That is a decision on file, not missing paperwork -- only a newly signed travel waiver changes it.',
    );
  }

  if (status === 'withdrawn') {
    return joinSentences(
      `Travel waiver withdrawn: this athlete's travel consent has been withdrawn, so the athlete cannot be added to ${event}.`,
      'Only a newly signed travel waiver restores it.',
    );
  }

  return joinSentences(
    `Travel waiver missing: no signed travel waiver is on file for this athlete, and ${event} means taking a minor off-site.`,
    "Record the guardian's travel consent on the athlete's consent page first; /admin/waiver-status lists who else is missing one.",
  );
}

/**
 * Runs all three gates for one athlete about to be linked to a competitive
 * event. Returns normally when the link may proceed; otherwise throws the
 * refusal the caller should surface.
 *
 * Ordering is deliberate and is itself a safeguarding property. Gate 1 (may
 * this actor act on this child at all) runs FIRST, so an actor with no
 * relationship to the child learns nothing about that child's medical holds or
 * their family's consent decisions from the error they get back. Gates 2 and 3
 * only ever speak to someone already entitled to the child's record.
 *
 * Every refusal here is a typed PilotError, which is what makes it reach the
 * caller: jsonError checks PilotError before any message-prefix matching, so
 * these messages cannot be silently reworded into a generic 500 the way a
 * prefix convention can be (errors.ts records the incident that taught the
 * repo this). Callers need no per-gate catch block.
 */
export interface CompetitionGateInput {
  actor: ActorIdentity;
  athleteId: string;
  kind: CompetitionEventKind;
  /** The season/competition id, recorded as the gate evaluation's context. */
  contextId: string;
  /** Injectable clock, for the evaluation timestamp only. */
  at?: string;
}

type HoldEvaluation = Parameters<typeof recordTrainingHoldEvaluation>[0];

export async function assertAthleteMayBeEnteredInCompetition(input: CompetitionGateInput): Promise<void> {
  await assertCoachScope(input);
  await assertHoldAndTravelGates(input, undefined, recordTrainingHoldEvaluation);
}

async function assertCoachScope(input: CompetitionGateInput): Promise<void> {
  // GATE 1 -- coach scoping. The same call every other athlete-scoped
  // capability makes (progression assignments, the scheduler, goals,
  // coach-reviews): coach of record or an active coach_coverage grant, admins
  // org-wide, and platform_owner/board refused outright. Its refusal messages
  // are identical whether the athlete exists, sits in another organization, or
  // simply is not this coach's, so a 403 here discloses no more than the
  // hidden not-found it replaces on the athlete arm.
  await assertActorCanAccessAthlete(input.actor, input.athleteId);
}

/**
 * Gates 2 and 3. `client` is the entry's transaction, already holding the
 * competition-safety lock (runCompetitionEntryUnderSafetyLock, the only caller
 * that passes one): the hold and waiver reads run on it so their answer is the
 * one the insert commits against. Without it the reads go through the pool,
 * which is a check and nothing more. `record` writes or defers the hold gate's
 * evaluation rows.
 */
async function assertHoldAndTravelGates(
  input: CompetitionGateInput,
  client: PoolClient | undefined,
  record: (evaluation: HoldEvaluation) => Promise<void>,
): Promise<void> {
  const event = EVENT_DESCRIPTION[input.kind];
  const { organizationId } = input.actor;

  // GATE 2 -- training holds. A match and a competition are contact and
  // maximal exertion, so both 'all_training' (STOP) and 'contact_only'
  // (REGRESS) bar entry; 'conditioning_only' does not, and the scope set lives
  // in findContactEventBlockingHold rather than here. 403 with the hold's own
  // words, matching the scheduler's 'training_hold' branch: the explanation
  // was written FOR the athlete and the lift condition is the teaching moment.
  const hold = await findContactEventBlockingHold(organizationId, input.athleteId, client);
  // One timestamp for whichever of the two outcomes below fires.
  const evaluatedAt = input.at ?? new Date().toISOString();

  if (hold) {
    await record({
      organizationId,
      actor: input.actor,
      athleteId: input.athleteId,
      outcome: 'blocked',
      reason: `Competition entry refused: active hold covering contact (${input.kind})`,
      contextId: input.contextId,
      metadata: { hold_id: hold.hold_id, hold_scope: hold.scope, event_kind: input.kind },
      evaluatedAt,
    });

    const explanation = hold.athlete_explanation.trim();
    const liftCondition = hold.lift_condition_text.trim();
    const parts = [
      `Training hold: this athlete cannot be added to ${event} while a hold covering contact is active (scope: ${hold.scope}).`,
    ];
    if (explanation) {
      parts.push(explanation);
    }
    if (liftCondition) {
      parts.push(`What earns the lift: ${liftCondition}`);
    }

    throw new ForbiddenError(parts.join(' '), 'TRAINING_HOLD_BLOCKS_COMPETITION');
  }

  // GATE 2 cleared, and that is recorded -- see "WHY GATE 2 RECORDS ITS
  // CLEARANCES" above for the guardian screen this row exists to keep honest.
  //
  // It is written here, before GATE 3 runs, because what it records is the
  // outcome of THIS gate: the hold question was asked of this child and the
  // answer was no hold. That stays true whether or not the travel waiver
  // refuses two lines down, and a 'passed' row has never meant "the action went
  // ahead" -- contactClearanceGate writes its 'passed' row before its caller
  // has persisted anything at all, and says so ("callers invoke this BEFORE
  // persisting the observation").
  // Deferring it to after GATE 3 would put the pass back into the state this
  // gate history was in before: absent for every child a different gate
  // stopped, which is precisely the child whose record most needs to show that
  // the hold gate was checked and cleared.
  await record({
    organizationId,
    actor: input.actor,
    athleteId: input.athleteId,
    outcome: 'passed',
    reason: `Competition entry allowed: no active hold covering contact (${input.kind})`,
    contextId: input.contextId,
    metadata: { event_kind: input.kind },
    evaluatedAt,
  });

  // GATE 2b -- USA Boxing medical restriction (lane P22b; Overwatch Q6). A bout
  // is contact above open sparring, so a restricted member is not entered. 403
  // naming the restriction, checked on the competition's own date, and on today
  // as well when the bout is ahead (Overwatch, P22b step 1 (1)); a bout already
  // past is checked on its own day only. Boxing only (OD-2026-11-15-012): the wrestling league
  // season is not gated. No evaluation row: those record the hold gate.
  if (input.kind === 'external_competition') {
    await assertCompetitionClearOfMedicalRestriction({
      organizationId,
      athleteId: input.athleteId,
      competitionId: input.contextId,
      client,
    });
  }

  // GATE 3 -- travel waiver. 409 rather than 403 on purpose: errors.ts defines
  // ConflictError as "a precondition on a DIFFERENT resource than the one
  // addressed", and cites GuardianConsentMissingError -- a missing guardian
  // consent -- as the case it was written for. This is that case exactly. A
  // 403 would say the caller may not do this (they may -- an admin entering an
  // athlete is entirely in their remit) and a 400 would blame their input,
  // when what is missing is a document on the athlete's consent record.
  //
  // Every competition is treated as travel. The skeletons store `location` as
  // free text with no home/away flag, so there is no honest way to tell an
  // away meet from a home one, and guessing wrong in the permissive direction
  // is a child in a vehicle without consent. Fail closed until a real
  // home/away distinction exists to read.
  const travelStatus = await getAthleteWaiverStatus(organizationId, input.athleteId, TRAVEL_WAIVER, client);
  if (travelStatus !== 'signed') {
    throw new ConflictError(travelWaiverRefusal(travelStatus, event), 'TRAVEL_WAIVER_NOT_SIGNED');
  }
}

/**
 * Runs the three gates and the entry's write as ONE unit, under the
 * per-athlete competition-safety lock (competitionSafetyLock.ts). This is the
 * way a competition route enters a child; calling the gates and then the write
 * separately is the race Codex CX-1 found -- a hold placed, or a travel consent
 * withdrawn, that committed between the gate's read and the insert still
 * entered the child.
 *
 * The lock is the transaction's first statement, so it comes first in the lock
 * order. placeTrainingHold and every travel-waiver write take the same lock
 * before they write, so whichever side arrives second waits for the first to
 * commit: a hold or withdrawal already in flight is read and refuses the
 * entry; an entry already in flight commits before the hold or withdrawal can.
 *
 * `write` receives the transaction and must do its reads and its insert on it.
 * A refusal throws out of the gates, so the transaction rolls back with
 * nothing written.
 *
 * NOTHING INSIDE THE TRANSACTION TAKES A SECOND POOL CONNECTION. A request
 * holding its transaction's connection while it waits for another can starve
 * the pool against itself (max 10, no acquire timeout: ten concurrent entries
 * would each hold one and wait forever for an eleventh). So gate 1, which reads
 * through the pool and is not state this lock orders, runs before the
 * transaction opens -- still first, so an actor with no relationship to the
 * child learns nothing about holds or consent. The training_hold gate row is
 * looked up through the pool before the transaction opens too, which also
 * keeps a not-yet-migrated table's error out of the transaction, where it
 * would abort it.
 *
 * THE ENTRY AND ITS GATE-HISTORY ROW SAVE TOGETHER (GATEHIST-1, review
 * finding 12E-F11). The hold gate's 'passed' row is written on the entry's
 * transaction, after the entry's own write, so both commit or neither does.
 * The earlier version wrote it through the pool after the commit; when that
 * write failed the coach got an error for an entry that was saved, and the
 * retry was refused as already entered. Now a failed history write rolls the
 * entry back: the caller gets the error, nothing is saved, and the retry
 * works -- and no entry ever lacks its row.
 *
 * When the transaction throws instead (a gate refusal, a refused write, or a
 * failed history write), the collected rows are written through the pool after
 * the rollback: a refusal recorded only inside the refused transaction would
 * vanish with it. If that write fails too, the original error is what the
 * caller sees and the write failure is logged. A 'passed' row written this way
 * means what it means for a child the travel waiver stops: the hold gate was
 * checked and cleared, not that the entry went ahead.
 */
export async function runCompetitionEntryUnderSafetyLock<T>(
  input: CompetitionGateInput,
  write: (client: PoolClient) => Promise<T>,
): Promise<T> {
  await assertCoachScope(input);

  // A lookup fault is held, not thrown here, so a gate refusal still reaches
  // the caller as itself; an entry that would commit without its row throws it
  // instead, before COMMIT.
  const gateLookup = await findTrainingHoldGate(input.actor.organizationId).then(
    (gate) => ({ gate, error: null as unknown }),
    (error: unknown) => ({ gate: null, error }),
  );

  const evaluations: HoldEvaluation[] = [];
  try {
    return await withTransaction(async (client) => {
      await lockCompetitionSafety(client, input.actor.organizationId, input.athleteId);
      await assertHoldAndTravelGates(input, client, async (evaluation) => {
        evaluations.push(evaluation);
      });
      const result = await write(client);
      if (gateLookup.error) {
        throw gateLookup.error;
      }
      if (gateLookup.gate) {
        for (const evaluation of evaluations) {
          await writeTrainingHoldEvaluation(evaluation, client);
        }
      }
      return result;
    });
  } catch (error) {
    for (const evaluation of evaluations) {
      await recordTrainingHoldEvaluation(evaluation).catch((recordError: unknown) => {
        console.error('competition entry: could not record the training-hold gate evaluation', recordError);
      });
    }
    throw error;
  }
}
