// A REBUILT ROOM'S STYLESHEET STAYS IN ITS OWN ROOM. It restyles classes the
// whole app wears (.btn, .input, .mat-leather), so a rule that lost its room
// would repaint every page; and it is outside the design system, so the design
// system's own guards never read it.
//
// Every file that draws a <Room> is found here by itself, with its sheets: a new
// room needs no line in this test.

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

const WEB = path.join(__dirname, '../..');
const KIT = 'components/look/Room.module.css';
const read = (file: string) => readFileSync(path.join(WEB, file), 'utf8');

/** The files that draw a room, and the sheets each brings. */
const rooms = ['app', 'components', 'src']
  .flatMap((top) => (readdirSync(path.join(WEB, top), { recursive: true }) as string[]).map((file) => path.join(top, file)))
  .filter((file) => /(?<!\.test)\.tsx$/.test(file))
  .map((file) => ({ file, source: read(file) }))
  .filter(({ source }) => /<Room[\s>]/.test(source) && /from '[^']*look\/Room'/.test(source))
  .map(({ file, source }) => ({
    file,
    source,
    sheets: [...source.matchAll(/from '([^']+\.module\.css)'/g)]
      .map(([, one]) => (one.startsWith('@/') ? one.slice(2) : path.join(path.dirname(file), one)))
      .filter((one) => one !== KIT),
  }));
const sheets = [...new Set([KIT, ...rooms.flatMap((room) => room.sheets)])];

const rulesOf = (sheet: string) => read(sheet).replace(/\/\*[\s\S]*?\*\//g, '');
/** One selector per comma that is not inside brackets. */
function split(list: string): string[] {
  let depth = 0;
  return [...list].reduce<string[]>((parts, character) => {
    depth += character === '(' ? 1 : character === ')' ? -1 : 0;
    if (character === ',' && depth === 0) return [...parts, ''];
    return [...parts.slice(0, -1), parts[parts.length - 1] + character];
  }, ['']);
}
/** Every selector, the ones inside a media query included. */
const selectorsOf = (css: string) => [...css.replace(/@media[^{]+\{/g, '').replace(/@font-face\s*\{[^}]*\}/g, '').matchAll(/([^{}]+)\{/g)]
  .flatMap(([, list]) => split(list)).map((one) => one.trim()).filter(Boolean);

it('finds the rooms', () => {
  expect(rooms.map((room) => room.file)).toContain('app/coach/drills/DrillCabinet.tsx');
  expect(sheets).toContain('app/coach/drills/DrillCabinet.module.css');
  // The reader below reads all of a sheet, not its first rule.
  expect(sheets.flatMap((one) => selectorsOf(rulesOf(one))).length).toBeGreaterThan(80);
});

it.each(rooms)('$file has a sheet of its own, and a way back', ({ source, sheets: own }) => {
  expect(own.length).toBeGreaterThan(0);
  expect(source).toMatch(/<WayBack[\s/]/);
});

describe.each(sheets)('%s', (sheet) => {
  const css = rulesOf(sheet);

  it('starts every rule at a class of its own, so none reaches another page or the old look', () => {
    const selectors = selectorsOf(css);
    expect(selectors.length).toBeGreaterThan(0);
    expect(selectors.filter((one) => !/^\.[a-z]/.test(one))).toEqual([]);
  });

  it('takes no setting by accident from the look every page wears', () => {
    // A setting with a fallback is one a room may leave out. Under a name house-look.css sets, it would never fall back: the wall once lost its shade that way.
    const optional = [...css.matchAll(/var\((--[\w-]+)\s*,/g)].map(([, name]) => name);
    const house = rulesOf('app/house-look.css');
    expect(optional.filter((name) => new RegExp(`${name}\\s*:`).test(house))).toEqual([]);
  });

  it('leaves the medical-stop mark alone', () => {
    expect(css).not.toMatch(/--locked|\.stamp|card-restricted/);
  });

  // The gym-floor sizes. A room used only at a desk says A DESK ROOM in its sheet, and may go down to these.
  const atADesk = read(sheet).includes('A DESK ROOM');
  const [type, tap] = atADesk ? [16, 44] : [19.1, 55];

  it(`sets no type under ${type}px, and no control under ${tap}px`, () => {
    const sizes = [...css.matchAll(/(?:font-size:|font:[^;]*?)\s*(?:clamp\()?(\d+(?:\.\d+)?)px/g)].map(([, px]) => Number(px));
    expect(sizes.length).toBeGreaterThan(0);
    expect(sizes.filter((px) => px < type)).toEqual([]);
    const heights = [...css.matchAll(/min-height:\s*(\d+)px/g)].map(([, px]) => Number(px));
    expect(heights.filter((px) => px < tap)).toEqual([]);
  });

  it('writes no font shorthand a browser would drop whole', () => {
    expect(css.match(/font:[^;{}]*\binherit\b/g)?.filter((one) => one.trim() !== 'font: inherit') ?? []).toEqual([]);
  });

  it('points only at files that are here, and light enough for the gym\'s connection', () => {
    // An address from the root is a picture the app already serves.
    const at = (one: string) => path.join(WEB, one.startsWith('/') ? 'public' : path.dirname(sheet), one);
    const art = [...new Set([...css.matchAll(/url\('([^']+)'\)/g)].map(([, one]) => at(one)))];
    expect(art.filter((one) => !existsSync(one))).toEqual([]);
    expect(art.reduce((bytes, one) => bytes + statSync(one).size, 0)).toBeLessThan(120_000);
  });
});
