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
    `:where(:root${NEW}:not(:has([data-room='plain'])))`,
  ]);
  expect(switches.slice(0, 2).every((one) => blocks(one.inside.replace(/^[^{}]*;(?=[^;{}]*\{)/, '')).length > 20)).toBe(true);
});

it('says the smallest print a size up, and only a size, lightly enough for a page to say its own', () => {
  // With any weight in its switch it would beat the tablet's sizes and every room's own.
  const print = [...switches[2].inside.matchAll(/([^{};]+)\{([^{}]*)\}/g)].map(([, on, says]) => ({ on: on.trim(), says }));
  expect(print.map((rule) => rule.on)).toEqual([
    '.t-eyebrow, .t-label, .badge, .plaque, .working', '.t-muted', '.t-body', ".t-data:where(:not([class*='t-data--']))", '.alert-title',
  ]);
  for (const { says } of print) {
    expect(says.replace(/(?:font-size|line-height): [\d.]+(?:px)?;/g, '').trim()).toBe('');
    expect(Number(/font-size: ([\d.]+)px/.exec(says)?.[1])).toBeGreaterThanOrEqual(14.5);
  }
});

/** Every rule of the sheet: its selector, and what it says. */
const rules = [...sheet.matchAll(/([^{};]+)\{([^{}]*)\}/g)].map(([, on, says]) => ({ on: on.trim(), says }));
/** A selector without what it leaves out. */
const bare = (on: string) => on.replace(/:not\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)/g, '');
const says = (on: string) => rules.filter((rule) => rule.on === on).map((rule) => rule.says).join(' ');

it('keeps the medical stop in its own red, and that red for nothing else', () => {
  // It was once a cream tag like any other: the words were there, and it looked like the button under it.
  expect(says('.badge--locked:not(.cb *)')).toMatch(/background: var\(--locked\); color: #fff8e6;/);
  expect(says('.alert--critical')).toContain('border-color: var(--locked)');
  expect(rules.filter((rule) => rule.says.includes('--locked') || rule.on.includes('--locked')).map((rule) => rule.on)).toEqual([
    '.badge--locked:not(.cb *)', '.alert--critical', '.alert--critical .alert-icon',
  ]);
  // Every rule that colours a badge, in order: a heavier or a later one would take the stop's red away.
  expect(rules.filter((rule) => /\.badge(?![\w-]* \*)/.test(bare(rule.on)) && /(?:^|\s)(?:background|color):/.test(rule.says)).map((rule) => rule.on)).toEqual([
    ':is(.badge, .plaque):not(.cb *)', ':is(.badge, .plaque):not(.cb *)::before', '.badge--locked:not(.cb *)', '.badge--restricted:not(.cb *)',
    '.badge--cleared:not(.cb *)', '.badge--monitor:not(.cb *)', '.badge--filed:not(.cb *)',
  ]);
  expect(sheet).not.toMatch(/!important|[\s{;]--locked(-ink|-deep)?:/);
});

it('gives every kind and state of a button the same weight, so the last word is the state', () => {
  // A lighter selector loses to the plain button: Delete once looked like Cancel, and a dead lever looked live.
  const buttons = rules.filter((rule) => bare(rule.on).includes('.btn') && /(?:^|\s)background:/.test(rule.says));
  expect(buttons.length).toBeGreaterThan(5);
  expect(buttons.filter((rule) => !rule.on.startsWith('[data-room][data-room]')).map((rule) => rule.on)).toEqual([]);
  const order = ['.btn--ghost, .btn--secondary, .btn--lever):not(:is(.cb, [data-own]) *) {', '.btn--danger:not(:is(.cb, [data-own]) *) {', "[aria-pressed='true'], [aria-current], [aria-selected='true']):not(:is(.cb, [data-own]) *) { background: #17100b", ":is(:disabled, [aria-disabled='true']):not(:is(.cb, [data-own]) *) {", "[aria-busy='true']:not(:is(.cb, [data-own]) *) {"].map((one) => sheet.indexOf(one));
  expect(order).not.toContain(-1);
  expect(order).toEqual([...order].sort((a, b) => a - b));
  // What is inside a button takes the button's colour, by a heavier rule than the one that colours words on paper.
  expect(rules.filter((rule) => rule.on.startsWith('[data-room][data-room][data-room] :is(.btn, .btn--lever,') && rule.says.trim() === 'color: inherit;')).toHaveLength(1);
  // The turning mark of a button that is sending is its ::after.
  expect(rules.filter((rule) => rule.on.includes('.btn') && rule.on.endsWith('::after')).every((rule) => rule.on.includes("[aria-busy='true']"))).toBe(true);
});

it('leaves alone what a room draws itself, wherever it leaves the class board alone, but for tags and stamps', () => {
  const [, pages] = switches.map((one) => one.inside);
  expect(pages.split(':is(.cb, [data-own]) *').length).toBeGreaterThan(30);
  // A "Not cleared" on a room's own tile once fell back to a small dark pill. Anything else here, and a room could draw everything of its own but that.
  expect(rules.filter((rule) => /(?<!\[data-own\]\) |[\w-])\.cb \*/.test(rule.on)).map((rule) => rule.on)).toEqual([
    ':is(.badge, .plaque):not(.cb *)', ':is(.badge, .plaque):not(.cb *)::before', '.stamp:not(.cb *)', '.stamp--green:not(.cb *)',
    '.badge--locked:not(.cb *)', '.badge--restricted:not(.cb *)', '.badge--cleared:not(.cb *)', '.badge--monitor:not(.cb *)', '.badge--filed:not(.cb *)',
  ]);
});

it('puts paper\'s inks wherever it puts paper', () => {
  const inks = rules.find((rule) => rule.says.includes('--ink: #17120e; --ink-soft: var(--paper-soft)'))?.on ?? '';
  // The block a class is on now was once pale words on pale paper.
  for (const paper of ['.mat-leather--raised', '.mat-paper', '.mat-wood', '[data-paper]', '.pickconfirm', "[class*=' bg-[rgb(var(--brass-400-rgb)']", "[class*=' bg-[var(--canvas-tan']"]) expect(inks).toContain(paper);
  // A sheet's words do not wear the shade that words on a bare wall need. The delete warning once did, and smeared.
  const shades = rules.filter((rule) => rule.says.trim() === 'text-shadow: none;').map((rule) => rule.on).join(' ');
  for (const paper of ['.mat-leather--raised', '.mat-paper', '.mat-wood', '[data-paper]', '.alert', '.btn', '.badge', '.stamp', '.pickconfirm', "[class*=' bg-[rgb(var(--brass-400-rgb)']"]) expect(shades).toContain(paper);
});

it('lets a warning keep its colour, dark enough to read on paper', () => {
  const words = rules.find((rule) => rule.on.includes('.stat-note') && rule.says.trim() === 'color: var(--ink);')?.on ?? '';
  expect(words).toContain(":is(dd, li, p):not([class*='text-[color'], [class*='text-[var('])");
  expect(rules.find((rule) => rule.says.includes('--ink: #17120e; --ink-soft: var(--paper-soft)'))?.says).toMatch(/--restricted: #7a3208;.*--restricted-ink: #6b2a04;/);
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
  // Everything under 19.1px, by name. None of it is on a gym tablet: levers and table buttons have a size of their own there, two lines down.
  const small = rules.filter((rule) => [...rule.says.matchAll(/(?:font-size:|font:[^;]*?|--t-[a-z]+:)\s*(?:clamp\()?(\d+(?:\.\d+)?)px/g)].some(([, px]) => Number(px) < 19.1));
  // The smallest print's own block, last in the sheet, is lighter than the tablet's rules, so on a tablet it says nothing.
  const light = blocks(switches[2].inside).map((one) => one.opens);
  expect(small.slice(-light.length).map((rule) => rule.on)).toEqual(light);
  expect(small.slice(0, -light.length).map((rule) => rule.on)).toEqual(['.catalog-row-hint, .catalog-foot, .catalog-empty span', '[data-room][data-room] :is(.btn--lever, td .btn):not(:is(.cb, [data-own]) *)']);
  expect(sheet.match(/--t-xs: 14\.5px; --t-sm: 16\.5px;/g)).toHaveLength(1);
  expect(sheet.match(/--t-(?:xs|sm|md|lg)\b\s*:/g)).toHaveLength(2);
  // The rows of links to a page's neighbours are on 17 tablet pages; levers and table buttons are smaller at a desk only.
  expect(says('ul:has(> li > .tap-link)')).toContain('font-size: var(--t-md)');
  expect(Number(says("[data-room][data-room] [data-surface='kiosk'] :is(.btn--lever, td .btn):not(:is(.cb, [data-own]) *)").match(/font-size: (\d+)px/)?.[1])).toBeGreaterThanOrEqual(19.1);
});

it('points only at pictures that are here, keeps none it does not use, and none is heavy', () => {
  const PUBLIC = path.join(__dirname, '../public');
  const used = [...new Set([...sheet.matchAll(/url\('(\/[^']+)'\)/g)].map(([, one]) => one))];
  expect(used.filter((one) => !existsSync(path.join(PUBLIC, one)))).toEqual([]);
  const here = readdirSync(path.join(PUBLIC, 'look')).filter((one) => one.endsWith('.webp')).map((one) => `/look/${one}`);
  expect(here.filter((one) => !used.includes(one))).toEqual([]);
  expect(here.filter((one) => statSync(path.join(PUBLIC, one)).size > 70_000)).toEqual([]);
});

it('keeps the bar in sight in every window while a safety flag hangs on it', () => {
  // A flag, a flag that could not be read, and a sign-out that did not happen.
  const held = ":not(:has(a > .badge, [data-unread], [role='alert']))";
  expect(readFileSync(path.join(__dirname, '../components/SafetyAttentionBadge.tsx'), 'utf8').match(/>\s*(?:Safety|Clips): unread|data-unread=""/g)).toHaveLength(4);
  const loose = [...sheet.matchAll(/([^{}]*)\{[^{}]*position:\s*(?:relative|static|absolute)[^{}]*\}/g)].map(([, on]) => on.trim()).filter((on) => on.includes('header[data-session-bar]'));
  // Nor on a gym tablet, at any height: somebody walking up has to find Logout.
  expect(loose).toEqual([`&:not([data-gym-tablet]) header[data-session-bar]${held}`]);
  expect(readFileSync(path.join(__dirname, '../components/BarSlides.tsx'), 'utf8')).toContain(`const HELD = "a > .badge, [data-unread], [role='alert']";`);
  // The other way it leaves: up, while a page is read down.
  const slides = [...sheet.matchAll(/([^{}]*)\{[^{}]*\btop:\s*calc\(-1[^{}]*\}/g)].map(([, on]) => on.trim());
  expect(slides).toEqual([`&[data-bar-away] header[data-session-bar]${held}`]);
  // Both flags are a badge straight inside a link, and nothing else on the bar is.
  const flags = readFileSync(path.join(__dirname, '../components/SafetyAttentionBadge.tsx'), 'utf8');
  expect(flags.match(/<span className=(?:"badge |\{`badge )/g)).toHaveLength(2);
  expect(readFileSync(path.join(__dirname, '../components/GlobalRoleHeader.tsx'), 'utf8')).not.toMatch(/className=["{`]+badge/);
});
