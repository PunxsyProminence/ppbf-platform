import { bled, by, type Drawing, fill, flaked, type Stuff, taped } from './draw';
import { heights, outline, path, type Random, sliver, survey } from './field';

/**
 * WHAT A SHEET PICKS UP, AND A BUTTON. All of it stays in the margin: a mark on paper is
 * drawn from the edge, and goes no more than BAND in, where no word of a sheet begins; it
 * may hang over the edge, as tape does. The edge lies along y = 0, the sheet below it.
 */
export const BAND = 12;
/** How far a sheet's picture reaches out past the sheet. */
export const HANG = 20;
type Point = [number, number];
const GAP = '#120b07';
const TEA = '#5a3512';

/** The shades every sheet's picture has in it once. */
export const PAPER_SHADES = `<radialGradient id='s'><stop stop-color='#2a1808' stop-opacity='.42'/><stop offset='.5' stop-color='#2a1808' stop-opacity='.2'/><stop offset='1' stop-color='#2a1808' stop-opacity='0'/></radialGradient>`
  + `<linearGradient id='b' x1='1' y1='1' x2='0' y2='0'><stop offset='.42' stop-color='#1c0f05' stop-opacity='.46'/><stop offset='.56' stop-color='#fffbea' stop-opacity='.5'/><stop offset='.8' stop-color='#3b2510' stop-opacity='.2'/><stop offset='1' stop-color='#1c0f05' stop-opacity='.5'/></linearGradient>`
  + `<clipPath id='i'><path d='M-600 0H600V${BAND + 1}H-600z'/></clipPath><clipPath id='q'><path d='M0 0H600V${BAND + 1}H40L${BAND + 1} 40V600H0z'/></clipPath>`;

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
function torn(random: Random, line: Point[], round: Point[], into: Point): string {
  const edge = round.map(([x, y]): Point => [into[0] ? 0.4 : x, into[1] ? 0.4 : y]);
  const fibre = line.map(([x, y], i): Point => { const wide = i === 0 || i === line.length - 1 ? 0 : 0.8 + random() * 2.6; return [x + into[0] * wide, y + into[1] * wide]; });
  const shade = fibre.map(([x, y]): Point => [x + into[0] * 1.6, y + into[1] * 1.6]);
  return fill(path([...shade, ...edge]), '#3b2412', 0.3) + fill(path([...fibre, ...edge]), '#f3e8cf') + fill(path([...fibre, ...line.slice().reverse()]), '#a88f66', 0.3) + fill(path([...line, ...round]), GAP);
}

/** Along an edge. `out` is how far past it a tear is dark: under a sheet's foot there is a line of light, 3px of it, that a tear goes through. */
function edgeMark(what: string, size: number, random: Random, out: number): string {
  switch (what) {
    case 'thumb': return `<g clip-path='url(#i)'>${Array.from({ length: 2 + size }, () => `<ellipse cx='${((random() - 0.5) * 30 * size).toFixed(0)}' cy='${(random() * 4).toFixed(1)}' rx='${(11 + random() * 8 + size * 3).toFixed(0)}' ry='${(6 + random() * 3.5).toFixed(1)}' fill='url(#s)'/>`).join('')}</g>`;
    case 'grime': case 'soak': {
      const long = what === 'grime' ? 380 : 90 + size * 70; const height = heights(random);
      const ground = survey(long, BAND + 1, 1.8, (x, y) => (height(x / 26, y / 16) - 0.5) * 1.1 + 0.5 - (y / BAND) * 0.72 - Math.pow(Math.abs(x / long - 0.5) * 2, 3) * 0.62);
      const levels = what === 'grime' ? [0, 0.1, 0.2, 0.32] : [0, 0.05, 0.2];
      return by(-long / 2, 0, `<g clip-path='url(#i)'><g transform='translate(0 -2)'>${levels.map((level, i) => { const d = outline(ground, level, 7); return d && `<path d='${d}' fill='${what === 'grime' ? '#1d1108' : TEA}' fill-opacity='${what === 'grime' ? 0.15 : 0.14}'${what === 'soak' && i === 0 ? ` stroke='${TEA}' stroke-opacity='.5'` : ''}/>`; }).join('')}</g></g>`);
    }
    case 'ring': {
      // A cup stood half off the sheet.
      const cup = (r: number, wide: number, seen: number, dash: string) => `<circle cy='${-40}' r='${r}' fill='none' stroke='${TEA}' stroke-width='${wide}' stroke-opacity='${seen}' stroke-dasharray='${dash}'/>`;
      return `<g clip-path='url(#i)'><circle cy='-40' r='50' fill='${TEA}' opacity='.07'/>${cup(50.2, 2.6, 0.36, '96 5 74 150')}${cup(51.4, 0.9, 0.55, '88 14 60 170')}${cup(47.6, 1.3, 0.22, '110 26 40 160')}</g>`;
    }
    case 'rip': case 'bite': {
      const long = what === 'bite' ? 48 : [0, 46, 92, 150][size]; const deep = what === 'bite' ? BAND - 1 : 6 + size * 1.2;
      const turn = what === 'bite' ? 0.45 : 0.72;
      const line = [...ragged(random, [-long / 2, -0.5], [-long / 2 + long * turn, deep], 0.22).slice(0, -1), ...ragged(random, [-long / 2 + long * turn, deep], [long / 2, -0.5], what === 'bite' ? 0.3 : 0.55, 3)]
        .map(([x, y]): Point => [x, Math.min(BAND - 2.6, y)]);
      const on = sliver(ragged(random, [-long / 2 + long * turn, deep - 1], [-long / 2 + long * turn + 13, BAND - 1], 0.4, 2), 1.2, random, 0.7);
      return torn(random, line, [[long / 2, -out], [-long / 2, -out]], [0, 1]) + (what === 'rip' ? by(0, 0.8, fill(on, '#f3e8cf', 0.8)) + fill(on, GAP, 0.8) : '');
    }
    case 'mend': return centred(taped(random, 24, 30, 'cloth', 90 + (random() - 0.5) * 12, 1.2), 0, -0.8);
    case 'duct': return centred(taped(random, 86 + size * 46, 22, 'duct', (random() - 0.5) * 2, 1.2), 0, -0.4);
    default: return '';
  }
}
const centred = ({ wide, tall, ink }: Drawing, x: number, y: number) => by(x - wide / 2, y - tall / 2, ink);

/** In a corner, with the sheet to the right of it and below. */
function cornerMark(what: string, size: number, random: Random, dye: readonly [string, string]): string {
  switch (what) {
    case 'tape': return centred(taped(random, 66, 20, size > 1 ? 'duct' : 'cloth', -45 + (random() - 0.5) * 12, 1.4), 2, 2);
    case 'crease': {
      const far = 17 + size * 4; const line = ragged(random, [far, 0], [0, far * (0.8 + random() * 0.4)], 0.16, 3);
      let ink = fill(path([...line, [0, 0]]), '#2a1808', 0.1) + by(0.7, 0.8, fill(sliver(line, 1.5, random, 0.8), '#fffdf2', 0.75)) + fill(sliver(line, 1.1, random, 0.8), '#2a1808', 0.5);
      // Later on it is creased wherever it was held.
      for (let i = 1; i < size * 2; i += 1) {
        const x = 34 + i * 17 + random() * 14; const fold = ragged(random, [x, 0], [x + (random() - 0.5) * 16, BAND - 1 - random() * 4], 0.3, 2);
        ink += by(0.7, 0.3, fill(sliver(fold, 1.4, random, 0.7), '#fffdf2', 0.6)) + fill(sliver(fold, 1, random, 0.7), '#2a1808', 0.42);
      }
      return ink;
    }
    case 'ear': {
      const far = 18 + size * 3; const tip = 4 + size * 2;
      return `<path d='M-3 ${far + 5}L-5 -5L${far + 5} -3L${far} 0L0 ${far}z' fill='#050302' opacity='.38'/><path d='M${far} 0L0 ${far}L0 0z' fill='url(#b)'/>${fill(path([...ragged(random, [tip + 1, -1], [-1, tip], 0.3, 3), [-0.8, -0.8]]), GAP)}`
        + by(0.8, 0.8, fill(sliver([[far, 0], [far * 0.5, far * 0.5], [0, far]], 1.3, random, 0.9), '#fffdf2', 0.6));
    }
    case 'corner': {
      const across = 17 + size * 6 + random() * 5; const down = 16 + size * 5 + random() * 6;
      return torn(random, ragged(random, [across, -0.5], [-0.5, down], 0.34, 4), [[-0.8, -0.8]], [0.7, 0.7]);
    }
    case 'soak': {
      const height = heights(random);
      const ground = survey(130, 110, 2, (x, y) => (height(x / 26, y / 26) - 0.5) * 0.9 + 0.62 - Math.min(x, y) / 14 - Math.max(x, y) / 150);
      return `<g clip-path='url(#q)'>${[0, 0.07, 0.24].map((level, i) => { const d = outline(ground, level, 7); return d && `<path d='${d}' fill='${TEA}' fill-opacity='.15'${i === 0 ? ` stroke='${TEA}' stroke-opacity='.5'` : ''}/>`; }).join('')}</g>`;
    }
    case 'blood': return `<g clip-path='url(#q)'>${by(-6, -2, bled(random, 70 + size * 20, 17, 2 + size, 1.5 + size * 0.9, false, dye))}${by(-3, 12, bled(random, 17, 46, 1 + size, 1.6, false, dye))}</g>`;
    default: return '';
  }
}

const CORNERS = new Set(['tape', 'crease', 'ear', 'corner', 'blood']);
const isCorner = (what: string, size: number) => CORNERS.has(what) || (what === 'soak' && size === 3);

/** Too long for the short side of a small sheet. */
const long = (what: string, size: number) => what === 'duct' || what === 'soak' || (what === 'rip' && size > 1);

export interface Landed { readonly at: number; readonly what: string; readonly size: number }

/**
 * One of the ways a sheet is worn. Every mark is on two or three of them, never on all, so
 * sheets beside each other are not copies. A corner takes one mark; the next goes round to the next.
 */
export function sheet(marks: readonly Landed[], way: number, ways: number, dye: readonly [string, string], randomFor: (words: string) => Random): string {
  let ink = ''; let over = ''; let corner = way; let ripped: readonly [string, number] | null = null; let edge = 0;
  marks.forEach(({ what, size }, i) => {
    const random = randomFor(`${way}/${i}/${what}`);
    const mine = (i * 2 + way * 3) % ways;
    if (mine > (isCorner(what, size) ? 1 : 2) && !(what === 'mend' && ripped)) return;
    if (isCorner(what, size)) {
      // Tape only across the two corners where it leans the same way: from two sheets side by side it would point like an arrow.
      if (what === 'tape' && corner % 2 !== 0) corner += 1; // [0, 3] below, by turns
      const at = [["0' y='0", 'translate(20 20)'], ["100%' y='0", 'matrix(-1 0 0 1 -20 20)'], ["0' y='100%", 'matrix(1 0 0 -1 20 -20)'], ["100%' y='100%", 'matrix(-1 0 0 -1 -20 -20)']][what === 'tape' ? (corner % 4 < 2 ? 0 : 3) : (corner += what === 'blood' || what === 'soak' ? 0 : 1) % 4];
      const one = `<svg x='${at[0]}' overflow='visible'><g transform='${at[1]}'>${cornerMark(what, size, random, dye)}</g></svg>`;
      if (what === 'tape') over += one; else ink += one;
      return;
    }
    // Not so deep at the sides, where some sheets begin their words 11px in. Which edge: the bottom for dirt, the top for a cup, the rest go round.
    let side = what === 'grime' ? 'bottom' : what === 'ring' ? 'top' : what === 'thumb' ? ['right', 'left', 'bottom'][(size + way) % 3] : (long(what, size) ? ['top', 'bottom'] : ['top', 'right', 'bottom', 'left'])[(way + (edge += 1)) % (long(what, size) ? 2 : 4)];
    let along = what === 'grime' ? 30 + random() * 40 : 24 + random() * 52;
    if (what === 'mend' && ripped) [side, along] = ripped;
    if (what === 'rip') ripped = [side, along];
    const at = { top: [`${along.toFixed(0)}%' y='0`, 'translate(0 20)'], bottom: [`${along.toFixed(0)}%' y='100%`, 'matrix(1 0 0 -1 0 -20)'], left: [`0' y='${along.toFixed(0)}%`, 'matrix(0 1 .7 0 20 0)'], right: [`100%' y='${along.toFixed(0)}%`, 'matrix(0 1 -.7 0 -20 0)'] }[side]!;
    const one = `<svg x='${at[0]}' overflow='visible'><g transform='${at[1]}'>${edgeMark(what, size, random, side === 'bottom' ? 3.4 : 0.8)}</g></svg>`;
    if (what === 'mend' || what === 'duct') over += one; else ink += one;
  });
  // Tape is on top of what it holds together, whichever came first.
  return ink + over;
}

/** The paint on a big button: off at its corners and along its edges, where hands and rings hit it, never as far in as its word. */
const STEEL: Stuff = { kind: 'steel', lip: '#f0e4cc', under: '#8d877b', deep: '#3a2a1e' };
const RUST: Stuff = { kind: 'steel', lip: '#d8a883', under: '#7a4524', deep: '#2e150a' };
export function button(marks: readonly Landed[], way: number, randomFor: (words: string) => Random): string {
  let ink = '';
  const chip = (random: Random, stuff: Stuff, wide: number, tall: number, lean: (x: number, y: number) => number) => flaked(random, wide, tall, stuff, lean, { rough: 17, step: 1.2, deep: 0.13, dark: 0, seen: 1, thin: true });
  marks.forEach(({ what, size }, i) => {
    const random = randomFor(`${way}/${i}/button`); const stuff = what === 'rust' ? RUST : STEEL;
    // One corner more each time, and later the edges between.
    const at = [["0' y='0", ''], ["100%' y='100%", 'scale(-1 -1)'], ["100%' y='0", 'scale(-1 1)'], ["0' y='100%", 'scale(1 -1)']][(i + way) % 4];
    const wide = 20 + size * 5;
    ink += `<svg x='${at[0]}' overflow='visible'><g transform='${at[1]}'>${chip(random, stuff, wide, 10, (x, y) => 0.3 - x * 0.5 - y * 0.34)}${chip(random, stuff, 9, 20 + size * 2, (x, y) => 0.26 - y * 0.5 - x * 0.36)}</g></svg>`;
    for (let k = 1; k < size; k += 1) {
      const along = 16 + random() * 68; const foot = random() < 0.6; const long = 14 + size * 4 + random() * 10;
      ink += `<svg x='${along.toFixed(0)}%' y='${foot ? '100%' : 0}' overflow='visible'><g transform='${foot ? 'scale(1 -1)' : ''}translate(${(-long / 2).toFixed(0)} 0)'>${chip(random, stuff, long, 8, (x, y) => 0.17 - Math.pow((x - 0.5) * 2, 2) * 0.34 - y * 0.24)}</g></svg>`;
    }
  });
  return ink;
}

/** A leather door plate or a pad: its dye rubbed off along the edges, and tape where a seam went. Never at its corners, which are round. */
const HIDE: Stuff = { kind: 'steel', lip: '#c79a68', under: '#8c6540', deep: '#2a1508' };
export function board(marks: readonly Landed[], way: number, randomFor: (words: string) => Random): string {
  return marks.map(({ what, size }, i) => {
    if ((i + way) % 2) return '';
    const random = randomFor(`${way}/${i}/board`); const foot = (i + way) % 4 < 2; const long = 40 + size * 34;
    const ink = what === 'tape' ? centred(taped(random, 24, 26 + size * 6, 'duct', 90 + (random() - 0.5) * 12, 1.2), 0, 2)
      : by(-long / 2, 0, flaked(random, long, 9, HIDE, (x, y) => 0.12 + size * 0.03 - Math.pow((x - 0.5) * 2, 4) * 0.5 - y * 0.26, { rough: 15, step: 1.3, deep: 0.16, dark: 0.1, seen: 0.9, thin: true }));
    return `<svg x='${(16 + random() * 68).toFixed(0)}%' y='${foot ? '100%' : 0}' overflow='visible'><g transform='${foot ? 'matrix(1 0 0 -1 0 -14)' : 'translate(0 14)'}'>${ink}</g></svg>`;
  }).join('');
}
