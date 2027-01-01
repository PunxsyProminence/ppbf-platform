import { BODY_POINTS_0_4 } from '../calibration/ontology';
import { readRearGloveChin } from './rules';
import { type RunFileRefusalCode, readRunFile } from './runFile';

/* Every value below is made up. */
/* eslint-disable @typescript-eslint/no-explicit-any */

function point(name: string): any {
  return { point: name, state: 'placed', x: 0.5, y: 0.5, p_visible: 0.9 };
}

function moment(pts: number): any {
  return { crop_cx: 320, crop_cy: 240, crop_side: 200, frame_pts_ms: pts, points: BODY_POINTS_0_4.map(point) };
}

function chance(start: number): any {
  return {
    start_ms: start,
    middle_ms: start + 100,
    end_ms: start + 200,
    punch_type: 'lead_straight',
    lead_side: 'orthodox',
    moments: { start: moment(start), middle: moment(start + 100), end: moment(start + 200) },
  };
}

function runFile(): any {
  return {
    format: 'ppbf-pose-run-1',
    model: {
      name: 'made-up-model',
      sha256: 'a'.repeat(64),
      precision: 'fp32',
      runtime: 'made-up-runtime 1.0',
      evidence: { anything: 'not read' },
      visible_threshold: 0.5,
      input_size: 192,
      point_order: 'BODY_POINTS_0_4',
      decode: 'argmax+quarter-cell',
    },
    ontology_version: 'boxing-ontology-0.5',
    synthetic: true,
    altered: false,
    clip: { sha256: 'b'.repeat(64), width: 640, height: 480, length_ms: 10000 },
    crop_from: 'truth',
    chances_from: 'generator',
    outside_count: 0,
    chances: [chance(1000), chance(2000)],
  };
}

function read(change: (file: any) => void) {
  const file = runFile();
  change(file);
  return readRunFile(JSON.stringify(file));
}

function refused(change: (file: any) => void, code: RunFileRefusalCode, path: string) {
  expect(read(change)).toEqual({ ok: false, refusal: { code, path } });
}

const firstPoint = (file: any) => file.chances[0].moments.middle.points[0];
const P0 = 'chances[0].moments.middle.points[0]';
const POINTS = 'chances[0].moments.middle.points';

function hide(p: any) {
  Object.assign(p, { state: 'not_visible', x: null, y: null });
}

describe('readRunFile: a good file', () => {
  test('is read, and the clip is marked as a claim', () => {
    const result = read(() => {});
    if (!result.ok) throw new Error(JSON.stringify(result.refusal));
    expect(result.run.claimedClip).toEqual({ sha256: 'b'.repeat(64), width: 640, height: 480, lengthMs: 10000 });
    expect(result.run).not.toHaveProperty('clip');
    expect(result.run.ontologyVersion).toBe('boxing-ontology-0.5');
    expect(result.run.model).toEqual({
      name: 'made-up-model',
      sha256: 'a'.repeat(64),
      precision: 'fp32',
      runtime: 'made-up-runtime 1.0',
    });
    expect(result.run.cropFrom).toBe('truth');
    expect(result.run.altered).toBe(false);
    expect(result.run.outsideCount).toBe(0);
    expect(result.run.chances).toHaveLength(2);
    expect(result.run.chances[0]).toMatchObject({ startMs: 1000, middleMs: 1100, endMs: 1200 });
    expect(result.run.chances[0].moments.middle.points.map((p) => p.point)).toEqual([...BODY_POINTS_0_4]);
    expect(readRearGloveChin(result.run.ontologyVersion, result.run.chances[0])).toBe('shown');
  });

  test('keeps a not-visible point, with its value', () => {
    const result = read((f) => hide(firstPoint(f)));
    if (!result.ok) throw new Error(JSON.stringify(result.refusal));
    expect(result.run.chances[0].moments.middle.points[0]).toEqual({
      point: 'nose',
      state: 'not_visible',
      x: null,
      y: null,
      pVisible: 0.9,
    });
  });

  test.each([
    ['positions of exactly 0 and 1', (f: any) => Object.assign(firstPoint(f), { x: 0, y: 1 })],
    ['p_visible of 0 on a placed point (no cross-check, S9)', (f: any) => (firstPoint(f).p_visible = 0)],
    ['p_visible of 1', (f: any) => (firstPoint(f).p_visible = 1)],
    ['a frame time with a fraction', (f: any) => (f.chances[0].moments.start.frame_pts_ms = 33.366)],
    ['a crop centre outside the picture', (f: any) => (f.chances[0].moments.start.crop_cx = -5)],
    ['equal start, middle and end', (f: any) => Object.assign(f.chances[0], { start_ms: 1100, end_ms: 1100 })],
    ['a detector crop', (f: any) => (f.crop_from = 'detector')],
    ['altered chances listed from 1', (f: any) => (f.altered = [1, 2])],
  ])('accepts %s', (_name, change) => {
    expect(read(change)).toMatchObject({ ok: true });
  });
});

/** A file in which no two numbers that could be mixed up are equal. */
function distinctFile(): any {
  const file = runFile();
  file.crop_from = 'detector';
  file.altered = [2];
  file.clip = { sha256: 'b'.repeat(64), width: 641, height: 479, length_ms: 10001 };
  let n = 0;
  file.chances.forEach((c: any, i: number) => {
    c.punch_type = ['lead_hook', 'lead_straight'][i];
    c.lead_side = ['neutral', 'southpaw'][i];
    for (const slot of ['start', 'middle', 'end']) {
      n += 1;
      const m = c.moments[slot];
      Object.assign(m, { crop_cx: 300 + n, crop_cy: 200 + n, crop_side: 100 + n, frame_pts_ms: 1000 + n });
      m.points.forEach((p: any, j: number) => {
        Object.assign(p, { x: (n * 100 + j) / 1000, y: (n * 100 + j + 50) / 1000, p_visible: (j + 1) / 100 });
      });
    }
  });
  // One not-visible point in a start moment and one in an end moment.
  hide(file.chances[0].moments.start.points[0]);
  hide(file.chances[1].moments.end.points[0]);
  file.outside_count = 2;
  return file;
}

describe('readRunFile: everything it returns', () => {
  test('is the file, field for field', () => {
    const file = distinctFile();
    const momentOf = (m: any): any => ({
      cropCx: m.crop_cx,
      cropCy: m.crop_cy,
      cropSide: m.crop_side,
      framePtsMs: m.frame_pts_ms,
      points: m.points.map(({ p_visible, ...p }: any) => ({ ...p, pVisible: p_visible })),
    });
    const result = readRunFile(JSON.stringify(file));
    expect(result).toEqual({
      ok: true,
      run: {
        model: {
          name: 'made-up-model',
          sha256: 'a'.repeat(64),
          precision: 'fp32',
          runtime: 'made-up-runtime 1.0',
        },
        ontologyVersion: 'boxing-ontology-0.5',
        altered: [2],
        claimedClip: { sha256: 'b'.repeat(64), width: 641, height: 479, lengthMs: 10001 },
        cropFrom: 'detector',
        outsideCount: 2,
        chances: file.chances.map((c: any) => ({
          startMs: c.start_ms,
          middleMs: c.middle_ms,
          endMs: c.end_ms,
          punchType: c.punch_type,
          leadSide: c.lead_side,
          moments: {
            start: momentOf(c.moments.start),
            middle: momentOf(c.moments.middle),
            end: momentOf(c.moments.end),
          },
        })),
      },
    });
  });

  test('the rule reads the height, not the sideways position', () => {
    const result = read((f) => {
      const points = f.chances[0].moments.middle.points;
      Object.assign(points[BODY_POINTS_0_4.indexOf('chin')], { x: 0.9, y: 0.2 });
      Object.assign(points[BODY_POINTS_0_4.indexOf('right_glove')], { x: 0.1, y: 0.8 });
    });
    if (!result.ok) throw new Error(JSON.stringify(result.refusal));
    expect(readRearGloveChin(result.run.ontologyVersion, result.run.chances[0])).toBe('not_shown');
  });
});

describe('readRunFile: refusals', () => {
  test('a duplicate after the first pair', () => {
    refused((f) => f.chances.push(chance(2000)), 'duplicate_chance', 'chances[2].middle_ms');
  });

  test.each<[string, (f: any) => void, RunFileRefusalCode, string]>([
    ['a 65-character hash', (f: any) => (f.model.sha256 = 'a'.repeat(65)), 'wrong_value', 'model.sha256'],
    ['a height of 0', (f: any) => (f.clip.height = 0), 'out_of_range', 'clip.height'],
    ['a length of 0', (f: any) => (f.clip.length_ms = 0), 'out_of_range', 'clip.length_ms'],
    ['an empty runtime', (f: any) => (f.model.runtime = ''), 'wrong_value', 'model.runtime'],
    ['altered null', (f: any) => (f.altered = null), 'wrong_type', 'altered'],
    ['altered 0', (f: any) => (f.altered = 0), 'wrong_type', 'altered'],
    ['altered empty text', (f: any) => (f.altered = ''), 'wrong_type', 'altered'],
    ['crop_cx as text', (f: any) => (f.chances[0].moments.start.crop_cx = '1'), 'wrong_type', 'chances[0].moments.start.crop_cx'],
    ['crop_cy as text', (f: any) => (f.chances[0].moments.start.crop_cy = '1'), 'wrong_type', 'chances[0].moments.start.crop_cy'],
  ])('%s', (_name, change, code, path) => {
    refused(change, code, path);
  });

  test.each(['', 'not json', '{"format":', 'NaN'])('text that is not JSON: %j', (text) => {
    expect(readRunFile(text)).toEqual({ ok: false, refusal: { code: 'not_json', path: '' } });
  });

  test.each(['null', '[]', '1', '"x"'])('JSON that is not an object: %s', (text) => {
    expect(readRunFile(text)).toEqual({ ok: false, refusal: { code: 'wrong_type', path: '' } });
  });

  test('a wrong format', () => refused((f) => (f.format = 'ppbf-pose-run-2'), 'wrong_version', 'format'));
  test.each(['boxing-ontology-0.4', 'boxing-ontology-0.2'])('ontology %s', (v) => {
    refused((f) => (f.ontology_version = v), 'wrong_version', 'ontology_version');
  });

  test('an unknown point', () => {
    refused((f) => (firstPoint(f).point = 'left_ankle'), 'unknown_point', `${P0}.point`);
  });
  test('a missing point', () => {
    refused((f) => f.chances[0].moments.middle.points.pop(), 'missing_point', POINTS);
  });
  test('a repeated point', () => {
    refused((f) => f.chances[0].moments.middle.points.push(point('nose')), 'point_order', POINTS);
  });
  test('points out of order', () => {
    refused((f) => f.chances[0].moments.middle.points.reverse(), 'point_order', POINTS);
  });

  test.each([
    ['x', -0.0001],
    ['x', 1.0001],
    ['y', -0.0001],
    ['y', 1.0001],
    ['p_visible', -0.0001],
    ['p_visible', 1.0001],
  ])('%s of %d', (key, value) => {
    refused((f) => (firstPoint(f)[key] = value), 'out_of_range', `${P0}.${key}`);
  });

  test.each(['x', 'y'])('a placed point with null %s', (key) => {
    refused((f) => (firstPoint(f)[key] = null), 'placed_without_position', `${P0}.${key}`);
  });
  test.each(['x', 'y'])('a not-visible point with a value for %s', (key) => {
    refused(
      (f) => {
        hide(firstPoint(f));
        firstPoint(f)[key] = 0.5;
      },
      'position_without_placement',
      `${P0}.${key}`,
    );
  });

  // JSON has no Infinity or NaN to write, but a number too large to hold is read as Infinity.
  test.each([
    ['"x":0.5', '"x":1e400', `chances[0].moments.start.points[0].x`],
    ['"p_visible":0.9', '"p_visible":-1e400', `chances[0].moments.start.points[0].p_visible`],
    ['"crop_side":200', '"crop_side":1e400', `chances[0].moments.start.crop_side`],
    ['"start_ms":1000', '"start_ms":1e400', `chances[0].start_ms`],
    ['"length_ms":10000', '"length_ms":1e400', `clip.length_ms`],
    ['"outside_count":0', '"outside_count":1e400', `outside_count`],
  ])('a number that is not finite: %s', (from, to, path) => {
    const text = JSON.stringify(runFile()).replace(from, to);
    expect(text).toContain(to);
    expect(readRunFile(text)).toEqual({ ok: false, refusal: { code: 'not_finite', path } });
  });

  test('a duplicate chance', () => {
    refused((f) => (f.chances[1] = chance(1000)), 'duplicate_chance', 'chances[1].middle_ms');
  });
  test('two chances with one middle time and other ends differing', () => {
    refused(
      (f) => Object.assign(f.chances[1], { start_ms: 900, middle_ms: 1100, end_ms: 1300 }),
      'duplicate_chance',
      'chances[1].middle_ms',
    );
  });
  test('chances out of order', () => {
    refused((f) => f.chances.reverse(), 'chance_order', 'chances[1].middle_ms');
  });

  test.each([
    ['synthetic false', (f: any) => (f.synthetic = false), 'synthetic'],
    ['synthetic as text', (f: any) => (f.synthetic = 'true'), 'synthetic'],
    ['chances from a coach', (f: any) => (f.chances_from = 'coach'), 'chances_from'],
    ['chances from the model', (f: any) => (f.chances_from = 'model'), 'chances_from'],
    ['another crop source', (f: any) => (f.crop_from = 'guess'), 'crop_from'],
    ['another threshold', (f: any) => (f.model.visible_threshold = 0.4), 'model.visible_threshold'],
    ['another input size', (f: any) => (f.model.input_size = 256), 'model.input_size'],
    ['another point order', (f: any) => (f.model.point_order = 'BODY_POINTS_0_3'), 'model.point_order'],
    ['another decode', (f: any) => (f.model.decode = 'argmax'), 'model.decode'],
    ['fp16', (f: any) => (f.model.precision = 'fp16'), 'model.precision'],
    ['an unknown punch type', (f: any) => (f.chances[0].punch_type = 'jab'), 'chances[0].punch_type'],
    ['an unknown lead side', (f: any) => (f.chances[0].lead_side = 'left'), 'chances[0].lead_side'],
    ['an unknown point state', (f: any) => (firstPoint(f).state = 'hidden'), `${P0}.state`],
    ['a model hash in capitals', (f: any) => (f.model.sha256 = 'A'.repeat(64)), 'model.sha256'],
    ['a short clip hash', (f: any) => (f.clip.sha256 = 'b'.repeat(63)), 'clip.sha256'],
    ['an empty model name', (f: any) => (f.model.name = ''), 'model.name'],
    ['an empty list of chances', (f: any) => (f.chances = []), 'chances'],
  ])('%s', (_name, change, path) => {
    refused(change, 'wrong_value', path);
  });

  test.each([
    ['a width of 0', (f: any) => (f.clip.width = 0), 'clip.width'],
    ['a length that is not whole', (f: any) => (f.clip.length_ms = 9999.5), 'clip.length_ms'],
    ['a time that is not whole', (f: any) => (f.chances[0].start_ms = 1000.5), 'chances[0].start_ms'],
    ['a negative time', (f: any) => (f.chances[0].start_ms = -1), 'chances[0].start_ms'],
    ['a middle before the start', (f: any) => (f.chances[0].start_ms = 1101), 'chances[0].middle_ms'],
    ['an end before the middle', (f: any) => (f.chances[0].end_ms = 1099), 'chances[0].end_ms'],
    ['an end past the clip', (f: any) => (f.chances[1].end_ms = 10001), 'chances[1].end_ms'],
    ['a crop side of 0', (f: any) => (f.chances[0].moments.start.crop_side = 0), 'chances[0].moments.start.crop_side'],
    ['a frame time below 0', (f: any) => (f.chances[0].moments.start.frame_pts_ms = -1), 'chances[0].moments.start.frame_pts_ms'],
    ['a frame time past the clip', (f: any) => (f.chances[0].moments.start.frame_pts_ms = 10000.5), 'chances[0].moments.start.frame_pts_ms'],
    ['a negative outside count', (f: any) => (f.outside_count = -1), 'outside_count'],
    ['a fractional outside count', (f: any) => (f.outside_count = 0.5), 'outside_count'],
    ['more outside than not visible', (f: any) => (f.outside_count = 1), 'outside_count'],
  ])('%s', (_name, change, path) => {
    refused(change, 'out_of_range', path);
  });

  test('an outside count equal to the not-visible points is accepted', () => {
    const result = read((f) => {
      hide(firstPoint(f));
      f.outside_count = 1;
    });
    expect(result).toMatchObject({ ok: true });
  });

  test.each([
    ['an empty list', []],
    ['position 0', [0]],
    ['past the last chance', [3]],
    ['one listed twice', [1, 1]],
    ['a fraction', [1.5]],
  ])('altered: %s', (_name, altered) => {
    expect(read((f) => (f.altered = altered))).toMatchObject({ ok: false, refusal: { path: expect.stringMatching(/^altered/) } });
  });
  test('altered: true', () => refused((f) => (f.altered = true), 'wrong_type', 'altered'));

  // The path names the object holding the extra key, never the key itself.
  test.each([
    ['at the top', (f: any) => (f.athlete_name = 'made up'), ''],
    ['in model', (f: any) => (f.model.extra = 1), 'model'],
    ['in clip', (f: any) => (f.clip.file_name = 'x'), 'clip'],
    ['in a chance', (f: any) => (f.chances[0].chance = 1), 'chances[0]'],
    ['in moments', (f: any) => (f.chances[0].moments.contact = {}), 'chances[0].moments'],
    ['in a moment', (f: any) => (f.chances[0].moments.middle.zoom = 1), 'chances[0].moments.middle'],
    ['in a point', (f: any) => (firstPoint(f).z = 0), P0],
  ])('an extra key %s', (_name, change, path) => {
    refused(change, 'unknown_key', path);
  });

  test.each([
    ['format', (f: any) => delete f.format, 'format'],
    ['clip', (f: any) => delete f.clip, 'clip'],
    ['outside_count', (f: any) => delete f.outside_count, 'outside_count'],
    ['model.evidence', (f: any) => delete f.model.evidence, 'model.evidence'],
    ['the middle moment', (f: any) => delete f.chances[0].moments.middle, 'chances[0].moments.middle'],
    ['p_visible', (f: any) => delete firstPoint(f).p_visible, `${P0}.p_visible`],
    ['x on a not-visible point', (f: any) => { hide(firstPoint(f)); delete firstPoint(f).x; }, `${P0}.x`],
  ])('a missing %s', (_name, change, path) => {
    refused(change, 'missing_key', path);
  });

  test.each([
    ['model is a list', (f: any) => (f.model = []), 'model'],
    ['evidence is text', (f: any) => (f.model.evidence = 'gpu'), 'model.evidence'],
    ['chances is an object', (f: any) => (f.chances = {}), 'chances'],
    ['points is an object', (f: any) => (f.chances[0].moments.middle.points = {}), POINTS],
    ['a point is null', (f: any) => (f.chances[0].moments.middle.points[0] = null), P0],
    ['a time is text', (f: any) => (f.chances[0].start_ms = '1000'), 'chances[0].start_ms'],
  ])('%s', (_name, change, path) => {
    refused(change, 'wrong_type', path);
  });

  test.each([
    ['a value', (f: any) => (f.model.decode = 'made-up secret')],
    ['a key', (f: any) => (firstPoint(f)['made-up secret'] = 1)],
    ['a point name', (f: any) => (firstPoint(f).point = 'made-up secret')],
  ])('a refusal never repeats %s from the file', (_name, change) => {
    const result = read(change);
    expect(result).toMatchObject({ ok: false });
    expect(JSON.stringify(result)).not.toContain('made-up secret');
  });
});
