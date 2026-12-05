import { createHash, randomUUID } from 'node:crypto';

import type { PoolClient } from 'pg';

import { listBodyDataForSet } from '../calibration/bodyPoints';
import {
  ANNOTATION_CERTAINTIES, BOXING_ONTOLOGY_VERSION_0_4, BOXING_ONTOLOGY_VERSION_0_5, CONTACT_RESULTS, CONTACT_ZONES, DEFENSE_TYPES,
  EVENT_CLASSES_0_5, FIGHTER_TRACKS, HAND_ROLES, PHYSICAL_HANDS, PUNCH_TYPES, STANCES, TARGET_ZONES, VISIBILITIES, isInVocabulary,
} from '../calibration/ontology';
import { ConflictError, ServiceUnavailableError } from '../errors';

/*
 * The governed export (lane PUNCH-1, PR 8b-1; item 8 design comment 7412497158,
 * OVERWATCH GO 7412772776: 8-Q1 A, 8-Q2 A). Body points "leave the app only
 * through a governed export that the organization admin runs while signed in"
 * (OD-2026-12-03-016). This module builds it and writes its log; the route
 * (8b-2) gates it, holds the transaction and writes the audit row.
 *
 * IT OPENS NOTHING: every read and both writes use the caller's client, so the
 * log row and its items are written in one call. listBodyDataForSet opens its
 * own (design "Known limits"); a reading that vanished between reads is left out.
 *
 * WHO IS IN IT, read at the time of use (design "Filters"): a file of a take; the
 * take confirmed adults-only, Fighter 1 grouped, and Fighter 2 grouped when an
 * event names it; the file 'ready'; submitted 0.4 and 0.5 readings, every pass,
 * whose events name only Fighter 1 or Fighter 2; gold in state 'gold'. Nothing
 * of an unconfirmed take goes out: no reading, event, moment or gold row.
 *
 * WHAT NEVER GOES OUT: account or athlete ids, any database id but export_id,
 * the gym's boxer letters, names and free text, wall-clock times, media bytes.
 * Every value is picked by name; no row is copied whole.
 */

/** The versions whose submitted readings go out (design 8b-1; the log's own check, 8a). */
const EXPORT_VERSIONS = [BOXING_ONTOLOGY_VERSION_0_4, BOXING_ONTOLOGY_VERSION_0_5];

export const MANIFEST_FORMAT_VERSION = 1;

/** Why a take was left out, in the words the caller shows. */
export const LEFT_OUT = {
  notAdultsOnly: 'not confirmed adults-only',
  noFighter1: 'no boxer marked as Fighter 1',
  noReadyFile: 'no file ready to use (withdrawn, or not ready yet)',
  otherFighter: 'its readings name a fighter other than Fighter 1 or Fighter 2',
  noFighter2: 'its events name Fighter 2, and no boxer is marked as Fighter 2',
} as const;

export type Split = 'train' | 'validation' | 'test';

/** One teaching file, with its take's marks and the take's split facts, read at export time. */
export interface ExportFileRow {
  capture_take_id: string; video_session_id: string; status: string;
  fighter_1: string | null; fighter_2: string | null; adults_only: boolean;
  fighter_1_held_out: boolean; fighter_2_held_out: boolean; locked_test: boolean; earlier_test: boolean; validation_only: boolean;
  /** The file has a clip with a submitted 0.4 or 0.5 reading. */
  has_reading: boolean;
  camera_angle: string | null; camera_height: string | null;
  frame_width_px: number | null; frame_height_px: number | null; sync_cue_ms: number | null;
}

export interface ExportReadingRow {
  annotation_set_id: string; calibration_clip_id: string; video_session_id: string; clip_start_ms: number; clip_end_ms: number;
  annotator_account_id: string; pass_number: number; ontology_version: string;
}

/** The event's closed-vocabulary columns, each held by a CHECK (calibration-annotations, calibration-received-punch). */
const EVENT_VOCABULARY_FIELDS = [
  'event_class', 'physical_hand', 'hand_role', 'stance', 'punch_type', 'target_zone',
  'contact_result', 'contact_zone', 'defense_type', 'visibility', 'certainty',
] as const;

export type ExportEventRow = Record<(typeof EVENT_VOCABULARY_FIELDS)[number], string | null> & {
  annotation_set_id: string; event_id: string; actor_track: string; opponent_track: string | null;
  start_ms: number; end_ms: number; contact_ms: number | null; peak_ms: number | null; combination_group: string | null;
  counter_against_event_id: string | null; defends_against_event_id: string | null; received_from_event_id: string | null;
};

export interface ExportGoldRow {
  calibration_clip_id: string; eligibility: string; resolution_type: string;
  annotation_set_id_a: string; annotation_set_id_b: string; source_event_id_a: string | null; source_event_id_b: string | null;
  body_points_from: string | null;
  settled: Array<{ field_name: string; resolved_value: string | null }>;
}

export type BodyData = Awaited<ReturnType<typeof listBodyDataForSet>>;

/**
 * The settled values that may go out: an event column with a closed list, and a
 * value in it. The adjudicated field's name and value are typed text
 * (calibration-adjudication migration, field_name and resolved_value), so any
 * other name or value stays home.
 */
const SETTLED_VOCABULARY: Readonly<Record<string, readonly string[]>> = {
  actor_track: FIGHTER_TRACKS, opponent_track: FIGHTER_TRACKS, event_class: EVENT_CLASSES_0_5, physical_hand: PHYSICAL_HANDS,
  hand_role: HAND_ROLES, stance: STANCES, punch_type: PUNCH_TYPES, target_zone: TARGET_ZONES, contact_result: CONTACT_RESULTS,
  contact_zone: CONTACT_ZONES, defense_type: DEFENSE_TYPES, visibility: VISIBILITIES, certainty: ANNOTATION_CERTAINTIES,
};

interface AdmittedTake { take: ExportFileRow; files: ExportFileRow[] }

function count(leftOut: Record<string, number>, reason: string): void {
  leftOut[reason] = (leftOut[reason] ?? 0) + 1;
}

/** The take and file filters. A take with no reading to export is not a candidate, so it is not counted. */
export function admitTakes(rows: readonly ExportFileRow[]): { admitted: AdmittedTake[]; leftOut: Record<string, number> } {
  const byTake = new Map<string, ExportFileRow[]>();
  for (const row of rows) {
    if (row.has_reading) byTake.set(row.capture_take_id, [...(byTake.get(row.capture_take_id) ?? []), row]);
  }
  const admitted: AdmittedTake[] = [];
  const leftOut: Record<string, number> = {};
  for (const files of byTake.values()) {
    const take = files[0];
    const ready = files.filter((file) => file.status === 'ready');
    if (!take.adults_only) count(leftOut, LEFT_OUT.notAdultsOnly);
    else if (take.fighter_1 === null) count(leftOut, LEFT_OUT.noFighter1);
    else if (ready.length === 0) count(leftOut, LEFT_OUT.noReadyFile);
    else admitted.push({ take, files: ready });
  }
  return { admitted, leftOut };
}

/** By whole take: test, then validation, then train (design 8b-1 "Split"). */
export function splitOf(take: ExportFileRow): Split {
  if (take.fighter_1_held_out || take.fighter_2_held_out || take.locked_test || take.earlier_test) return 'test';
  return take.validation_only ? 'validation' : 'train';
}

const namesOnlyFighters = (event: ExportEventRow) =>
  isInVocabulary(FIGHTER_TRACKS, event.actor_track) && (event.opponent_track === null || isInVocabulary(FIGHTER_TRACKS, event.opponent_track));
const namesFighter2 = (event: ExportEventRow) => event.actor_track === 'fighter_2' || event.opponent_track === 'fighter_2';

/** A counter from 1 per distinct key, in the order keys are first seen. */
function numbering(): (key: string) => number {
  const numbers = new Map<string, number>();
  return (key) => {
    if (!numbers.has(key)) numbers.set(key, numbers.size + 1);
    return numbers.get(key) as number;
  };
}

/** Only these keys of a row, by name. */
function pick<T, K extends keyof T>(row: T, keys: readonly K[]): Pick<T, K> {
  return Object.fromEntries(keys.map((key) => [key, row[key]])) as Pick<T, K>;
}

function groupBy<T>(rows: readonly T[], key: (row: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const row of rows) groups.set(key(row), [...(groups.get(key(row)) ?? []), row]);
  return groups;
}

/** Builds the manifest and the items from rows already read. Pure: the numbering is decided here and nowhere else. */
export function assembleExport(input: {
  exportId: string; admitted: readonly AdmittedTake[]; leftOut: Record<string, number>; readings: readonly ExportReadingRow[];
  events: readonly ExportEventRow[]; body: ReadonlyMap<string, BodyData>; gold: readonly ExportGoldRow[];
}) {
  const leftOut = { ...input.leftOut };
  const eventsBySet = groupBy(input.events, (event) => event.annotation_set_id);
  const readingsByFile = groupBy(input.readings, (reading) => reading.video_session_id);
  const [boxerNo, takeNo, fileNo, clipNo, readingNo, coachNo, eventNo] = Array.from({ length: 7 }, numbering);
  const readingOfSet = new Map<string, number>();
  const boxers: Array<{ boxer: string; held_out: boolean }> = [];
  const boxer = (group: string | null, heldOut: boolean) => {
    if (group === null) return null;
    const number = boxerNo(group);
    if (number > boxers.length) boxers.push({ boxer: `boxer ${number}`, held_out: heldOut });
    return `boxer ${number}`;
  };
  const manifest = {
    format_version: MANIFEST_FORMAT_VERSION,
    export_id: input.exportId,
    ontology_versions: [] as string[],
    frame_preparation: null,
    boxers,
    takes: [] as Array<{ take: number; fighter_1: string | null; fighter_2: string | null; split: Split }>,
    files: [] as Array<Record<string, number | string | null>>,
    clips: [] as Array<{ clip: number; file: number; start_ms: number; end_ms: number }>,
    readings: [] as Array<Record<string, unknown>>,
    gold: [] as Array<Record<string, unknown>>,
  };
  const items: Array<{ file_key: number; take_key: number; capture_take_id: string; video_session_id: string; split: Split }> = [];

  for (const { take, files } of input.admitted) {
    const fileReadings = files.map((file) => ({
      file,
      readings: (readingsByFile.get(file.video_session_id) ?? []).filter((reading) => input.body.has(reading.annotation_set_id)),
    }));
    const all = fileReadings.flatMap((entry) => entry.readings);
    const kept = all.filter((reading) => (eventsBySet.get(reading.annotation_set_id) ?? []).every(namesOnlyFighters));
    if (kept.length === 0) {
      if (all.length > 0) count(leftOut, LEFT_OUT.otherFighter);
      continue;
    }
    if (take.fighter_2 === null && kept.some((reading) => (eventsBySet.get(reading.annotation_set_id) ?? []).some(namesFighter2))) {
      count(leftOut, LEFT_OUT.noFighter2);
      continue;
    }
    const split = splitOf(take);
    const takeKey = takeNo(take.capture_take_id);
    const [fighter1, fighter2] = [boxer(take.fighter_1, take.fighter_1_held_out), boxer(take.fighter_2, take.fighter_2_held_out)];
    manifest.takes.push({ take: takeKey, fighter_1: fighter1, fighter_2: fighter2, split });
    for (const { file, readings } of fileReadings) {
      const exported = readings.filter((reading) => kept.includes(reading));
      if (exported.length === 0) continue;
      const fileKey = fileNo(file.video_session_id);
      items.push({ file_key: fileKey, take_key: takeKey, capture_take_id: take.capture_take_id, video_session_id: file.video_session_id, split });
      const { camera_angle: angle, camera_height, frame_width_px, frame_height_px, sync_cue_ms } = file;
      manifest.files.push({ file: fileKey, take: takeKey, angle, camera_height, frame_width_px, frame_height_px, sync_cue_ms });
      for (const reading of exported) {
        const clipKey = clipNo(reading.calibration_clip_id);
        if (clipKey > manifest.clips.length) {
          manifest.clips.push({ clip: clipKey, file: fileKey, start_ms: reading.clip_start_ms, end_ms: reading.clip_end_ms });
        }
        const events = eventsBySet.get(reading.annotation_set_id) ?? [];
        for (const event of events) eventNo(event.event_id);
        const link = (id: string | null) => (id === null ? null : eventNo(id));
        const combination = numbering();
        const moments = (input.body.get(reading.annotation_set_id) as BodyData).moments;
        readingOfSet.set(reading.annotation_set_id, readingNo(reading.annotation_set_id));
        manifest.readings.push({
          reading: readingNo(reading.annotation_set_id),
          clip: clipKey,
          coach: `coach ${coachNo(reading.annotator_account_id)}`,
          pass: reading.pass_number,
          ontology_version: reading.ontology_version,
          events: events.map((event) => ({
            event: eventNo(event.event_id),
            actor: event.actor_track,
            opponent: event.opponent_track,
            ...pick(event, EVENT_VOCABULARY_FIELDS),
            ...pick(event, ['start_ms', 'end_ms', 'contact_ms', 'peak_ms']),
            counter_against: link(event.counter_against_event_id),
            defends_against: link(event.defends_against_event_id),
            received_from: link(event.received_from_event_id),
            combination: event.combination_group === null ? null : combination(event.combination_group),
            moments: moments
              .filter((moment) => moment.event_id === event.event_id)
              .map((moment) => ({
                slot: moment.moment_slot,
                kind: moment.moment_kind,
                guard: moment.guard_type,
                ...pick(moment, ['observation_ms', 'lead_side', 'source_frame_width_px', 'source_frame_height_px']),
                points: moment.points.map((point) =>
                  point.state === 'placed'
                    ? { code: point.point_code, state: 'placed', x: point.x_norm, y: point.y_norm }
                    : { code: point.point_code, state: 'not_visible' }),
              })),
          })),
        });
        if (!manifest.ontology_versions.includes(reading.ontology_version)) manifest.ontology_versions.push(reading.ontology_version);
      }
    }
  }

  for (const record of input.gold) {
    // Both readings must be in this export, so the record's event numbers name events in it.
    if (!readingOfSet.has(record.annotation_set_id_a) || !readingOfSet.has(record.annotation_set_id_b)) continue;
    const inList = (field: ExportGoldRow['settled'][number]) =>
      Object.hasOwn(SETTLED_VOCABULARY, field.field_name) && SETTLED_VOCABULARY[field.field_name].includes(field.resolved_value as string);
    const settled = record.settled.filter(inList);
    manifest.gold.push({
      clip: clipNo(record.calibration_clip_id),
      eligibility: record.eligibility,
      resolution: record.resolution_type,
      event_a: record.source_event_id_a === null ? null : eventNo(record.source_event_id_a),
      event_b: record.source_event_id_b === null ? null : eventNo(record.source_event_id_b),
      settled: Object.fromEntries(settled.map((field) => [field.field_name, field.resolved_value])),
      body_points_from: record.body_points_from,
    });
  }
  manifest.ontology_versions.sort();
  return { manifest, items, leftOut };
}

export type TrainingManifest = ReturnType<typeof assembleExport>['manifest'];

export interface TrainingExportResult {
  exportId: string; manifest: TrainingManifest; ontologyVersions: string[]; filesBySplit: Record<Split, number>;
  /** The exact text whose SHA-256 the log keeps: return this, not a re-serialization. */
  manifestJson: string; manifestSha256: string;
  /** Takes left out, by reason in plain words. */
  leftOut: Record<string, number>;
}

/** Before 8a (or 7a) is applied: a missing table or column refuses, as gold.ts does for the held-out table. */
function notApplied(error: unknown): never {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === '42P01' || code === '42703') {
    throw new ServiceUnavailableError('Training exports are not set up yet', 'TEACH_TRAINING_EXPORT_NOT_APPLIED');
  }
  throw error;
}

/** A submitted reading at an exported version, on the set alias `s` ($2 is EXPORT_VERSIONS). */
const EXPORTED_SET = (s: string) => `${s}.status = 'submitted' and ${s}.ontology_version = any($2::text[])`;

/** A gold record, in any state, on a clip of the take `t`, meeting `condition`. */
const GOLD_ON_TAKE = (condition: string) => `exists (
  select 1 from pilot.calibration_gold_records g
    join pilot.video_sessions gv on gv.organization_id = g.organization_id and gv.video_session_id = g.video_session_id
   where g.organization_id = t.organization_id and gv.capture_take_id = t.capture_take_id and ${condition})`;

const HELD_OUT = (column: string) => `exists (
  select 1 from pilot.teach_heldout_boxer_groups h where h.organization_id = t.organization_id and h.boxer_group_id = t.${column})`;

/**
 * Builds one export of this gym's teaching data and writes its log row and one
 * item per file on the caller's client. The caller holds the transaction and
 * writes the audit row; nothing here commits.
 */
export async function exportTrainingData(client: Pick<PoolClient, 'query'>, organizationId: string): Promise<TrainingExportResult> {
  if (typeof organizationId !== 'string' || organizationId.trim() === '') throw new Error('Missing organization_id');
  const files = await client
    .query<ExportFileRow>(
      `select v.capture_take_id, v.video_session_id, v.status,
              t.fighter_1_boxer_group_id as fighter_1, t.fighter_2_boxer_group_id as fighter_2,
              t.adults_only_confirmed_at is not null as adults_only,
              ${HELD_OUT('fighter_1_boxer_group_id')} as fighter_1_held_out,
              ${HELD_OUT('fighter_2_boxer_group_id')} as fighter_2_held_out,
              ${GOLD_ON_TAKE(`g.eligibility = 'LOCKED_TEST'`)} as locked_test,
              exists (select 1 from pilot.teach_training_export_items i
                       where i.organization_id = t.organization_id and i.capture_take_id = t.capture_take_id and i.split = 'test') as earlier_test,
              ${GOLD_ON_TAKE(`g.governance_state = 'gold' and g.eligibility = 'VALIDATION_ONLY'`)} as validation_only,
              exists (select 1 from pilot.calibration_clips c
                        join pilot.calibration_annotation_sets s on s.organization_id = c.organization_id and s.calibration_clip_id = c.calibration_clip_id
                       where c.organization_id = v.organization_id and c.video_session_id = v.video_session_id and ${EXPORTED_SET('s')}) as has_reading,
              v.camera_angle, v.camera_height, v.frame_width_px, v.frame_height_px, v.sync_cue_ms
         from pilot.video_sessions v
         join pilot.capture_takes t on t.organization_id = v.organization_id and t.capture_take_id = v.capture_take_id
        where v.organization_id = $1
        order by t.created_at, t.capture_take_id, v.video_session_id`,
      [organizationId, EXPORT_VERSIONS],
    )
    .catch(notApplied);
  const { admitted, leftOut } = admitTakes(files.rows);
  const fileIds = admitted.flatMap((entry) => entry.files.map((file) => file.video_session_id));

  const readings = await client
    .query<ExportReadingRow>(
      `select s.annotation_set_id, c.calibration_clip_id, c.video_session_id, c.start_ms as clip_start_ms, c.end_ms as clip_end_ms,
              s.annotator_account_id, s.pass_number, s.ontology_version
         from pilot.calibration_clips c
         join pilot.calibration_annotation_sets s on s.organization_id = c.organization_id and s.calibration_clip_id = c.calibration_clip_id
        where c.organization_id = $1 and ${EXPORTED_SET('s')} and c.video_session_id = any($3::text[])
        order by c.start_ms, c.calibration_clip_id, s.pass_number, s.submitted_at, s.annotation_set_id`,
      [organizationId, EXPORT_VERSIONS, fileIds],
    )
    .catch(notApplied);
  const setIds = readings.rows.map((reading) => reading.annotation_set_id);
  const events = await client
    .query<ExportEventRow>(
      `select annotation_set_id, event_id, actor_track, opponent_track, ${EVENT_VOCABULARY_FIELDS.join(', ')},
              start_ms, end_ms, contact_ms, peak_ms, combination_group,
              counter_against_event_id, defends_against_event_id, received_from_event_id
         from pilot.calibration_annotation_events
        where organization_id = $1 and annotation_set_id = any($2::text[])
        order by start_ms, end_ms, event_id`,
      [organizationId, setIds],
    )
    .catch(notApplied);
  const body = new Map<string, BodyData>();
  for (const setId of setIds) {
    try {
      body.set(setId, await listBodyDataForSet(organizationId, setId));
    } catch (error) {
      // A reading deleted since the read above is left out (design "Known limits").
      if (!(error instanceof Error && error.message.startsWith('Not found'))) throw error;
    }
  }
  const gold = await client
    .query<ExportGoldRow>(
      `select g.calibration_clip_id, g.eligibility, a.resolution_type, g.annotation_set_id_a, g.annotation_set_id_b,
              a.source_event_id_a, a.source_event_id_b, r.from_set as body_points_from,
              coalesce((select json_agg(json_build_object('field_name', f.field_name, 'resolved_value', f.resolved_value) order by f.field_name)
                          from pilot.calibration_adjudicated_fields f
                         where f.organization_id = a.organization_id and f.adjudication_id = a.adjudication_id and not f.unresolved), '[]'::json) as settled
         from pilot.calibration_gold_records g
         join pilot.calibration_adjudications a on a.organization_id = g.organization_id and a.adjudication_id = g.adjudication_id
         left join pilot.calibration_gold_body_readings r on r.organization_id = g.organization_id and r.gold_record_id = g.gold_record_id
        where g.organization_id = $1 and g.governance_state = 'gold' and g.calibration_clip_id = any($2::text[])
        order by g.created_at, g.gold_record_id`,
      [organizationId, [...new Set(readings.rows.map((reading) => reading.calibration_clip_id))]],
    )
    .catch(notApplied);

  const exportId = randomUUID();
  const built = assembleExport({ exportId, admitted, leftOut, readings: readings.rows, events: events.rows, body, gold: gold.rows });
  if (built.items.length === 0) {
    throw new ConflictError('There is nothing to export: no take meets every condition yet', 'TEACH_TRAINING_EXPORT_EMPTY');
  }
  const manifestJson = JSON.stringify(built.manifest);
  const manifestSha256 = createHash('sha256').update(manifestJson).digest('hex');
  const ontologyVersions = built.manifest.ontology_versions;

  await client
    .query(
      `insert into pilot.teach_training_exports (training_export_id, organization_id, manifest_sha256, ontology_versions)
       values ($1, $2, $3, $4::text[])`,
      [exportId, organizationId, manifestSha256, ontologyVersions],
    )
    .catch(notApplied);
  const written = await client
    .query(
      `insert into pilot.teach_training_export_items
         (organization_id, training_export_id, file_key, take_key, capture_take_id, video_session_id, split)
       select $1, $2, item.file_key, item.take_key, item.capture_take_id, item.video_session_id, item.split
         from unnest($3::int[], $4::int[], $5::text[], $6::text[], $7::text[])
           as item(file_key, take_key, capture_take_id, video_session_id, split)`,
      [organizationId, exportId, ...(['file_key', 'take_key', 'capture_take_id', 'video_session_id', 'split'] as const).map((key) => built.items.map((item) => item[key]))],
    )
    .catch(notApplied);
  if (written.rowCount !== built.items.length) throw new Error('TEACH_TRAINING_EXPORT_WRITE_FAILED');

  const filesBySplit: Record<Split, number> = { train: 0, validation: 0, test: 0 };
  for (const item of built.items) filesBySplit[item.split] += 1;
  return { exportId, manifest: built.manifest, manifestJson, manifestSha256, ontologyVersions, filesBySplit, leftOut: built.leftOut };
}
