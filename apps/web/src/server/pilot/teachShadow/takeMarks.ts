import { randomUUID } from 'node:crypto';

import type { PoolClient } from 'pg';

import { writePilotAuditEvent } from '../audit';
import type { PilotPrincipal } from '../auth';
import { query, withTransaction } from '../db';
import { ConflictError, NotFoundError, ValidationError } from '../errors';

import { isCameraAngle, isCameraHeight, isSyncCueMs, type CameraAngle, type CameraHeight } from './cameraFacts';

// The fixed lists and their checks live in cameraFacts.ts, which names no
// table, so the upload route can check a file's facts without importing this
// module (takeMarksIsolation.test.ts allows only the routes that read or
// write marks to import it).
export {
  CAMERA_ANGLES,
  CAMERA_HEIGHTS,
  MAX_FRAME_PX,
  isCameraAngle,
  isCameraHeight,
  isFrameSide,
  isSyncCueMs,
  type CameraAngle,
  type CameraHeight,
} from './cameraFacts';

/*
 * The take marks (lane PUNCH-1, PR 1b; plan PR #2390, GO'd by App Overwatch,
 * comment 7397016946): who is in frame on a take, whether a coach confirmed
 * everyone visible is an adult, and how each file was filmed. The schema is
 * the capture-take-marks migration (PR 1a).
 *
 * THE ONLY MODULE THAT NAMES pilot.teach_boxer_groups OR THE TAKE COLUMNS;
 * calibration/gold.ts may name only the two fighter columns and the held-out
 * table, and writes no take (PR 7b-1, item 7). takeMarksIsolation.test.ts
 * holds that line, and holds that nothing which names them names a member or a
 * restricted participant table: a boxer here is a number in a gym, never a
 * person's record ("teaching footage names nobody", OD-2026-09-28-006 ruling 2).
 *
 * THE MARKS GATE NO RECORDING, UPLOAD OR LABEL. "Filming for teaching the ml
 * should never be restricted." (same ruling.) Nothing here refuses one over a
 * missing mark. The governed export (item 8) reads them, to keep a take nobody
 * confirmed as adults-only out of training (OD-2026-10-03-019 ruling 1). So
 * does gold.ts (PR 7b-1, item 7), to hold a held-out boxer's takes at
 * LOCKED_TEST, and so does the gold body-reading trigger (PR 7a), which refuses
 * body points from an unconfirmed take (OVERWATCH 7412772776, 7-Q4 A).
 *
 * BEFORE THE MIGRATION IS APPLIED (code deployed first), every read and every
 * write answers 'not_applied' (a missing column, 42703, or table, 42P01), the
 * pattern of usabMembership.ts readMembershipIfApplied. Any other failure
 * throws, and so does a failed audit write, whatever its code: a broken audit
 * table is a failure, never "not applied". The callers then show the screen as
 * it is today.
 *
 * TEACHING FOOTAGE ONLY. A file's marks are read and written only on a file
 * that belongs to a take (capture_take_id set). A Film Study upload has none,
 * and the two never mix (OD-2026-09-28-006 ruling 1).
 */

/** Bounded retries when two coaches add a boxer at the same moment and take the same number. */
const CREATE_ATTEMPTS = 20;

export type NotApplied = 'not_applied';

/*
 * FOR LIST SCREENS ONLY (PR 2b): the held and released lists are how a coach
 * reaches their footage, and the marks gate nothing, so there a failed marks
 * read of any kind is logged (its code only) and the list goes out without
 * the marks. Every function in this module still throws on such a failure;
 * only callers that wrap it here skip.
 */
export async function readForListOrSkip<T>(where: string, read: () => Promise<T | NotApplied>): Promise<T | NotApplied> {
  try {
    return await read();
  } catch (error) {
    const code = error && typeof error === 'object' ? (error as { code?: unknown }).code : undefined;
    console.warn(`${where} marks read failed`, { code: typeof code === 'string' ? code : null });
    return 'not_applied';
  }
}

/**
 * "Boxer A" ... "Boxer Z", "Boxer AA" ...: the group number as letters, so it
 * can never be read as Fighter 1 or Fighter 2. Display only; the number is what
 * is stored.
 */
export function boxerGroupLabel(groupNumber: number): string {
  if (!Number.isInteger(groupNumber) || groupNumber < 1) {
    throw new RangeError('A boxer number is a whole number from 1');
  }
  let letters = '';
  for (let n = groupNumber; n > 0; n = Math.floor((n - 1) / 26)) {
    letters = String.fromCharCode(65 + ((n - 1) % 26)) + letters;
  }
  return `Boxer ${letters}`;
}

function isNotApplied(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return code === '42703' || code === '42P01';
}

async function ifApplied<T>(work: () => Promise<T>): Promise<T | NotApplied> {
  try {
    return await work();
  } catch (error) {
    if (isNotApplied(error)) return 'not_applied';
    throw error;
  }
}

/*
 * A take or file id as stored: text of 1 to 200 characters with no control
 * character. Anything else cannot name a row, so it is "Not found" (or simply
 * absent from a read) rather than a database error: a NUL byte would fail as
 * 22021, which would reach the coach as a 500.
 */
function isStoredId(value: unknown): value is string {
  if (typeof value !== 'string' || value.length < 1 || value.length > 200) return false;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 32 || code === 127) return false;
  }
  return true;
}

/** A boxer id is the lowercase UUID the server minted (1a's teach_boxer_groups_id_is_uuid). */
const BOXER_ID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const toIso = (value: Date | string | null): string | null =>
  value === null ? null : value instanceof Date ? value.toISOString() : new Date(value).toISOString();

/** Teaching audit rows do not feed SHADOW, as calibration's do not (annotatorGate.ts writeCalibrationAuditEvent). */
function audit(
  client: PoolClient,
  principal: PilotPrincipal,
  eventType: 'create' | 'update',
  entityType: 'teach_boxer_group' | 'capture_take' | 'video_session',
  entityId: string,
  details: Record<string, unknown>,
): Promise<void> {
  return writePilotAuditEvent(
    {
      event_type: eventType,
      actor_account_id: principal.accountId,
      actor_role: principal.role,
      organization_id: principal.organizationId,
      entity_type: entityType,
      entity_id: entityId,
      details,
      shadow_mirror: false,
    },
    client,
  ).catch(() => {
    // Rethrown without its code, so ifApplied never reads a broken audit table
    // (say a renamed column, 42703) as "the migration is not applied". The
    // transaction still rolls back, and the caller gets a 500.
    throw new Error('Could not write the audit row for a take mark');
  });
}

// ---- The gym's boxers -------------------------------------------------------

export interface BoxerGroup {
  boxerGroupId: string;
  label: string;
  /** When a take naming this boxer was last started; null when none has. No counts (Q7 A). */
  lastFilmedAt: string | null;
}

/** This gym's boxers, in number order. */
export async function listBoxerGroups(organizationId: string): Promise<BoxerGroup[] | NotApplied> {
  return ifApplied(async () => {
    const rows = await query<{ boxer_group_id: string; group_number: number; last_filmed_at: Date | null }>(
      `select g.boxer_group_id, g.group_number,
              (select max(t.created_at) from pilot.capture_takes t
                where t.organization_id = g.organization_id
                  and (t.fighter_1_boxer_group_id = g.boxer_group_id or t.fighter_2_boxer_group_id = g.boxer_group_id)
              ) as last_filmed_at
         from pilot.teach_boxer_groups g
        where g.organization_id = $1
        order by g.group_number`,
      [organizationId],
    );
    return rows.map((row) => ({
      boxerGroupId: row.boxer_group_id,
      label: boxerGroupLabel(row.group_number),
      lastFilmedAt: toIso(row.last_filmed_at),
    }));
  });
}

/**
 * The gym's next boxer. The server picks the number; nothing is typed. Two
 * coaches adding at once can compute the same next number: the unique
 * (organization_id, group_number) decides, `on conflict do nothing` answers
 * the loser with no row (inside a transaction a caught 23505 would abort it),
 * and the loser asks again with a fresh snapshot.
 */
export async function createBoxerGroup(principal: PilotPrincipal): Promise<BoxerGroup | NotApplied> {
  return ifApplied(() =>
    withTransaction(async (client) => {
      for (let attempt = 0; attempt < CREATE_ATTEMPTS; attempt += 1) {
        const inserted = await client.query<{ boxer_group_id: string; group_number: number }>(
          `insert into pilot.teach_boxer_groups (boxer_group_id, organization_id, group_number)
           select $1, $2, coalesce(max(group_number), 0) + 1
             from pilot.teach_boxer_groups where organization_id = $2
           on conflict do nothing
           returning boxer_group_id, group_number`,
          [randomUUID(), principal.organizationId],
        );
        const row = inserted.rows[0];
        if (row) {
          await audit(client, principal, 'create', 'teach_boxer_group', row.boxer_group_id, { group_number: row.group_number });
          return { boxerGroupId: row.boxer_group_id, label: boxerGroupLabel(row.group_number), lastFilmedAt: null };
        }
      }
      // A ConflictError, so the sentence reaches the coach (jsonError turns a plain Error into a 500).
      throw new ConflictError('Could not add a boxer: too many were added at once. Try again.');
    }),
  );
}

// ---- Who is in a take -------------------------------------------------------

export interface TakeBoxer {
  boxerGroupId: string;
  label: string;
}

export interface TakeMarks {
  captureTakeId: string;
  fighter1: TakeBoxer | null;
  fighter2: TakeBoxer | null;
  /** When a coach confirmed everyone visible is an adult; null is "not confirmed". */
  adultsOnlyConfirmedAt: string | null;
}

interface TakeMarksRow {
  capture_take_id: string;
  fighter_1_boxer_group_id: string | null;
  fighter_1_number: number | null;
  fighter_2_boxer_group_id: string | null;
  fighter_2_number: number | null;
  adults_only_confirmed_at: Date | null;
}

const TAKE_MARKS_SELECT = `
  select t.capture_take_id,
         t.fighter_1_boxer_group_id, g1.group_number as fighter_1_number,
         t.fighter_2_boxer_group_id, g2.group_number as fighter_2_number,
         t.adults_only_confirmed_at
    from pilot.capture_takes t
    left join pilot.teach_boxer_groups g1
      on g1.organization_id = t.organization_id and g1.boxer_group_id = t.fighter_1_boxer_group_id
    left join pilot.teach_boxer_groups g2
      on g2.organization_id = t.organization_id and g2.boxer_group_id = t.fighter_2_boxer_group_id`;

function toTakeBoxer(id: string | null, groupNumber: number | null): TakeBoxer | null {
  return id === null || groupNumber === null ? null : { boxerGroupId: id, label: boxerGroupLabel(groupNumber) };
}

function toTakeMarks(row: TakeMarksRow): TakeMarks {
  return {
    captureTakeId: row.capture_take_id,
    fighter1: toTakeBoxer(row.fighter_1_boxer_group_id, row.fighter_1_number),
    fighter2: toTakeBoxer(row.fighter_2_boxer_group_id, row.fighter_2_number),
    adultsOnlyConfirmedAt: toIso(row.adults_only_confirmed_at),
  };
}

/** The marks of these takes in this gym, keyed by take. Another gym's take is simply absent. */
export async function readTakeMarks(organizationId: string, captureTakeIds: string[]): Promise<Map<string, TakeMarks> | NotApplied> {
  captureTakeIds = captureTakeIds.filter(isStoredId);
  if (captureTakeIds.length === 0) return new Map();
  return ifApplied(async () => {
    const rows = await query<TakeMarksRow>(
      `${TAKE_MARKS_SELECT} where t.organization_id = $1 and t.capture_take_id = any($2::text[]) order by t.take_number`,
      [organizationId, captureTakeIds],
    );
    return new Map(rows.map((row) => [row.capture_take_id, toTakeMarks(row)]));
  });
}

const isBoxerId = (value: unknown): value is string | null =>
  value === null || (typeof value === 'string' && value.length > 0 && value.length <= 200);

/** The take marks a coach's screen showed when they changed them. */
export interface ShownTakeMarks {
  fighter1BoxerGroupId: string | null;
  fighter2BoxerGroupId: string | null;
  adultsOnlyConfirmed: boolean;
}

/**
 * Replaces all three take facts in one statement, so a confirmation always
 * goes with the people it was made about: saving the same people still
 * confirmed (in either order) keeps the first confirmation time; changing who
 * is in frame starts a new one if the coach confirms again, and clears it if
 * not. A take or boxer outside the caller's gym is the same hidden "Not found"
 * as one that does not exist. One audit row per write, naming boxers by letter
 * and saying whether this write made the confirmation.
 *
 * A SAVE OVER CHANGED MARKS IS REFUSED, NEVER MERGED. `shown` is what the
 * coach's screen showed; if the take no longer matches it (another coach
 * changed who is in frame, or the confirmation, since), the save is a 409 and
 * nothing is written. Otherwise a stale screen still ticked "adults only"
 * could confirm again a take another coach had just un-confirmed (review
 * finding; the expected-state check of usabMembership.ts).
 */
export async function setTakeMarks(input: {
  principal: PilotPrincipal;
  captureTakeId: string;
  fighter1BoxerGroupId: string | null;
  fighter2BoxerGroupId: string | null;
  adultsOnly: boolean;
  shown: ShownTakeMarks;
  /** The capture screen marks only the take it is filming (WRONGREC-1 PR c,
   * OVERWATCH Q1 A): a take that has closed since its screen last read it is
   * refused, so this pair's boxers never land on the pair before. The cut
   * screen sends nothing and goes on marking closed takes (PUNCH-1 Q3 A). */
  requireOpenTake?: boolean;
}): Promise<TakeMarks | NotApplied> {
  const { principal, captureTakeId, fighter1BoxerGroupId: fighter1, fighter2BoxerGroupId: fighter2, adultsOnly, shown } = input;
  const requireOpenTake = input.requireOpenTake === true;
  if (!isBoxerId(fighter1) || !isBoxerId(fighter2)) throw new ValidationError('A boxer is chosen from the gym list');
  if (fighter2 !== null && fighter1 === null) throw new ValidationError('Fighter 2 needs a Fighter 1');
  if (fighter2 !== null && fighter2 === fighter1) throw new ValidationError('Fighter 1 and Fighter 2 are different boxers');
  if (typeof adultsOnly !== 'boolean') throw new ValidationError('Adults only is yes or not confirmed');
  if (
    shown === null ||
    typeof shown !== 'object' ||
    !isBoxerId(shown.fighter1BoxerGroupId) ||
    !isBoxerId(shown.fighter2BoxerGroupId) ||
    // A screen only shows boxer ids the server sent; any other shape is not one (a NUL byte would be a 500).
    [shown.fighter1BoxerGroupId, shown.fighter2BoxerGroupId].some((id) => id !== null && !BOXER_ID_SHAPE.test(id)) ||
    typeof shown.adultsOnlyConfirmed !== 'boolean'
  ) {
    throw new ValidationError('Saving take marks needs the marks the screen showed');
  }
  // Shapes no row can have: the same answer as a take or boxer that does not exist.
  if (!isStoredId(captureTakeId)) throw new NotFoundError('Not found');
  if ([fighter1, fighter2].some((id) => id !== null && !BOXER_ID_SHAPE.test(id))) throw new NotFoundError('Not found');

  return ifApplied(() =>
    withTransaction(async (client) => {
      const wanted = [fighter1, fighter2].filter((id): id is string => id !== null);
      if (wanted.length > 0) {
        const found = await client.query<{ boxer_group_id: string }>(
          `select boxer_group_id from pilot.teach_boxer_groups
            where organization_id = $1 and boxer_group_id = any($2::text[])
            for key share`,
          [principal.organizationId, wanted],
        );
        if (found.rows.length !== wanted.length) throw new NotFoundError('Not found');
      }
      // RETURNING reads the new row: true only when this write set the time.
      const updated = await client.query<{ confirmed_in_this_write: boolean }>(
        `update pilot.capture_takes
            set fighter_1_boxer_group_id = $3::text,
                fighter_2_boxer_group_id = $4::text,
                adults_only_confirmed_at = case
                  when $5::boolean then coalesce(
                    case when (fighter_1_boxer_group_id is not distinct from $3::text
                               and fighter_2_boxer_group_id is not distinct from $4::text)
                           or (fighter_1_boxer_group_id is not distinct from $4::text
                               and fighter_2_boxer_group_id is not distinct from $3::text)
                         then adults_only_confirmed_at end,
                    now())
                  else null end
          where organization_id = $1 and capture_take_id = $2
            and fighter_1_boxer_group_id is not distinct from $6::text
            and fighter_2_boxer_group_id is not distinct from $7::text
            and (adults_only_confirmed_at is not null) = $8::boolean
            and ($9::boolean is not true or state = 'open')
          returning coalesce(adults_only_confirmed_at = now(), false) as confirmed_in_this_write`,
        [
          principal.organizationId,
          captureTakeId,
          fighter1,
          fighter2,
          adultsOnly,
          shown.fighter1BoxerGroupId,
          shown.fighter2BoxerGroupId,
          shown.adultsOnlyConfirmed,
          requireOpenTake,
        ],
      );
      if (updated.rows.length !== 1) {
        const take = await client.query<{ state: string }>(
          'select state from pilot.capture_takes where organization_id = $1 and capture_take_id = $2',
          [principal.organizationId, captureTakeId],
        );
        if (take.rows.length === 0) throw new NotFoundError('Not found');
        if (requireOpenTake && take.rows[0].state !== 'open') {
          throw new ConflictError(
            'That take has closed, so these marks were not saved. The screen now shows the current take.',
            'TAKE_CLOSED',
          );
        }
        throw new ConflictError('These marks were changed on another screen. Reload them and try again.');
      }
      const read = await client.query<TakeMarksRow>(
        `${TAKE_MARKS_SELECT} where t.organization_id = $1 and t.capture_take_id = $2`,
        [principal.organizationId, captureTakeId],
      );
      const marks = toTakeMarks(read.rows[0]);
      await audit(client, principal, 'update', 'capture_take', captureTakeId, {
        fighter_1: marks.fighter1?.label ?? null,
        fighter_2: marks.fighter2?.label ?? null,
        adults_only_confirmed: marks.adultsOnlyConfirmedAt !== null,
        adults_only_confirmed_in_this_write: updated.rows[0].confirmed_in_this_write,
      });
      return marks;
    }),
  );
}

// ---- How a file was filmed --------------------------------------------------

export interface FileFacts {
  videoSessionId: string;
  cameraAngle: CameraAngle | null;
  cameraHeight: CameraHeight | null;
  frameWidthPx: number | null;
  frameHeightPx: number | null;
  syncCueMs: number | null;
}

interface FileFactsRow {
  video_session_id: string;
  camera_angle: CameraAngle | null;
  camera_height: CameraHeight | null;
  frame_width_px: number | null;
  frame_height_px: number | null;
  sync_cue_ms: number | null;
}

const FILE_FACTS_COLUMNS = 'video_session_id, camera_angle, camera_height, frame_width_px, frame_height_px, sync_cue_ms';

function toFileFacts(row: FileFactsRow): FileFacts {
  return {
    videoSessionId: row.video_session_id,
    cameraAngle: row.camera_angle,
    cameraHeight: row.camera_height,
    frameWidthPx: row.frame_width_px,
    frameHeightPx: row.frame_height_px,
    syncCueMs: row.sync_cue_ms,
  };
}

/** How these capture files were filmed, keyed by file. Another gym's file, or a Film Study upload, is absent. */
export async function readFileFacts(organizationId: string, videoSessionIds: string[]): Promise<Map<string, FileFacts> | NotApplied> {
  videoSessionIds = videoSessionIds.filter(isStoredId);
  if (videoSessionIds.length === 0) return new Map();
  return ifApplied(async () => {
    const rows = await query<FileFactsRow>(
      `select ${FILE_FACTS_COLUMNS} from pilot.video_sessions
        where organization_id = $1 and video_session_id = any($2::text[]) and capture_take_id is not null
        order by video_session_id`,
      [organizationId, videoSessionIds],
    );
    return new Map(rows.map((row) => [row.video_session_id, toFileFacts(row)]));
  });
}

export interface FileMarkChanges {
  cameraAngle?: CameraAngle | null;
  cameraHeight?: CameraHeight | null;
  syncCueMs?: number | null;
}

/**
 * A coach's marks on one capture file: the angle, the height, the sync cue.
 * Only the fields given change; null clears one. One audit row per write,
 * holding the fields that were sent.
 */
export async function setFileMarks(input: {
  principal: PilotPrincipal;
  videoSessionId: string;
  changes: FileMarkChanges;
}): Promise<FileFacts | NotApplied> {
  const { principal, videoSessionId, changes } = input;
  const keys = Object.keys(changes ?? {});
  if (keys.length === 0) throw new ValidationError('Nothing to change');
  if (keys.some((key) => !['cameraAngle', 'cameraHeight', 'syncCueMs'].includes(key))) throw new ValidationError('Unknown file mark');
  const has = (key: keyof FileMarkChanges) => Object.prototype.hasOwnProperty.call(changes, key);
  if (has('cameraAngle') && changes.cameraAngle !== null && !isCameraAngle(changes.cameraAngle)) {
    throw new ValidationError('The angle is chosen from the list');
  }
  if (has('cameraHeight') && changes.cameraHeight !== null && !isCameraHeight(changes.cameraHeight)) {
    throw new ValidationError('The height is chosen from the list');
  }
  if (has('syncCueMs') && changes.syncCueMs !== null && !isSyncCueMs(changes.syncCueMs)) {
    throw new ValidationError('The sync cue is a time after the start of the file');
  }
  if (!isStoredId(videoSessionId)) throw new NotFoundError('Not found');

  return ifApplied(() =>
    withTransaction(async (client) => {
      const updated = await client.query<FileFactsRow>(
        `update pilot.video_sessions
            set camera_angle = case when $3::boolean then $4::text else camera_angle end,
                camera_height = case when $5::boolean then $6::text else camera_height end,
                sync_cue_ms = case when $7::boolean then $8::integer else sync_cue_ms end,
                updated_at = now()
          where organization_id = $1 and video_session_id = $2 and capture_take_id is not null
          returning ${FILE_FACTS_COLUMNS}`,
        [
          principal.organizationId,
          videoSessionId,
          has('cameraAngle'),
          changes.cameraAngle ?? null,
          has('cameraHeight'),
          changes.cameraHeight ?? null,
          has('syncCueMs'),
          changes.syncCueMs ?? null,
        ],
      );
      const row = updated.rows[0];
      if (!row) throw new NotFoundError('Not found');
      const details: Record<string, unknown> = {};
      if (has('cameraAngle')) details.camera_angle = row.camera_angle;
      if (has('cameraHeight')) details.camera_height = row.camera_height;
      if (has('syncCueMs')) details.sync_cue_ms = row.sync_cue_ms;
      await audit(client, principal, 'update', 'video_session', videoSessionId, details);
      return toFileFacts(row);
    }),
  );
}
