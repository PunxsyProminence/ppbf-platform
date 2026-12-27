// THE NEW LOOK'S SHEET REACHES NOBODY WHO DID NOT ASK. It restyles classes the
// whole app wears, so one rule outside its switch would repaint every page for
// everybody; and it is outside the design system, whose guards never read it.

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

const sheet = readFileSync(path.join(__dirname, 'house-look.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

interface Block { readonly opens: string; readonly inside: string }
/** The blocks at the top of a piece of CSS, each with what it holds. */
function blocks(css: string): Block[] {
  const found: Block[] = [];
  let depth = 0; let start = 0; let open = 0;
  [...css].forEach((character, i) => {
    if (character === '{') { if (depth === 0) open = i; depth += 1; }
    if (character === '}') {
      depth -= 1;
      if (depth === 0) { found.push({ opens: css.slice(start, open).trim(), inside: css.slice(open + 1, i) }); start = i + 1; }
      if (depth < 0) throw new Error(`a brace too many at ${i}`);
    }
  });
  if (depth !== 0 || css.slice(start).trim()) throw new Error('a brace is missing');
  return found;
}
const [face, screen, ...more] = blocks(sheet);
const switches = blocks(screen.inside);
const NEW = "[data-look='new']";

it('is one font and one block for screens: paper from a printer is never repainted', () => {
  expect(face.opens).toBe('@font-face');
  expect(screen.opens).toBe('@media screen');
  expect(more).toEqual([]);
});

it('keeps every rule behind the switch, off the gym TV and the print sheets', () => {
  // The bars and walls, then the pages; a page with a sheet of its own is out of the second.
  expect(switches.map((one) => one.opens)).toEqual([
    `:root${NEW.repeat(5)}:not(:has([data-room='plain']))`,
    `:root${NEW.repeat(3)}:not(:has([data-room='plain'], main${NEW}))`,
  ]);
  expect(switches.every((one) => blocks(one.inside.replace(/^[^{}]*;(?=[^;{}]*\{)/, '')).length > 20)).toBe(true);
});

it('leaves the medical-stop mark alone, and shouts over nothing', () => {
  expect(sheet).not.toMatch(/--locked|card-restricted|!important/);
});

it('hides no words: what it drops is a rivet, an unlit lamp or a pseudo-element', () => {
  expect([...sheet.matchAll(/([^{}]*)\{[^{}]*(?:display:\s*none|visibility:\s*hidden|font-size:\s*0)[^{}]*\}/g)].map(([, one]) => one.trim())).toEqual([
    ":is(.rivet, .lamp:not([class*='lamp--']))",
  ]);
});

it('sets type nobody has to squint at', () => {
  const sizes = [...sheet.matchAll(/(?:font-size:|font:[^;]*?|--t-[a-z]+:)\s*(?:clamp\()?(\d+(?:\.\d+)?)px/g)].map(([, px]) => Number(px));
  expect(sizes.length).toBeGreaterThan(5);
  expect(sizes.filter((px) => px < 14)).toEqual([]);
});

it('points only at pictures that are here, keeps none it does not use, and no page loads more than two walls', () => {
  const PUBLIC = path.join(__dirname, '../public');
  const used = [...new Set([...sheet.matchAll(/url\('(\/[^']+)'\)/g)].map(([, one]) => one))];
  expect(used.filter((one) => !existsSync(path.join(PUBLIC, one)))).toEqual([]);
  const here = readdirSync(path.join(PUBLIC, 'look')).filter((one) => one.endsWith('.webp')).map((one) => `/look/${one}`);
  expect(here.filter((one) => !used.includes(one))).toEqual([]);
  expect(here.filter((one) => statSync(path.join(PUBLIC, one)).size > 70_000)).toEqual([]);
});
