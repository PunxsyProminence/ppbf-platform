import { getStaffDisplayName } from '../achievements';
import type { PoolClient } from 'pg';

import { query, withTransaction } from '../db';
import {
  filePainNoteEscalation,
  painNoteVerdict,
  painNoteVerdictFor,
  storePainNote,
  type PainNoteVerdict,
} from '../painReportNotes';
import { emitShadowEvent } from '../shadowEvents';
import { flagNearMiss } from '../shadowNearMisses';
import type { ShadowNearMissRow, ShadowNearMissSeverity } from '../shadowNearMisses';
import { deterministicKey } from './identity';

/**
 * The observation kind an athlete's pain report arrives as.
 *
 * A severity of zero is not a pain report -- it is the absence of pain -- and a
 * null value is "no reading", so neither raises anything.
 */
export const PAIN_REPORT_KIND = 'pain_report';

/**
 * The shadow event name a pain report is written under.
 *
 * Exported rather than repeated as a literal: shadowReadModels.toReviewState
 * already depends on the substring 'PENDING' inside this name, and
 * getShadowObservationProjection depends on the exact string to recognize a
 * pain-report event and build a human label from its payload. A drifted copy
 * in either place silently breaks one of those without the other noticing.
 */
export const PAIN_REPORT_PENDING_REVIEW_EVENT_NAME = 'SHADOW_ATHLETE_PAIN_REPORT_PENDING_REVIEW';

/**
 * The metadata marker every pain-report near miss is written with, and the only
 * thing that distinguishes one from a hand-flagged near miss on read.
 *
 * It is a stored value, not a label: changing it orphans every report already
 * in the database from the coach's alert, so the read path below and the write
 * path further down share this constant rather than repeating the string.
 * painReportNotes.ts holds the same value for the review write;
 * painReportReviewReaders.test.ts pins the two equal.
 */
const PAIN_REPORT_TRIGGER = 'athlete_pain_report';

/**
 * How far back the coach's pain-report alert looks.
 *
 * A pain report is not dismissible -- ageing out of this window is the only
 * thing that removes it from the coach's screen -- so the window is the whole
 * retention decision, and callers surface it to the coach rather than writing
 * the number into copy that can drift away from it.
 */
export const PAIN_REPORT_ALERT_WINDOW_DAYS = 7;

export function isPainReport(kind: string, value: number | null): boolean {
  return kind === PAIN_REPORT_KIND && value !== null && value > 0;
}

function assertValidPainReportSeverity(kind: string, value: number | null): void {
  if (kind !== PAIN_REPORT_KIND || value === null || value <= 0) return;
  if (!Number.isFinite(value) || value > 10) {
    throw new RangeError('Pain report severity must be a finite value from 1 through 10.');
  }
}

/**
 * Severity band for a 1-10 self-reported pain score.
 *
 * Never 'low': a minor taking the trouble to report pain is always worth a
 * human look, and the band only decides the order a coach sees it in
 * (listRecentNearMisses sorts severity-first).
 */
function severityForPain(value: number): ShadowNearMissSeverity {
  if (value >= 7) return 'critical';
  if (value >= 4) return 'high';
  return 'moderate';
}

function dimensionText(
  dimensions: Readonly<Record<string, string | number | boolean | null>>,
  key: string,
): string | null {
  const value = dimensions[key];
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

/**
 * Who reported the pain, as a bounded classification.
 *
 * The observations route admits four roles -- athlete, coach,
 * organization_admin and admin -- and until 2026-08-24 every downstream
 * sentence said the athlete had self-reported. A coach typing what they saw
 * was rendered to the next coach as the child's own words.
 *
 * organization_admin and admin collapse into one value on purpose. The
 * distinction between them is an administrative one that changes nothing about
 * how a coach should read the report, and this classification travels to a
 * screen showing a minor's health information -- so it carries what changes the
 * reading and stops there. No account id is exposed, ever.
 */
export type PainReporter = 'athlete' | 'coach' | 'staff_admin' | 'unknown';

/**
 * Maps an actor role onto the bounded classification.
 *
 * Anything unrecognised is 'unknown', not 'athlete'. That direction matters: an
 * unknown reporter described as the athlete is a fabricated attribution on a
 * medical-adjacent record, while an athlete report described as unknown is
 * merely less specific than it could be.
 */
export function classifyPainReporter(actorRole: string | null | undefined): PainReporter {
  if (actorRole === 'athlete') return 'athlete';
  if (actorRole === 'coach') return 'coach';
  if (actorRole === 'organization_admin' || actorRole === 'admin') return 'staff_admin';
  return 'unknown';
}

/**
 * Validates an ALREADY-CLASSIFIED value read back off a stored row.
 *
 * Distinct from `classifyPainReporter`, which maps an actor ROLE. Feeding a
 * stored classification through the role classifier looks equivalent and is
 * not: 'athlete' and 'coach' happen to be valid in both vocabularies, but
 * 'staff_admin' is a classification that is not a role, so it resolved to
 * 'unknown' and every organization_admin/admin report silently lost its
 * provenance on the way to the coach's screen. A regression test caught that.
 *
 * Unrecognised input is 'unknown', in the same direction as everything else
 * here: never invent an attribution.
 */
export function readPainReporter(stored: string | null | undefined): PainReporter {
  return stored === 'athlete' || stored === 'coach' || stored === 'staff_admin'
    ? stored
    : 'unknown';
}

/**
 * The description a coach reads, which must not claim a self-report that did
 * not happen.
 *
 * Only the athlete's own report is described as self-reported. A staff-entered
 * observation says who entered it and says plainly that it is not a medical
 * assessment -- because a coach reading "athlete reported pain 8/10" acts
 * differently from one reading "a colleague wrote down that this athlete seemed
 * to be in pain", and the platform was showing the first sentence for both.
 *
 * An unestablished reporter says so rather than guessing.
 */
function describe(
  athleteId: string,
  value: number,
  dimensions: Readonly<Record<string, string | number | boolean | null>>,
  reporter: PainReporter,
): string {
  const location = dimensionText(dimensions, 'location') ?? 'an unspecified location';
  const painType = dimensionText(dimensions, 'painType');

  const head = `Athlete ${athleteId} reported pain at ${location}`
    + `${painType ? ` (${painType})` : ''} at severity ${value}/10. `;

  const provenance: Record<PainReporter, string> = {
    athlete:
      'Self-reported by the athlete, not assessed by a coach or a medical provider.',
    coach:
      'Entered by a coach, not self-reported by the athlete. This is an '
      + 'observation, not a medical assessment.',
    staff_admin:
      'Entered by staff, not self-reported by the athlete. This is an '
      + 'observation, not a medical assessment.',
    unknown:
      'The reporter of this observation is not recorded. Do not read it as '
      + 'self-reported by the athlete. This is an observation, not a medical '
      + 'assessment.',
  };

  return head + provenance[reporter];
}

export interface PainReportAlertOutcome {
  /**
   * True when a coach-visible record exists for this pain report: raised by
   * this call, or by an earlier send of the same report (a retry).
   */
  readonly raised: boolean;
  readonly severity?: ShadowNearMissSeverity;
}

/**
 * Thrown when the coach's near miss committed but a later write of the alert
 * failed: the coach has the report, the observation was not stored, and a
 * retry of the same report completes it without a second alert (OBS-1,
 * 19A-F2). `cause` is the failure, for the caller's error answer.
 */
export class PainReportAlertIncompleteError extends Error {
  constructor(readonly severity: ShadowNearMissSeverity, readonly cause: unknown) {
    super('The pain report reached a coach, but its alert was not completed.');
    this.name = 'PainReportAlertIncompleteError';
  }
}

/**
 * Thrown inside the near miss's insert transaction when this send is a retry
 * of a report already raised, to roll that transaction back. Caught in
 * alertCoachToPainReport; never leaves this module.
 */
class AlreadyRaised extends Error {
  constructor(readonly nearMissId: string, readonly storedNoteAdminOnly: boolean) {
    super('This pain report was already raised.');
    this.name = 'AlreadyRaised';
  }
}

/**
 * Files the note's escalation for one pain-report near miss, at most once
 * (Overwatch's condition on OBS-1 PR a): a lock on the near miss, then a
 * look for its escalation (filePainNoteEscalation writes `channel` and
 * `near_miss_id` into the escalation's metadata), and a filing only when
 * there is none. The lock is held until that filing has committed (it runs
 * on its own connection), so two sends at once file one.
 *
 * A TRY-lock, so a send never waits holding a connection: one that finds
 * the lock taken leaves the filing to the send that holds it, which either
 * finds the escalation or files it. Waiting instead could hold every pooled
 * connection while the holder needs one more to file (db.ts sets no acquire
 * timeout).
 *
 * One at a time in this process (the queue below), so these filings never
 * hold more than one pooled connection between them while waiting for
 * another: many disclosing sends at once cannot use up the pool.
 *
 * Never throws, like filePainNoteEscalation: the athlete's answer must not
 * depend on it. If the look itself fails before a filing was tried, a NEW
 * near miss's escalation is filed anyway (a near miss created by this call
 * can have no escalation yet, so that cannot be a second one); a retry's is
 * left to the next retry, so it is never filed twice.
 */
let noteEscalationQueue: Promise<void> = Promise.resolve();

function filePainNoteEscalationOnce(
  near: { organizationId: string; athleteId: string; nearMissId: string },
  verdict: PainNoteVerdict,
  created: boolean,
): Promise<void> {
  if (!verdict.disclosure) return Promise.resolve();
  const run = noteEscalationQueue.then(() => filePainNoteEscalationNow(near, verdict, created));
  noteEscalationQueue = run.catch(() => undefined);
  return run;
}

async function filePainNoteEscalationNow(
  near: { organizationId: string; athleteId: string; nearMissId: string },
  verdict: PainNoteVerdict,
  created: boolean,
): Promise<void> {
  let attempted = false;
  try {
    await withTransaction(async (client) => {
      const lock = await client.query<{ locked: boolean }>(
        `select pg_try_advisory_xact_lock(hashtextextended('pilot.pain_report_note_escalation|' || $1 || '|' || $2, 0)) as locked`,
        [near.organizationId, near.nearMissId],
      );
      if (lock.rows[0]?.locked !== true) return;
      const filed = await client.query(
        `select 1 from pilot.safety_escalations
         where organization_id = $1
           and metadata->>'channel' = 'pain_report_note'
           and metadata->>'near_miss_id' = $2
         limit 1`,
        [near.organizationId, near.nearMissId],
      );
      if (filed.rows.length === 0) {
        attempted = true;
        await filePainNoteEscalation(near, verdict);
      }
    });
  } catch (error) {
    const fileAnyway = created && !attempted;
    console.error('[pain-report-note] escalation check failed', {
      nearMissId: near.nearMissId,
      filedAnyway: fileAnyway,
      error: error instanceof Error ? error.message.split('\n')[0] : String(error),
    });
    if (fileAnyway) {
      await filePainNoteEscalation(near, verdict);
    }
  }
}

/**
 * Puts an athlete's pain report in front of a coach.
 *
 * Two writes, because the two coach surfaces read different stores and neither
 * alone is enough: the near miss is the reviewable safety record on the
 * decision-loop surface and in SHADOW's athlete context, and the shadow event
 * is what puts the report in the observation feed the coach workspace loads on
 * its own, so nobody has to know to go looking for it.
 *
 * Fails toward alerting, matching contactClearanceGate.ts: callers run this
 * BEFORE persisting the observation, so a database problem here aborts the
 * whole request instead of storing pain nobody was told about. The observation
 * write is idempotency-keyed, and so is this alert (OBS-1, 19A-F1): a retry of
 * the same report finds the near miss already raised and raises nothing more.
 *
 * WHAT COMMITS TOGETHER: the near miss, its audit entry, the note, the shadow
 * event and the automatic escalation, in one transaction (flagNearMiss's) -- except that a
 * failed event insert is rolled back alone (a savepoint), so it can never take
 * a disclosure in the note down with it (PR 2 reviewer A;
 * painReportNotes.pg.test.ts). Then the note's escalation. The event and the
 * note escalation are each written at most once per near miss, so a retry
 * completes whichever a failed first send left out. When the event failed,
 * this throws PainReportAlertIncompleteError after the rest committed: the
 * coach already has the report, and the caller says so (19A-F2).
 */
export async function alertCoachToPainReport(input: {
  organizationId: string;
  athleteId: string;
  kind: string;
  value: number | null;
  dimensions: Readonly<Record<string, string | number | boolean | null>>;
  actorAccountId: string;
  actorRole: string;
  contextId: string;
  observedAt: string;
  /**
   * The sender's idempotency key for this report (the observation's). With
   * everything else that makes it the same report, it decides whether this
   * call is a retry of an alert already raised (OBS-1, 19A-F1). The
   * observations route always sends it; without one, the rest of the
   * identity below decides alone.
   */
  requestKey?: string;
  /**
   * The athlete's own note (DR-25), already trimmed and length-checked by the
   * route, or null. Stored on the near miss only -- never in the description,
   * the metadata, the shadow event or an escalation, which reach other readers.
   */
  note?: string | null;
}): Promise<PainReportAlertOutcome> {
  assertValidPainReportSeverity(input.kind, input.value);
  if (!isPainReport(input.kind, input.value)) {
    return { raised: false };
  }

  const value = input.value as number;
  const severity = severityForPain(value);
  const reporter = classifyPainReporter(input.actorRole);
  const note = input.note ?? null;
  const verdict = note === null
    ? null
    : await painNoteVerdictFor(note, { organizationId: input.organizationId, athleteId: input.athleteId });

  // What makes two sends the same report: everything the observation store
  // compares for the same entry (repository.ts observationIdentity), from the
  // same account under the same key. A sha256, so nothing in it can be read
  // back. The note is deliberately NOT in it (a digest of a short note could
  // be guessed by a reader of the metadata); the stored note is compared
  // instead, so a resend with a different note is its own report.
  const dedupeKey = deterministicKey('pain-report-alert', {
    organizationId: input.organizationId,
    athleteId: input.athleteId,
    actorAccountId: input.actorAccountId,
    requestKey: input.requestKey ?? null,
    contextId: input.contextId,
    value,
    dimensions: input.dimensions,
    observedAt: input.observedAt,
  });
  // Every send of one report takes this lock before it looks, so two sends at
  // once raise one alert (the pattern of behaviourSampleWindows.ts).
  const lockReport = (client: PoolClient) => client.query(
    `select pg_advisory_xact_lock(hashtextextended('pilot.pain_report_alert|' || $1 || '|' || $2, 0))`,
    [input.organizationId, dedupeKey],
  );

  // 'PENDING' is load-bearing: shadowReadModels.toReviewState reads it out of
  // the event name to show the coach that this item is still unreviewed.
  const event: Parameters<typeof emitShadowEvent>[0] = {
    organizationId: input.organizationId,
    eventName: PAIN_REPORT_PENDING_REVIEW_EVENT_NAME,
    entityType: 'athlete',
    entityId: input.athleteId,
    actorAccountId: input.actorAccountId,
    actorRole: input.actorRole,
    payload: {
      athlete_id: input.athleteId,
      severity_1_10: value,
      near_miss_severity: severity,
      location: input.dimensions.location ?? null,
      pain_type: input.dimensions.painType ?? null,
      context_id: input.contextId,
      observed_at: input.observedAt,
      // Carried on the payload as well as in actor_role, so a projection can
      // label the event without joining, and so the classification the coach
      // sees is the one that was computed at write time.
      reporter_role: reporter,
    },
  };
  // The event, written once per near miss and under the report's lock: by the
  // first send, and by a retry when the first send's failed. Behind a
  // savepoint, so a failed event insert never takes the near miss, its note
  // or its escalations with it -- a disclosure in the note still reaches a
  // person (PR 2 reviewer A; painReportNotes.pg.test.ts) -- and the athlete
  // is told the coach has the report (19A-F2).
  let eventError: unknown = null;
  const writeEventOnce = async (client: PoolClient, nearMissId: string) => {
    // One event per near miss (a sha256 over the report's key and the near
    // miss): how a retry knows its event was already written (OBS-1, 19A-F1),
    // while a resend with a different note, which is its own near miss, gets
    // its own event.
    const alertKey = deterministicKey('pain-report-event', { dedupeKey, nearMissId });
    await client.query('savepoint pain_report_event');
    try {
      // Bounded below by the near miss's own created_at, so the look uses the
      // (organization_id, created_at) index instead of reading the gym's
      // whole feed under the lock: both columns default to now(), the
      // transaction's start, so the event is never older than its near miss.
      const written = await client.query(
        `select 1 from pilot.shadow_events
         where organization_id = $1 and event_name = $2 and entity_id = $3 and payload->>'alert_key' = $4
           and created_at >= (select created_at from pilot.shadow_near_misses
                              where organization_id = $1 and near_miss_id = $5::uuid)
         limit 1`,
        [input.organizationId, PAIN_REPORT_PENDING_REVIEW_EVENT_NAME, input.athleteId, alertKey, nearMissId],
      );
      if (written.rows.length === 0) {
        await emitShadowEvent({ ...event, payload: { ...event.payload, alert_key: alertKey } }, client);
      }
      await client.query('release savepoint pain_report_event');
    } catch (error) {
      await client.query('rollback to savepoint pain_report_event');
      eventError = error;
    }
  };

  // A retry finds the report already raised INSIDE the insert's transaction
  // (shadowNearMisses.ts is not changed: it is a SHADOW context contract
  // source) and throws AlreadyRaised, which rolls that whole transaction back
  // -- the new near miss, its audit entry and, since the escalation runs
  // after this hook, any escalation -- so a retry raises nothing more.
  let nearMissId: string;
  let created: boolean;
  // The stored note's admin-only flag on a retry: the retry's escalation is
  // filed as the stored note was, not as a fresh scan would route it now
  // (painNoteVerdictFor reads earlier notes, this one included).
  let storedNoteAdminOnly = false;
  try {
    const row = await flagNearMiss({
      withinTransaction: async (client, inserted: ShadowNearMissRow) => {
        await lockReport(client);
        const earlier = await client.query<{ near_miss_id: string; athlete_note: string | null; athlete_note_admin_only: boolean | null }>(
          `select near_miss_id, athlete_note, athlete_note_admin_only from pilot.shadow_near_misses
           where organization_id = $1 and athlete_id = $2 and metadata->>'dedupe_key' = $3 and near_miss_id <> $4::uuid
           order by created_at`,
          [input.organizationId, input.athleteId, dedupeKey, inserted.near_miss_id],
        );
        const same = earlier.rows.find((stored) => (stored.athlete_note ?? null) === note);
        if (same) {
          throw new AlreadyRaised(same.near_miss_id, same.athlete_note_admin_only === true);
        }
        if (note !== null && verdict !== null) {
          await storePainNote(
            client,
            { organizationId: input.organizationId, nearMissId: inserted.near_miss_id },
            note,
            verdict,
          );
        }
        await writeEventOnce(client, inserted.near_miss_id);
      },
      organizationId: input.organizationId,
      athleteId: input.athleteId,
      description: describe(input.athleteId, value, input.dimensions, reporter),
      severity,
      detectedBy: 'system',
      detectedByAccountId: input.actorAccountId,
      detectedByRole: input.actorRole,
      metadata: {
        trigger: PAIN_REPORT_TRIGGER,
        severity_1_10: value,
        location: input.dimensions.location ?? null,
        pain_type: input.dimensions.painType ?? null,
        context_id: input.contextId,
        observed_at: input.observedAt,
        // PROVENANCE, PERSISTED ON THE ROW.
        //
        // `detectedByRole` above does NOT land here: pilot.shadow_near_misses has
        // detected_by_account_id but no detected_by_role column, so that argument
        // reaches only the audit event and the escalation. Every pain report
        // written before 2026-08-24 therefore has no reporter role anywhere on
        // its row, which is why the read path resolves those to 'unknown' rather
        // than assuming.
        //
        // It goes in metadata rather than in a new column because metadata is
        // already how this record carries its own shape (`trigger` is the only
        // thing distinguishing a pain report from a hand-flagged near miss), and
        // a migration is not needed to stop writing a false sentence.
        reporter_role: reporter,
        // How a retry finds this report (a sha256; OBS-1, 19A-F1).
        dedupe_key: dedupeKey,
      },
    });
    nearMissId = row.near_miss_id;
    created = true;
  } catch (error) {
    if (!(error instanceof AlreadyRaised)) throw error;
    nearMissId = error.nearMissId;
    created = false;
    storedNoteAdminOnly = error.storedNoteAdminOnly;
    // The earlier send's event, if it failed: on its own short transaction
    // (the insert's was rolled back and its connection released), under the
    // same lock. The coach already has the report, so a failure here is
    // answered as "coach notified, not saved", never as a plain error.
    try {
      await withTransaction(async (client) => {
        await lockReport(client);
        await writeEventOnce(client, nearMissId);
      });
    } catch (completionError) {
      eventError = completionError;
    }
  }

  // Straight after the near miss commits. Never throws: see
  // filePainNoteEscalation for why the athlete's response must not depend on
  // it. A retry files it too when the first send committed the near miss but
  // never filed the escalation, and never files a second one (Overwatch's
  // condition on OBS-1 PR a).
  if (note !== null) {
    const noteVerdict = created
      ? verdict
      : { adminOnly: storedNoteAdminOnly, disclosure: painNoteVerdict(note).disclosure };
    if (noteVerdict !== null) {
      await filePainNoteEscalationOnce(
        { organizationId: input.organizationId, athleteId: input.athleteId, nearMissId },
        noteVerdict,
        created,
      );
    }
  }

  if (eventError !== null) {
    throw new PainReportAlertIncompleteError(severity, eventError);
  }

  return { raised: true, severity };
}

/**
 * One athlete's pain report, shaped for the coach who is allowed to see it.
 *
 * Every optional field is optional because the athlete may not have supplied
 * it, never because it was lost on the way here. A null is rendered as "not
 * stated", never as a stand-in value: a body location the coach invents is
 * worse than one they know they have to ask for.
 *
 * Carries exactly the fields the coach's screen shows and nothing more. This
 * is a minor's health information leaving the server, so an unused field is
 * not free.
 */
export interface CoachPainReport {
  readonly nearMissId: string;
  readonly athleteId: string;
  /** Null only when the athlete row is gone; the caller names the id instead. */
  readonly athleteName: string | null;
  readonly severity: ShadowNearMissSeverity;
  readonly painScore: number | null;
  readonly location: string | null;
  readonly painType: string | null;
  /** When the reporter says it happened -- not necessarily the athlete. */
  readonly observedAt: string | null;
  /** When the platform recorded it. */
  readonly recordedAt: string | null;
  /**
   * Who reported it, bounded to what changes how a coach should read it.
   *
   * 'unknown' on every report written before provenance was persisted, and on
   * any row whose stored value is not one this platform recognises. It is a
   * real answer, not a gap to paper over: the alternative is telling a coach a
   * child said something when nobody knows who said it.
   *
   * No account id accompanies this. The classification is the whole point --
   * the coach needs to know whether the athlete spoke, not who the individual
   * was.
   */
  readonly reporter: PainReporter;
  /**
   * The athlete's own note (DR-25), or null when there is none -- and null for
   * a coach when the note's safety scan held it for admins, with nothing else
   * on the report saying a note exists (Overwatch GO on #2133, Q3 A).
   * ABSENT from a read made without notes (the class screen, the gym floor
   * tablet: Jason's Q11, OD-2026-11-23-006, "A: Keep them off"), as is
   * noteAdminOnly.
   */
  readonly note?: string | null;
  /**
   * Present only for an organization admin or admin: true when the note is
   * held for admins. A coach's report never carries the key.
   */
  readonly noteAdminOnly?: boolean;
  /**
   * Who marked the report reviewed and when, or null while nobody has.
   * `byName` is the reviewer's staff name at this gym, or null when they
   * cannot be named (a deleted account among them); never an account id.
   */
  readonly reviewed: { readonly at: string; readonly byName: string | null } | null;
}

export interface CoachPainReportPage {
  readonly reports: readonly CoachPainReport[];
  /** True when more reports matched than were returned, so the list is partial. */
  readonly truncated: boolean;
}

interface CoachPainReportRow {
  near_miss_id: string;
  athlete_id: string;
  athlete_name: string | null;
  severity: ShadowNearMissSeverity;
  metadata: Record<string, unknown> | null;
  created_at: Date | string | null;
  athlete_note: string | null;
  /** Null for a coach's read, whatever is stored: the query never hands a coach the verdict. */
  athlete_note_admin_only: boolean | null;
  /** Internal: resolved to a name below and never returned. */
  reviewed_by_account_id: string | null;
  reviewed_at: Date | string | null;
}

function metadataText(metadata: Record<string, unknown>, key: string): string | null {
  const value = metadata[key];
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function isoText(value: unknown): string | null {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function toCoachPainReport(
  row: CoachPainReportRow,
  viewerReadsAdminOnlyNotes: boolean,
  includeNotes: boolean,
  reviewerNames: ReadonlyMap<string, string | null>,
): CoachPainReport {
  const metadata = row.metadata ?? {};
  const score = metadata.severity_1_10;
  const reviewedAt = isoText(row.reviewed_at);

  return {
    ...(includeNotes
      ? { note: typeof row.athlete_note === 'string' && row.athlete_note.length > 0 ? row.athlete_note : null }
      : {}),
    ...(includeNotes && viewerReadsAdminOnlyNotes ? { noteAdminOnly: row.athlete_note_admin_only === true } : {}),
    reviewed: reviewedAt === null
      ? null
      : {
        at: reviewedAt,
        byName: typeof row.reviewed_by_account_id === 'string'
          ? reviewerNames.get(row.reviewed_by_account_id) ?? null
          : null,
      },
    nearMissId: row.near_miss_id,
    athleteId: row.athlete_id,
    athleteName: typeof row.athlete_name === 'string' && row.athlete_name.trim().length > 0
      ? row.athlete_name.trim()
      : null,
    severity: row.severity,
    painScore: typeof score === 'number' && Number.isFinite(score) ? score : null,
    location: metadataText(metadata, 'location'),
    painType: metadataText(metadata, 'pain_type'),
    observedAt: isoText(metadata.observed_at),
    recordedAt: isoText(row.created_at),
    // Read back through the same classifier that wrote it, so a stored value
    // this build does not recognise resolves to 'unknown' rather than leaking
    // a raw role string onto a coach's screen.
    reporter: readPainReporter(metadataText(metadata, 'reporter_role')),
  };
}

/**
 * The athletes with a pain report inside the alert window, before any
 * authorization is applied.
 *
 * Deliberately returns identifiers only and nothing about the reports: the
 * caller runs each id past access.ts and drops the ones it refuses, so an
 * unauthorized coach never receives a field that would tell them a report
 * exists. Bounded by the roster rather than by the report count.
 */
export async function listAthletesWithRecentPainReports(
  organizationId: string,
  windowDays: number = PAIN_REPORT_ALERT_WINDOW_DAYS,
): Promise<string[]> {
  const rows = await query<{ athlete_id: string }>(
    `select distinct athlete_id
     from pilot.shadow_near_misses
     where organization_id = $1
       and metadata->>'trigger' = $2
       and created_at > now() - ($3 * interval '1 day')`,
    [organizationId, PAIN_REPORT_TRIGGER, windowDays],
  );

  return rows.map((row) => row.athlete_id);
}

/**
 * The pain reports for an already-authorized set of athletes.
 *
 * Severity-first, matching listRecentNearMisses, so a critical report is never
 * pushed off the end of the list by newer moderate ones. One extra row is read
 * beyond the limit purely to answer whether the list is complete -- a coach
 * reading a capped list as the whole set is the same false-reassurance failure
 * as an empty list after a failed read.
 */
export async function listPainReportsForAthletes(
  organizationId: string,
  athleteIds: readonly string[],
  options: {
    windowDays?: number;
    limit: number;
    /**
     * True only for an organization admin or admin (isOrganizationAdminRole).
     * Required, so no caller can forget it: false is the coach's read, in which
     * an admin-only note never leaves the database (the CASE below).
     */
    viewerReadsAdminOnlyNotes: boolean;
    /**
     * False for the class screen's read (the gym floor tablet; Jason's Q11,
     * OD-2026-11-23-006, "A: Keep them off"): no note text and no admin-only
     * marker leave the database for it -- the CASEs below select NULL -- and
     * the reports carry neither key. Default true (the coach home).
     */
    includeNotes?: boolean;
  },
): Promise<CoachPainReportPage> {
  if (athleteIds.length === 0) {
    return { reports: [], truncated: false };
  }

  const windowDays = options.windowDays ?? PAIN_REPORT_ALERT_WINDOW_DAYS;
  const includeNotes = options.includeNotes ?? true;
  const rows = await query<CoachPainReportRow>(
    `select n.near_miss_id,
            n.athlete_id,
            a.full_name as athlete_name,
            n.severity,
            n.metadata,
            n.created_at,
            case when not $7::boolean then null
                 when n.athlete_note_admin_only and not $6::boolean then null
                 else n.athlete_note end as athlete_note,
            case when $6::boolean and $7::boolean then n.athlete_note_admin_only else null end as athlete_note_admin_only,
            n.reviewed_by_account_id,
            n.reviewed_at
     from pilot.shadow_near_misses n
     left join pilot.athletes a
       on a.organization_id = n.organization_id and a.athlete_id = n.athlete_id
     where n.organization_id = $1
       and n.athlete_id = any($2::text[])
       and n.metadata->>'trigger' = $3
       and n.created_at > now() - ($4 * interval '1 day')
     order by
       case n.severity
         when 'critical' then 0
         when 'high' then 1
         when 'moderate' then 2
         else 3
       end asc,
       n.created_at desc
     limit $5`,
    [
      organizationId, [...athleteIds], PAIN_REPORT_TRIGGER, windowDays, options.limit + 1,
      options.viewerReadsAdminOnlyNotes, includeNotes,
    ],
  );

  const page = rows.slice(0, options.limit);
  // The reviewer's name through the same gated lookup every staff name uses
  // (a member of this gym, not deleted); one lookup per distinct reviewer.
  const reviewerIds = [...new Set(page.map((row) => row.reviewed_by_account_id).filter((id): id is string => typeof id === 'string'))];
  const reviewerNames = new Map(await Promise.all(
    reviewerIds.map(async (id) => [id, await getStaffDisplayName(organizationId, id)] as const),
  ));

  return {
    reports: page.map((row) => toCoachPainReport(row, options.viewerReadsAdminOnlyNotes, includeNotes, reviewerNames)),
    truncated: rows.length > options.limit,
  };
}
