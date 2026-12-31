import type { HouseRoom } from '../roomOf';
import { afresh, by, postMark, POST, SHADES, soot, spilt, STUFF, taped, texture, wallMark } from './draw';
import { randomOf } from './field';
import { MARKS } from './marks';
import { BRASS, brass, BUTTON, button, CARD, card, CHALK, FRAME, frame, HIDE, hide, type Landed, type Nine, NARROW, PAPER_SHADES, sheet, STEEL, steel, TAG, tag, TARNISH, WIDE } from './paper';
import { BUTTONS, WAYS } from './stamp';

/** Written as a picture a style sheet can point at. Nothing is fetched for it: the picture is in the address. */
const picture = (ink: string, defs = '', style = '', wide = '100%', tall = '100%') => `url("data:image/svg+xml,${`<svg xmlns='http://www.w3.org/2000/svg' width='${wide}' height='${tall}'>${style && `<style>${style}</style>`}${defs && `<defs>${defs}</defs>`}${ink}</svg>`.replaceAll('%', '%25').replaceAll('#', '%23')}")`;
/** The same in nine pieces, as a whole `border-image` but for how far it reaches past the edge (rules.ts). */
const nine = (ink: string, { across, down, wide, tall }: Nine, defs = '') => (ink ? `${picture(ink, defs, '', `${wide}`, `${tall}`)} ${down} ${across} / ${down}px ${across}px` : 'none');

let tile = '';
const theTexture = () => (tile ||= texture(randomOf('texture')));

const soFar = (share: number, on: string): (Landed & { readonly index: number })[] => MARKS.flatMap(([at, where, what, size], index) => (share > 0 && at <= share && where === on ? [{ at, what, size, index }] : []));

/** Dirt shows most on a pale wall, and where nothing hangs in front of it: there is less of it there. */
const SOOT: Readonly<Partial<Record<HouseRoom, number>>> = { family: 0.5, cabinet: 0.55 };

/** Where the room's lamp is: a mark far from it is darker, like the wall round it. */
const LAMP: Readonly<Partial<Record<HouseRoom, readonly [number, number]>>> = { floor: [0.95, 0.02], cabinet: [0.95, 0.02] };

/**
 * THE WALL OF A ROOM, with what has landed on it. Each mark has its own place in each
 * room, and keeps it: more than half are down the two sides, which no sheet covers.
 * It is by far the most to draw, so it can be put down after any mark and taken up again (easel.ts).
 */
export function* wallByMarks(share: number, room: HouseRoom): Generator<undefined, string> {
  const marks = [...soFar(share, 'wall'), ...(room === 'cabinet' ? [] : soFar(share, 'post').map((one) => ({ ...one, post: true })))].sort((a, b) => a.index - b.index);
  if (marks.length === 0) return 'none';
  afresh();
  const [lampX, lampY] = LAMP[room] ?? [0.36, 0.2];
  let ink = ''; let large = 0;
  for (const mark of marks) {
    yield;
    const { what, size, index } = mark;
    if (what === 'soot') { ink += `<svg x='0' y='0' width='100%' height='100%' viewBox='0 0 100 100' preserveAspectRatio='none' opacity='${SOOT[room] ?? 1}'>${soot(size)}</svg>`; continue; }
    const random = randomOf(`${room}/${index}`);
    const pick = random(); const right = what === 'side' ? room === 'cabinet' || (randomOf(room)() < 0.5) === (size === 1) : random() < 0.5;
    // How far along and down, in hundredths of the screen, and how far off that point the middle of the mark is.
    let x = right ? 100 : 0; let y = 18 + random() * 74; let off = (right ? -1 : 1) * (random() * 46 - 6); let hold: 'middle' | 'top' | 'foot' = 'middle';
    const pale = what === 'patch' || what === 'duct' || what === 'hole';
    const cracks = what === 'crack' && !['wood', 'soft', 'cloth'].includes(STUFF[room]?.kind ?? '');
    if ('post' in mark) off = right ? -13 : 13;
    else if (what === 'low') { x = size > 3 ? (room === 'cabinet' ? 100 : 50) : 12 + random() * 76; y = 100; off = 0; hold = 'foot'; }
    else if (what === 'high' || what === 'leak') { x = what === 'leak' ? (right ? 93 : 7) : 40 + random() * 45; y = 0; off = 0; hold = 'top'; }
    else if (what === 'patch' && size > 3) {
      // Spread over the whole wall, each as far from the ones before as it can be; in the drill cabinet, where words stand on the wall, on its other half.
      large += 1; const from = randomOf(`${room}/large`); const [a, b] = [from(), from()];
      x = ((a + large * 0.6180339) % 1) * 100; y = 14 + ((b + large * 0.7548777) % 1) * 80; off = 0;
      if (room === 'cabinet') x = 47 + x * 0.3;
    }
    else if (what === 'scuff' && size > 2) { x = 50; y = 95; off = 0; }
    else if (what === 'side') { y = 45 + random() * 20; off = right ? -100 : 100; }
    else if (cracks && size !== 2) { x = pick < 0.5 ? (right ? 94 : 8) : 20 + random() * 60; y = 0; off = 0; hold = 'top'; }
    else if (cracks) { x = right ? 97 : 5; y = 100; off = 0; hold = 'foot'; }
    else if (!pale && pick > 0.8) { x = 12 + random() * 76; off = 0; }
    else if (!pale && pick > 0.62) { x = 10 + random() * 80; y = 17 + random() * 12; off = 0; }
    const dark = Math.min(0.5, Math.hypot(x / 100 - lampX, (y / 100 - lampY) * 0.9) * 0.5);
    const own = STUFF[room] ?? POST;
    const drawn = 'post' in mark ? postMark(what, size, own.kind === 'wood' || own.kind === 'soft' ? POST : own, random, 26, dark, right ? 'right' : 'left') : wallMark(what, size, room, random, dark);
    if (room === 'cabinet' && what === 'patch' && size > 3) off = drawn.wide / 2;
    // Words begin at the left: what is pale keeps to the first 40px there.
    if (pale && !right && size < 4) off = 12 + random() * 26 - drawn.wide / 2;
    const down = hold === 'top' ? 0 : hold === 'foot' ? -drawn.tall : -drawn.tall / 2;
    const flip = what === 'side' && right ? `<g transform='matrix(-1 0 0 1 ${drawn.wide} 0)'>${drawn.ink}</g>` : drawn.ink;
    ink += `<svg x='${x.toFixed(1)}%' y='${y.toFixed(1)}%' overflow='visible'><g class='${pale || what === 'low' || what === 'high' || what === 'side' || what === 'chip' ? 'k p' : 'k'}'>${by(off - drawn.wide / 2, down, flip)}</g></svg>`;
  }
  // On a phone the marks are smaller. The drill cabinet's words stand right on its wall there, with no more shade than they have: nothing pale goes behind them.
  return picture(ink, SHADES + theTexture(), `@media(max-width:700px){.k{transform:scale(.62)}${room === 'cabinet' ? '.p{display:none}' : ''}}`);
}

/** The posts at the two sides of the drill cabinet's room, 20 px wide and as tall as the screen; and a ring rope, as long as it is. */
export function post(share: number): string {
  const marks = soFar(share, 'post');
  if (marks.length === 0) return 'none';
  afresh();
  return picture(marks.map(({ what, size, index }) => {
    const random = randomOf(`post/${index}`);
    const drawn = postMark(what, size, POST, random, 20, 0.12);
    return `<svg x='50%' y='${(10 + random() * 78).toFixed(0)}%' overflow='visible'>${by(-drawn.wide / 2, -drawn.tall / 2, drawn.ink)}</svg>`;
  }).join(''), SHADES + theTexture());
}
/** A rope is taped where it wears: in eight places along it, each no more than a third of its stretch, so at any width at most a third of a rope is tape. A place that is taped again has the new tape over the old. */
export const PLACES = 8;
export function rope(share: number, which: number): string {
  const tapes = soFar(share, 'post').filter((one) => one.what === 'tape').flatMap(({ size, index }) => Array.from({ length: size > 1 ? 2 : 1 }, (_, k) => ({ size, words: `rope/${which}/${index}/${k}` })));
  if (tapes.length === 0) return 'none';
  afresh();
  const stretch = 100 / PLACES;
  return picture(tapes.map(({ size, words }, i) => {
    // Round the places by threes, from another one on each rope. How far along its stretch is the place's own, so tape comes to lie on tape.
    const place = (i * 3 + which * 2) % PLACES; const random = randomOf(words); const near = randomOf(`rope/${which}/${place}`)();
    const wide = stretch * Math.min(0.32, 0.12 + size * 0.05 + random() * 0.05); const middle = place * stretch + stretch * (0.17 + near * 0.66);
    const drawn = taped(random, 60, 20, size > 1 ? 'duct' : 'cloth', 0);
    return `<svg x='${(middle - wide / 2).toFixed(2)}%' y='-4' width='${wide.toFixed(2)}%' height='${Math.round(drawn.tall)}' viewBox='0 0 ${Math.round(drawn.wide)} ${Math.round(drawn.tall)}' preserveAspectRatio='none'>${drawn.ink}</svg>`;
  }).join(''));
}

const inRoom = (room: HouseRoom) => (words: string) => randomOf(`${room}/${words}`);
const sheetOf = (share: number, room: HouseRoom, way: number, piece: Nine) => nine(sheet(soFar(share, 'paper'), way, WAYS, spilt(room), inRoom(room), piece), piece, PAPER_SHADES);
const buttonOf = (share: number, room: HouseRoom, way: number) => nine(button(soFar(share, 'button'), way, inRoom(room)), BUTTON);
/** What hangs beside the sheets and wears less: leather, the frames of chalkboards, brass, name tags, and cards that have a frame of their own. */
const BESIDE: Readonly<Record<string, (share: number, room: HouseRoom, way: number) => string>> = {
  door: (share, room, way) => nine(hide(soFar(share, 'post'), way, share, inRoom(room)), HIDE),
  frame: (share, room, thick) => nine(frame(share, thick, inRoom(room)), FRAME, CHALK(share)),
  brass: (share, room) => nine(brass(share, inRoom(room)), BRASS, TARNISH(share)),
  steel: (share, room) => nine(steel(share, inRoom(room)), STEEL),
  pad: (share, room) => nine(hide([], 2, share, inRoom(room), 16), HIDE),
  tag: (share, _room, way) => nine(tag(share, way), TAG),
  card: (share, room) => nine(card(soFar(share, 'paper'), inRoom(room)), CARD, PAPER_SHADES),
};

/** One picture, by the mark of what carries it: as stamp.ts writes it, and for a sheet with how wide it is ('sheet-3/narrow'). */
export function* drawing(mark: string, share: number, room: HouseRoom): Generator<undefined, string> {
  const [, kind, which = '0', fit] = /^([a-z]+)(?:-(\d+))?(?:\/(\w+))?$/.exec(mark) ?? [];
  const way = Number(which);
  if (kind === 'wall') return yield* wallByMarks(share, room);
  if (kind === 'post') return post(share);
  if (kind === 'rope') return rope(share, way);
  if (kind === 'sheet') return sheetOf(share, room, way, fit === 'wide' ? WIDE : NARROW);
  if (kind === 'button') return buttonOf(share, room, way);
  return BESIDE[kind]?.(share, room, way) ?? 'none';
}
/** What a room wears that nothing on its page has to carry. */
export const bare = (room: HouseRoom): readonly string[] => ['wall', ...(room === 'cabinet' ? ['post'] : []), ...(room === 'corner' ? ['rope-0', 'rope-1', 'rope-2'] : [])];
/** Every mark there can be on what a page carries. */
export const CARRIED: readonly string[] = [
  ...Array.from({ length: WAYS }, (_, way) => [`sheet-${way}/wide`, `sheet-${way}/narrow`]).flat(), ...Array.from({ length: BUTTONS }, (_, way) => `button-${way}`),
  'card', 'frame-8', 'frame-14', 'brass', 'steel', 'pad', 'tag-0', 'tag-1', 'tag-2', 'door-0', 'door-1',
];
/** All of a picture, at once. */
export function whole(mark: string, share: number, room: HouseRoom): string {
  const slowly = drawing(mark, share, room);
  for (;;) { const { done, value } = slowly.next(); if (done) return value; }
}
