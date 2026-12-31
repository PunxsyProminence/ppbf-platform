import { NextResponse, type NextRequest } from 'next/server';

import { accessibleAthleteIds, assertActorCanAccessAthlete, requireRole } from '@/src/server/pilot/access';
import { writePilotAuditEvent } from '@/src/server/pilot/audit';
import type { PilotPrincipal } from '@/src/server/pilot/auth';
import { parseInstantAsGymTime } from '@/src/lib/gymTime';
import { ValidationError } from '@/src/server/pilot/errors';
import { hiddenNotFound, jsonError, requirePrincipal } from '@/src/server/pilot/http';
import { refuseSaveMadeByAnotherAccount } from '@/src/server/pilot/queuedSaveAccount';
import {
  adherenceError,
  closeExecution,
  correctExecution,
  executionOptionError,
  getExecutionAthlete,
  listExecutions,
  recordExecutionDelivery,
  recordExecutionFacts,
  sessionDaysError,
  startExecution,
  trainedContextError,
  trainedSettingError,
  type AdherenceState,
  type ExecutionDeliveryInput,
  type ExecutionFactsInput,
  type ExecutionOption,
  type TrainedContext,
} from '@/src/server/pilot/interventionExecutions';
import { exposureShapeError } from '@/src/server/pilot/interventionProtocols';

export const runtime = 'nodejs';

// Intervention executions (module 026 slice 2). Staff surface: what was
// ACTUALLY delivered against a protocol -- adherence, deviations, stop
// reasons. Recording an execution asserts only that work happened; it
// carries no verdict about whether the intervention worked (that is slice
// 3's human review). Planned facts are snapshotted at start and no request
// through this route can modify them afterwards.
//
// Being staff is not being THIS athlete's staff: every athlete_id here goes
// through assertActorCanAccessAthlete, the same central gate the attempts
// ledger uses, and an unfiltered read is scoped to the athletes the caller
// may reach rather than the organization's whole ledger.

const EXECUTION_ROLES = ['coach', 'organization_admin', 'admin'] as const;
// A session run id is `ssrun_<ms>_<8 hex>` (sessionScriptRuns.ts). The check only keeps out what is no
// id at all; any other id is a bound parameter that matches no row.
const RUN_ID = /^[A-Za-z0-9_-]{1,100}$/;

const optionalString = (value: unknown): string | undefined =>
  typeof value === 'string' ? value : undefined;

// A REQUEST KEY (optional; finding F-135). The live session screen makes one
// random id for a tap of Log intervention and sends the same one again when
// that tap got no clear answer. A key that already names an execution of this
// athlete and protocol in this session is a repeat: nothing is written, no
// second audit event is recorded, and the first execution is answered with
// replayed: true. The limits are the column's own check (not blank, at most
// 200 characters), so nothing accepted here is refused by the database; a
// NUL, which PostgreSQL cannot store in text, is refused here too. The key is
// used as sent, never trimmed. A request that sends no key starts an
// execution exactly as before.
const REQUEST_KEY_MAX = 200;
const NUL = String.fromCharCode(0);

function readRequestKey(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string' || raw.trim() === '' || raw.length > REQUEST_KEY_MAX || raw.includes(NUL)) {
    throw new ValidationError(`request_key must be text of 1 to ${REQUEST_KEY_MAX} characters`);
  }
  return raw;
}

// WHEN IT STARTED, AND ON WHICH CLOCK. A start is either
//   "now":     started_ms_ago, the whole milliseconds since the coach's tap, taken off THE WEB SERVER'S
//              CLOCK here (Date.now()). Not the tablet's clock, which can be wrong, and not the
//              database's: a behaviour report with no given time is stamped on the web server's
//              clock too (behaviourObservations.ts), and the lesson engine sorts those reports into
//              before and after this start (App Overwatch, comment 8071569751 on #3013). A log kept
//              while the wifi was down still gets its tap's time. The limit is the here tap's own.
//              started_ms_ago sent as null is a "now" whose time the page cannot vouch for (its clocks
//              disagree, or the tap is a day old): no start is stored, and a resend is the same tap.
//   "earlier": actual_start, a date and time the coach typed; with no zone it is the gym's time.
// Neither is "not said": no start is stored, and a write to an existing record keeps the one it has.
const STARTED_MS_AGO_MAX = 24 * 60 * 60 * 1000;
const DATE_AND_TIME = /^(\d{4}-\d{2}-\d{2}[Tt ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?)(?:[Zz]|[+-]\d{2}:?\d{2})?$/;

/** A typed date and time: the gym's when it names no zone. */
function readInstant(raw: unknown, field: string): Date | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  const text = typeof raw === 'string' ? raw.trim() : '';
  // The date and time alone are read first: with a zone on it, new Date would turn February 30 into March 2.
  const written = DATE_AND_TIME.exec(text)?.[1];
  const instant = written && parseInstantAsGymTime(written) ? parseInstantAsGymTime(text) : null;
  if (!instant) throw new ValidationError(`${field} must be a date and time.`);
  return instant;
}

function readActualStart(raw: unknown): string | undefined {
  const instant = readInstant(raw, 'actual_start');
  if (instant && instant.getTime() > Date.now()) throw new ValidationError('The start time is in the future.');
  return instant?.toISOString();
}

function readStart(body: Record<string, unknown>): { actualStart: string | null; startIsMeasured: boolean } {
  const typed = readActualStart(body.actual_start);
  const ago = body.started_ms_ago;
  if (ago === undefined || ago === null) {
    return { actualStart: typed ?? null, startIsMeasured: ago === null && typed === undefined };
  }
  if (typed !== undefined) throw new ValidationError('Send started_ms_ago or actual_start, not both.');
  if (typeof ago !== 'number' || !Number.isSafeInteger(ago) || ago < 0 || ago > STARTED_MS_AGO_MAX) {
    throw new ValidationError(`started_ms_ago must be a whole number from 0 to ${STARTED_MS_AGO_MAX}.`);
  }
  return { actualStart: new Date(Date.now() - ago).toISOString(), startIsMeasured: true };
}

/** The trained setting as sent: undefined when left out, null for "not answered". */
function readTrainedSetting(body: Record<string, unknown>): string | null | undefined {
  const problem = trainedSettingError(body.trained_task_context_key);
  if (problem) throw new ValidationError(problem);
  return body.trained_task_context_key as string | null | undefined;
}

function parseFacts(body: Record<string, unknown>): ExecutionFactsInput {
  if (body.started_ms_ago !== undefined && body.started_ms_ago !== null) {
    throw new ValidationError('started_ms_ago is only for starting an intervention. Send actual_start.');
  }
  const exposure = body.actual_exposure as Record<string, number> | undefined;
  const exposureError = exposureShapeError(exposure);
  if (exposureError) throw new ValidationError(exposureError.replace('intended_exposure', 'actual_exposure'));
  const adherenceProblem = adherenceError(body.adherence);
  if (adherenceProblem) throw new ValidationError(adherenceProblem);
  const contextProblem = trainedContextError(body.trained_context);
  if (contextProblem) throw new ValidationError(contextProblem);
  // The database refuses unnamed deviations too; refusing here gives the
  // coach the reason instead of a 500.
  if (body.adherence === 'delivered_with_deviations' && !optionalString(body.deviations)?.trim()) {
    throw new ValidationError("adherence 'delivered_with_deviations' requires naming the deviations.");
  }
  return {
    actualExposure: exposure,
    trainedContext: optionalString(body.trained_context) as TrainedContext | undefined,
    taskConstraint: optionalString(body.task_constraint),
    partnerContext: optionalString(body.partner_context),
    adherence: optionalString(body.adherence) as AdherenceState | undefined,
    deviations: optionalString(body.deviations),
    deviationReason: optionalString(body.deviation_reason),
    notes: optionalString(body.notes),
    actualStart: readActualStart(body.actual_start),
    trainedTaskContextKey: readTrainedSetting(body),
  };
}

// Refused by name rather than dropped (ruling 8245198567): with record_delivery, the facts of record, close and
// correct and the start's started_ms_ago; with record and close, the option and the session days.
const FACT_FIELDS = ['actual_exposure', 'trained_context', 'task_constraint', 'partner_context', 'adherence', 'deviations',
  'deviation_reason', 'notes', 'actual_start', 'trained_task_context_key', 'outcome', 'stop_change_reason', 'actual_end',
  'correction_reason', 'started_ms_ago'];
const DELIVERY_FIELDS = ['option', 'delivered_session_days'];

function refuseFields(body: Record<string, unknown>, fields: string[], action: string, hint: string) {
  const sent = fields.find((field) => body[field] !== undefined);
  if (sent) throw new ValidationError(`${action} does not take ${sent}. ${hint}`);
}

/** Which option the work was and the days it was delivered on (slice 9), as sent: left out is
 * undefined; null, a correction's clear, is refused where it may not clear. */
function readDelivery(body: Record<string, unknown>, mayClear: boolean): ExecutionDeliveryInput {
  const { option, delivered_session_days: days } = body;
  if (!mayClear && (option === null || days === null)) {
    throw new ValidationError('Clearing the option or the session days is a correction.');
  }
  const optionProblem = option === undefined || option === null ? null : executionOptionError(option);
  if (optionProblem) throw new ValidationError(optionProblem);
  const daysProblem = days === undefined || days === null ? null : sessionDaysError(days);
  if (daysProblem) throw new ValidationError(daysProblem);
  const sent = option as Record<string, unknown> | null | undefined;
  return {
    option: sent && {
      kind: sent.kind,
      lineage_id: sent.lineage_id,
      version: sent.version,
      demand_level: sent.demand_level ?? null,
    } as ExecutionOption,
    deliveredSessionDays: days as string[] | null | undefined,
  };
}

/** The version of the record the screen was showing when its form opened (the row_version the GET
 * handed out), or undefined. One that is sent but is not a version is refused rather than dropped:
 * dropping it would let the save through unguarded, the opposite of what the caller asked for. */
function readExpectedVersion(body: Record<string, unknown>): string | undefined {
  const sentVersion = body.expected_row_version;
  if (sentVersion !== undefined && sentVersion !== null
    && (typeof sentVersion !== 'string' || !sentVersion.trim())) {
    throw new ValidationError('expected_row_version must be the row_version the record was loaded with.');
  }
  return optionalString(sentVersion)?.trim();
}

export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...EXECUTION_ROLES]);

    const athleteId = request.nextUrl.searchParams.get('athlete_id')?.trim() || undefined;
    // LIVECLASS-1: the logs of one session run, for the class screen. The same roles and the same
    // athlete gate as every read here: rows only for athletes the caller may reach.
    const sessionRunId = request.nextUrl.searchParams.get('session_run_id')?.trim() || undefined;
    if (sessionRunId !== undefined && !RUN_ID.test(sessionRunId)) throw new ValidationError('session_run_id is not a session run id.');
    if (athleteId) await assertActorCanAccessAthlete(principal, athleteId);

    let items = await listExecutions(principal.organizationId, athleteId, sessionRunId);
    if (!athleteId) {
      const allowed = await accessibleAthleteIds(principal, items.map((item) => item.athlete_id));
      items = items.filter((item) => allowed.has(item.athlete_id));
    }
    return NextResponse.json({ items });
  } catch (error) {
    return jsonError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...EXECUTION_ROLES]);

    const body = (await request.json()) as Record<string, unknown>;
    // A kept log resent from the open page is refused when another account is signed in now
    // (W4 item 7); without made_by_account_id, as before.
    refuseSaveMadeByAnotherAccount(body, principal);
    const athleteId = optionalString(body.athlete_id)?.trim();
    const protocolId = optionalString(body.protocol_id)?.trim();
    if (!athleteId) throw new ValidationError('Missing athlete_id.');
    await assertActorCanAccessAthlete(principal, athleteId);
    if (!protocolId) throw new ValidationError('Missing protocol_id.');
    const requestKey = readRequestKey(body.request_key);

    const started = await startExecution({
      organizationId: principal.organizationId,
      athleteId,
      protocolId,
      decisionId: optionalString(body.decision_id)?.trim() || null,
      sessionRunId: optionalString(body.session_run_id)?.trim() || null,
      plannedStart: optionalString(body.planned_start) || null,
      ...readStart(body),
      trainedTaskContextKey: readTrainedSetting(body) ?? null,
      recordedByAccountId: principal.accountId,
      requestKey,
      maySeeAthlete: async (id) => (await accessibleAthleteIds(principal, [id])).has(id),
    });

    if (!started) return hiddenNotFound();
    const { replayed, ...item } = started;
    if (replayed) {
      // replayed_own: a screen that does not know its own account still learns whose log the key wrote.
      return NextResponse.json({ item, replayed: true, replayed_own: item.started_by_account_id === principal.accountId });
    }
    await writePilotAuditEvent({
      event_type: 'create',
      actor_account_id: principal.accountId,
      actor_role: principal.role,
      organization_id: principal.organizationId,
      entity_type: 'intervention_execution',
      entity_id: item.execution_id,
      details: {
        protocol_id: item.protocol_id,
        protocol_version: item.protocol_version,
        athlete_id: item.athlete_id,
        decision_id: item.decision_id,
      },
    });
    return NextResponse.json({ item });
  } catch (error) {
    return jsonError(error);
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...EXECUTION_ROLES]);

    const body = (await request.json()) as Record<string, unknown>;
    const executionId = optionalString(body.execution_id)?.trim();
    if (!executionId) throw new ValidationError('Missing execution_id.');
    // The database's text cannot hold a NUL: refused here, for every action, rather than a 500 there.
    for (const field of ['execution_id', 'athlete_id']) {
      if (optionalString(body[field])?.includes('\u0000')) throw new ValidationError(`${field} must not hold a NUL character.`);
    }

    // WHICH OPTION, AND ON WHICH DAYS (slice 9). The request names the athlete, and the caller's access
    // to that athlete is checked before any ledger row is read (the POST's order); the writer reads the
    // record only with that athlete in its key, so another athlete's is not found.
    if (body.action === 'record_delivery') {
      refuseFields(body, FACT_FIELDS, 'record_delivery', 'It records only the option and the session days.');
      const athleteId = optionalString(body.athlete_id)?.trim();
      if (!athleteId) throw new ValidationError('Missing athlete_id.');
      await assertActorCanAccessAthlete(principal, athleteId);
      const expectedRowVersion = readExpectedVersion(body);
      if (!expectedRowVersion) throw new ValidationError('record_delivery needs expected_row_version.');
      const delivery = readDelivery(body, false);
      if (delivery.option === undefined && delivery.deliveredSessionDays === undefined) {
        throw new ValidationError('Send option or delivered_session_days.');
      }
      const saved = await recordExecutionDelivery({
        ...delivery,
        organizationId: principal.organizationId,
        athleteId,
        executionId,
        expectedRowVersion,
      });
      if (!saved) return hiddenNotFound();
      if (saved.unchanged) return NextResponse.json({ item: saved.item, unchanged: true });
      await auditUpdate(principal, saved.item.execution_id, { action: 'record_delivery' });
      return NextResponse.json({ item: saved.item });
    }

    // GET and POST both gate on the athlete (lines 73, 95); PATCH did not, so
    // any coach could record/close/correct ANY execution in the org -- an
    // intervention record for a child they have no relationship to -- by
    // naming its execution_id. record/close key their UPDATE on
    // (org, execution_id) with no athlete predicate, and correct supersedes by
    // lineage, so the org scope alone was the only barrier. Resolve the
    // execution's athlete and run it through the same central gate before any
    // action, reading nothing else of the record first. A hidden-not-found (not a 403) for an id in another org keeps
    // this from being an existence oracle, matching the reads.
    if (body.action === 'record' || body.action === 'close') {
      refuseFields(body, DELIVERY_FIELDS, body.action, 'Send the option and the session days with record_delivery; clear them with a correction.');
    }
    const target = await getExecutionAthlete(principal.organizationId, executionId);
    if (!target) return hiddenNotFound();
    await assertActorCanAccessAthlete(principal, target.athlete_id);

    // Sent, a save against any other version is refused with the reason; a caller that sends none is
    // judged on the record's state alone (readExpectedVersion).
    const expectedRowVersion = readExpectedVersion(body);

    // One act per call: record facts, close, correct, or record the option and days (above).
    if (body.action === 'record') {
      const item = await recordExecutionFacts({
        ...parseFacts(body),
        organizationId: principal.organizationId,
        executionId,
        expectedRowVersion,
      });
      if (!item) return hiddenNotFound();
      await auditUpdate(principal, item.execution_id, { action: 'record' });
      return NextResponse.json({ item });
    }

    if (body.action === 'close') {
      const outcome = body.outcome;
      if (outcome !== 'completed' && outcome !== 'stopped') {
        throw new ValidationError("outcome must be 'completed' or 'stopped'.");
      }
      const stopChangeReason = optionalString(body.stop_change_reason);
      if (outcome === 'stopped' && !stopChangeReason?.trim()) {
        throw new ValidationError('Stopping an execution requires stop_change_reason.');
      }
      const item = await closeExecution({
        ...parseFacts(body),
        organizationId: principal.organizationId,
        executionId,
        outcome,
        stopChangeReason,
        actualEnd: readInstant(body.actual_end, 'actual_end')?.toISOString() ?? null,
        expectedRowVersion,
      });
      if (!item) return hiddenNotFound();
      await auditUpdate(principal, item.execution_id, { action: 'close', outcome, adherence: item.adherence });
      return NextResponse.json({ item });
    }

    if (body.action === 'correct') {
      const correctionReason = optionalString(body.correction_reason)?.trim();
      if (!correctionReason) {
        throw new ValidationError('A correction requires correction_reason -- unexplained rewrites are refused.');
      }
      const outcome = optionalString(body.outcome);
      if (outcome !== undefined && !['in_progress', 'completed', 'stopped'].includes(outcome)) {
        throw new ValidationError("outcome must be 'in_progress', 'completed', or 'stopped'.");
      }
      const item = await correctExecution({
        ...parseFacts(body),
        ...readDelivery(body, true),
        organizationId: principal.organizationId,
        executionId,
        correctionReason,
        outcome: outcome as 'in_progress' | 'completed' | 'stopped' | undefined,
        stopChangeReason: optionalString(body.stop_change_reason),
        actualEnd: readInstant(body.actual_end, 'actual_end')?.toISOString() ?? null,
        correctedByAccountId: principal.accountId,
        expectedRowVersion,
      });
      if (!item) return hiddenNotFound();
      await auditUpdate(principal, item.execution_id, {
        action: 'correct',
        lineage_id: item.lineage_id,
        version: item.version,
        supersedes: executionId,
        correction_reason: correctionReason,
      });
      return NextResponse.json({ item });
    }

    throw new ValidationError("action must be 'record', 'close', 'correct', or 'record_delivery'.");
  } catch (error) {
    return jsonError(error);
  }
}

async function auditUpdate(
  principal: PilotPrincipal,
  executionId: string,
  details: Record<string, unknown>,
) {
  await writePilotAuditEvent({
    event_type: 'update',
    actor_account_id: principal.accountId,
    actor_role: principal.role,
    organization_id: principal.organizationId,
    entity_type: 'intervention_execution',
    entity_id: executionId,
    details,
  });
}
