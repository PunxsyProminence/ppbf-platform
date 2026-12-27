// THE CABINET'S STYLESHEET STAYS IN ITS OWN ROOM. It restyles classes the whole
// app wears (.btn, .input, .mat-leather), so a rule that lost its room would
// repaint every page; and it is outside the design system, so the design
// system's own guards never read it.

import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

const file = path.join(__dirname, 'DrillCabinet.module.css');
const css = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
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
const selectors = [...css.replace(/@media[^{]+\{/g, '').replace(/@font-face\s*\{[^}]*\}/g, '').matchAll(/([^{}]+)\{/g)]
  .flatMap(([, list]) => split(list)).map((one) => one.trim()).filter(Boolean);

it('starts every rule at a class of its own, so none reaches another page or the old look', () => {
  expect(selectors.length).toBeGreaterThan(80);
  expect(selectors.filter((one) => !/^\.[a-z]/.test(one))).toEqual([]);
});

it('leaves the medical-stop mark alone', () => {
  expect(css).not.toMatch(/--locked|\.stamp|card-restricted/);
});

it('pins what an action came to where it can be seen, on a phone too', () => {
  expect(css).toMatch(/\.pinned \{ position: sticky; bottom: 14px;/);
  expect(css).toMatch(/@media \(max-width: 860px\)[\s\S]*\.pinned \{ bottom: 68px;/);
});

it('sets no type under the 19.1px floor, and no control under the tap floor', () => {
  const sizes = [...css.matchAll(/(?:font-size:|font:[^;]*?)\s*(?:clamp\()?(\d+(?:\.\d+)?)px/g)].map(([, px]) => Number(px));
  expect(sizes.length).toBeGreaterThan(10);
  expect(sizes.filter((px) => px < 19.1)).toEqual([]);
  const heights = [...css.matchAll(/min-height:\s*(\d+)px/g)].map(([, px]) => Number(px));
  expect(heights.filter((px) => px < 55)).toEqual([]);
});

it('writes no font shorthand a browser would drop whole', () => {
  expect(css.match(/font:[^;{}]*\binherit\b/g)?.filter((one) => one.trim() !== 'font: inherit') ?? []).toEqual([]);
});

it('points only at files that are here, and light enough for the gym\'s connection', () => {
  // An address from the root is a picture the app already serves.
  const at = (one: string) => (one.startsWith('/') ? path.join(process.cwd(), 'public', one) : path.join(__dirname, one));
  const art = [...new Set([...css.matchAll(/url\('([^']+)'\)/g)].map(([, one]) => at(one)))];
  expect(art.length).toBeGreaterThan(5);
  expect(art.filter((one) => !existsSync(one))).toEqual([]);
  expect(art.reduce((bytes, one) => bytes + statSync(one).size, 0)).toBeLessThan(100_000);
});
