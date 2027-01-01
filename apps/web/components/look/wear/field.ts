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

/** A square of heights that comes round again at its edges: `ROUND` steps wide, `FINE` readings to a step. Worked out once, and every mark reads from somewhere else in it. */
const ROUND = 8;
const FINE = 8;
const SIDE = ROUND * FINE;
const smooth = (t: number) => t * t * (3 - 2 * t);
let sizes: Float32Array[] | null = null;
/** The square at four sizes, each twice as fine as the one before, so that how much the small ones count can be said later. */
function octaves(): Float32Array[] {
  if (sizes) return sizes;
  const random = randomOf('lattice');
  sizes = [1, 2, 4, 8].map((times) => {
    const across = ROUND * times; const each = SIDE / across; const mask = across - 1;
    const corner = Float32Array.from({ length: across * across }, random);
    const part = Float32Array.from({ length: each }, (_, i) => smooth(i / each));
    const all = new Float32Array(SIDE * SIDE);
    for (let j = 0; j < SIDE; j += 1) {
      const row = Math.floor(j / each); const down = part[j % each]; const top = row * across; const below = ((row + 1) & mask) * across;
      for (let i = 0; i < SIDE; i += 1) {
        const left = Math.floor(i / each); const right = (left + 1) & mask; const over = part[i % each];
        const high = corner[top + left] + (corner[top + right] - corner[top + left]) * over;
        const low = corner[below + left] + (corner[below + right] - corner[below + left]) * over;
        all[j * SIDE + i] = high + (low - high) * down;
      }
    }
    return all;
  });
  return sizes;
}
const mixed = new Map<number, Float32Array>();
/** Heights between 0 and 1, rough at every size: the more `rough`, the more the small ones count. They come round again every 8 steps, so a tile of them has no seam. */
export function heights(random: Random, rough = 0.54): (x: number, y: number) => number {
  let all = mixed.get(rough);
  if (!all) {
    const [one, two, three, four] = octaves(); const whole = 1 + rough + rough ** 2 + rough ** 3;
    all = one.map((high, i) => (high + two[i] * rough + three[i] * rough ** 2 + four[i] * rough ** 3) / whole);
    mixed.set(rough, all);
  }
  const from = all; const startX = random() * SIDE + SIDE * 64; const startY = random() * SIDE + SIDE * 64; const mask = SIDE - 1;
  return (x, y) => {
    const px = x * FINE + startX; const py = y * FINE + startY;
    const left = px | 0; const top = py | 0; const over = px - left;
    const row = (top & mask) * SIDE; const below = ((top + 1) & mask) * SIDE; const i = left & mask; const next = (left + 1) & mask;
    const high = from[row + i] + (from[row + next] - from[row + i]) * over;
    return high + (from[below + i] + (from[below + next] - from[below + i]) * over - high) * (py - top);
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

/** Heights read off once on a grid of `step`, to be cut at as many levels as a mark needs. ONE AT A TIME: the grid is the same piece of memory for all of them, and holds until the next survey. */
export interface Ground { readonly wide: number; readonly rows: number; readonly step: number }
let grid = new Float32Array(0);
export function survey(width: number, height: number, step: number, over: (x: number, y: number) => number): Ground {
  const columns = Math.ceil(width / step) + 1; const rows = Math.ceil(height / step) + 1; const wide = columns + 2; const size = wide * (rows + 2);
  if (grid.length < size) grid = new Float32Array(size);
  grid.fill(-9, 0, size);
  for (let j = 0; j < rows; j += 1) for (let i = 0; i < columns; i += 1) grid[(j + 1) * wide + i + 1] = over(i * step, j * step);
  return { wide, rows, step };
}

/** Room to work in, kept from one outline to the next: a wall is hundreds of them. `next` is -1 wherever no line is being followed. */
let next = new Int32Array(0); let placeX = new Int32Array(0); let placeY = new Int32Array(0);
/** The outline of everywhere the ground is over `level`, islands and holes with it. Whatever is smaller than `least` points is dust, and left out. */
export function outline({ wide, rows, step }: Ground, level = 0, least = 5): string {
  if (next.length < grid.length * 2) { next = new Int32Array(grid.length * 2).fill(-1); placeX = new Int32Array(next.length); placeY = new Int32Array(next.length); }
  // Each side of a cell that the line crosses, from where it comes in to where it goes out, in tenths.
  const starts: number[] = []; const tenth = step * 10;
  const place = (cell: number, side: number): number => {
    const at = side === 0 ? cell * 2 : side === 1 ? (cell + 1) * 2 + 1 : side === 2 ? (cell + wide) * 2 : cell * 2 + 1;
    const first = at >> 1; const lying = (at & 1) === 0; const from = grid[first]; const to = grid[lying ? first + 1 : first + wide];
    const part = from < -8 ? 0.96 : to < -8 ? 0.04 : Math.min(0.96, Math.max(0.04, (from - level) / (from - to)));
    const i = first % wide; const j = (first - i) / wide;
    placeX[at] = Math.round((i - 1 + (lying ? part : 0)) * tenth); placeY[at] = Math.round((j - 1 + (lying ? 0 : part)) * tenth);
    return at;
  };
  for (let j = 0; j < rows + 1; j += 1) {
    const end = (j + 1) * wide - 1;
    let left = (grid[j * wide] > level ? 1 : 0) | (grid[(j + 1) * wide] > level ? 8 : 0);
    for (let cell = j * wide; cell < end; cell += 1) {
      const right = (grid[cell + 1] > level ? 2 : 0) | (grid[cell + wide + 1] > level ? 4 : 0);
      const kind = left | right;
      left = (right & 2 ? 1 : 0) | (right & 4 ? 8 : 0);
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
    let steps = ''; let count = 0; let atX = 0; let atY = 0;
    for (let at = start; next[at] >= 0;) {
      const byX = placeX[at] - atX; const byY = placeY[at] - atY; atX += byX; atY += byY;
      steps += (count === 0 ? 'M' : count === 1 ? 'l' : byX < 0 ? '' : ' ') + short(byX) + (byY < 0 ? '' : ' ') + short(byY);
      count += 1; const to = next[at]; next[at] = -1; at = to;
    }
    if (count >= least) drawn += `${steps}z`;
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
