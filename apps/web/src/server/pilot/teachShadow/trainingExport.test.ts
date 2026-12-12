// The pure half of trainingExport.ts (lane PUNCH-1, PR 8b-1): the take and
// file filters, the split, and what the manifest may carry, checked by its
// key list and by a scan of its text for every id and every piece of typed
// text in the fixture. The rows here carry extra columns a careless `select *`
// would bring (an athlete id, the file name, the typed camera view, the clip
// code), so a manifest built by copying a row would fail the scan.
//
// Every id and every piece of text is synthetic. The database half is
// teachTrainingExport.pg.test.ts.

import { createHash } from 'node:crypto';

import { listBodyDataForSet } from '../calibration/bodyPoints';
import {
  LEFT_OUT,
  admitTakes,
  assembleExport,
  exportTrainingData,
  splitOf,
  type BodyData,
  type ExportEventRow,
  type ExportFileRow,
  type ExportGoldRow,
  type ExportReadingRow,
} from './trainingExport';

// Only exportTrainingData's tests use it: a set's body data, or a set deleted since it was read.
jest.mock('../calibration/bodyPoints', () => ({ listBodyDataForSet: jest.fn() }));
const listBody = listBodyDataForSet as jest.MockedFunction<typeof listBodyDataForSet>;

const ORG = 'org-tx-unit';
const COACH_A = 'acct-tx-unit-coach-a';
const COACH_B = 'acct-tx-unit-coach-b';
const COACH_C = 'acct-tx-unit-coach-c';
const ATHLETE = 'ath-tx-unit-1';
const EXPORT_ID = '8b8b8b8b-0000-4000-8000-000000000001';
const OTHER_EXPORT_ID = '8b8b8b8b-0000-4000-8000-000000000002';

/** Each key's number: its rank by sha256(export id + ':' + key), so no number follows the order rows were made in. */
function rank(keys: readonly string[], exportId = EXPORT_ID): Map<string, number> {
  const hash = (key: string) => createHash('sha256').update(`${exportId}:${key}`).digest('hex');
  return new Map([...new Set(keys)].sort((a, b) => (hash(a) < hash(b) ? -1 : 1)).map((key, index) => [key, index + 1]));
}
/** A wall-clock time as ISO or Postgres text ('2026-12-05T20:31', '2026-12-05 20:31'), or as epoch seconds or milliseconds. */
const WALL_CLOCK = /\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}|(?<![\d.])\d{10}(?:\d{3})?(?!\d)/;
/** A random id (UUID) can hold ten digits in a row; take ids out before matching so only a real time can fail. */
const withoutUuids = (text: string) => text.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, 'uuid');
const byNumber = <T>(key: keyof T) => (a: T, b: T) => (a[key] as number) - (b[key] as number);
// Text a coach typed, and names that must stay home.
const TYPED = ['Typed combo name', 'typed camera view', 'CLIP-CODE-TYPED', 'private-file-name.mp4', 'p/private/blob/path.mp4', 'Landed well', 'Synthetic Project'];

/** Columns a row read with `select *` would also carry; none may reach the manifest. */
const EXTRA = {
  organization_id: ORG,
  athlete_id: ATHLETE,
  file_name: TYPED[3],
  blob_path: TYPED[4],
  camera_view: TYPED[1],
  clip_code: TYPED[2],
  project_name: TYPED[6],
  uploaded_by_account_id: COACH_C,
  notes: 'a typed note',
};

function fileRow(take: string, video: string, overrides: Partial<ExportFileRow> = {}): ExportFileRow {
  return Object.assign(
    {
      capture_take_id: take,
      video_session_id: video,
      status: 'ready',
      fighter_1: `grp-${take}-1`,
      fighter_2: null,
      adults_only: true,
      fighter_1_held_out: false,
      fighter_2_held_out: false,
      locked_test: false,
      earlier_test: false,
      validation_only: false,
      earlier_validation: false,
      has_reading: true,
      camera_angle: 'front',
      camera_height: 'chest',
      frame_width_px: 1920,
      frame_height_px: 1080,
      sync_cue_ms: 250,
    },
    overrides,
    EXTRA,
  );
}

function readingRow(set: string, clip: string, video: string, coach: string, pass = 1, version = 'boxing-ontology-0.4'): ExportReadingRow {
  return Object.assign(
    {
      annotation_set_id: set,
      calibration_clip_id: clip,
      video_session_id: video,
      clip_start_ms: 0,
      clip_end_ms: 20_000,
      annotator_account_id: coach,
      pass_number: pass,
      ontology_version: version,
    },
    EXTRA,
  );
}

function eventRow(set: string, event: string, overrides: Partial<ExportEventRow> = {}): ExportEventRow {
  return Object.assign(
    {
      annotation_set_id: set,
      event_id: event,
      event_class: 'punch',
      actor_track: 'fighter_1',
      opponent_track: null,
      start_ms: 1_000,
      end_ms: 1_400,
      contact_ms: 1_250,
      peak_ms: null,
      physical_hand: 'left',
      hand_role: 'lead',
      stance: null,
      punch_type: 'lead_straight',
      target_zone: 'head',
      contact_result: 'clean_target_contact',
      contact_zone: 'head',
      defense_type: null,
      visibility: 'clear',
      certainty: 'clear',
      combination_group: null,
      counter_against_event_id: null,
      defends_against_event_id: null,
      received_from_event_id: null,
    },
    overrides,
    EXTRA,
  );
}

/** One set's body data: one start moment per event, with these points. */
function bodyFor(set: string, events: Array<[string, BodyData['moments'][number]['points']]>): BodyData {
  return {
    expected_points: ['nose', 'chin', 'neck'],
    stance_labels: [],
    moments: events.map(([event, points]) => ({
      organization_id: ORG,
      body_moment_id: `mom-${event}`,
      annotation_set_id: set,
      calibration_clip_id: 'clip-unit',
      event_id: event,
      event_start_ms: 1_000,
      event_end_ms: 1_400,
      moment_slot: 'start',
      moment_kind: 'start',
      observation_ms: 1_000,
      lead_side: 'orthodox',
      guard_type: 'usa_boxing__high_double_guard',
      source_frame_width_px: 1920,
      source_frame_height_px: 1080,
      created_at: '2026-01-01T00:00:00.000Z',
      points,
    })),
  } as BodyData;
}

function point(set: string, event: string, code: string, state: 'placed' | 'not_visible', x: number | null = null, y: number | null = null) {
  return {
    organization_id: ORG,
    body_point_id: `pt-${event}-${code}`,
    annotation_set_id: set,
    body_moment_id: `mom-${event}`,
    point_code: code,
    state,
    x_norm: x,
    y_norm: y,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  };
}

describe('the take and file filters', () => {
  test('a confirmed, grouped take goes in with its ready files only; each other take is counted once, by reason', () => {
    const { admitted, leftOut } = admitTakes([
      fileRow('take-ok', 'vs-ok-ready'),
      fileRow('take-ok', 'vs-ok-archived', { status: 'archived' }),
      fileRow('take-unconfirmed', 'vs-unconfirmed', { adults_only: false }),
      fileRow('take-ungrouped', 'vs-ungrouped', { fighter_1: null }),
      fileRow('take-archived', 'vs-archived', { status: 'archived' }),
      fileRow('take-processing', 'vs-processing', { status: 'processing' }),
      fileRow('take-quarantined', 'vs-quarantined', { status: 'quarantined' }),
      // A file with nothing to export does not make its take a candidate.
      fileRow('take-empty', 'vs-empty', { has_reading: false, adults_only: false }),
    ]);
    expect(admitted.map((entry) => [entry.take.capture_take_id, entry.files.map((file) => file.video_session_id)])).toEqual([
      ['take-ok', ['vs-ok-ready']],
    ]);
    expect(leftOut).toEqual({
      [LEFT_OUT.notAdultsOnly]: 1,
      [LEFT_OUT.noFighter1]: 1,
      [LEFT_OUT.noReadyFile]: 3,
    });
  });

  test('an unconfirmed take is left out whatever else is true of it', () => {
    const { admitted, leftOut } = admitTakes([fileRow('take-u', 'vs-u', { adults_only: false, fighter_1_held_out: true })]);
    expect(admitted).toEqual([]);
    expect(leftOut).toEqual({ [LEFT_OUT.notAdultsOnly]: 1 });
  });

  test('no reason says anything about age beyond the mark itself', () => {
    for (const words of Object.values(LEFT_OUT)) expect(words).not.toMatch(/minor|age|under|18|child/i);
  });
});

describe('the split, by whole take', () => {
  const base = fileRow('take-s', 'vs-s');
  test.each([
    ['Fighter 1 held out', { fighter_1_held_out: true }],
    ['Fighter 2 held out', { fighter_2_held_out: true }],
    ['a LOCKED_TEST record on any clip of it', { locked_test: true }],
    ['an earlier export carried it as test', { earlier_test: true }],
  ])('test when %s, even with a VALIDATION_ONLY record or an earlier export\'s validation', (_, overrides) => {
    expect(splitOf({ ...base, ...overrides })).toBe('test');
    expect(splitOf({ ...base, ...overrides, validation_only: true })).toBe('test');
    expect(splitOf({ ...base, ...overrides, earlier_validation: true })).toBe('test');
  });

  test('validation with a VALIDATION_ONLY record in any state, or when an earlier export carried it as validation; train otherwise', () => {
    expect(splitOf({ ...base, validation_only: true })).toBe('validation');
    expect(splitOf({ ...base, earlier_validation: true })).toBe('validation');
    expect(splitOf({ ...base, validation_only: true, earlier_validation: true })).toBe('validation');
    expect(splitOf(base)).toBe('train');
  });
});

describe('the manifest', () => {
  // Take 1 (train): one file, one clip, four readings: coach A twice (a re-mark), coach B once, and coach C, whose
  // reading names a fighter other than Fighter 1 or Fighter 2. Take 2 names Fighter 2 with no Fighter 2 group. Take 3
  // has only coach C's kind of reading. Take 4 holds out its Fighter 1 and names Fighter 2.
  const files = [
    fileRow('take-1', 'vs-1'),
    fileRow('take-2', 'vs-2'),
    fileRow('take-3', 'vs-3'),
    fileRow('take-4', 'vs-4', { fighter_2: 'grp-take-4-2', fighter_1_held_out: true }),
  ];
  const readings = [
    readingRow('set-1a', 'clip-1', 'vs-1', COACH_A),
    readingRow('set-1b', 'clip-1', 'vs-1', COACH_B),
    readingRow('set-1c', 'clip-1', 'vs-1', COACH_C),
    readingRow('set-1a2', 'clip-1', 'vs-1', COACH_A, 2),
    readingRow('set-2', 'clip-2', 'vs-2', COACH_A),
    readingRow('set-3', 'clip-3', 'vs-3', COACH_A),
    readingRow('set-4', 'clip-4', 'vs-4', COACH_B),
  ];
  const events = [
    eventRow('set-1a', 'ev-1a-1', { combination_group: TYPED[0] }),
    eventRow('set-1a', 'ev-1a-2', { combination_group: TYPED[0], counter_against_event_id: 'ev-1a-1', start_ms: 1_500, end_ms: 1_900, contact_ms: 1_700 }),
    eventRow('set-1b', 'ev-1b-1'),
    eventRow('set-1c', 'ev-1c-1', { actor_track: 'red corner' }),
    eventRow('set-1a2', 'ev-1a2-1'),
    eventRow('set-2', 'ev-2-1', { actor_track: 'fighter_2' }),
    eventRow('set-3', 'ev-3-1', { actor_track: 'fighter_1', opponent_track: 'blue corner' }),
    eventRow('set-4', 'ev-4-1', { actor_track: 'fighter_2', opponent_track: 'fighter_1' }),
  ];
  const body = new Map<string, BodyData>([
    ['set-1a', bodyFor('set-1a', [['ev-1a-1', [point('set-1a', 'ev-1a-1', 'nose', 'placed', 0.25, 0.5), point('set-1a', 'ev-1a-1', 'chin', 'not_visible')]], ['ev-1a-2', []]])],
    ['set-1b', bodyFor('set-1b', [])],
    ['set-1c', bodyFor('set-1c', [])],
    ['set-1a2', bodyFor('set-1a2', [])],
    ['set-2', bodyFor('set-2', [])],
    ['set-3', bodyFor('set-3', [])],
    ['set-4', bodyFor('set-4', [])],
  ]);
  const gold: ExportGoldRow[] = [
    {
      calibration_clip_id: 'clip-1',
      eligibility: 'TRAINING_ELIGIBLE',
      resolution_type: 'accept_a',
      annotation_set_id_a: 'set-1a',
      annotation_set_id_b: 'set-1b',
      source_event_id_a: 'ev-1a-1',
      source_event_id_b: 'ev-1b-1',
      body_points_from: 'a',
      settled: [
        { field_name: 'punch_type', resolved_value: 'lead_straight' },
        { field_name: 'combination_group', resolved_value: TYPED[0] },
        { field_name: 'contact_result', resolved_value: TYPED[5] },
        { field_name: 'constructor', resolved_value: 'x' },
        { field_name: 'target_zone', resolved_value: null },
      ],
    },
    // Coach C's reading is left out, so a record between it and coach A's is too.
    { ...{ calibration_clip_id: 'clip-1', eligibility: 'VALIDATION_ONLY', resolution_type: 'agreement' }, annotation_set_id_a: 'set-1a', annotation_set_id_b: 'set-1c', source_event_id_a: 'ev-1a-1', source_event_id_b: 'ev-1c-1', body_points_from: null, settled: [] },
  ];
  const { admitted, leftOut: admittedLeftOut } = admitTakes(files);
  const built = assembleExport({ exportId: EXPORT_ID, admitted, leftOut: admittedLeftOut, readings, events, body, gold });
  const { manifest } = built;

  const takeNo = rank(['take-1', 'take-4']);
  const boxerNo = rank(['grp-take-1-1', 'grp-take-4-1', 'grp-take-4-2']);
  const fileNo = rank(['vs-1', 'vs-4']);
  const clipNo = rank(['clip-1', 'clip-4']);
  const readingNo = rank(['set-1a', 'set-1b', 'set-1a2', 'set-4']);
  const coachNo = rank([COACH_A, COACH_B]);
  const eventNo = rank(['ev-1a-1', 'ev-1a-2', 'ev-1b-1', 'ev-1a2-1', 'ev-4-1']);
  const n = (numbers: Map<string, number>, key: string) => numbers.get(key) as number;

  test('takes left out are counted by reason; the rest are numbered, each list in its numbers\' order, with their split', () => {
    expect(built.leftOut).toEqual({ [LEFT_OUT.noFighter2]: 1, [LEFT_OUT.otherFighter]: 1 });
    expect(manifest.takes).toEqual([
      { take: n(takeNo, 'take-1'), fighter_1: `boxer ${n(boxerNo, 'grp-take-1-1')}`, fighter_2: null, split: 'train' },
      { take: n(takeNo, 'take-4'), fighter_1: `boxer ${n(boxerNo, 'grp-take-4-1')}`, fighter_2: `boxer ${n(boxerNo, 'grp-take-4-2')}`, split: 'test' },
    ].sort(byNumber('take')));
    expect(manifest.boxers).toEqual([
      { number: n(boxerNo, 'grp-take-1-1'), held_out: false },
      { number: n(boxerNo, 'grp-take-4-1'), held_out: true },
      { number: n(boxerNo, 'grp-take-4-2'), held_out: false },
    ].sort(byNumber('number')).map(({ number, held_out }) => ({ boxer: `boxer ${number}`, held_out })));
    expect(built.items).toEqual([
      { file_key: n(fileNo, 'vs-1'), take_key: n(takeNo, 'take-1'), capture_take_id: 'take-1', video_session_id: 'vs-1', split: 'train' },
      { file_key: n(fileNo, 'vs-4'), take_key: n(takeNo, 'take-4'), capture_take_id: 'take-4', video_session_id: 'vs-4', split: 'test' },
    ].sort(byNumber('file_key')));
    expect(manifest.clips).toEqual([
      { clip: n(clipNo, 'clip-1'), file: n(fileNo, 'vs-1'), start_ms: 0, end_ms: 20_000 },
      { clip: n(clipNo, 'clip-4'), file: n(fileNo, 'vs-4'), start_ms: 0, end_ms: 20_000 },
    ].sort(byNumber('clip')));
  });

  test('a coach keeps one number across re-marks, so same-coach and two-coach stay apart; a reading naming another fighter is left out', () => {
    expect(manifest.readings.map((reading) => [reading.reading, reading.clip, reading.coach, reading.pass])).toEqual([
      [n(readingNo, 'set-1a'), n(clipNo, 'clip-1'), `coach ${n(coachNo, COACH_A)}`, 1],
      [n(readingNo, 'set-1b'), n(clipNo, 'clip-1'), `coach ${n(coachNo, COACH_B)}`, 1],
      [n(readingNo, 'set-1a2'), n(clipNo, 'clip-1'), `coach ${n(coachNo, COACH_A)}`, 2],
      [n(readingNo, 'set-4'), n(clipNo, 'clip-4'), `coach ${n(coachNo, COACH_B)}`, 1],
    ].sort((a, b) => (a[0] as number) - (b[0] as number)));
  });

  test('events carry export numbers, links and a per-reading combination number', () => {
    const reading = manifest.readings.find((entry) => entry.reading === n(readingNo, 'set-1a'));
    const [first, second] = (reading?.events as Array<Record<string, unknown>>);
    expect(first).toMatchObject({ event: n(eventNo, 'ev-1a-1'), actor: 'fighter_1', punch_type: 'lead_straight', combination: 1, counter_against: null });
    expect(second).toMatchObject({ event: n(eventNo, 'ev-1a-2'), combination: 1, counter_against: n(eventNo, 'ev-1a-1'), start_ms: 1_500 });
  });

  test('a placed point has x and y; a not_visible point has neither; a point with no row is left out', () => {
    const reading = manifest.readings.find((entry) => entry.reading === n(readingNo, 'set-1a'));
    const [moment] = (reading?.events as Array<{ moments: Array<{ points: unknown[] }> }>)[0].moments;
    expect(moment.points).toEqual([
      { code: 'nose', state: 'placed', x: 0.25, y: 0.5 },
      { code: 'chin', state: 'not_visible' },
    ]);
  });

  test('gold carries only settled values in their field\'s closed list, and only when both readings went out', () => {
    expect(manifest.gold).toEqual([
      {
        clip: n(clipNo, 'clip-1'), eligibility: 'TRAINING_ELIGIBLE', resolution: 'accept_a', event_a: n(eventNo, 'ev-1a-1'),
        event_b: n(eventNo, 'ev-1b-1'), settled: { punch_type: 'lead_straight' }, body_points_from: 'a',
      },
    ]);
  });

  test('the manifest\'s keys are exactly the allowed list', () => {
    const keys = new Set<string>();
    const walk = (value: unknown): void => {
      if (Array.isArray(value)) value.forEach(walk);
      else if (value && typeof value === 'object') {
        for (const [key, child] of Object.entries(value)) {
          keys.add(key);
          walk(child);
        }
      }
    };
    walk(manifest);
    expect([...keys].sort()).toEqual([
      'actor', 'angle', 'body_points_from', 'boxer', 'boxers', 'camera_height', 'certainty', 'clip', 'clips', 'code',
      'coach', 'combination', 'contact_ms', 'contact_result', 'contact_zone', 'counter_against', 'defends_against',
      'defense_type', 'end_ms', 'eligibility', 'event', 'event_a', 'event_b', 'event_class', 'events', 'export_id', 'file',
      'files', 'fighter_1', 'fighter_2', 'format_version', 'frame_height_px', 'frame_preparation', 'frame_width_px', 'gold',
      'guard', 'hand_role', 'held_out', 'kind', 'lead_side', 'moments', 'observation_ms', 'ontology_version',
      'ontology_versions', 'opponent', 'pass', 'peak_ms', 'physical_hand', 'points', 'punch_type', 'reading', 'readings',
      'received_from', 'resolution', 'settled', 'slot', 'source_frame_height_px', 'source_frame_width_px', 'split',
      'start_ms', 'stance', 'state', 'sync_cue_ms', 'take', 'takes', 'target_zone', 'visibility', 'x', 'y',
    ].sort());
  });

  test('no account id, athlete id, database id but the export\'s own, boxer group or typed text appears anywhere in it', () => {
    const text = JSON.stringify(manifest);
    const ids = [
      ORG, COACH_A, COACH_B, COACH_C, ATHLETE,
      ...files.flatMap((file) => [file.capture_take_id, file.video_session_id, file.fighter_1, file.fighter_2]),
      ...readings.flatMap((reading) => [reading.annotation_set_id, reading.calibration_clip_id]),
      ...events.map((event) => event.event_id),
      'mom-ev-1a-1', 'pt-ev-1a-1-nose',
      ...TYPED, 'a typed note',
    ].filter((value): value is string => value !== null);
    expect(ids.length).toBeGreaterThan(30);
    for (const value of ids) expect(text).not.toContain(value);
    expect(text).toContain(EXPORT_ID);
    // No wall-clock time either: ISO or Postgres text, or epoch seconds or milliseconds.
    expect(withoutUuids(text)).not.toMatch(WALL_CLOCK);
  });
});

describe('the wall-clock check', () => {
  test('catches ISO and Postgres text times and epoch seconds and milliseconds, and not ms offsets or a UUID', () => {
    for (const text of ['"2026-12-05T20:31:00Z"', '"2026-12-05 20:31:00+00"', '{"t":1764966660}', '{"t":1764966660000}']) expect(text).toMatch(WALL_CLOCK);
    for (const text of ['{"start_ms":1764966}', '{"x":0.1234567890123}', `"${EXPORT_ID}"`]) expect(text).not.toMatch(WALL_CLOCK);
  });
});

describe('numbers keyed on the export id', () => {
  // Six takes, each with its own boxer, made in this order: the gym's own boxer letters would follow it.
  const takes = [1, 2, 3, 4, 5, 6].map((index) => `take-n${index}`);
  const built = (exportId: string) => {
    const { admitted, leftOut } = admitTakes(takes.map((take) => fileRow(take, `vs-${take}`)));
    return assembleExport({
      exportId,
      admitted,
      leftOut,
      readings: takes.flatMap((take) => [readingRow(`set-${take}-a`, `clip-${take}`, `vs-${take}`, COACH_A), readingRow(`set-${take}-b`, `clip-${take}`, `vs-${take}`, COACH_B)]),
      events: takes.flatMap((take) => [eventRow(`set-${take}-a`, `ev-${take}-a`), eventRow(`set-${take}-b`, `ev-${take}-b`)]),
      body: new Map(takes.flatMap((take) => [`set-${take}-a`, `set-${take}-b`].map((set) => [set, bodyFor(set, [])] as const))),
      gold: takes.map((take) => ({
        calibration_clip_id: `clip-${take}`, eligibility: 'TRAINING_ELIGIBLE', resolution_type: 'agreement', annotation_set_id_a: `set-${take}-a`,
        annotation_set_id_b: `set-${take}-b`, source_event_id_a: `ev-${take}-a`, source_event_id_b: `ev-${take}-b`, body_points_from: null, settled: [],
      })),
    });
  };
  const boxerOfTake = (manifest: ReturnType<typeof built>['manifest']) =>
    takes.map((_, index) => Number(manifest.takes.find((entry) => entry.take === rank(takes).get(takes[index]))?.fighter_1?.slice(6)));

  test('boxers, takes, files, clips, readings, coaches and events are numbered by their hash with the export id, not in the order they were made', () => {
    const { manifest, items } = built(EXPORT_ID);
    const boxerNo = rank(takes.map((take) => `grp-${take}-1`));
    expect(boxerOfTake(manifest)).toEqual(takes.map((take) => boxerNo.get(`grp-${take}-1`)));
    expect(boxerOfTake(manifest)).not.toEqual([1, 2, 3, 4, 5, 6]);
    expect(manifest.takes.map((entry) => entry.take)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(items.map((item) => [item.file_key, item.take_key])).toEqual(
      takes.map((take) => [rank(takes.map((t) => `vs-${t}`)).get(`vs-${take}`) as number, rank(takes).get(take) as number]).sort((a, b) => a[0] - b[0]),
    );
    expect(manifest.clips.map((clip) => clip.clip)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(manifest.files.map((file) => [file.file, file.take])).toEqual(items.map((item) => [item.file_key, item.take_key]));
    expect(manifest.boxers.map((entry) => entry.boxer)).toEqual([1, 2, 3, 4, 5, 6].map((number) => `boxer ${number}`));
    const sets = takes.flatMap((take) => [`set-${take}-a`, `set-${take}-b`]);
    expect(manifest.readings.map((reading) => reading.reading)).toEqual(sets.map((_, index) => index + 1));
    const readingNo = rank(sets);
    const eventNo = rank(takes.flatMap((take) => [`ev-${take}-a`, `ev-${take}-b`]));
    const coachNo = rank([COACH_A, COACH_B]);
    for (const set of sets) {
      const reading = manifest.readings.find((entry) => entry.reading === readingNo.get(set));
      expect(reading?.coach).toBe(`coach ${coachNo.get(set.endsWith('-a') ? COACH_A : COACH_B)}`);
      expect((reading?.events as Array<{ event: number }>)[0].event).toBe(eventNo.get(set.replace('set-', 'ev-')));
    }
    const clipNo = rank(takes.map((take) => `clip-${take}`));
    for (const take of takes) {
      expect(manifest.readings.find((entry) => entry.reading === readingNo.get(`set-${take}-a`))?.clip).toBe(clipNo.get(`clip-${take}`));
    }
    // Gold read in the order it was made goes out in its clips' order, each naming its own clip's events.
    expect(takes.map((take) => clipNo.get(`clip-${take}`))).not.toEqual([1, 2, 3, 4, 5, 6]);
    expect(manifest.gold.map((record) => [record.clip, record.event_a])).toEqual(
      takes.map((take) => [clipNo.get(`clip-${take}`), eventNo.get(`ev-${take}-a`)]).sort((a, b) => (a[0] as number) - (b[0] as number)),
    );
  });

  test('another export of the same rows numbers them in another order', () => {
    expect(boxerOfTake(built(OTHER_EXPORT_ID).manifest)).not.toEqual(boxerOfTake(built(EXPORT_ID).manifest));
    expect(built(OTHER_EXPORT_ID).items.map((item) => item.capture_take_id)).not.toEqual(built(EXPORT_ID).items.map((item) => item.capture_take_id));
  });
});

describe('Fighter 2, and settled values by version', () => {
  const gold = (settled: ExportGoldRow['settled']): ExportGoldRow => ({
    calibration_clip_id: 'clip-g', eligibility: 'TRAINING_ELIGIBLE', resolution_type: 'agreement', annotation_set_id_a: 'set-ga',
    annotation_set_id_b: 'set-gb', source_event_id_a: 'ev-ga', source_event_id_b: 'ev-gb', body_points_from: null, settled,
  });
  const run = (options: { goldRows?: ExportGoldRow[]; event?: Partial<ExportEventRow>; fighter2?: string | null; version?: string } = {}) => {
    const { admitted, leftOut } = admitTakes([fileRow('take-g', 'vs-g', { fighter_2: options.fighter2 ?? null })]);
    return assembleExport({
      exportId: EXPORT_ID,
      admitted,
      leftOut,
      readings: [readingRow('set-ga', 'clip-g', 'vs-g', COACH_A, 1, options.version), readingRow('set-gb', 'clip-g', 'vs-g', COACH_B, 1, options.version)],
      events: [eventRow('set-ga', 'ev-ga', options.event), eventRow('set-gb', 'ev-gb')],
      body: new Map([['set-ga', bodyFor('set-ga', [])], ['set-gb', bodyFor('set-gb', [])]]),
      gold: options.goldRows ?? [],
    });
  };

  test.each(['actor_track', 'opponent_track'])('gold that settles %s as fighter_2 on a take with no Fighter 2 leaves the take out (8-Q2 A)', (field) => {
    const built = run({ goldRows: [gold([{ field_name: field, resolved_value: 'fighter_2' }])] });
    expect(built.items).toEqual([]);
    expect(built.leftOut).toEqual({ [LEFT_OUT.noFighter2]: 1 });
    expect(run({ goldRows: [gold([{ field_name: field, resolved_value: 'fighter_2' }])], fighter2: 'grp-take-g-2' }).items).toHaveLength(1);
  });

  test('an event whose opponent is Fighter 2 on a take with no Fighter 2 leaves the take out', () => {
    const built = run({ event: { opponent_track: 'fighter_2' } });
    expect(built.items).toEqual([]);
    expect(built.leftOut).toEqual({ [LEFT_OUT.noFighter2]: 1 });
  });

  test('a settled track outside Fighter 1 and Fighter 2 drops that value only; the record goes out', () => {
    const { manifest } = run({ goldRows: [gold([{ field_name: 'actor_track', resolved_value: 'fighter_3' }, { field_name: 'punch_type', resolved_value: 'lead_straight' }])] });
    expect(manifest.gold.map((record) => record.settled)).toEqual([{ punch_type: 'lead_straight' }]);
  });

  test('a settled value is checked against its readings\' version: a received punch only at 0.5, and no stance on an event at either', () => {
    const settled = [
      { field_name: 'event_class', resolved_value: 'received_punch' },
      { field_name: 'stance', resolved_value: 'orthodox' },
      { field_name: 'hand_role', resolved_value: 'lead' },
    ];
    expect(run({ goldRows: [gold(settled)] }).manifest.gold.map((record) => record.settled)).toEqual([{ hand_role: 'lead' }]);
    expect(run({ goldRows: [gold(settled)], version: 'boxing-ontology-0.5' }).manifest.gold.map((record) => record.settled)).toEqual([
      { event_class: 'received_punch', hand_role: 'lead' },
    ]);
  });
});

describe('exportTrainingData on the caller\'s client', () => {
  /** Answers the module's statements in order: the isolation level, then files, readings, events and gold, then the write. */
  function stubClient(level: string, rows: { files: ExportFileRow[]; readings: ExportReadingRow[]; events: ExportEventRow[]; gold: ExportGoldRow[] }) {
    const statements: string[] = [];
    const answers: unknown[][] = [[{ transaction_isolation: level }], rows.files, rows.readings, rows.events, rows.gold];
    const client = {
      query: async (text: string, values: unknown[] = []) => {
        statements.push(text);
        const last = values[values.length - 1];
        return { rows: answers[statements.length - 1] ?? [], rowCount: Array.isArray(last) ? last.length : 0 };
      },
    };
    return { statements, client: client as unknown as Parameters<typeof exportTrainingData>[0] };
  }
  const empty = { files: [], readings: [], events: [], gold: [] };

  test('READ COMMITTED is refused before anything else is read or written; REPEATABLE READ and SERIALIZABLE go on', async () => {
    const stub = stubClient('read committed', empty);
    await expect(exportTrainingData(stub.client, ORG)).rejects.toThrow(/^trainingExport needs a REPEATABLE READ or SERIALIZABLE transaction$/);
    expect(stub.statements).toHaveLength(1);
    for (const level of ['repeatable read', 'serializable']) {
      await expect(exportTrainingData(stubClient(level, empty).client, ORG)).rejects.toMatchObject({ status: 409 });
    }
  });

  test('an empty export is refused (409) and carries the left-out counts; its words name no id', async () => {
    const stub = stubClient('repeatable read', { ...empty, files: [fileRow('take-e', 'vs-e', { adults_only: false })] });
    const refused = await exportTrainingData(stub.client, ORG).catch((error: unknown) => error);
    expect(refused).toMatchObject({ status: 409, code: 'TEACH_TRAINING_EXPORT_EMPTY', leftOut: { [LEFT_OUT.notAdultsOnly]: 1 } });
    expect((refused as Error).message).not.toMatch(/take-e|vs-e|org-/);
    expect(stub.statements.some((text) => /insert/i.test(text))).toBe(false);
  });

  test('a reading deleted between the reads is left out, and gold over it with it; any other error is not swallowed', async () => {
    listBody.mockImplementation(async (_org, setId) => {
      if (setId === 'set-vb') throw new Error('Not found: no such annotation set in this organization');
      return bodyFor(setId, []);
    });
    const rows = {
      files: [fileRow('take-v', 'vs-v')],
      readings: [readingRow('set-va', 'clip-v', 'vs-v', COACH_A), readingRow('set-vb', 'clip-v', 'vs-v', COACH_B)],
      events: [eventRow('set-va', 'ev-va'), eventRow('set-vb', 'ev-vb')],
      gold: [{
        calibration_clip_id: 'clip-v', eligibility: 'TRAINING_ELIGIBLE', resolution_type: 'agreement', annotation_set_id_a: 'set-va',
        annotation_set_id_b: 'set-vb', source_event_id_a: 'ev-va', source_event_id_b: 'ev-vb', body_points_from: null, settled: [],
      }],
    };
    const result = await exportTrainingData(stubClient('repeatable read', rows).client, ORG);
    expect(result.manifest.readings.map((reading) => reading.coach)).toEqual(['coach 1']);
    expect(result.manifest.gold).toEqual([]);
    expect(result.filesBySplit).toEqual({ train: 1, validation: 0, test: 0 });

    listBody.mockRejectedValue(new Error('connection lost'));
    await expect(exportTrainingData(stubClient('repeatable read', rows).client, ORG)).rejects.toThrow('connection lost');
  });

  test('the log row and its items are one statement, so a refused item leaves no log row', async () => {
    listBody.mockImplementation(async (_org, setId) => bodyFor(setId, []));
    const stub = stubClient('repeatable read', { ...empty, files: [fileRow('take-w', 'vs-w')], readings: [readingRow('set-w', 'clip-w', 'vs-w', COACH_A)], events: [eventRow('set-w', 'ev-w')] });
    await exportTrainingData(stub.client, ORG);
    const writes = stub.statements.filter((text) => /insert/i.test(text));
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatch(/insert into pilot\.teach_training_exports[\s\S]*insert into pilot\.teach_training_export_items/);
  });

  test('ten digits inside a random id do not trip the check, but a real time beside or elsewhere still does', () => {
    const randomId = '702529ba-99da-4d93-b9bc-ec9197735412'; // holds ten digits in a row: 9197735412
    expect(randomId).toMatch(WALL_CLOCK);
    expect(withoutUuids(`{"export_id":"${randomId}"}`)).not.toMatch(WALL_CLOCK);
    for (const time of ['"t":1764966660', '"t":1764966660000', '"at":"2026-12-05T20:31:00Z"']) {
      expect(withoutUuids(`{"export_id":"${randomId}",${time}}`)).toMatch(WALL_CLOCK);
    }
  });
});
