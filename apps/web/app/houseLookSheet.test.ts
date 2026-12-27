// THE NEW LOOK'S SHEET REACHES NOBODY WHO KEEPS THE OLD ONE. It restyles classes
// the whole app wears, so one rule outside its switch would repaint those pages
// too; and it is outside the design system, whose guards never read it.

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

/** Every rule of the sheet: its selector, and what it says. */
const rules = [...sheet.matchAll(/([^{};]+)\{([^{}]*)\}/g)].map(([, on, says]) => ({ on: on.trim(), says }));
const says = (on: string) => rules.filter((rule) => rule.on === on).map((rule) => rule.says).join(' ');

it('keeps the medical stop in its own red, and that red for nothing else', () => {
  // It was once a cream tag like any other: the words were there, and it looked like the button under it.
  expect(says('.badge--locked:not(.cb *)')).toMatch(/background: var\(--locked\); color: #fff8e6;/);
  expect(says('.alert--critical')).toContain('border-color: var(--locked)');
  expect(rules.filter((rule) => rule.says.includes('--locked') || rule.on.includes('--locked')).map((rule) => rule.on)).toEqual([
    '.badge--locked:not(.cb *)', '.alert--critical', '.alert--critical .alert-icon',
  ]);
  const at = (one: string) => sheet.indexOf(one);
  expect(at('.badge--locked:not')).toBeGreaterThan(at(':is(.badge, .plaque):not(.cb *) {'));
  expect(sheet).not.toMatch(/!important|[\s{;]--locked(-ink|-deep)?:/);
});

it('gives every kind and state of a button the same weight, so the last word is the state', () => {
  // A lighter selector loses to the plain button: Delete once looked like Cancel, and a dead lever looked live.
  const buttons = rules.filter((rule) => rule.on.replace(/:not\((?:[^()]|\([^()]*\))*\)/g, '').includes('.btn') && /(?:^|\s)background:/.test(rule.says));
  expect(buttons.length).toBeGreaterThan(5);
  expect(buttons.filter((rule) => !rule.on.startsWith('[data-room][data-room]')).map((rule) => rule.on)).toEqual([]);
  const order = ['.btn--ghost, .btn--secondary, .btn--lever):not(.cb *) {', '.btn--danger:not(.cb *) {', "[aria-pressed='true'], [aria-current], [aria-selected='true']):not(.cb *) { background: #17100b", ":is(:disabled, [aria-disabled='true']):not(.cb *) {", "[aria-busy='true']:not(.cb *) {"].map((one) => sheet.indexOf(one));
  expect(order).not.toContain(-1);
  expect(order).toEqual([...order].sort((a, b) => a - b));
  // The turning mark of a button that is sending is its ::after.
  expect(rules.filter((rule) => rule.on.includes('.btn') && rule.on.endsWith('::after')).every((rule) => rule.on.includes("[aria-busy='true']"))).toBe(true);
});

it('puts paper\'s inks wherever it puts paper', () => {
  const inks = rules.find((rule) => rule.says.includes('--ink: #17120e; --ink-soft: var(--paper-soft)'))?.on ?? '';
  // The block a class is on now was once pale words on pale paper.
  for (const paper of ['.mat-leather--raised', '.mat-paper', '.mat-wood', '.pickconfirm', "[class*=' bg-[rgb(var(--brass-400-rgb)']", "[class*=' bg-[var(--canvas-tan']"]) expect(inks).toContain(paper);
});

it('takes the ground from rooms only, not from a part whose name ends the same way', () => {
  // cb-room--home is the class board's wood, and its warnings are written for it.
  expect(sheet).not.toContain("[class*='room--']");
});

it('hides no words: what it drops is a rivet, an unlit lamp or a pseudo-element', () => {
  expect([...sheet.matchAll(/([^{}]*)\{[^{}]*(?:display:\s*none|visibility:\s*hidden|font-size:\s*0)[^{}]*\}/g)].map(([, one]) => one.trim())).toEqual([
    ":is(.rivet, .lamp:not([class*='lamp--']))",
  ]);
});

it('sets type nobody has to squint at, and none under the gym tablet\'s floor on a gym tablet', () => {
  const sizes = [...sheet.matchAll(/(?:font-size:|font:[^;]*?|--t-[a-z]+:)\s*(?:clamp\()?(\d+(?:\.\d+)?)px/g)].map(([, px]) => Number(px));
  expect(sizes.length).toBeGreaterThan(5);
  expect(sizes.filter((px) => px < 14)).toEqual([]);
  // The rows of links to a page's neighbours are on 17 tablet pages; levers and table buttons are smaller at a desk only.
  expect(says('ul:has(> li > .tap-link)')).toContain('font-size: var(--t-md)');
  expect(Number(says("[data-room][data-room] [data-surface='kiosk'] :is(.btn--lever, td .btn):not(.cb *)").match(/font-size: (\d+)px/)?.[1])).toBeGreaterThanOrEqual(19.1);
});

it('points only at pictures that are here, keeps none it does not use, and none is heavy', () => {
  const PUBLIC = path.join(__dirname, '../public');
  const used = [...new Set([...sheet.matchAll(/url\('(\/[^']+)'\)/g)].map(([, one]) => one))];
  expect(used.filter((one) => !existsSync(path.join(PUBLIC, one)))).toEqual([]);
  const here = readdirSync(path.join(PUBLIC, 'look')).filter((one) => one.endsWith('.webp')).map((one) => `/look/${one}`);
  expect(here.filter((one) => !used.includes(one))).toEqual([]);
  expect(here.filter((one) => statSync(path.join(PUBLIC, one)).size > 70_000)).toEqual([]);
});
