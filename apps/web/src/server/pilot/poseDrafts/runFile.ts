/**
 * The pose run file: one JSON file per synthetic clip, written on the owner's PC.
 * Shape: docs/current/SHADOW_POSE_LINK_DESIGN.md section 5.1, with the M1
 * additions and the key names ruled on issue #3005 (8101248969).
 *
 * Pure: no database, no route. It checks the file's form only. What the file
 * says about the clip is a claim (`claimedClip`): the server works out the
 * stored video's own hash itself (design section 5.3, slice 3b).
 *
 * JSON.parse keeps the last of two equal keys, so a repeated key is not
 * detected (accepted, 8101248969). A refusal names a code and a path built from
 * the reader's own key names, never a key or value from the file.
 */
import {
  BODY_POINTS_0_4,
  BOXING_ONTOLOGY_VERSION_0_5,
  LEAD_SIDES,
  PUNCH_TYPES,
  type LeadSide,
  type PunchType,
} from '../calibration/ontology';

export const POSE_RUN_FORMAT = 'ppbf-pose-run-1';

export type RunFileRefusalCode =
  | 'not_json'
  | 'wrong_type'
  | 'missing_key'
  | 'unknown_key'
  | 'wrong_version'
  | 'wrong_value'
  | 'not_finite'
  | 'out_of_range'
  | 'unknown_point'
  | 'missing_point'
  | 'point_order'
  | 'placed_without_position'
  | 'position_without_placement'
  | 'duplicate_chance'
  | 'chance_order';

type BodyPointName = (typeof BODY_POINTS_0_4)[number];

export type PosePoint = { point: BodyPointName; pVisible: number } & (
  | { state: 'placed'; x: number; y: number }
  | { state: 'not_visible'; x: null; y: null }
);

export type PoseMoment = {
  cropCx: number;
  cropCy: number;
  cropSide: number;
  framePtsMs: number;
  points: PosePoint[];
};

export type PoseChance = {
  startMs: number;
  middleMs: number;
  endMs: number;
  punchType: PunchType;
  leadSide: LeadSide;
  moments: { start: PoseMoment; middle: PoseMoment; end: PoseMoment };
};

export type PoseRun = {
  model: { name: string; sha256: string; precision: 'fp32'; runtime: string };
  ontologyVersion: typeof BOXING_ONTOLOGY_VERSION_0_5;
  /** `false`, or the 1-based positions of chances changed on purpose for the test. */
  altered: false | number[];
  claimedClip: { sha256: string; width: number; height: number; lengthMs: number };
  cropFrom: 'truth' | 'detector';
  outsideCount: number;
  chances: PoseChance[];
};

export type RunFileResult =
  | { ok: true; run: PoseRun }
  | { ok: false; refusal: { code: RunFileRefusalCode; path: string } };

class Refusal extends Error {
  constructor(
    readonly code: RunFileRefusalCode,
    readonly path: string,
  ) {
    super(code);
  }
}

function refuse(code: RunFileRefusalCode, path: string): never {
  throw new Refusal(code, path);
}

const at = (path: string, key: string) => (path ? `${path}.${key}` : key);

function asObject(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) refuse('wrong_type', path);
  return value as Record<string, unknown>;
}

/** An object with exactly these keys. */
function exact<K extends string>(value: unknown, path: string, keys: readonly K[]): Record<K, unknown> {
  const object = asObject(value, path);
  for (const key of Object.keys(object)) {
    // The path stops at the object: the key is the file's own text.
    if (!(keys as readonly string[]).includes(key)) refuse('unknown_key', path);
  }
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(object, key)) refuse('missing_key', at(path, key));
  }
  return object as Record<K, unknown>;
}

function list(value: unknown, path: string): unknown[] {
  if (!Array.isArray(value)) refuse('wrong_type', path);
  return value;
}

/** A finite number. JSON.parse reads a number too large to hold as Infinity. */
function num(value: unknown, path: string, min = -Infinity, max = Infinity): number {
  if (typeof value !== 'number') refuse('wrong_type', path);
  if (!Number.isFinite(value)) refuse('not_finite', path);
  if (value < min || value > max) refuse('out_of_range', path);
  return value;
}

function whole(value: unknown, path: string, min: number, max = Number.MAX_SAFE_INTEGER): number {
  const n = num(value, path, min, max);
  if (!Number.isInteger(n)) refuse('out_of_range', path);
  return n;
}

function oneOf<T>(value: unknown, path: string, allowed: readonly T[]): T {
  if (!(allowed as readonly unknown[]).includes(value)) refuse('wrong_value', path);
  return value as T;
}

function text(value: unknown, path: string): string {
  if (typeof value !== 'string' || value === '') refuse('wrong_value', path);
  return value;
}

function sha256(value: unknown, path: string): string {
  if (typeof value !== 'string' || !/^[0-9a-f]{64}$/.test(value)) refuse('wrong_value', path);
  return value;
}

function readPoint(value: unknown, path: string, name: BodyPointName): PosePoint {
  const p = exact(value, path, ['point', 'state', 'x', 'y', 'p_visible']);
  const state = oneOf(p.state, at(path, 'state'), ['placed', 'not_visible'] as const);
  const pVisible = num(p.p_visible, at(path, 'p_visible'), 0, 1);
  if (state === 'not_visible') {
    for (const key of ['x', 'y'] as const) {
      if (p[key] !== null) refuse('position_without_placement', at(path, key));
    }
    return { point: name, state, x: null, y: null, pVisible };
  }
  const position = (key: 'x' | 'y') =>
    p[key] === null ? refuse('placed_without_position', at(path, key)) : num(p[key], at(path, key), 0, 1);
  return { point: name, state, x: position('x'), y: position('y'), pVisible };
}

/** All 23 points, each once, in BODY_POINTS_0_4 order. */
function readPoints(value: unknown, path: string): PosePoint[] {
  const entries = list(value, path);
  const names = entries.map((entry, i) => {
    const name = asObject(entry, `${path}[${i}]`).point;
    if (!(BODY_POINTS_0_4 as readonly unknown[]).includes(name)) refuse('unknown_point', `${path}[${i}].point`);
    return name;
  });
  if (BODY_POINTS_0_4.some((name) => !names.includes(name))) refuse('missing_point', path);
  if (names.length !== BODY_POINTS_0_4.length || names.some((name, i) => name !== BODY_POINTS_0_4[i])) {
    refuse('point_order', path);
  }
  return entries.map((entry, i) => readPoint(entry, `${path}[${i}]`, BODY_POINTS_0_4[i]));
}

function readMoment(value: unknown, path: string, lengthMs: number): PoseMoment {
  const m = exact(value, path, ['crop_cx', 'crop_cy', 'crop_side', 'frame_pts_ms', 'points']);
  const cropSide = num(m.crop_side, at(path, 'crop_side'));
  if (cropSide <= 0) refuse('out_of_range', at(path, 'crop_side'));
  return {
    cropCx: num(m.crop_cx, at(path, 'crop_cx')),
    cropCy: num(m.crop_cy, at(path, 'crop_cy')),
    cropSide,
    framePtsMs: num(m.frame_pts_ms, at(path, 'frame_pts_ms'), 0, lengthMs),
    points: readPoints(m.points, at(path, 'points')),
  };
}

function readChance(value: unknown, path: string, lengthMs: number): PoseChance {
  const c = exact(value, path, ['start_ms', 'middle_ms', 'end_ms', 'punch_type', 'lead_side', 'moments']);
  const startMs = whole(c.start_ms, at(path, 'start_ms'), 0, lengthMs);
  const middleMs = whole(c.middle_ms, at(path, 'middle_ms'), startMs, lengthMs);
  const endMs = whole(c.end_ms, at(path, 'end_ms'), middleMs, lengthMs);
  const moments = exact(c.moments, at(path, 'moments'), ['start', 'middle', 'end']);
  const moment = (slot: 'start' | 'middle' | 'end') =>
    readMoment(moments[slot], at(at(path, 'moments'), slot), lengthMs);
  return {
    startMs,
    middleMs,
    endMs,
    punchType: oneOf(c.punch_type, at(path, 'punch_type'), PUNCH_TYPES),
    leadSide: oneOf(c.lead_side, at(path, 'lead_side'), LEAD_SIDES),
    moments: { start: moment('start'), middle: moment('middle'), end: moment('end') },
  };
}

/** Every chance, in order of its middle time; two with one middle time are one punch twice. */
function readChances(value: unknown, lengthMs: number): PoseChance[] {
  const chances = list(value, 'chances').map((c, i) => readChance(c, `chances[${i}]`, lengthMs));
  if (chances.length === 0) refuse('wrong_value', 'chances');
  for (let i = 1; i < chances.length; i += 1) {
    const step = chances[i].middleMs - chances[i - 1].middleMs;
    if (step === 0) refuse('duplicate_chance', `chances[${i}].middle_ms`);
    if (step < 0) refuse('chance_order', `chances[${i}].middle_ms`);
  }
  return chances;
}

function readAltered(value: unknown, chanceCount: number): false | number[] {
  if (value === false) return false;
  const positions = list(value, 'altered').map((n, i) => whole(n, `altered[${i}]`, 1, chanceCount));
  if (positions.length === 0 || new Set(positions).size !== positions.length) refuse('wrong_value', 'altered');
  return positions;
}

function notVisibleCount(chances: PoseChance[]): number {
  return chances
    .flatMap((c) => [c.moments.start, c.moments.middle, c.moments.end])
    .flatMap((m) => m.points)
    .filter((p) => p.state === 'not_visible').length;
}

function readRun(value: unknown): PoseRun {
  const file = exact(value, '', [
    'format',
    'model',
    'ontology_version',
    'synthetic',
    'altered',
    'clip',
    'crop_from',
    'chances_from',
    'outside_count',
    'chances',
  ]);
  if (file.format !== POSE_RUN_FORMAT) refuse('wrong_version', 'format');
  if (file.ontology_version !== BOXING_ONTOLOGY_VERSION_0_5) refuse('wrong_version', 'ontology_version');
  // Version 1 takes synthetic clips, with times from the generator, only.
  oneOf(file.synthetic, 'synthetic', [true]);
  oneOf(file.chances_from, 'chances_from', ['generator']);

  const model = exact(file.model, 'model', [
    'name',
    'sha256',
    'precision',
    'runtime',
    'evidence',
    'visible_threshold',
    'input_size',
    'point_order',
    'decode',
  ]);
  // The run-time evidence is judged on the PC (design section 7.3); not read here.
  asObject(model.evidence, 'model.evidence');
  // The exact values M1 confirmed. A new export changes them by PR.
  oneOf(model.visible_threshold, 'model.visible_threshold', [0.5]);
  oneOf(model.input_size, 'model.input_size', [192]);
  oneOf(model.point_order, 'model.point_order', ['BODY_POINTS_0_4']);
  oneOf(model.decode, 'model.decode', ['argmax+quarter-cell']);

  const clip = exact(file.clip, 'clip', ['sha256', 'width', 'height', 'length_ms']);
  const claimedClip = {
    sha256: sha256(clip.sha256, 'clip.sha256'),
    width: whole(clip.width, 'clip.width', 1),
    height: whole(clip.height, 'clip.height', 1),
    lengthMs: whole(clip.length_ms, 'clip.length_ms', 1),
  };
  const chances = readChances(file.chances, claimedClip.lengthMs);

  return {
    model: {
      name: text(model.name, 'model.name'),
      sha256: sha256(model.sha256, 'model.sha256'),
      precision: oneOf(model.precision, 'model.precision', ['fp32'] as const),
      runtime: text(model.runtime, 'model.runtime'),
    },
    ontologyVersion: BOXING_ONTOLOGY_VERSION_0_5,
    altered: readAltered(file.altered, chances.length),
    claimedClip,
    cropFrom: oneOf(file.crop_from, 'crop_from', ['truth', 'detector'] as const),
    outsideCount: whole(file.outside_count, 'outside_count', 0, notVisibleCount(chances)),
    chances,
  };
}

export function readRunFile(source: string): RunFileResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch {
    return { ok: false, refusal: { code: 'not_json', path: '' } };
  }
  try {
    return { ok: true, run: readRun(parsed) };
  } catch (error) {
    if (error instanceof Refusal) return { ok: false, refusal: { code: error.code, path: error.path } };
    throw error;
  }
}
