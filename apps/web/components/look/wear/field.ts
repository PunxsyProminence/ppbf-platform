/**
 * THE SHAPES WEAR IS MADE OF. Paint does not flake in circles, and a crack is not a
 * lightning bolt: every outline here is cut out of layered noise, the way a map cuts a
 * coastline out of heights. It is the same every time for the same words, so a mark
 * stays where it landed.
 */
export type Random = () => number;

/** The same run of numbers every time for the same words. */
export function randomOf(words: string): Random {
  let seed = 2166136261;
  for (let i = 0; i < words.length; i += 1) seed = Math.imul(seed ^ words.charCodeAt(i), 16777619);
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const lattice = Float32Array.from({ length: 4096 }, randomOf('lattice'));
/** Heights between 0 and 1, rough at every size: the more `rough`, the more the small ones count. They come round again every `round` steps, so a tile of them has no seam. */
export function heights(random: Random, rough = 0.54, round = 8): (x: number, y: number) => number {
  // One field of numbers for all of them; each begins somewhere else in it.
  const at = Math.floor(random() * 4096); const whole = 1 + rough + rough * rough + rough * rough * rough;
  return (x, y) => {
    let sum = 0; let share = 1;
    for (let size = 1; size < 16; size *= 2) {
      const px = x * size; const py = y * size; const mask = round * size - 1; const salt = size * 57 + at;
      const left = Math.floor(px); const top = Math.floor(py);
      let across = px - left; let down = py - top;
      across *= across * (3 - 2 * across); down *= down * (3 - 2 * down);
      const row = (top & mask) * 67 + salt; const below = ((top + 1) & mask) * 67 + salt;
      const one = (left & mask) * 129; const other = ((left + 1) & mask) * 129;
      const a = lattice[(row ^ one) & 4095]; const b = lattice[(row ^ other) & 4095];
      const c = lattice[(below ^ one) & 4095]; const d = lattice[(below ^ other) & 4095];
      const high = a + (b - a) * across;
      sum += (high + (c + (d - c) * across - high) * down) * share;
      share *= rough;
    }
    return sum / whole;
  };
}

/** Tenths, as short as they can be written. Most steps are small, and those are written once. */
const written = (tenths: number) => String(tenths / 10).replace(/^(-?)0\./, '$1.');
const STEPS = Array.from({ length: 801 }, (_, i) => written(i - 400));
const short = (tenths: number) => STEPS[tenths + 400] ?? written(tenths);
/** Steps of a path, each from the one before. */
export function path(points: readonly (readonly [number, number])[], open = false): string {
  let atX = 0; let atY = 0; let steps = '';
  for (let i = 0; i < points.length; i += 1) {
    const byX = Math.round(points[i][0] * 10) - atX; const byY = Math.round(points[i][1] * 10) - atY;
    atX += byX; atY += byY;
    steps += (i === 0 ? 'M' : i === 1 ? 'l' : byX < 0 ? '' : ' ') + short(byX) + (byY < 0 ? '' : ' ') + short(byY);
  }
  return open ? steps : `${steps}z`;
}

/** Heights read off once on a grid of `step`, to be cut at as many levels as a mark needs. */
export interface Ground { readonly wide: number; readonly rows: number; readonly step: number; readonly grid: Float32Array }
export function survey(width: number, height: number, step: number, over: (x: number, y: number) => number): Ground {
  const columns = Math.ceil(width / step) + 1; const rows = Math.ceil(height / step) + 1; const wide = columns + 2;
  const grid = new Float32Array(wide * (rows + 2)).fill(-9);
  for (let j = 0; j < rows; j += 1) for (let i = 0; i < columns; i += 1) grid[(j + 1) * wide + i + 1] = over(i * step, j * step);
  return { wide, rows, step, grid };
}

/** The outline of everywhere the ground is over `level`, islands and holes with it. Whatever is smaller than `least` points is dust, and left out. */
export function outline({ wide, rows, step, grid }: Ground, level = 0, least = 5): string {
  // Each side of a cell that the line crosses, from where it comes in to where it goes out.
  const next = new Int32Array(grid.length * 2).fill(-1);
  const x = new Float32Array(next.length); const y = new Float32Array(next.length);
  const starts: number[] = [];
  const between = (from: number, to: number) => (from < -8 ? 0.96 : to < -8 ? 0.04 : Math.min(0.96, Math.max(0.04, (from - level) / (from - to))));
  const place = (cell: number, side: number): number => {
    const i = cell % wide; const j = (cell - i) / wide;
    const at = side === 0 ? cell * 2 : side === 1 ? (cell + 1) * 2 + 1 : side === 2 ? (cell + wide) * 2 : cell * 2 + 1;
    const lying = side % 2 === 0;
    const first = side === 1 ? cell + 1 : side === 2 ? cell + wide : cell; const part = between(grid[first], grid[lying ? first + 1 : first + wide]);
    x[at] = (i - 1 + (lying ? part : side === 1 ? 1 : 0)) * step; y[at] = (j - 1 + (lying ? (side === 2 ? 1 : 0) : part)) * step;
    return at;
  };
  for (let j = 0; j < rows + 1; j += 1) {
    for (let cell = j * wide; cell < (j + 1) * wide - 1; cell += 1) {
      const kind = (grid[cell] > level ? 1 : 0) | (grid[cell + 1] > level ? 2 : 0) | (grid[cell + wide + 1] > level ? 4 : 0) | (grid[cell + wide] > level ? 8 : 0);
      if (kind === 0 || kind === 15) continue;
      for (let s = 0; s < 4; s += 1) {
        if ((kind & (1 << s)) || !(kind & (1 << ((s + 1) & 3)))) continue;
        let leave = (s + 1) & 3;
        while (!(kind & (1 << leave)) || (kind & (1 << ((leave + 1) & 3)))) leave = (leave + 1) & 3;
        const from = place(cell, s);
        next[from] = place(cell, leave); starts.push(from);
      }
    }
  }
  let drawn = '';
  for (const start of starts) {
    if (next[start] < 0) continue;
    const loop: (readonly [number, number])[] = [];
    for (let at = start; next[at] >= 0;) { loop.push([x[at], y[at]]); const to = next[at]; next[at] = -1; at = to; }
    if (loop.length >= least) drawn += path(loop);
  }
  return drawn;
}

/** A thin thing with a thick middle and two points: a scratch, a thread, one arm of a crack. `along` is its spine. */
export function sliver(along: readonly (readonly [number, number])[], thick: number, random: Random, blunt = 0): string {
  const last = along.length - 1;
  const sides = along.map(([x, y], i) => {
    const [ax, ay] = along[Math.max(0, i - 1)]; const [bx, by] = along[Math.min(last, i + 1)];
    const long = Math.hypot(bx - ax, by - ay) || 1;
    const part = i / Math.max(1, last);
    const half = (thick / 2) * Math.max(i === 0 ? blunt : 0, Math.min(1, (1 - part) * 1.6 + 0.05) * Math.min(1, part * 6 + blunt)) * (0.65 + random() * 0.7);
    return [x, y, (-(by - ay) / long) * half, ((bx - ax) / long) * half] as const;
  });
  return path([...sides.map(([x, y, nx, ny]) => [x + nx, y + ny] as const), ...[...sides].reverse().map(([x, y, nx, ny]) => [x - nx, y - ny] as const)]);
}
