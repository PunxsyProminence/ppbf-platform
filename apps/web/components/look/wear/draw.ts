import type { HouseRoom } from '../roomOf';
import { heights, outline, path, type Random, sliver, survey } from './field';

/** One mark: how big it is drawn, and what is in it. Every mark is drawn in code; none is a picture somebody took. */
export interface Drawing { readonly wide: number; readonly tall: number; readonly ink: string }
type Point = [number, number];
type Lean = (x: number, y: number) => number;

/**
 * WHAT A WALL IS MADE OF says how it wears: block loses paint and cracks, planks split
 * along the grain, a locker rusts, a mat tears. Tones are what is under the skin of that
 * wall, in the light the room has: nothing is as pale as the words that stand on it.
 */
export interface Stuff { readonly kind: 'hard' | 'wood' | 'steel' | 'cloth'; readonly lip: string; readonly under: string; readonly deep: string; readonly grain?: 'across' | 'down' }
const BLOCK: Stuff = { kind: 'hard', lip: '#a08d72', under: '#87775f', deep: '#43372a' };
const PLANK: Stuff = { kind: 'wood', lip: '#9a744a', under: '#946f4a', deep: '#33200f', grain: 'across' };
const LOCKER: Stuff = { kind: 'steel', lip: '#8d7f66', under: '#6a351a', deep: '#251008' };
const MAT: Stuff = { kind: 'cloth', lip: '#85795f', under: '#6a5f4c', deep: '#231d16' };
const PEG: Stuff = { ...PLANK, grain: undefined };
export const STUFF: Readonly<Partial<Record<HouseRoom, Stuff>>> = {
  street: { ...BLOCK, under: '#806a51', deep: '#33201a' }, corner: BLOCK, vault: { ...BLOCK, deep: '#2e1712' }, office: BLOCK, backoffice: BLOCK, film: BLOCK, night: BLOCK,
  floor: PLANK, cabinet: PLANK, shelf: { ...PLANK, grain: 'down' }, frontdesk: { ...PLANK, grain: 'down' }, board: { ...PLANK, grain: 'down' },
  plans: { ...PEG, lip: '#8f6f45', under: '#5c3f25' }, setup: PEG, workshop: PEG,
  locker: LOCKER, files: LOCKER, family: LOCKER,
  book: MAT, teach: MAT, away: MAT, goodwork: { ...MAT, lip: '#6e3527', under: '#3f1610', deep: '#1c0805' },
};

/* ------------------------------------------------------------------- the pieces */
export const fill = (d: string, colour: string, seen = 1) => (d ? `<path fill='${colour}'${seen < 1 ? ` opacity='${seen}'` : ''} d='${d}'/>` : '');
export const by = (x: number, y: number, ink: string) => (ink ? `<g transform='translate(${+x.toFixed(1)} ${+y.toFixed(1)})'>${ink}</g>` : '');
let made = 0;
const name = () => `w${(made += 1).toString(36)}`;
/** Names start over with each picture, so the same share draws the same picture. */
export const afresh = (): void => { made = 0; };
/** A round place, thickest in the middle. */
export const blob = (much: number, tight = 0.76): Lean => (x, y) => much - (Math.pow((x - 0.5) * 2, 2) + Math.pow((y - 0.5) * 2, 2)) * tight;

/** Dust and grit: hundreds of specks in one path. */
function grit(random: Random, wide: number, tall: number, count: number, most: number): string {
  let d = '';
  for (let i = 0; i < count; i += 1) {
    const size = 0.5 + random() * random() * most;
    d += `M${(random() * wide).toFixed(1)} ${(random() * tall).toFixed(1)}h${size.toFixed(1)}l${(random() - 0.5).toFixed(1)} ${(size * 0.8).toFixed(1)}h-${(size * 0.9).toFixed(1)}z`;
  }
  return d;
}

/**
 * The one texture: blotches at every size, pits and dust, on a tile without a seam. It is
 * drawn once and laid into every place where a skin has come off, turned another way
 * each time, so that no mark is a flat patch of one colour.
 */
export const TILE = 240;
export function texture(random: Random): string {
  const height = heights(random); const fine = heights(random);
  const [coarse, close] = ([[8, height, 6], [16, fine, 5]] as const).map(([scale, of, step]) => survey(TILE, TILE, step, (x, y) => of((x * scale) / TILE, (y * scale) / TILE)));
  const tile = [0.44, 0.49, 0.54, 0.59, 0.64, 0.69].map((level) => fill(outline(coarse, level, 6), '#0a0503', 0.11)).join('')
    + fill(outline(close, 0.6, 6), '#0a0503', 0.18) + fill(outline(close, 0.34, 6), '#0a0503', 0.06) + fill(outline(close, 0.68, 6), '#e8d3ad', 0.12)
    + fill(grit(random, TILE, TILE, 460, 2.4), '#080402', 0.5) + fill(grit(random, TILE, TILE, 300, 1.7), '#e8d3ad', 0.2);
  const turned = [[17, 1, 1], [104, 1.2, 0.9], [201, 0.8, 1.1]].map(([turn, sx, sy], i) => `<pattern id='x${i}' href='#x' patternTransform='rotate(${turn})scale(${sx} ${sy})'/>`).join('');
  return `<pattern id='x' width='${TILE}' height='${TILE}' patternUnits='userSpaceOnUse'>${tile}</pattern>${turned}<pattern id='xa' href='#x' patternTransform='scale(3.4 .5)'/><pattern id='xd' href='#x' patternTransform='scale(.5 3.4)'/>`;
}

/**
 * Where a skin has come off: its edge catches the light below and throws a shade
 * above, what was under it goes from thin to bare, and the wall's own joints and
 * grain still show through. `dark` is how far the place is from the room's lamp.
 */
export function flaked(random: Random, wide: number, tall: number, stuff: Stuff, lean: Lean, { step = 3, rough = 26, deep = 0.2, dark = 0.2, seen = 0.8, thin = false }: { step?: number; rough?: number; deep?: number; dark?: number; seen?: number; thin?: boolean } = {}): string {
  // Its edge is ragged at small sizes too: a skin breaks off in bits.
  const height = heights(random, 0.68);
  const wood = stuff.kind === 'wood' && stuff.grain;
  const [sx, sy] = stuff.grain === 'across' ? [rough * 4.6, rough * 0.4] : stuff.grain === 'down' ? [rough * 0.4, rough * 4.6] : [rough, rough];
  const ground = survey(wide, tall, step, (x, y) => (height(x / sx, y / sy) - 0.5) * 1.15 + lean(x / wide, y / tall));
  const skin = outline(ground, 0, thin ? 12 : 5);
  if (!skin) return '';
  const id = name();
  const levels = [0.35, 0.65, 1].map((part) => fill(outline(ground, deep * part, 7), stuff.deep, wood ? 0.15 : thin ? 0.2 : 0.3)).join('');
  const box = `width='${wide}' height='${tall}'`; const use = `<use href='#${id}'`;
  return `<defs><path id='${id}' d='${skin}'/><clipPath id='${id}c'>${use}/></clipPath></defs>`
    + `${use} y='1.3' x='.7' fill='${stuff.lip}' opacity='${Math.max(0.1, (wood ? 0.34 : 0.5) - dark * 0.6).toFixed(2)}'/>${thin ? '' : `${use} x='-.7' y='-1' fill='#060302' opacity='${wood ? 0.3 : 0.5}'/>`}`
    + `<g clip-path='url(#${id}c)'>${use} fill='#140b06' opacity='${wood ? 0.45 : 0.8}'/>${use} fill='${stuff.under}' opacity='${(wood ? seen * 0.78 : seen).toFixed(2)}'/>${levels}`
    + (thin ? `${use} x='-.4' y='-.6' fill='none' stroke='#1a0f08' stroke-width='1.3' opacity='.6'/></g>` : `<rect ${box} fill='url(#x${stuff.grain ? stuff.grain[0] : Math.floor(random() * 3)})'/><rect ${box} fill='#0c0603' opacity='${(dark * (wood ? 0.65 : 1)).toFixed(2)}'/>`
    + `${use} x='-1' y='-1.6' fill='none' stroke='#050201' stroke-width='9' opacity='${wood ? 0.07 : 0.15}'/>${use} x='-.6' y='-1.2' fill='none' stroke='#050201' stroke-width='3.4' opacity='${wood ? 0.18 : 0.4}'/></g>`);
}

/** One arm of a crack and what branches off it, as spines with a width. */
interface Arm { readonly spine: Point[]; readonly thick: number }
function spread(random: Random, x: number, y: number, way: number, long: number, thick: number, straight: number, arms: Arm[]): void {
  const spine: Point[] = [[x, y]];
  let swing = 0;
  for (let gone = 0; gone < long;) {
    const step = 3 + random() * 9;
    swing = swing * 0.5 + (random() - 0.5) * 1.15 * straight;
    const heading = way + swing + (random() < 0.12 ? (random() - 0.5) * 1.7 * straight : 0);
    x += Math.cos(heading) * step; y += Math.sin(heading) * step; gone += step;
    spine.push([x, y]);
    const left = 1 - gone / long;
    if (straight > 0.5 && thick > 0.8 && left > 0.12 && random() < 0.075) spread(random, x, y, way + (random() < 0.5 ? -1 : 1) * (0.45 + random() * 0.8), long * left * (0.25 + random() * 0.5), thick * (0.4 + random() * 0.25), straight, arms);
  }
  arms.push({ spine, thick });
}
export function cracked(random: Random, stuff: Stuff, from: Point, way: number, long: number, thick: number, dark = 0.2, straight = 1): string {
  const arms: Arm[] = [];
  spread(random, from[0], from[1], way, long, thick, straight, arms);
  const line = arms.map((one) => sliver(one.spine, one.thick, random, 0.35)).join('');
  // A few places where the skin beside it let go, on one side or the other.
  let gone = '';
  for (const { spine, thick: t } of arms) {
    for (let i = 2; i < spine.length - 2; i += 1) {
      if (random() > 0.018 * t) continue;
      const [x, y] = spine[i]; const [nx, ny] = spine[i + 1]; const size = 2 + random() * 3.4 * t; const side = random() < 0.5 ? 1 : -1;
      gone += path([[x, y], ...Array.from({ length: 6 }, (_, k): Point => { const a = Math.atan2(ny - y, nx - x) + side * (0.35 + k * 0.45); const r = size * (0.5 + random()); return [x + Math.cos(a) * r, y + Math.sin(a) * r]; })]);
    }
  }
  return by(0.9, 1.1, fill(line, stuff.lip, 0.34 - dark * 0.3)) + by(0.5, 0.9, fill(gone, stuff.lip, 0.5 - dark * 0.4)) + fill(gone, '#140b06') + by(0.7, 1, fill(gone, stuff.under, 0.62 - dark * 0.4)) + fill(line, '#080402', 0.9);
}

/** Something dragged along it: many short thin lines that lie almost on top of each other, broken where it skipped. */
export function dragged(random: Random, wide: number, tall: number, colour: string, count: number, bow: number, thick: number, seen: number): string {
  let hard = ''; let soft = '';
  for (let i = 0; i < count; i += 1) {
    const off = (random() + random() + random() - 1.5) * tall * 0.34;
    const start = random() * random() * 0.8; const end = Math.min(0.99, start + 0.05 + random() * random() * 0.7);
    const spine: Point[] = [];
    for (let at = start; at < end; at += 0.035) spine.push([at * wide, tall / 2 + off * (0.6 + at * 0.6) + (Math.sin(at * 2.6 + 0.3) - 0.7) * bow + (random() - 0.5) * 0.9]);
    if (spine.length < 3) continue;
    const d = sliver(spine, 0.4 + random() * random() * random() * thick * 2, random);
    if (random() < 0.4) hard += d; else soft += d;
  }
  return fill(soft, colour, seen * 0.45) + fill(hard, colour, seen);
}

/** What dried in a wall or a sheet: a faint tide line at each place it stopped. */
export function soaked(random: Random, wide: number, tall: number, colour: string, lean: Lean, seen: number, rough = 34, step = 3): string {
  const height = heights(random);
  const ground = survey(wide, tall, step, (x, y) => (height(x / rough, y / rough) - 0.5) * 0.62 + lean(x / wide, y / tall));
  return [0, 0.03, 0.08, 0.15, 0.24].map((in_, i) => {
    const d = outline(ground, in_, 9);
    return d && `<path fill='${colour}' fill-opacity='${(seen * 0.2).toFixed(2)}'${i === 0 || i === 2 ? ` stroke='${colour}' stroke-opacity='${(seen * (i ? 0.22 : 0.42)).toFixed(2)}'` : ''} d='${d}'/>`;
  }).join('');
}

/** Where people fight, it is blood. Everywhere else it is coffee: the same rule, and the same rooms, as house-look.css. */
export const spilt = (room: HouseRoom): readonly [string, string] => (['street', 'corner', 'locker', 'floor', 'cabinet', 'away', 'teach', 'plans'].includes(room) ? ['#240c08', '#3f1610'] : ['#1d1008', '#2f1c0e']);

/** What was spilt, and dried: darker at the rim than in the middle, small ones flung off the big ones. */
export function bled(random: Random, wide: number, tall: number, drops: number, big: number, runs: boolean, [rims, middles]: readonly [string, string]): string {
  let rim = ''; let middle = ''; let run = '';
  const drop = (x: number, y: number, size: number, long: number, way: number) => {
    const turn = [random() * 6, random() * 6, random() * 6]; const all = size > 3 ? 18 : 8;
    const edge = (k: number) => Array.from({ length: all }, (_, i): Point => {
      const a = (i / all) * 6.283;
      const r = size * k * (1 + 0.15 * Math.sin(a * 2 + turn[0]) + 0.1 * Math.sin(a * 3 + turn[1]) + 0.06 * Math.sin(a * 5 + turn[2]));
      const px = Math.cos(a) * r * long; const py = Math.sin(a) * r;
      return [x + px * Math.cos(way) - py * Math.sin(way), y + px * Math.sin(way) + py * Math.cos(way)];
    });
    rim += path(edge(1));
    if (size > 2.2) middle += path(edge(0.76));
  };
  for (let i = 0; i < drops; i += 1) {
    const size = big * (i === 0 ? 1 : 0.22 + random() * 0.42);
    const x = wide * (0.2 + random() * 0.6); const y = tall * (0.16 + random() * (runs ? 0.35 : 0.66)); const way = random() * 6.283;
    drop(x, y, size, 1 + random() * 0.35, way);
    for (let k = 0; k < 2 + size * 1.3; k += 1) {
      const far = size * (1.6 + random() * random() * 6); const a = way + (random() - 0.5) * 2;
      drop(x + Math.cos(a) * far, y + Math.sin(a) * far, 0.45 + random() * random() * size * 0.24, 1 + random() * 1.3, a);
    }
    if (runs && i === 0) {
      const long = size * (2 + random() * 5); const lean = (random() - 0.5) * 2;
      const spine = Array.from({ length: 9 }, (_, k): Point => [x + lean * (k / 8) + (random() - 0.5) * 0.6, y + size * 0.5 + (long * k) / 8]);
      run += path([...spine.map(([px, py], k): Point => [px + size * (0.17 - k * 0.009), py]), ...[...spine].reverse().map(([px, py], k): Point => [px - size * (0.1 + k * 0.008), py])]);
      drop(x + lean, y + size * 0.5 + long, size * 0.2, 1.4, 1.57);
    }
  }
  return fill(run + rim, rims, 0.84) + fill(middle, middles, 0.6);
}

/** The sole of a boot, where it pressed: rubber off the lugs, and nothing where the foot did not bear. */
function trodden(random: Random, wide: number, tall: number): string {
  const height = heights(random); const bias = (random() - 0.5) * 0.5;
  const ground = survey(wide, tall, 1.7, (px, py) => {
    const x = (px / wide - 0.5) * 2; const y = py / tall;
    const front = 1 - Math.hypot((x + 0.04) / 0.86, (y - 0.3) / 0.31); const heel = 1 - Math.hypot((x - 0.05) / 0.66, (y - 0.83) / 0.155);
    const waist = y > 0.44 && y < 0.78 ? 0.3 - Math.abs(x - 0.12) * 1.6 : -1;
    // Blocks in rows, each row half a block on from the last, inside a rim; plain bars under the heel.
    const row = (y * tall) / 11; const sole = Math.max(front, heel, waist * 0.35);
    const block = y > 0.66 ? Math.sin(row * 6.283) : Math.min(Math.sin(row * 6.283) + 0.35, Math.cos(x * 7.4 + Math.floor(row + 0.25) * 3.14) + 0.45);
    const lug = sole < 0.17 ? 0.7 : block;
    const bore = height(px / 30, py / 30) - 0.5; const fine = height(px / 6 + 3, py / 6) - 0.5;
    return Math.min(sole * 2.6, lug * 0.4 + bore * 2.7 + fine * 1.9 + x * bias);
  });
  return fill(outline(ground, 0.12, 4), '#090605', 0.34) + fill(outline(ground, 0.42, 4), '#090605', 0.4);
}

/** A strip of tape: torn at both ends, a dull shine along it, dirt at its edges. */
export function taped(random: Random, long: number, high: number, tone: 'duct' | 'cloth', turn: number, shade = 2.2): Drawing {
  const end = (x: number, way: number) => { let at = 0; return Array.from({ length: 11 }, (_, i): Point => { at = at * 0.4 + random() * 4; return [x + way * at, (i / 10) * high]; }); };
  const strip = path([...end(5, -1).reverse(), ...end(long - 5, 1)]);
  const id = name();
  const [edge, body, shine] = tone === 'duct' ? ['#34332f', '#45443e', '#53514a'] : ['#74613f', '#8a7856', '#988662'];
  let threads = '';
  for (let y = 1.3; y < high; y += 1.9) threads += `M1 ${(y + random() * 0.5).toFixed(1)}h${long - 2}`;
  let creases = '';
  for (let i = 0; i < 1 + long / 46; i += 1) { const x = 8 + random() * (long - 16); const from = random() * high * 0.6; creases += sliver([[x, from], [x + (random() - 0.5) * 6, from + high * 0.2], [x + (random() - 0.5) * 10, Math.min(high, from + high * (0.3 + random() * 0.5))]], 1.3, random, 0.2); }
  const height = heights(random);
  const dirt = survey(long, high, 2, (x, y) => height(x / 24, y / 16) - 0.58 + Math.pow(Math.abs(y / high - 0.5) * 2, 4) * 0.2 + Math.pow(Math.abs(x / long - 0.5) * 2, 8) * 0.12);
  const grime = [0, 0.05, 0.1].map((level) => fill(outline(dirt, level), '#140c06', 0.11)).join('');
  const ink = `<defs><linearGradient id='${id}' x2='0' y2='1'><stop stop-color='${edge}'/><stop offset='.07' stop-color='${body}'/><stop offset='.22' stop-color='${shine}'/><stop offset='.36' stop-color='${body}'/><stop offset='.93' stop-color='${body}'/><stop offset='1' stop-color='${edge}'/></linearGradient><clipPath id='${id}c'><path d='${strip}'/></clipPath></defs>`
    + by(shade * 0.5, shade, fill(strip, '#050302', 0.5)) + `<path d='${strip}' fill='url(#${id})'/>`
    + `<g clip-path='url(#${id}c)'><path d='${threads}' stroke='#0c0a08' stroke-width='.5' opacity='.26'/>${by(0.8, 0, fill(creases, '#d8d2c0', 0.16))}${fill(creases, '#0a0806', 0.4)}${grime}</g>`;
  const a = (turn * Math.PI) / 180; const wide = Math.abs(Math.cos(a)) * long + Math.abs(Math.sin(a)) * high + 6; const tall = Math.abs(Math.sin(a)) * long + Math.abs(Math.cos(a)) * high + 6;
  return { wide, tall, ink: `<g transform='translate(${(wide / 2).toFixed(1)} ${(tall / 2).toFixed(1)})rotate(${turn.toFixed(1)})translate(${-long / 2} ${-high / 2})'>${ink}</g>` };
}

/** What the water left where it ran: strongest at the top, and gone before the end. `of` is one of the two shades in the shared defs. */
function ran(random: Random, wide: number, tall: number, of: 'rust' | 'damp', seen: number): string {
  let d = '';
  for (let i = 0; i < 10; i += 1) {
    const x = wide / 2 + (random() + random() - 1) * wide * 0.42; const long = tall * (0.25 + random() * 0.75); const thick = 1 + random() * random() * wide * 0.2;
    const side = Array.from({ length: 7 }, (_, k): Point => [x + (random() - 0.5) * 1.6, (long * k) / 6]);
    d += `<path fill='url(#${of})' opacity='${(seen * (0.35 + random() * 0.5)).toFixed(2)}' d='${path([...side.map(([px, py]): Point => [px + thick / 2, py]), ...side.reverse().map(([px, py]): Point => [px - thick / 2 + (random() - 0.5) * 0.8, py])])}'/>`;
  }
  return d;
}
export const SHADES = [['rust', '#6a2c10'], ['damp', '#120903']].map(([id, colour]) => `<linearGradient id='${id}' x2='0' y2='1'><stop stop-color='${colour}' stop-opacity='.7'/><stop offset='.35' stop-color='${colour}' stop-opacity='.42'/><stop offset='1' stop-color='${colour}' stop-opacity='0'/></linearGradient>`).join('');

/** Gone right through: the dark behind it, and what the edge is made of. */
function broken(random: Random, wide: number, tall: number, stuff: Stuff, dark: number): string {
  const height = heights(random, 0.66);
  const [sx, sy] = stuff.grain === 'across' ? [64, 11] : stuff.grain === 'down' ? [11, 64] : [24, 24];
  const through = outline(survey(wide, tall, 2.2, (x, y) => height(x / sx, y / sy) - 0.3 - (Math.pow((x / wide - 0.5) * 2, 2) + Math.pow((y / tall - 0.5) * 2, 2)) * 1.05), 0, 9);
  const id = name();
  // Laths behind plaster, a stud behind boards.
  let behind = '';
  if (stuff.kind === 'hard') for (let y = 6; y < tall; y += 23) behind += `M0 ${(y + random() * 4).toFixed(1)}l${wide} ${((random() - 0.5) * 6).toFixed(1)}v10l-${wide} ${((random() - 0.5) * 3).toFixed(1)}z`;
  else behind = `M${(wide * 0.52).toFixed(0)} 0h30l4 ${tall}h-36z`;
  let arms = '';
  if (stuff.kind === 'hard') for (let i = 0; i < 6; i += 1) { const a = i + random(); arms += cracked(random, stuff, [wide * (0.5 + Math.cos(a) * 0.3), tall * (0.5 + Math.sin(a) * 0.3)], a, wide * (0.12 + random() * 0.22), 1.6, dark); }
  return arms + flaked(random, wide, tall, stuff, blob(0.34, 0.95), { rough: 20, step: 2.4, deep: 0.3, dark })
    + `<defs><path id='${id}' d='${through}'/><clipPath id='${id}c'><use href='#${id}'/></clipPath></defs><use href='#${id}' x='.9' y='1.7' fill='${stuff.lip}' opacity='${(0.75 - dark * 0.6).toFixed(2)}'/><use href='#${id}' fill='#040201'/>`
    + `<g clip-path='url(#${id}c)'>${by(0, 8, fill(behind, '#2a1a0e', 0.8 - dark * 0.5))}<use href='#${id}' y='5' fill='none' stroke='#030201' stroke-width='16' opacity='.5'/><use href='#${id}' y='3' fill='none' stroke='#030201' stroke-width='7' opacity='.6'/></g>`;
}

/* ------------------------------------------------------------------- on a wall */
/** `dark` is how far the place is from the lamp: 0 under it, about .5 in the far corner. */
export function wallMark(what: string, size: number, room: HouseRoom, random: Random, dark: number): Drawing {
  const stuff = STUFF[room] ?? BLOCK;
  const stretch = stuff.grain === 'across' ? [1.6, 0.62] : stuff.grain === 'down' ? [0.62, 1.6] : [1, 1];
  const patch = (w: number, h: number, much: number, rough: number, step: number): Drawing => {
    const wide = Math.round(w * stretch[0]); const tall = Math.round(h * stretch[1]);
    const rust = stuff.kind === 'steel' ? by(wide * 0.2, tall * 0.6, ran(random, wide * 0.6, tall * 0.7, 'rust', 0.8)) : '';
    return { wide, tall, ink: rust + flaked(random, wide, tall, stuff, blob(much), { rough, step, dark }) };
  };
  switch (what) {
    case 'chip': return patch(40 + size * 14, 36 + size * 12, 0.2, 15, 1.8);
    case 'patch': return patch([0, 140, 230, 340, 520][size], [0, 112, 180, 280, 400][size], 0.2 + size * 0.02, [0, 28, 36, 46, 58][size], size > 2 ? 3.4 : 2.6);
    case 'low': case 'high': {
      const wide = [0, 280, 500, 820][size]; const tall = (what === 'high' ? 90 : 0) + [0, 74, 128, 190][size];
      const lean: Lean = (x, y) => (what === 'low' ? y : 1 - y) * 0.75 - 0.36 - Math.pow(Math.abs(x - 0.5) * 2, 4) * 0.5;
      return { wide, tall, ink: flaked(random, wide, tall, stuff, lean, { rough: 26 + size * 8, step: size > 1 ? 3.4 : 2.6, deep: 0.3, dark }) };
    }
    case 'side': return { wide: 200, tall: 640, ink: flaked(random, 200, 640, stuff, (x, y) => (1 - x) * 0.72 - 0.34 - Math.pow(Math.abs(y - 0.5) * 2, 4) * 0.5, { rough: 50, step: 3.4, deep: 0.3, dark }) };
    case 'scuff': case 'scrape': {
      const black = what === 'scuff' || stuff.kind === 'cloth';
      const wide = what === 'scuff' ? 96 : 130 + size * 90; const tall = what === 'scuff' ? 34 : 30 + size * 8; const turn = (random() - 0.5) * (what === 'scuff' ? 60 : 28);
      const ink = dragged(random, wide, tall, '#070403', 30 + size * 16, black ? 10 : 4, black ? 3.6 : 1.8, black ? 0.5 : 0.62) + (black ? '' : by(0.7, 1.1, dragged(random, wide, tall, stuff.lip, 14 + size * 8, 4, 1.4, 0.4 - dark * 0.4)));
      const high = Math.ceil(tall + Math.abs(Math.sin((turn * Math.PI) / 180)) * wide + 8);
      return { wide, tall: high, ink: `<g transform='rotate(${turn.toFixed(1)} ${wide / 2} ${high / 2})translate(0 ${(high - tall) / 2})'>${ink}</g>` };
    }
    case 'nail': {
      const wide = 34 + size * 10; const tall = 60 + size * 40; const x = wide / 2;
      return { wide, tall, ink: by(0, 11, ran(random, wide * 0.7, tall - 14, stuff.kind === 'steel' ? 'rust' : 'damp', 1)) + by(x - 13, 0, flaked(random, 26, 24, stuff, blob(0.24), { rough: 11, step: 1.5, dark }))
        + fill(path(Array.from({ length: 11 }, (_, i): Point => [x + Math.cos(i * 0.571) * 3 * (0.8 + random() * 0.4), 11 + Math.sin(i * 0.571) * 2.8 * (0.8 + random() * 0.4)])), '#040201') };
    }
    case 'crack': {
      const long = [0, 200, 290, 460, 760][size]; const thick = [0, 1.5, 2.1, 2.8, 3.4][size];
      if (stuff.kind === 'cloth') return { wide: long * 0.8, tall: 70, ink: dragged(random, long * 0.8, 60, '#060302', 46, 9, 3.2, 0.55) };
      if (stuff.kind === 'wood') {
        // Boards split the way they grew: long, close to straight, one beside another.
        const across = stuff.grain !== 'down'; const wide = across ? long : 40; const tall = across ? 40 : long; let ink = '';
        for (let i = 0; i < 1 + size; i += 1) { const from = random() * 0.35 * long; const off = 10 + random() * 20; ink += cracked(random, stuff, across ? [from, off] : [off, from], across ? 0 : 1.57, long * (0.3 + random() * 0.6) * (i ? 0.6 : 1), thick * (i ? 0.7 : 1.1), dark, 0.1); }
        return { wide, tall, ink };
      }
      const fromTop = size !== 2; const wide = Math.round(long * 0.8); const tall = Math.round(long * 0.9);
      return { wide, tall, ink: cracked(random, stuff, fromTop ? [wide * 0.7, 0] : [wide * 0.25, tall], fromTop ? 1.85 : -1.2, long, thick, dark) };
    }
    case 'leak': {
      const columns = heights(random);
      const lean: Lean = (x, y) => 0.42 - y * (0.45 + columns(x * 5, 3) * 1.2) - Math.pow(Math.abs(x - 0.5) * 2, 3) * 0.5;
      return { wide: 240, tall: 420, ink: soaked(random, 240, 420, '#190c05', lean, 1, 46, 3.6) + by(30, 60, ran(random, 180, 340, 'damp', 0.6)) };
    }
    case 'blood': { const wide = 70 + size * 44; const tall = 64 + size * 40; return { wide, tall, ink: bled(random, wide, tall, 2 + size * 2, 3 + size * 1.5, stuff.kind !== 'cloth', spilt(room)) }; }
    case 'boot': return { wide: 180, tall: 200, ink: `<g transform='rotate(${Math.round((random() - 0.5) * 80) + (size > 1 ? 30 : -24)} 90 100)translate(57 12)'>${trodden(random, 66, 176)}</g>` };
    case 'duct': {
      // Never crossed: two strips that lie nearly the same way.
      const turn = (random() - 0.5) * 34; const one = taped(random, 92 + size * 32, 32, 'duct', turn);
      if (size === 1) return one;
      const two = taped(random, 80 + size * 26, 30, 'duct', turn + 3 + random() * 6);
      return { wide: one.wide + 20, tall: one.tall + 26, ink: one.ink + by(16, 22, two.ink) };
    }
    case 'hole': { const wide = 180 + size * 40; const tall = 160 + size * 34; return { wide, tall, ink: broken(random, wide, tall, stuff, dark) }; }
    default: return { wide: 1, tall: 1, ink: '' };
  }
}

/** On a post, or down the side of a wall that has none: paint off its edge, and tape round it. */
export function postMark(what: string, size: number, stuff: Stuff, random: Random, wide: number, dark: number): Drawing {
  if (what === 'tape') return taped(random, wide + 18, 22 + size * 9, size > 1 ? 'duct' : 'cloth', (random() - 0.5) * 11);
  const tall = what === 'chip' ? 60 : 120 + size * 130;
  const much = what === 'chip' ? 0.12 : 0.02 + size * 0.05;
  return { wide, tall, ink: flaked(random, wide, tall, stuff, (x, y) => much - Math.pow(Math.abs(y - 0.5) * 2, 3) * 0.4 - Math.abs(x - 0.4) * 0.12, { rough: 16, step: 1.8, deep: 0.3, dark }) };
}
export const POST: Stuff = { ...PLANK, grain: 'down' };
