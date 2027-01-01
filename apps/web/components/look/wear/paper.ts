import { by, fill } from './draw';
import { heights, outline, path, type Random, sliver, survey } from './field';

/**
 * WHAT A SHEET PICKS UP, AND THE THINGS THAT HANG BESIDE IT. All of it stays in the margin:
 * a mark on paper is drawn from the edge, and goes no more than BAND in, where no word of a
 * sheet begins; it may hang over the edge, as tape does. The edge lies along y = 0, the
 * sheet below it.
 *
 * A browser draws one of these again for every sheet on a page, so each mark is three or
 * four shapes and no more, and nothing in it is clipped.
 */
export const BAND = 12;
/** How far a sheet's picture reaches out past the sheet. */
export const HANG = 20;

/**
 * NINE PIECES. A picture of this kind is one size, however big the thing is that it is laid
 * on: its corners go in the corners as they are, and only the strips between them are
 * stretched (`border-image`). So a browser works each out once, and not again for every
 * sheet and every button; that was most of what wear cost. Whatever must keep its shape is
 * therefore in a corner piece, whole; dirt, damp, a long tear and thumbs may be drawn out.
 */
export interface Nine { readonly across: number; readonly down: number; readonly wide: number; readonly tall: number }
/**
 * Two sizes of a sheet's picture, with the same marks in the same places: a corner piece must
 * fit twice across and twice down the thing it is laid on and what hangs over, or a browser
 * shrinks the pieces but not the 20px they hang over, and a tear floats beside its sheet.
 */
export const WIDE: Nine = { across: 232, down: 50, wide: 704, tall: 170 };
export const NARROW: Nine = { across: 84, down: 50, wide: 268, tall: 170 };
/** How far a corner mark may go down a side, or along an edge before it is drawn out. */
const REACH = WIDE.down - HANG - 1;
type Point = [number, number];
const GAP = '#120b07';
const TEA = '#5a3512';
const at2 = (n: number) => +n.toFixed(1);

/** The shades every sheet's picture has in it once. */
export const PAPER_SHADES = `<radialGradient id='s' cx='0' cy='0' r='1' gradientTransform='translate(.5 0)scale(.5 1)'><stop stop-color='#2a1808' stop-opacity='.44'/><stop offset='.5' stop-color='#2a1808' stop-opacity='.2'/><stop offset='1' stop-color='#2a1808' stop-opacity='0'/></radialGradient>`
  + `<linearGradient id='b' x1='1' y1='1' x2='0' y2='0'><stop offset='.42' stop-color='#1c0f05' stop-opacity='.46'/><stop offset='.56' stop-color='#fffbea' stop-opacity='.5'/><stop offset='.8' stop-color='#3b2510' stop-opacity='.2'/><stop offset='1' stop-color='#1c0f05' stop-opacity='.5'/></linearGradient>`
  + `<linearGradient id='d' x2='0' y2='1'><stop stop-color='#34332f'/><stop offset='.1' stop-color='#45443e'/><stop offset='.24' stop-color='#53514a'/><stop offset='.4' stop-color='#45443e'/><stop offset='1' stop-color='#34332f'/></linearGradient>`
  + `<linearGradient id='c' x2='0' y2='1'><stop stop-color='#74613f'/><stop offset='.1' stop-color='#8a7856'/><stop offset='.26' stop-color='#988662'/><stop offset='.9' stop-color='#8a7856'/><stop offset='1' stop-color='#74613f'/></linearGradient>`;

/** A line somebody did not mean: from one place to the other, ragged at every size. */
function ragged(random: Random, from: Point, to: Point, rough: number, times = 4): Point[] {
  let line: Point[] = [from, to];
  for (let t = 0; t < times; t += 1) {
    line = line.flatMap((one, i): Point[] => {
      const other = line[i + 1];
      if (!other) return [one];
      const long = Math.hypot(other[0] - one[0], other[1] - one[1]); const off = (random() - 0.5) * long * rough;
      return [one, [(one[0] + other[0]) / 2 - ((other[1] - one[1]) / long) * off, (one[1] + other[1]) / 2 + ((other[0] - one[0]) / long) * off]];
    });
  }
  return line;
}
/** Torn off along `line`: the wall behind, and the pale torn thickness of the sheet, wider here and thinner there. */
function torn(random: Random, tear: Point[], round: Point[], into: Point): string {
  // Never past the edge: nothing pale hangs off a sheet.
  const line = tear.map(([x, y], i): Point => (i === 0 || i === tear.length - 1 ? [x, y] : [into[0] ? Math.max(0, x) : x, Math.max(0, y)]));
  const edge = round.map(([x, y]): Point => [into[0] ? 0.4 : x, into[1] ? 0.4 : y]);
  const fibre = line.map(([x, y], i): Point => { const wide = i === 0 || i === line.length - 1 ? 0 : 0.8 + random() * 2.6; return [x + into[0] * wide, y + into[1] * wide]; });
  const shade = fibre.map(([x, y]): Point => [x + into[0] * 1.6, y + into[1] * 1.6]);
  return fill(path([...shade, ...edge]), '#3b2412', 0.3) + fill(path([...fibre, ...edge]), '#f0e4c9') + fill(path([...line, ...round]), GAP);
}
/** A strip of tape with its middle at 0, 0: torn at both ends, dirty along its edges. */
function tape(random: Random, long: number, high: number, tone: 'd' | 'c', turn: number): string {
  const end = (x: number, way: number) => { let out = 0; return Array.from({ length: 8 }, (_, i): Point => { out = out * 0.4 + random() * 4; return [x + way * out, (i / 7 - 0.5) * high]; }); };
  const strip = path([...end(5 - long / 2, -1).reverse(), ...end(long / 2 - 5, 1)]);
  let marks = '';
  for (let i = 0; i < 1 + long / 46; i += 1) { const x = (random() - 0.5) * (long - 16); const y = (random() - 0.7) * high * 0.5; marks += sliver([[x, y], [x + (random() - 0.5) * 6, y + high * 0.2], [x + (random() - 0.5) * 10, Math.min(high / 2, y + high * (0.3 + random() * 0.4))]], 1.2, random, 0.2); }
  const height = heights(random);
  marks += outline(survey(long - 6, high, 2.4, (x, y) => height(x / 24, y / 16) - 0.6 + Math.pow(Math.abs(y / high - 0.5) * 2, 4) * 0.2), 0, 6).replace(/M(-?[\d.]+) ?(-?[\d.]+)/g, (_, x, y) => `M${at2(Number(x) - long / 2 + 3)} ${at2(Number(y) - high / 2)}`);
  let threads = '';
  for (let y = 1.6 - high / 2; y < high / 2 - 1; y += 2.4) threads += `M${at2(4 - long / 2)} ${at2(y)}h${at2(long - 8)}`;
  return `<g transform='rotate(${at2(turn)})'>${by(0.7, 1.5, fill(strip, '#050302', 0.5))}<path d='${strip}' fill='url(#${tone})'/><path d='${threads}' stroke='#0c0a08' stroke-width='.5' opacity='.2'/>${fill(marks, '#110b06', 0.26)}</g>`;
}
/** Along an edge, no longer than `room`. `out` is how far past it a tear is dark: under a sheet's foot there is a line of light, 3px of it, that a tear goes through. */
function edgeMark(what: string, size: number, random: Random, out: number, room: number): string {
  switch (what) {
    case 'thumb': return Array.from({ length: 1 + size }, () => { const half = Math.min(room / 5, 11 + random() * 8 + size * 3); return `<path fill='url(#s)' d='M${at2((random() - 0.5) * (room - half * 2.2) - half)} 0h${at2(half * 2)}v${at2(7 + random() * 4)}h-${at2(half * 2)}z'/>`; }).join('');
    case 'grime': case 'soak': {
      const long = what === 'grime' ? room : Math.min(room, 80 + size * 60); const height = heights(random);
      const ground = survey(long, BAND, 2.4, (x, y) => (height(x / 26, y / 16) - 0.5) * 1.1 + 0.44 - (y / BAND) * 0.72 - Math.pow(Math.abs(x / long - 0.5) * 2, 3) * 0.62);
      const [one, two] = [0, what === 'grime' ? 0.2 : 0.09].map((level) => outline(ground, level, 7));
      return by(-long / 2, 0, what === 'grime' ? fill(one, '#1d1108', 0.2) + fill(two, '#1d1108', 0.26) : `<path d='${one}' fill='${TEA}' fill-opacity='.16' stroke='${TEA}' stroke-opacity='.45'/>${fill(two, TEA, 0.16)}`);
    }
    // A cup stood half off the sheet.
    case 'ring': return `<path d='M-30.6 0A50.4 50.4 0 0 0 ${at2(18 + random() * 6)} 4.6' fill='${TEA}' fill-opacity='.07' stroke='${TEA}' stroke-width='2.6' stroke-opacity='.36'/><path d='M-28 2A51.6 51.6 0 0 0 31.6 0' fill='none' stroke='${TEA}' stroke-opacity='.5'/>`;
    case 'rip': case 'bite': {
      const long = Math.min(room, (what === 'bite' ? 48 : [0, 46, 92, 150][size]) * (0.75 + random() * 0.5)); const deep = what === 'bite' ? BAND - 1 : 6 + size * 1.2;
      const turn = what === 'bite' ? 0.45 : 0.3 + random() * 0.45; const low: Point = [-long / 2 + long * turn, deep];
      const line = [...ragged(random, [-long / 2, -0.5], low, 0.22).slice(0, -1), ...ragged(random, low, [long / 2, -0.5], what === 'bite' ? 0.3 : 0.55)].map(([x, y]): Point => [x, Math.min(BAND - 3.6, y)]);
      return torn(random, line, [[long / 2, -out], [-long / 2, -out]], [0, 1]) + (what === 'rip' ? fill(sliver(ragged(random, [low[0], deep - 1], [low[0] + 13, BAND - 1], 0.4, 2), 1.2, random, 0.7), GAP, 0.8) : '');
    }
    case 'mend': return by(0, -1.4, tape(random, 21, 30, 'c', 90 + (random() - 0.5) * 12));
    case 'duct': return by(0, -0.4, tape(random, Math.min(room, 70 + size * 34 + random() * 36), 22, 'd', (random() - 0.5) * 2));
    default: return '';
  }
}

/** In a corner, with the sheet to the right of it and below. */
function cornerMark(what: string, size: number, random: Random, dye: readonly [string, string]): string {
  switch (what) {
    case 'tape': return by(6.5, 6.5, tape(random, 44 + random() * 8, 18, size > 1 ? 'd' : 'c', -45 + (random() - 0.5) * 10));
    case 'crease': {
      const far = 15 + size * 4 + random() * 6; const line = ragged(random, [far, 0], [0, Math.min(REACH, far * (0.8 + random() * 0.4))], 0.16, 3);
      let light = sliver(line, 1.5, random, 0.8); let dark = sliver(line, 1.1, random, 0.8);
      // Later on it is creased wherever it was held.
      for (let i = 1; i < size * 2; i += 1) {
        const x = 34 + i * 17 + random() * 14; const fold = ragged(random, [x, 0], [x + (random() - 0.5) * 16, BAND - 1 - random() * 4], 0.3, 2);
        light += sliver(fold, 1.4, random, 0.7); dark += sliver(fold, 1, random, 0.7);
      }
      return fill(path([...line, [0, 0]]), '#2a1808', 0.1) + by(0.7, 0.8, fill(light, '#fffdf2', 0.7)) + fill(dark, '#2a1808', 0.48);
    }
    case 'ear': {
      const far = Math.min(REACH, 16 + size * 3 + random() * 5); const tip = 4 + size * 2;
      return `<path d='M${at2(far)} 0L0 ${at2(far)}L0 0z' fill='url(#b)'/>${fill(path([...ragged(random, [tip + 1, -1], [-1, tip], 0.3, 3), [-0.8, -0.8]]), GAP)}${by(0.8, 0.8, fill(sliver([[far, 0], [far * 0.5, far * 0.5], [0, far]], 1.3, random, 0.9), '#fffdf2', 0.6))}`;
    }
    case 'corner': {
      const across = 14 + size * 5 + random() * 8; const down = Math.min(REACH - 2, 13 + size * 5 + random() * 7);
      // Cut across, and never as far in as the corner of what is written.
      const line = ragged(random, [across, -0.5], [-0.5, down], 0.34, 4).map(([x, y]): Point => { const in_ = x + y; return x > 4 && y > 4 && in_ > 26 ? [(x * 26) / in_, (y * 26) / in_] : [x, y]; });
      return torn(random, line, [[-0.8, -0.8]], [0.7, 0.7]);
    }
    case 'soak': {
      const height = heights(random);
      const ground = survey(78, REACH, 2.4, (x, y) => (height(x / 26, y / 26) - 0.5) * 0.9 + 0.5 - Math.min(x, y) / 14 - x / 150 - Math.pow(y / REACH, 6) * 0.5);
      return `<path d='${outline(ground, 0, 7)}' fill='${TEA}' fill-opacity='.17' stroke='${TEA}' stroke-opacity='.45'/>${fill(outline(ground, 0.12, 7), TEA, 0.18)}`;
    }
    case 'blood': return dripped(random, size, dye);
    default: return '';
  }
}

/** Small round drops in the margin of a corner, thicker toward it, and none of them past the edge. */
function dripped(random: Random, size: number, [rim, middle]: readonly [string, string]): string {
  let round = ''; let inner = '';
  for (let i = 0; i < 7 + size * 5; i += 1) {
    const big = i < size + 1 ? 1.8 + random() * (0.6 + size * 0.6) : 0.5 + random() * 0.7; const far = 8 + random() * random() * (46 + size * 14); const near = big + 1 + random() * (BAND - 2 - big * 2);
    const [x, y] = random() < 0.62 ? [Math.min(far, 74), near] : [near * 0.8, Math.min(far, REACH - 3 - random() * 12)]; const turn = random() * 6;
    const edge = (r: number) => path(Array.from({ length: big > 1.2 ? 12 : 6 }, (_, k, all = big > 1.2 ? 12 : 6): Point => { const a = (k / all) * 6.283; const wide = r * (1 + 0.16 * Math.sin(a * 2 + turn) + 0.1 * Math.sin(a * 3 + turn * 2)); return [x + Math.cos(a) * wide, y + Math.sin(a) * wide]; }));
    round += edge(big); if (big > 1.7) inner += edge(big * 0.7);
  }
  return fill(round, rim, 0.84) + fill(inner, middle, 0.6);
}

const CORNERS = new Set(['tape', 'crease', 'ear', 'corner', 'blood']);
const isCorner = (what: string, size: number) => CORNERS.has(what) || (what === 'soak' && size === 3);
/** What may be drawn out along an edge without looking drawn out. */
const LOOSE_SHAPE = new Set(['grime', 'soak', 'rip']);

export interface Landed { readonly at: number; readonly what: string; readonly size: number }

/** Where a corner piece lies in its picture, and which way it is turned. */
const corner = ({ wide, tall }: Nine, which: number, past: number, ink: string) => (ink ? `<g transform='${[`translate(${past} ${past})`, `matrix(-1 0 0 1 ${wide - past} ${past})`, `matrix(1 0 0 -1 ${past} ${tall - past})`, `matrix(-1 0 0 -1 ${wide - past} ${tall - past})`][which]}'>${ink}</g>` : '');

/**
 * One of the ways a sheet is worn. Every mark is on two of them, or three if it is small,
 * never on all: what is torn on one is whole on the next. A corner takes one mark; the next goes round to the next.
 */
export function sheet(marks: readonly Landed[], way: number, ways: number, dye: readonly [string, string], randomFor: (words: string) => Random, piece: Nine = WIDE): string {
  const { across, wide, tall } = piece; const run = across - HANG; const between = wide - across * 2;
  let ink = ''; let over = ''; let turn = way; let edge = way * 3; let drawnOut = way; let ripped: ((mark: string) => string) | null = null;
  marks.forEach(({ what, size }, i) => {
    const random = randomFor(`${way}/${i}/${what}`);
    if (what === 'grime' && size > 1) {
      // Brown with handling all round, on every sheet: thin here, and to the full depth of the margin there.
      ink += `<g transform='translate(${HANG} ${HANG})'>${ring(edging(random, { ...piece, wide: wide - HANG * 2, tall: tall - HANG * 2 }, BAND - 1, 1), '#2a1606', 0.2 + size * 0.05)}</g>`;
      return;
    }
    const mine = (i * 3 + way * 2) % ways;
    if (mine > (size === 1 && what !== 'rip' && what !== 'corner' ? 2 : 1) && !(what === 'mend' && ripped)) return;
    if (isCorner(what, size)) {
      // Tape only across the two corners where it leans the same way: from two sheets side by side it would point like an arrow.
      const one = corner(piece, what === 'tape' ? (way % 2 ? 0 : 3) : (turn += what === 'blood' || what === 'soak' ? 0 : 1) % 4, HANG, cornerMark(what, size, random, dye));
      if (what === 'tape') over += one; else ink += one;
      return;
    }
    if (what === 'thumb') {
      // Down the sides, not so deep, where some sheets begin their words 11px in.
      ink += `<g transform='${way % 2 ? `matrix(0 1 .7 0 ${HANG} ${tall / 2})` : `matrix(0 1 -.7 0 ${wide - HANG} ${tall / 2})`}'>${edgeMark(what, size, random, 0, 60)}</g>`;
      return;
    }
    // Along the top or the foot: beside one of the corners, or drawn out between them.
    const foot = what === 'grime' ? true : what === 'ring' ? false : (edge += 1) % 2 === 0;
    const long = LOOSE_SHAPE.has(what) && (what === 'grime' || (drawnOut += 1) % 3 === 0);
    const half = Math.min(run * 0.38, what === 'mend' ? 16 : what === 'ring' ? 34 : [0, 40, 70, 92][size]);
    const x = long ? wide / 2 + (random() - 0.5) * 30 : what === 'ring' || (edge >> 1) % 2 ? HANG + 26 + half * 0.6 + random() * Math.max(0, run - 32 - half * 1.6) : wide - HANG - 26 - half * 0.6 - random() * Math.max(0, run - 32 - half * 1.6);
    const middle = long ? x : x < wide / 2 ? Math.min(x, across - half) : Math.max(x, wide - across + half);
    const place = (one: string) => `<g transform='${foot ? `matrix(1 0 0 -1 ${at2(middle)} ${tall - HANG})` : `translate(${at2(middle)} ${HANG})`}'>${one}</g>`;
    const drawn = edgeMark(what, size, random, foot ? 3.4 : 0.8, long ? between - 40 : half * 2);
    if (what === 'mend' && ripped) over += ripped(drawn);
    else if (what === 'mend' || what === 'duct') over += place(drawn);
    else ink += place(drawn);
    if (what === 'rip' && !long) ripped = place;
  });
  // Tape is on top of what it holds together, whichever came first.
  return ink + over;
}

/* ------------------------------------------------------ what is rubbed, not torn */
/**
 * All the way round the edge of a thing: a ring from its rim, round at the corners like the
 * thing itself, to a ragged line `deep` px in at most. What hands, ropes and years do to an edge.
 */
function edging(random: Random, { wide, tall }: Nine, deep: number, round: number, at = 0): string {
  const height = heights(random, 0.7); const w = wide - at * 2; const h = tall - at * 2; const inner: Point[] = [];
  const cut = (u: number) => Math.max(0.3, deep * (height(u / 26, 1) * 1.7 - 0.35));
  const side = (long: number, from: number, to: (along: number, down: number) => Point) => { for (let u = 0; u <= long; u += 4) { const near = Math.min(u, long - u); inner.push(to(Math.max(0.6, Math.min(long - 0.6, u)), Math.max(cut(from + u), near < round ? round - Math.sqrt(Math.max(0, round * round - (round - near) ** 2)) + 0.5 : 0))); } };
  side(w, 0, (u, v) => [at + u, at + v]); side(h, w, (u, v) => [at + w - v, at + u]); side(w, w + h, (u, v) => [at + w - u, at + h - v]); side(h, w * 2 + h, (u, v) => [at + v, at + h - u]);
  const r = round; const arc = (x: number, y: number) => `a${r} ${r} 0 0 1 ${x} ${y}`;
  return `M${at + r} ${at}h${at2(w - r * 2)}${arc(r, r)}v${at2(h - r * 2)}${arc(-r, r)}h${at2(r * 2 - w)}${arc(-r, -r)}v${at2(r * 2 - h)}${arc(r, -r)}z${path(inner)}`;
}
const ring = (d: string, colour: string, seen: number) => `<path fill-rule='evenodd' fill='${colour}' opacity='${seen.toFixed(2)}' d='${d}'/>`;
/** From half way on: how far the end has come, 0 to 1. */
export const late = (share: number) => Math.max(0, Math.round(((share - 0.5) / 0.5) * 20) / 20);

/** Rubbed through along an edge from a corner, or from a place on it: widest where a hand comes down, and gone to nothing at both ends. */
function rubbed(random: Random, from: number, to: number, deep: number, middle: number): Point[] {
  const steps = Math.max(5, Math.round((to - from) / 1.8));
  return Array.from({ length: steps + 1 }, (_, i): Point => { const t = i / steps; const near = t < middle ? t / (middle || 1) : (1 - t) / (1 - middle); return [from + (to - from) * t, deep * Math.pow(Math.max(0, near), 0.7) * (0.55 + random() * 0.6)]; });
}
/**
 * THE PAINT ON A BIG BUTTON. Its face stays whole: the black round it is what is rubbed,
 * down to steel, in a thin line at a corner where a hand comes down, and a little longer each
 * time. A border picture takes the place of a border, so it draws the button's own frame first.
 */
export const BUTTON: Nine = { across: 38, down: 20, wide: 88, tall: 48 };
export function button(marks: readonly Landed[], way: number, randomFor: (words: string) => Random): string {
  if (marks.length === 0) return '';
  return `<path d='M1.5 1.5h${BUTTON.wide - 3}v${BUTTON.tall - 3}h-${BUTTON.wide - 3}z' fill='none' stroke='#17100b' stroke-width='3'/>${marks.map(({ what, size }, i) => {
    const random = randomFor(`${way}/${i}/button`); const long = Math.min(37, 9 + size * 6 + random() * 8); const high = Math.min(19, 7 + size * 3 + random() * 4);
    // Round the corner: out along the top, back along the inside of it, and down the side.
    const round = (along: number, down: number, deep: number) => path([[0, 0], [along, 0], ...rubbed(random, deep, along, deep, 0.05).reverse(), ...rubbed(random, deep, down, deep * 0.9, 0.05).map(([y, x]): Point => [x, y]), [0, down]]);
    return corner(BUTTON, [0, 3, 1, 2][(i + way) % 4], 0, fill(round(long, high, 2.4), what === 'rust' ? '#8a5433' : '#8f887b', 0.9) + fill(round(long * 0.6, high * 0.55, 1.1), what === 'rust' ? '#b9805a' : '#cfc6b3', 0.75));
  }).join('')}`;
}

/** A leather door plate: its dye rubbed off along the edges. Never at its corners, which are round. */
export const HIDE: Nine = { across: 82, down: 40, wide: 200, tall: 100 };
export function hide(marks: readonly Landed[], way: number, share: number, randomFor: (words: string) => Random, round = 7): string {
  const end = late(share); const random = randomFor(`${way}/hide`);
  const all = end ? ring(edging(random, HIDE, 6 + end * 11, round), '#a87c50', 0.3 + end * 0.32) + ring(edging(random, HIDE, 3 + end * 6, round), '#d3ab7c', 0.2 + end * 0.3) : '';
  return all + marks.map(({ what, size }, i) => {
    if (what === 'tape' && (i + way) % 2) return '';
    const random = randomFor(`${way}/${i}/hide`); const half = Math.min(28, 10 + size * 8); const x = 22 + half + random() * Math.max(0, 58 - half * 2);
    return corner(HIDE, (i + way * 2) % 4, 0, fill(path([...rubbed(random, x - half, x + half, 2.6 + size, 0.5), [x + half, 0], [x - half, 0]]), '#a87c50', 0.55) + fill(path([...rubbed(random, x - half * 0.7, x + half * 0.6, 1.2 + size * 0.5, 0.4), [x, 0]]), '#d3ab7c', 0.45));
  }).join('');
}

/** How far along it all is, for what only dulls: in tenths, so it changes often and by a little. */
const tenths = (share: number) => Math.round(share * 10) / 10;

/** The wooden frame of a chalkboard, `thick` px of it: knocks where the varnish is gone, and chalk dust that has settled along the foot of the slate. */
export const FRAME: Nine = { across: 110, down: 40, wide: 280, tall: 100 };
export function frame(share: number, thick: number, randomFor: (words: string) => Random): string {
  const much = tenths(share); if (much === 0) return '';
  const random = randomFor(`frame/${thick}`); const { wide, tall } = FRAME;
  let ink = `<path d='M${thick} ${tall - thick - 12}h${wide - thick * 2}v12h-${wide - thick * 2}z' fill='url(#k)'/>`;
  for (let i = 0; i < 8; i += 1) {
    // Every one is thought up, so the ones that have landed stay where they are.
    const x = 17 + random() * 76; const which = random() < 0.62 ? 2 + (i % 2) : i % 2; const long = 5 + random() * 11;
    const one = path([...rubbed(random, x - long, x + long, Math.min(thick * 0.55, 2.5 + random() * 4), 0.3 + random() * 0.4), [x + long, 0], [x - long, 0]]);
    if (i < much * 8) ink += corner(FRAME, which, 0, by(0.6, 1, fill(one, '#1c0f06', 0.6)) + fill(one, '#b58b5a', 0.8));
  }
  const knock = path([...rubbed(random, 0, 13, 5, 0.1), [0, 0]]);
  const end = late(share);
  // At the end the varnish is off all along it, and years of chalk stand in the corners of the slate.
  if (end) ink = [1, 0.7, 0.4].map((part) => ring(edging(random, FRAME, end * 17 * part, 1, thick), '#dcd8c8', 0.03 + end * 0.05)).join('') + ink + ring(edging(random, FRAME, end * thick * 0.95, 2), '#c79f6c', 0.25 + end * 0.45) + ring(edging(random, FRAME, end * thick * 0.6, 2), '#241408', 0.3 + end * 0.3);
  return ink + [3, 1].filter((_, i) => much > (i + 1) * 0.3).map((which) => corner(FRAME, which, 0, fill(knock, '#b58b5a', 0.7))).join('');
}
export const CHALK = (share: number) => `<linearGradient id='k' x2='0' y2='1'><stop stop-color='#e8e4d6' stop-opacity='0'/><stop offset='1' stop-color='#e8e4d6' stop-opacity='${(tenths(share) * 0.3).toFixed(2)}'/></linearGradient>`;

/** Painted steel, rusted in from its edges. Later on only: until then it holds. */
export const STEEL: Nine = { across: 90, down: 60, wide: 240, tall: 180 };
export function steel(share: number, randomFor: (words: string) => Random): string {
  const end = late(share); if (!end) return ''; const random = randomFor('steel');
  return ring(edging(random, STEEL, 4 + end * 13, 4), '#6e3517', 0.35 + end * 0.45) + ring(edging(random, STEEL, 2 + end * 7, 4), '#2a1208', 0.3 + end * 0.3) + ring(edging(random, STEEL, end * 9, 4), '#a35a2c', 0.2 + end * 0.2);
}

/** A brass plate gone dull along its edges, where nobody's hand keeps it bright. */
export const BRASS: Nine = { across: 60, down: 24, wide: 200, tall: 72 };
export function brass(share: number, randomFor: (words: string) => Random): string {
  const end = late(share);
  return tenths(share) === 0 ? '' : (end ? [1, 0.66, 0.36].map((part, i) => ring(edging(randomFor(`brass/${i}`), BRASS, (5 + end * 12) * part, 2), '#2c1d08', 0.08 + end * 0.12)).join('') : '') + [0, 3].map((which) => corner(BRASS, which, 0, `<path d='M0 0h${BRASS.wide}v11H0z' fill='url(#g)'/><path d='M0 0h11v${BRASS.tall}H0z' fill='url(#h)'/>`)).join('');
}
export const TARNISH = (share: number) => [['g', "x2='0' y2='1'"], ['h', "x2='1' y2='0'"]].map(([id, way]) => `<linearGradient id='${id}' ${way}><stop stop-color='#2f2208' stop-opacity='${(tenths(share) * 0.62).toFixed(2)}'/><stop offset='1' stop-color='#2f2208' stop-opacity='0'/></linearGradient>`).join('');

/** A name tag with its finish gone at a corner, inside the round of it, at the foot where it is taken hold of. */
export const TAG: Nine = { across: 28, down: 28, wide: 80, tall: 80 };
export function tag(share: number, way: number): string {
  const much = tenths(share); if (much < 0.2) return '';
  const arc = (r: number, thick: number, seen: number, from: number) => `<path d='M2.5 ${from + r}A${r} ${r} 0 0 1 ${from * 0.6 + r} 2.5' fill='none' stroke='#cbbd9d' stroke-width='${thick}' stroke-linecap='round' opacity='${(seen * much).toFixed(2)}'/>`;
  return (way % 2 ? [3, 2] : [2, 3]).slice(0, much > 0.6 && way < 2 ? 2 : 1).map((which, i) => corner(TAG, which, 0, arc(17.5, 2.6 - i, 0.36, 5 - i * 3) + arc(17.5, 1, 0.5, 2))).join('');
}

/** A card in a frame of its own, or bound along one side: thumbed and soft at the corners, inside the frame. */
export const CARD: Nine = { across: 100, down: 34, wide: 320, tall: 118 };
export function card(marks: readonly Landed[], randomFor: (words: string) => Random): string {
  let bent = 0;
  return marks.filter(({ what, size }) => what === 'grime' || (what === 'thumb' && size < 3) || what === 'crease').map(({ what, size }, i) => {
    const random = randomFor(`card/${i}`);
    if (what === 'crease') return corner(CARD, [3, 0, 1][(bent += 1) - 1], 0, cornerMark('crease', 1, random, ['', '']));
    return what === 'grime' ? `<g transform='matrix(1 0 0 -1 ${CARD.wide / 2} ${CARD.tall})'>${edgeMark(what, size, random, 0, 116)}</g>` : `<g transform='matrix(0 1 ${size > 1 ? `.7 0 0` : `-.7 0 ${CARD.wide}`} ${CARD.tall / 2})'>${edgeMark(what, size, random, 0, 48)}</g>`;
  }).join('');
}
