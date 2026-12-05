// The pure half of trainingExport.ts (lane PUNCH-1, PR 8b-1): the take and
// file filters, the split, and what the manifest may carry, checked by its
// key list and by a scan of its text for every id and every piece of typed
// text in the fixture. The rows here carry extra columns a careless `select *`
// would bring (an athlete id, the file name, the typed camera view, the clip
// code), so a manifest built by copying a row would fail the scan.
//
// Every id and every piece of text is synthetic. The database half is
// teachTrainingExport.pg.test.ts.

import {
  LEFT_OUT,
  admitTakes,
  assembleExport,
  splitOf,
  type BodyData,
  type ExportEventRow,
  type ExportFileRow,
  type ExportGoldRow,
  type ExportReadingRow,
} from './trainingExport';

const ORG = 'org-tx-unit';
const COACH_A = 'acct-tx-unit-coach-a';
const COACH_B = 'acct-tx-unit-coach-b';
const COACH_C = 'acct-tx-unit-coach-c';
const ATHLETE = 'ath-tx-unit-1';
const EXPORT_ID = '8b8b8b8b-0000-4000-8000-000000000001';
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

function readingRow(set: string, clip: string, video: string, coach: string, pass = 1): ExportReadingRow {
  return Object.assign(
    {
      annotation_set_id: set,
      calibration_clip_id: clip,
      video_session_id: video,
      clip_start_ms: 0,
      clip_end_ms: 20_000,
      annotator_account_id: coach,
      pass_number: pass,
      ontology_version: 'boxing-ontology-0.4',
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
  ])('test when %s, even with VALIDATION_ONLY gold', (_, overrides) => {
    expect(splitOf({ ...base, ...overrides })).toBe('test');
    expect(splitOf({ ...base, ...overrides, validation_only: true })).toBe('test');
  });

  test('validation with VALIDATION_ONLY gold, train otherwise', () => {
    expect(splitOf({ ...base, validation_only: true })).toBe('validation');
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

  test('takes left out are counted by reason; the rest are numbered from 1 with their split', () => {
    expect(built.leftOut).toEqual({ [LEFT_OUT.noFighter2]: 1, [LEFT_OUT.otherFighter]: 1 });
    expect(manifest.takes).toEqual([
      { take: 1, fighter_1: 'boxer 1', fighter_2: null, split: 'train' },
      { take: 2, fighter_1: 'boxer 2', fighter_2: 'boxer 3', split: 'test' },
    ]);
    expect(manifest.boxers).toEqual([
      { boxer: 'boxer 1', held_out: false },
      { boxer: 'boxer 2', held_out: true },
      { boxer: 'boxer 3', held_out: false },
    ]);
    expect(built.items).toEqual([
      { file_key: 1, take_key: 1, capture_take_id: 'take-1', video_session_id: 'vs-1', split: 'train' },
      { file_key: 2, take_key: 2, capture_take_id: 'take-4', video_session_id: 'vs-4', split: 'test' },
    ]);
  });

  test('a coach keeps one number across re-marks, so same-coach and two-coach stay apart; a reading naming another fighter is left out', () => {
    expect(manifest.readings.filter((reading) => reading.clip === 1).map((reading) => [reading.coach, reading.pass])).toEqual([
      ['coach 1', 1],
      ['coach 2', 1],
      ['coach 1', 2],
    ]);
    expect(manifest.readings.map((reading) => reading.coach)).toEqual(['coach 1', 'coach 2', 'coach 1', 'coach 2']);
  });

  test('events carry export numbers, links and a per-reading combination number', () => {
    const [first, second] = (manifest.readings[0].events as Array<Record<string, unknown>>);
    expect(first).toMatchObject({ event: 1, actor: 'fighter_1', punch_type: 'lead_straight', combination: 1, counter_against: null });
    expect(second).toMatchObject({ event: 2, combination: 1, counter_against: 1, start_ms: 1_500 });
  });

  test('a placed point has x and y; a not_visible point has neither; a point with no row is left out', () => {
    const [moment] = (manifest.readings[0].events as Array<{ moments: Array<{ points: unknown[] }> }>)[0].moments;
    expect(moment.points).toEqual([
      { code: 'nose', state: 'placed', x: 0.25, y: 0.5 },
      { code: 'chin', state: 'not_visible' },
    ]);
  });

  test('gold carries only settled values in their field\'s closed list, and only when both readings went out', () => {
    expect(manifest.gold).toEqual([
      { clip: 1, eligibility: 'TRAINING_ELIGIBLE', resolution: 'accept_a', event_a: 1, event_b: 3, settled: { punch_type: 'lead_straight' }, body_points_from: 'a' },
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
    // No wall-clock time either.
    expect(text).not.toMatch(/\d{4}-\d{2}-\d{2}T/);
  });
});
