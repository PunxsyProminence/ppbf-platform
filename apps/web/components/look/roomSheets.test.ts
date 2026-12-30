// A ROOM'S STYLESHEET STAYS IN ITS OWN ROOM. Every `.module.css` in the app is a
// room of the new look, and is found here by itself: a new one needs no line in
// this test. Two kinds:
//
// - a room built on the house look (app/house-look.css) draws only what is its
//   own, and leaves the shared parts (.btn, .badge, .alert ...) to that sheet;
// - the drill cabinet came first. It stands alone and restyles those parts, which
//   the whole app wears, so a rule of its that lost its room would repaint every
//   page.
//
// The design system's own guards read neither.

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

const WEB = path.join(__dirname, '../..');
const STANDS_ALONE = 'app/coach/drills/DrillCabinet.module.css';
const sheets = ['app', 'components', 'src', 'lib']
  .flatMap((top) => (readdirSync(path.join(WEB, top), { recursive: true }) as string[]).map((file) => path.join(top, file)))
  .filter((file) => file.endsWith('.module.css'));

const read = (sheet: string) => readFileSync(path.join(WEB, sheet), 'utf8');

interface Rule { readonly on: string; readonly says: string }
/** Every rule of a sheet, the ones inside @media, @container and @supports included. Not fonts, and not the steps of an animation. */
function rulesOf(css: string): Rule[] {
  const rules: Rule[] = [];
  const walk = (text: string) => {
    let depth = 0; let start = 0; let open = 0;
    [...text].forEach((character, i) => {
      if (character === ';' && depth === 0) start = i + 1;
      if (character === '{') { if (depth === 0) open = i; depth += 1; }
      if (character !== '}') return;
      depth -= 1;
      if (depth > 0) return;
      const on = text.slice(start, open).trim();
      const inside = text.slice(open + 1, i);
      if (/^@(media|container|supports|layer)\b/.test(on)) walk(inside);
      else if (on.startsWith('@') && !/^@(font-face|(-webkit-)?keyframes|property)\b/.test(on)) rules.push({ on, says: '' });
      else if (!on.startsWith('@')) {
        rules.push({ on, says: inside.replace(/[^;{}]*\{[^{}]*\}/g, '') });
        // A rule written inside another starts at that one's class.
        for (const [, nested, says] of inside.matchAll(/([^;{}]*)\{([^{}]*)\}/g)) rules.push({ on: nested.trim().startsWith('@') ? on : `${on} ${nested.trim()}`, says });
      }
      start = i + 1;
    });
  };
  walk(css.replace(/\/\*[\s\S]*?\*\//g, ''));
  return rules;
}
/** One selector per comma that is not inside brackets. */
function split(list: string): string[] {
  let depth = 0;
  return [...list].reduce<string[]>((parts, character) => {
    depth += character === '(' ? 1 : character === ')' ? -1 : 0;
    if (character === ',' && depth === 0) return [...parts, ''];
    return [...parts.slice(0, -1), parts[parts.length - 1] + character];
  }, ['']).map((one) => one.trim());
}

/** What is wrong with a sheet, in words. */
function faults(sheet: string, css: string): string[] {
  const rules = rulesOf(css);
  const found: string[] = [];
  const say = (what: string, rule: Rule) => found.push(`${what}: ${rule.on}`);
  // The gym-floor sizes. A room used only at a desk says A DESK ROOM in its sheet, and may go down to these.
  const [type, tap, tooSmall] = css.includes('A DESK ROOM') ? [16, 44, /var\(--t-xs\)/] : [19.1, 55, /var\(--t-(?:xs|sm)\)/];
  for (const rule of rules) {
    const past = (one: string) => !/^(?::(?:is|where)\((?=\s*\.)(?!.*,\s*[^.\s]))?\s*\.[a-zA-Z]/.test(one) 
      || (sheet !== STANDS_ALONE && /^[^\s>]+\s*[~+]\s*[*a-z[]/.test(one.replace(/\([^()]*\)/g, '')));
    if (split(rule.on).some(past)) say('reaches past its own room', rule);
    if (sheet !== STANDS_ALONE && /:global|\[class/.test(rule.on)) say('restyles a shared part', rule);
    if (/--locked|\.stamp|card-restricted/.test(rule.on + rule.says)) say('touches the medical-stop mark', rule);
    const sizes = [...rule.says.matchAll(/(?:font-size:|(?<![-\w])font:[^;]*?)\s*(?:(?:clamp|max|min)\()?(\d*\.?\d+)(px|rem)/g)];
    if (sizes.some(([, size, unit]) => Number(size) * (unit === 'px' ? 1 : 16) < type)) say(`sets type under ${type}px`, rule);
    if (/(?:font-size|(?<![-\w])font):/.test(rule.says) && tooSmall.test(rule.says)) say('sets type in a size too small for the floor', rule);
    if ([...rule.says.matchAll(/min-height:\s*(\d*\.?\d+)(px|rem)/g)].some(([, size, unit]) => Number(size) * (unit === 'px' ? 1 : 16) < tap)) say(`sets a control under ${tap}px`, rule);
    if (/(?<![-\w])font:(?!\s*inherit\s*(?:;|$))[^;]*\binherit\b/.test(rule.says)) say('writes a font a browser drops whole', rule);
    const under = [...rule.says.replace(/url\((['"]).*?\1\)/g, 'url()').matchAll(/(?<![-\w])background:\s*([^;]*)/g)].flatMap(([, layers]) => split(layers).slice(0, -1));
    if (under.some((layer) => /#[\da-f]{3,8}\b/i.test(layer.replace(/[\w-]+\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)/g, '')))) say('puts a colour in a layer that is not the last, where a browser drops it', rule);
  }
  // An address from the root is a picture the app already serves.
  const art = [...new Set([...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/url\(\s*['"]?([^'")]+)['"]?\s*\)/g)].map(([, one]) => one).filter((one) => !/^(?:data:|#)/.test(one)))]
    .map((one) => path.join(WEB, one.startsWith('/') ? 'public' : path.dirname(sheet), one));
  found.push(...art.filter((one) => !existsSync(one)).map((one) => `points at nothing: ${path.relative(WEB, one)}`));
  const weight = art.filter((one) => existsSync(one)).reduce((bytes, one) => bytes + statSync(one).size, 0);
  if (weight > 120_000) found.push(`too heavy for the gym's connection: ${weight} bytes of pictures and fonts`);
  return found;
}

it('finds the sheets, and reads all of one', () => {
  expect(sheets).toContain(STANDS_ALONE);
  expect(rulesOf(read(STANDS_ALONE)).length).toBeGreaterThan(80);
});

it.each(sheets)('%s stays in its room', (sheet) => {
  expect(faults(sheet, read(sheet))).toEqual([]);
});

describe('what it lets by, and what it stops', () => {
  const inARoom = (css: string) => faults('components/look/Any.module.css', css);

  it.each([
    ['an animation', '@keyframes swing { from { rotate: -2deg; } 50% { rotate: 2deg; } }\n.bag { animation: swing 2s; }'],
    ['a container and a feature query', '@container (min-width: 600px) { .face { width: 50%; } }\n@supports (display: grid) { .face { display: grid; } }'],
    ['sizes by name only', '.word { font-size: var(--t-md); }'],
    ['a rule inside a rule', '.face { color: red; &:hover { color: blue; } .hand { width: 4px; } }'],
    ['space between the things in a list', '.list > li + li, .stack > * + *, .face label + input { margin-top: 8px; }'],
    ['one of two classes', ':is(.face, .back) { color: red; }'],
    ['a size next to its own words', '.face small { font-size: 1em; }'],
    ['a class with a capital', '.Face, .face > b { font: 400 22px/1 var(--head); }'],
    ['small type in a room that says it is a desk', '/* A DESK ROOM */ .row { font-size: 16px; min-height: 44px; }'],
    ['a colour in the last layer, and one drawn as a gradient above it', ".face { background: linear-gradient(#fff, rgb(0 0 0 / .1)) 0 0 / 10px, linear-gradient(#eee, #eee) padding-box, #321 url('/look/white.webp') border-box; }"],
    ['a picture written into the sheet', ".face { background: url('data:image/svg+xml,%3Csvg/%3E'); }"],
  ])('lets by %s', (_what, css) => {
    expect(inARoom(css)).toEqual([]);
  });

  it.each([
    ['reaches past its own room', 'button { color: red; }'],
    ['reaches past its own room', '.face, :global(.btn) { color: red; }'],
    ['reaches past its own room', '@media (max-width: 700px) { main { padding: 0; } }'],
    ['reaches past its own room', ':is(.face, button) { color: red; }'],
    ['reaches past its own room', '.face ~ * { color: red; }'],
    ['reaches past its own room', '.face:hover ~ footer { color: red; }'],
    ['reaches past its own room', '@scope (.face) { a { color: red; } }'],
    ['restyles a shared part', '.room :global(.btn) { background: red; }'],
    ['restyles a shared part', ".room [class~='btn'] { background: red; }"],
    ['touches the medical-stop mark', '.face { color: var(--locked); }'],
    ['sets type under', '.face { font-size: 14px; }'],
    ['sets type under', '.face { font-size: .7rem; }'],
    ['sets type under', '.face { font: 400 clamp(12px, 2vw, 30px)/1 var(--head); }'],
    ['sets type in a size too small', '.face { font-size: var(--t-xs); }'],
    ['sets a control under', '.face { min-height: 40px; }'],
    ['sets a control under', '.face { min-height: 2rem; }'],
    ['writes a font a browser drops whole', '.face { font: 400 22px/1 inherit; }'],
    ['puts a colour in a layer that is not the last', ".face { background: linear-gradient(#fff, #eee), #f3eee0 url('/look/white.webp') padding-box, #321 border-box; }"],
    ['points at nothing', ".face { background: url('./art/gone.webp'); }"],
    ['points at nothing', '.face { background: url(./art/gone.webp); }'],
    ['too heavy', ".face { background: url('/look/wall-cork.webp'), url('/look/wall-matblue.webp'); }"],
  ])('%s: %s', (what, css) => {
    expect(inARoom(css).join('\n')).toContain(what);
  });
});
