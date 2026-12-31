/**
 * @jest-environment jsdom
 */

// THE WEAR OF A PROGRAM: nothing at the start and nothing in the old look, more as the
// weeks go by and never less, never in a room that is kept clean, and never a request.
// How it looks, and that no word is harder to read, is measured in a browser.

import '@testing-library/jest-dom';
import { act, render, waitFor } from '@testing-library/react';
import { usePathname } from 'next/navigation';
import { renderToString } from 'react-dom/server';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { LOOK_KEY } from './looks';
import { ROOMS } from './roomOf';
import WallWear from './WallWear';
import { playWear, tellWear } from './wearShare';
import { CARRIED, PLACES, rope, whole } from './wear/compose';
import { landed, MARKS, MOCKUP, staysClean } from './wear/marks';
import { HANG, NARROW, WIDE } from './wear/paper';
import { ground, rule } from './wear/rules';
import { fitOf, OWN_BRASS, OWN_CARDS, OWN_FRAMES, OWN_SHEETS, OWN_STEEL, WAYS } from './wear/stamp';

jest.mock('next/navigation', () => ({ usePathname: jest.fn(() => '/coach') }));
const at = usePathname as unknown as jest.Mock;
const WEB = path.join(__dirname, '../..');
const read = (file: string) => readFileSync(path.join(WEB, file), 'utf8');
/** Every file under a folder, written the same on every machine. */
const under = (folder: string) => (readdirSync(folder, { recursive: true }) as string[]).map((file) => file.replaceAll('\\', '/'));
const asked = jest.fn();

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  at.mockReturnValue('/coach');
  asked.mockClear();
  global.fetch = asked as unknown as typeof fetch;
});
afterEach(() => {
  jest.restoreAllMocks();
  window.history.replaceState(null, '', '/');
});

/** The page at an address, after whatever was going to be drawn is drawn. */
async function open(address: string) {
  window.history.replaceState(null, '', address);
  at.mockReturnValue(address.split('?')[0]);
  const page = render(<><WallWear /><main>the page</main></>);
  await act(async () => { await import('./wear/DrawnWear'); });
  return page;
}
const layer = (page: { container: HTMLElement }) => page.container.querySelector<HTMLElement>('.wear-wall');

describe('when there is nothing', () => {
  it.each(['/coach', '/coach?wear=0', '/coach?wear=lots', '/coach?wear=-5', '/coach?wear=1e2', '/coach?wear=100&look=old'])('adds nothing to the page at %s', async (address) => {
    const page = await open(address);
    expect(page.container.innerHTML).toBe('<main>the page</main>');
    expect(asked).not.toHaveBeenCalled();
  });

  it('adds nothing on a device that keeps the old look', async () => {
    window.localStorage.setItem(LOOK_KEY, 'old');
    expect((await open('/coach?wear=100')).container.innerHTML).toBe('<main>the page</main>');
  });

  it('adds nothing where a tab may keep nothing', async () => {
    jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
    expect((await open('/coach?wear=100')).container.innerHTML).toBe('<main>the page</main>');
  });
});

describe('the share', () => {
  it('is what the address said, kept for this tab, until an address says another', async () => {
    const page = await open('/coach?wear=50');
    await waitFor(() => expect(layer(page)).toHaveAttribute('data-landed', String(landed(0.5))));
    page.unmount();
    const later = await open('/admin/people');
    await waitFor(() => expect(layer(later)).toHaveAttribute('data-landed', String(landed(0.5))));
    later.unmount();
    expect(layer(await open('/admin/people?wear=0'))).toBeNull();
    expect(window.localStorage.getItem('ppbf.wear')).toBeNull();
  });

  it('is never more than the whole', async () => {
    const page = await open('/coach?wear=400');
    await waitFor(() => expect(layer(page)).toHaveAttribute('data-landed', String(MARKS.length)));
  });

  it("is the gym's, handed in by the layout; an address of this tab lies over it, nothing among them", async () => {
    window.history.replaceState(null, '', '/coach');
    const page = render(<WallWear gym={0.5} />);
    await waitFor(() => expect(layer(page)).toHaveAttribute('data-landed', String(landed(0.5))));
    page.unmount();
    window.history.replaceState(null, '', '/coach?wear=0');
    expect(layer(render(<WallWear gym={0.5} />))).toBeNull();
  });

  it("is what the office's page said until the server sends another one", async () => {
    window.history.replaceState(null, '', '/coach');
    const page = render(<WallWear gym={0.25} />);
    act(() => tellWear(0.5));
    await waitFor(() => expect(layer(page)).toHaveAttribute('data-landed', String(landed(0.5))));
    page.rerender(<WallWear gym={0.25} />);
    expect(layer(page)).toHaveAttribute('data-landed', String(landed(0.5)));
    page.rerender(<WallWear gym={0.75} />);
    expect(layer(page)).toHaveAttribute('data-landed', String(landed(0.75)));
  });

  it('is the real one again after ?wear=off, which nothing else in the address does', async () => {
    window.history.replaceState(null, '', '/coach?wear=40');
    render(<WallWear gym={0.5} />).unmount();
    window.history.replaceState(null, '', '/coach?wear=soon');
    const page = render(<WallWear gym={0.5} />);
    await waitFor(() => expect(layer(page)).toHaveAttribute('data-landed', String(landed(0.4))));
    page.unmount();
    window.history.replaceState(null, '', '/coach?wear=off');
    const after = render(<WallWear gym={0.5} />);
    await waitFor(() => expect(layer(after)).toHaveAttribute('data-landed', String(landed(0.5))));
  });

  it('is what Play says while it plays, and the real one again after it', async () => {
    window.history.replaceState(null, '', '/coach');
    const page = render(<WallWear gym={0.25} />);
    await waitFor(() => expect(layer(page)).toHaveAttribute('data-landed', String(landed(0.25))));
    act(() => playWear(0.9));
    expect(layer(page)).toHaveAttribute('data-landed', String(landed(0.9)));
    act(() => playWear(0));
    expect(layer(page)).toBeNull();
    act(() => playWear(null));
    await waitFor(() => expect(layer(page)).toHaveAttribute('data-landed', String(landed(0.25))));
  });

  it('is not drawn by the server, which would work it out for every page it sends', () => {
    expect(renderToString(<WallWear gym={1} />)).toBe('');
  });

  it('has the picture of each thing the page carries, for its width, and of nothing else; and stops when it is taken down', async () => {
    const watching: ((entries: unknown[]) => void)[] = [];
    (window as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
      constructor(private readonly tell: (entries: unknown[]) => void) { watching.push(tell); }
      observe(target: Element) { this.tell([{ target, borderBoxSize: [{ inlineSize: 323, blockSize: 92 }] }]); }
      unobserve() {} disconnect() {}
    };
    try {
      window.history.replaceState(null, '', '/coach?wear=77');
      const page = render(<div data-room="floor"><WallWear /><section className="mat-paper"><h3>Class tonight</h3></section><a className="btn">Go</a></div>);
      const drawn = () => [...page.container.querySelectorAll('style')].map((one) => /data-worn='([^']+)'\]\[data-worn\]\[data-worn\](?:\[data-worn-fit='(\w+)'\])?/.exec(one.textContent ?? '')?.slice(1).filter(Boolean).join('/')).filter(Boolean).sort();
      const [sheet, go] = await waitFor(() => { const [a, b] = ['.mat-paper', '.btn'].map((on) => page.container.querySelector(on)!.getAttribute('data-worn')); expect(a && b).toBeTruthy(); return [a, b]; });
      await waitFor(() => expect(drawn()).toEqual([go, `${sheet}/narrow`].sort()));
      expect(page.container.innerHTML).toContain('.wear-wall{background:url(');
      expect(watching.length).toBeGreaterThan(0);
      page.unmount();
      expect(page.container.innerHTML).toBe('');
    } finally { delete (window as unknown as { ResizeObserver?: unknown }).ResizeObserver; }
  });

  it('leaves no work behind when it is taken down half drawn', async () => {
    const work = new Map<number, unknown>(); let turn = 0;
    Object.assign(window, { requestIdleCallback: (one: unknown) => { turn += 1; work.set(turn, one); return turn; }, cancelIdleCallback: (one: number) => { work.delete(one); } });
    try {
      const page = await open('/coach?wear=66');
      await waitFor(() => expect(layer(page)).not.toBeNull());
      expect(work.size).toBe(1);
      page.unmount();
      expect(work.size).toBe(0);
    } finally { Object.assign(window, { requestIdleCallback: undefined, cancelIdleCallback: undefined }); }
  });

  it('draws a layer that says nothing, takes nothing and asks for nothing', async () => {
    const page = await open('/coach?wear=100');
    await waitFor(() => expect(layer(page)).not.toBeNull());
    expect(layer(page)).toHaveAttribute('aria-hidden', 'true');
    expect(layer(page)).toBeEmptyDOMElement();
    expect(page.container.querySelectorAll('.wear-wall, style')).toHaveLength(2);
    expect(page.getByRole('main')).toHaveTextContent(/^the page$/);
    expect(asked).not.toHaveBeenCalled();
  });
});

/** Every mark in a picture, one by one. */
const pieces = (picture: string) => (picture === 'none' ? [] : decodeURIComponent(picture.slice(picture.indexOf(',') + 1)).replace(/<defs>.*?<\/defs>/, '').split(/(?=<svg x=)/).slice(1).map((one) => one.replace(/<\/svg>"\)$/, '')));
/** The marks in a picture of nine pieces: whatever stands on its own in it. */
function marksIn(picture: string): string[] {
  if (picture === 'none') return [];
  const ink = decodeURIComponent(picture.slice(picture.indexOf(',') + 1, picture.lastIndexOf('</svg>'))).replace(/^<svg[^>]*>/, '').replace(/<defs>.*?<\/defs>/, '');
  const found: string[] = []; let depth = 0; let start = 0;
  for (const tag of ink.matchAll(/<(\/?)(\w+)[^>]*?(\/?)>/g)) {
    if (tag[1]) depth -= 1;
    if (depth === 0 && !tag[1]) start = tag.index;
    if (!tag[1] && !tag[3]) depth += 1;
    if (depth === 0) found.push(ink.slice(start, tag.index + tag[0].length));
  }
  return found;
}
type Point = [number, number];
/** Every point a picture is drawn through, where it comes to lie in the picture. */
function pointsIn(picture: string): Point[] {
  const found: Point[] = []; const held: number[][] = [[1, 0, 0, 1, 0, 0]];
  const into = ([a, b, c, d, e, f]: number[], [g, h, i, j, k, l]: number[]) => [a * g + c * h, b * g + d * h, a * i + c * j, b * i + d * j, a * k + c * l + e, b * k + d * l + f];
  const body = decodeURIComponent(picture).replace(/<defs>.*?<\/defs>/, '');
  for (const [tag, shut, name, , closed] of body.matchAll(/<(\/?)(g|path)([^>]*?)(\/?)>/g)) {
    if (shut) { held.pop(); continue; }
    let at = held[held.length - 1];
    for (const [, how, numbers] of (tag.match(/transform='([^']*)'/)?.[1] ?? '').matchAll(/(\w+)\(([^)]*)\)/g)) {
      const n = numbers.trim().split(/[\s,]+/).map(Number); const turn = (n[0] * Math.PI) / 180;
      at = into(at, how === 'matrix' ? n : how === 'translate' ? [1, 0, 0, 1, n[0], n[1] ?? 0] : how === 'scale' ? [n[0], 0, 0, n[1] ?? n[0], 0, 0] : [Math.cos(turn), Math.sin(turn), -Math.sin(turn), Math.cos(turn), 0, 0]);
    }
    if (name === 'g') { if (!closed) held.push(at); continue; }
    let x = 0; let y = 0; let does = ''; const words = tag.match(/ d='([^']*)'/)?.[1].match(/[a-zA-Z]|-?\d*\.?\d+/g) ?? [];
    for (let i = 0; i < words.length;) {
      if (/[a-zA-Z]/.test(words[i])) { does = words[i]; i += 1; if (/z/i.test(does)) continue; }
      const take = (n: number) => words.slice(i, (i += n)).map(Number);
      const from = does === does.toLowerCase() ? [x, y] : [0, 0];
      if (/h/i.test(does)) x = from[0] + take(1)[0];
      else if (/v/i.test(does)) y = from[1] + take(1)[0];
      else { const n = take(/a/i.test(does) ? 7 : 2); x = from[0] + n[n.length - 2]; y = from[1] + n[n.length - 1]; }
      found.push([at[0] * x + at[2] * y + at[4], at[1] * x + at[3] * y + at[5]]);
    }
  }
  return found;
}
/** How much is drawn in one: its shapes. */
const shapes = (picture: string) => picture.split('<path ').length - 1;
/** Everything that hangs in a room but its wall. */
const hung = (share: number, room: 'floor' | 'corner') => [...CARRIED, 'post', 'rope-0'].map((mark) => whole(mark, share, room));
const wall = (share: number, room: Parameters<typeof whole>[2]) => whole('wall', share, room);
const sheets = (share: number, room: 'floor' | 'corner') => Array.from({ length: WAYS }, (_, way) => ({ wide: whole(`sheet-${way}/wide`, share, room), narrow: whole(`sheet-${way}/narrow`, share, room) }));
const buttons = (share: number, room: 'floor' | 'corner') => CARRIED.filter((mark) => mark.startsWith('button')).map((mark) => whole(mark, share, room));
const hundred = Array.from({ length: 101 }, (_, i) => i / 100);

describe('the marks', () => {
  it('come one after another, often, and never go away', () => {
    expect(landed(0)).toBe(0);
    expect(landed(1)).toBe(MARKS.length);
    const counts = hundred.map(landed);
    counts.forEach((count, i) => expect(count).toBeGreaterThanOrEqual(counts[Math.max(0, i - 1)]));
    // Never a long wait for the next.
    MARKS.forEach(([time], i) => expect(time - (MARKS[i - 1]?.[0] ?? 0)).toBeLessThanOrEqual(0.045));
    expect(MARKS.map(([time]) => time)).toEqual([...MARKS.map(([time]) => time)].sort((a, b) => a - b));
  });

  it('are the ones of the mockup, at the times the owner approved', () => {
    expect(MOCKUP).toHaveLength(78);
    expect(MOCKUP.slice(0, 6).map(([time]) => time)).toEqual([0.012, 0.016, 0.018, 0.02, 0.022, 0.026]);
    expect(MOCKUP.slice(-4).map(([time]) => time)).toEqual([0.95, 0.96, 0.97, 0.98]);
    expect(MARKS.filter((mark) => MOCKUP.includes(mark))).toEqual(MOCKUP);
  });

  it('stay small and often to the half, and come faster and larger to the end', () => {
    // The owner: "even more gradual, more often, and more wear and tear at the end".
    expect(MARKS.filter(([time]) => time <= 0.6)).toEqual(MOCKUP.filter(([time]) => time <= 0.6));
    const between = (from: number, to: number) => MARKS.filter(([time]) => time > from && time <= to);
    for (const from of [0.6, 0.8]) expect(between(from, from + 0.2).length).toBeGreaterThan(between(0.4, 0.6).length * 1.5);
    const large = (from: number, to: number) => between(from, to).filter(([, , , size]) => size > 3).length;
    expect(large(0.8, 1)).toBeGreaterThan(large(0.6, 0.8));
    const largest = (from: number, to: number) => Math.max(...between(from, to).map(([, , , size]) => size));
    expect([largest(0, 0.5), largest(0.6, 0.8), largest(0.8, 1)]).toEqual([3, 5, 6]);
  });

  it.each(['floor', 'corner', 'frontdesk', 'family'] as const)('stay where they landed on the wall of %s, with the new ones beside them', (room) => {
    let before: string[] = [];
    for (const share of [0, 0.03, 0.2, 0.5, 0.8, 1]) {
      const now = pieces(wall(share, room));
      expect(now).toHaveLength(MARKS.filter(([time, on]) => share > 0 && time <= share && (on === 'wall' || on === 'post')).length);
      expect(now.slice(0, before.length)).toEqual(before);
      before = now;
    }
  });

  it('are on sheets, buttons, leather, boards, brass, tags, posts and ropes too, and never fewer', () => {
    const [none, few, half, all] = [0, 0.2, 0.5, 1].map((share) => hung(share, 'floor').map(shapes));
    expect(all.length).toBeGreaterThan(18);
    expect(none.every((one) => one === 0)).toBe(true);
    all.forEach((one, i) => { expect(half[i]).toBeGreaterThanOrEqual(few[i]); expect(one).toBeGreaterThanOrEqual(half[i]); expect(one).toBeGreaterThan(0); });
    expect(all.reduce((sum, one) => sum + one)).toBeGreaterThan(half.reduce((sum, one) => sum + one) * 1.3);
  });

  it.each(['wide', 'narrow'] as const)('stay where they landed on a %s sheet, whatever lands later', (size) => {
    for (let way = 0; way < WAYS; way += 1) {
      let before: string[] = [];
      for (const [time] of MARKS.filter(([, on]) => on === 'paper')) {
        const now = marksIn(sheets(time, 'floor')[way][size]);
        // Each that was there is there now, just as it was; and nothing is taken away to make room.
        expect([way, time, before.filter((one) => !now.includes(one)).length]).toEqual([way, time, 0]);
        expect(now.length).toBeGreaterThanOrEqual(before.length);
        before = now;
      }
      expect(before.length).toBeGreaterThan(8);
    }
  });

  it('stay where they landed on buttons and ropes', () => {
    let before: string[][] = [[], [], [], []];
    for (const share of [0.1, 0.25, 0.4, 0.6, 0.75, 0.85, 1]) {
      const now = [...buttons(share, 'corner').map(marksIn), pieces(rope(share, 1))];
      now.forEach((marks, i) => expect([share, i, before[i].filter((one) => !marks.includes(one))]).toEqual([share, i, []]));
      before = now;
    }
    expect(before.every((marks) => marks.length > 2)).toBe(true);
  });

  it('are other ones on each way a sheet is worn, and no two are torn alike', () => {
    const all = sheets(1, 'floor');
    expect(all).toHaveLength(WAYS);
    for (const worn of [all.map(({ wide }) => wide), all.map(({ narrow }) => narrow)]) {
      expect(new Set(worn).size).toBe(WAYS);
      // What is torn is drawn in the dark of the wall behind it: no such shape is on two of them.
      const tears = worn.flatMap((one) => [...decodeURIComponent(one).matchAll(/fill='#120b07'[^>]*d='([^']+)'/g)].map(([, d]) => d));
      expect(tears.length).toBeGreaterThan(WAYS * 2);
      expect(new Set(tears).size).toBe(tears.length);
    }
  });

  it('keep to the margin of a sheet, where no word begins', () => {
    // In px, and written out here: a word begins 13px in on the narrowest margin there is, and a corner is cut off before the first of them.
    for (const [size, { wide, tall }] of [['wide', WIDE], ['narrow', NARROW]] as const) {
      for (const [way, one] of sheets(1, 'floor').entries()) {
        const points = pointsIn(one[size]);
        expect(points.length).toBeGreaterThan(500);
        const deep = points.map(([x, y]) => [Math.min(x, wide - x) - HANG, Math.min(y, tall - y) - HANG]).filter(([x, y]) => Math.min(x, y) > 13.5 && x + y > 34);
        expect([size, way, deep]).toEqual([size, way, []]);
        // And none is cut off by the edge of the picture: 20px is as far as tape hangs over.
        expect([size, way, points.filter(([x, y]) => x < -0.5 || y < -0.5 || x > wide + 0.5 || y > tall + 0.5)]).toEqual([size, way, []]);
      }
    }
  });

  it('lie on the sheet and not beside it, whatever its size', () => {
    // A browser shrinks the corners of a border picture that do not fit, and not how far it hangs over: this is how far that puts a tear outside its sheet.
    const beside = (width: number, height: number) => {
      const fit = fitOf(width, height); if (fit === '') return 0;
      const { across, down } = fit === 'wide' ? WIDE : NARROW;
      return HANG * (1 - Math.min(1, (width + HANG * 2) / (across * 2), (height + HANG * 2) / (down * 2)));
    };
    const off: [number, number, number][] = [];
    for (let width = 40; width <= 1500; width += 1) for (const height of [20, 50, 59, 60, 62, 76, 84, 91, 140, 900]) if (beside(width, height) > 0) off.push([width, height, beside(width, height)]);
    expect(off).toEqual([]);
    // A phone's sheets, and the small tiles on a desk, are worn too.
    expect([fitOf(323, 90), fitOf(155, 91), fitOf(227, 91), fitOf(1186, 92)]).toEqual(['narrow', 'narrow', 'narrow', 'wide']);
    for (const { wide, narrow } of sheets(1, 'floor')) {
      expect(wide.endsWith(` ${WIDE.down} ${WIDE.across} / ${WIDE.down}px ${WIDE.across}px`)).toBe(true);
      expect(narrow.endsWith(` ${NARROW.down} ${NARROW.across} / ${NARROW.down}px ${NARROW.across}px`)).toBe(true);
    }
  });

  it('leave two thirds of every rope a rope, at any width', () => {
    for (const which of [0, 1, 2]) {
      const tapes = [...rope(1, which).matchAll(/<svg x='([\d.]+)%25' y='-4' width='([\d.]+)%25'/g)].map(([, x, wide]): Point => [Number(x), Number(x) + Number(wide)]);
      expect(tapes.length).toBeGreaterThan(8);
      // In every stretch of it, so that a pad over the middle does not leave the taped ends alone.
      for (let place = 0; place < PLACES; place += 1) {
        const [from, to] = [(place * 100) / PLACES, ((place + 1) * 100) / PLACES];
        const on = Array.from({ length: 400 }, (_, i) => from + ((to - from) * (i + 0.5)) / 400).filter((at) => tapes.some(([a, b]) => at >= a && at <= b)).length / 400;
        expect(on).toBeLessThanOrEqual(1 / 3);
      }
    }
  });

  it('lie in other places in every room, and in the same places every time', () => {
    const where = ROOMS.filter((room) => !['clinic', 'safety', 'plain'].includes(room)).map((room) => pieces(wall(1, room)).map((one) => one.match(/^<svg x='[^']*' y='[^']*'/)?.[0]).join());
    expect(where[0].length).toBeGreaterThan(500);
    expect(new Set(where).size).toBe(where.length);
    expect(wall(1, 'floor')).toBe(wall(1, 'floor'));
  });

  it('say nothing: no letter, no number and no picture from anywhere is in one', () => {
    const all = [wall(1, 'floor'), wall(1, 'corner'), ...hung(1, 'floor'), ...hung(1, 'corner')].map((one) => decodeURIComponent(one)).join('');
    expect(all.length).toBeGreaterThan(100_000);
    expect(all).not.toMatch(/<(?:text|tspan|image|foreignObject|script|animate|filter|a)\b|NaN|undefined|Infinity/);
    expect([...all.matchAll(/url\(([^)]{0,30})/g)].map(([, one]) => one).filter((one) => !/^(?:#|"data:image)/.test(one))).toEqual([]);
  });
});

/** Every page that is kept clean. A page that joins or leaves this list does so on purpose. */
const CLEAN = [
  '/activate', '/admin/athlete-consent', '/admin/compliance-center', '/admin/consent', '/admin/credentials', '/admin/data-deletion', '/admin/escalations',
  '/admin/feedback', '/admin/safety-escalations', '/admin/safety-flags', '/admin/safety-review', '/admin/video-compliance', '/admin/waiver-status',
  '/athlete/dashboard/sparring', '/athlete/sign-in', '/auth/link', '/board/compliance-monitoring', '/board/escalation-monitoring',
  '/board/safety-director', '/change-pin', '/coach/athlete-limits', '/coach/athlete-safety', '/coach/credentials', '/coach/injuries',
  '/coach/medical-restrictions', '/coach/pressure-contact-steps', '/coach/sparring-caps', '/coach/sparring-exposure', '/coach/sports-medicine',
  '/coach/usa-boxing', '/director/dashboard', '/login', '/parent/consent', '/parent/safety', '/print', '/privacy', '/refund-policy', '/staff-credentials',
  '/wall',
];

describe('where wear never goes', () => {
  const pages = under(path.join(WEB, 'app'))
    .filter((file) => path.basename(file) === 'page.tsx')
    .map((file) => `/${path.dirname(file).split(path.sep).join('/')}`.replace(/^\/\.$/, '/'));

  it('is the clinic, the safety desk, whatever is about health, consent or papers, the TV, print and the ways in', () => {
    expect(pages.length).toBeGreaterThan(150);
    expect(pages.filter(staysClean).sort()).toEqual(CLEAN);
  });

  it.each(['/coach/medical-restrictions', '/coach/injuries', '/admin/consent', '/admin/waiver-status', '/admin/safety-flags', '/director/dashboard', '/parent/consent', '/parent/safety', '/wall', '/print', '/login'])('%s stays clean at the very end', async (address) => {
    expect((await open(`${address}?wear=100`)).container.innerHTML).toBe('<main>the page</main>');
  });
});

describe('the sheet it is written in', () => {
  const nine = (name: string) => `url("data:${name}") 4 4 / 4px 4px`;
  const written = [ground(0.5, false), ...['wall', 'rope-0', ...CARRIED].map((mark) => rule(mark, mark === 'wall' || mark === 'rope-0' ? `url("data:${mark}")` : nine(mark), false))];
  const css = written.join('\n');
  const each = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, on, says]) => ({ on: on.replace('@media screen and (forced-colors: none)', '').trim(), says }));

  it('is for a screen, for the new look, and moves, hides or covers nothing', () => {
    for (const one of written) expect(one).toMatch(/^@media screen and \(forced-colors: none\)\{[^@]*\}$/);
    expect(each.length).toBeGreaterThan(10);
    expect(each.filter(({ on }) => !on.startsWith(":root[data-look='new']") && on !== '.wear-wall').map(({ on }) => on)).toEqual([]);
    expect(css).not.toMatch(/animation|transition|filter|!important|[;{](?:display|opacity|visibility):|(?:^|[;{])(?:margin|padding|width|height|color|font)[\w-]*:/);
    // The wall's own layer, and the ones that lie over a frame and under its words.
    const layers = each.filter(({ says }) => /z-index/.test(says));
    expect(layers).toHaveLength(5);
    layers.forEach(({ on, says }) => { expect([on, says.includes('z-index:-1') && says.includes('pointer-events:none')]).toEqual([on, true]); expect(on === '.wear-wall' || on.endsWith('::after')).toBe(true); });
    expect(each.filter(({ says }) => /position:(?!fixed|absolute)/.test(says)).every(({ says }) => says === 'position:relative;isolation:isolate')).toBe(true);
    expect(each.find(({ on }) => on === '.wear-wall')?.says).toMatch(/z-index:-1;pointer-events:none/);
  });

  it('gives a word on a bare wall more shade, and a dark word on paper none', () => {
    // --under-stamp is 'none' on paper, so a shade in that colour is no shade there.
    const heading = each.find(({ on }) => on.includes('h1, h2, h3'))?.says ?? '';
    expect(heading.match(/var\(--under-stamp\)/g)).toHaveLength(5);
    expect(heading).not.toMatch(/#|rgb\(/);
    expect(read('app/house-look.css')).toMatch(/--mark: var\(--paper-mark\); --under-stamp: none;/);
  });

  it('names no tag, stamp, notice, field or photo, and asks no sheet what it holds', () => {
    expect(css).not.toMatch(/\.(?:badge|stamp|alert|plaque|input|select|textarea|photo|frame-in)|video|img|data-refusal|data-kept/);
    // `:has()` in a rule is asked again of every sheet whenever anything is put on the page.
    expect(css).not.toContain(':has(');
  });

  it('leaves a button that is picked, busy or off its own plain frame', () => {
    const button = each.find(({ says }) => says.includes('data:button-0'))?.on ?? '';
    for (const state of [':disabled', "[aria-disabled='true']", "[aria-busy='true']", "[aria-pressed='true']", '[aria-current]', "[aria-selected='true']"]) expect(button).toContain(state);
  });

  it('still fits the house look: a sheet there has one strip for a border, and --stock first on its ground', () => {
    const house = read('app/house-look.css');
    expect(house).toContain('background: var(--stock) 0 0 / 512px, var(--stock-color); background-blend-mode: normal; color: #17120e; border: 0; border-top: 5px solid var(--edge);');
    expect(house).toContain(':is(.tile, .stat) { background: var(--stock) 0 0 / 512px, var(--stock-color); border: 0; border-bottom: 5px solid var(--edge);');
  });

  it.each([...OWN_CARDS, ...OWN_FRAMES, ...OWN_STEEL].map(([sheet, name]): [string, string] => [sheet, name]))("draws over nothing a room has drawn there itself: %s %s", (sheet, name) => {
    // It borrows the ::after and makes a layer of the thing, so neither may be in use.
    const file = under(WEB).find((one) => !one.includes('node_modules') && one.endsWith(`/${sheet}.module.css`));
    const text = read(file!).replace(/\/\*[\s\S]*?\*\//g, '');
    expect(text).toMatch(new RegExp(`\\.${name}(?![\\w-])`));
    expect(text).not.toMatch(new RegExp(`\\.${name}(?![\\w-])[^,{ ]*::after`));
    expect([...text.matchAll(new RegExp(`(?:^|[}\\s])\\.${name}\\s*\\{([^}]*)`, 'g'))].map(([, says]) => says).join(';')).not.toMatch(/position:\s*(?:absolute|fixed|sticky)|overflow:\s*(?:hidden|auto|scroll)/);
  });

  it("takes no border from a room's own sheet: the ones it names have none", () => {
    const files = under(WEB);
    for (const [sheet, name, inside] of [...OWN_SHEETS, ...OWN_BRASS]) {
      const file = files.find((one) => !one.includes('node_modules') && one.endsWith(`/${sheet}.module.css`));
      expect([sheet, file]).toEqual([sheet, expect.any(String)]);
      const text = read(file!).replace(/\/\*[\s\S]*?\*\//g, '').replace(/@media \(forced-colors: active\)[^{]*\{(?:[^{}]|\{[^{}]*\})*\}/g, '');
      const on = new RegExp(`\\.${name}${(inside ?? '').replace(/ > /g, ' (?:> )?').replace('(?:> )?tbody', 'tbody')}\\s*$`);
      const own = [...text.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, where]) => where.split(',').some((one) => on.test(one.trim())));
      expect([sheet, name, own.length > 0]).toEqual([sheet, name, true]);
      expect([sheet, name, own.map(([, , says]) => says).join(';').match(/(?:^|[;\s])border(?:-(?:top|right|bottom|left|image|width|style))?:(?!\s*(?:0|none))[^;]*/)]).toEqual([sheet, name, null]);
    }
  });
});

it('hangs once, in the layout, before everything else that is drawn', () => {
  const layout = read('app/layout.tsx');
  expect(layout.match(/<WallWear gym=\{worn\} \/>/g)).toHaveLength(1);
  // Beside the profile, which every first page waits for anyway, and not after it.
  expect(layout).toContain('await Promise.all([getOperatingOrganizationProfileOrNull(), gymWearToday()])');
  expect(layout.indexOf('<WallWear ')).toBeLessThan(layout.indexOf('<GlobalRoleHeader />'));
  expect(layout.indexOf('<WallWear ')).toBeGreaterThan(layout.indexOf('<PlateVariantGround>'));
});
