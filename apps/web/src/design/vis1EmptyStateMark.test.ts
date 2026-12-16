import { readFileSync } from 'node:fs';
import path from 'node:path';

/**
 * VIS-1 b: THE RING AND THE LINE ON AN EMPTY STATE.
 *
 * The block is appended to the golden-era sheet under its own heading. Three
 * facts keep it decoration and keep the plain rooms plain:
 *   1. every rule naming .empty-glyph / .empty-title carries the three-room
 *      exclusion, so clinic, board and file rooms look as they do today;
 *   2. the line's `content` is empty, so it adds no words;
 *   3. the block never sets font-size, font, color or line-height on
 *      .empty-title, .empty-msg or .empty-action, so the kiosk text floors and
 *      the paper inks stay as they are.
 */
const SHEET = readFileSync(
  path.resolve(__dirname, '../../../../design-system/current/ppbf-golden-era.css'),
  'utf8',
);
const HEADING = 'VIS-1 b: EMPTY STATES';
const EXCLUSION = ':not(:is(.room--clinic, .room--board, .room--file) *)';

function vis1Block(css: string): string {
  const at = css.indexOf(HEADING);
  if (at < 0) throw new Error('VIS-1 b block heading not found');
  return css.slice(css.lastIndexOf('/*', at));
}

/** Split a selector list at top-level commas only (not inside :is(...)). */
function topLevel(selector: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of selector) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ',' && depth === 0) { out.push(cur); cur = ''; } else cur += ch;
  }
  out.push(cur);
  return out;
}

function vis1Rules(css: string): { selector: string; body: string }[] {
  const src = vis1Block(css).replace(/\/\*[\s\S]*?\*\//g, '');
  const rules: { selector: string; body: string }[] = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) rules.push({ selector: m[1].trim(), body: m[2] });
  return rules;
}

const names = /\.empty-glyph|\.empty-title/;

describe('VIS-1 b empty-state mark', () => {
  it('has rules to check', () => {
    expect(vis1Rules(SHEET).filter((r) => names.test(r.selector)).length).toBeGreaterThanOrEqual(5);
  });

  it('every selector naming .empty-glyph or .empty-title carries the three-room exclusion', () => {
    for (const r of vis1Rules(SHEET)) {
      if (!names.test(r.selector)) continue;
      for (const sel of topLevel(r.selector)) {
        expect(sel).toContain(EXCLUSION);
      }
    }
  });

  it('the line draws no words: its ::after content is the empty string', () => {
    const line = vis1Rules(SHEET).filter((r) => /\.empty-title[^{]*::after/.test(r.selector));
    expect(line.length).toBeGreaterThan(0);
    const withContent = line.filter((r) => /content\s*:/.test(r.body));
    expect(withContent.length).toBeGreaterThan(0);
    for (const r of withContent) expect(r.body).toMatch(/content\s*:\s*""\s*;/);
  });

  it('sets no font-size, font, color or line-height on the title, message or action', () => {
    for (const r of vis1Rules(SHEET)) {
      if (!/\.empty-(title|msg|action)/.test(r.selector)) continue;
      // The ::after line is its own box; the guard is on the text elements.
      if (/::after/.test(r.selector)) continue;
      expect(r.body).not.toMatch(/(^|[;\s])(font-size|font|color|line-height)\s*:/);
    }
    // and no rule at all may name the message or the action.
    for (const r of vis1Rules(SHEET)) expect(r.selector).not.toMatch(/\.empty-(msg|action)/);
  });

  it('the guard itself fails when an exclusion is dropped', () => {
    const broken = SHEET.replace(
      `.empty-glyph${EXCLUSION} {\n  display: grid;`,
      '.empty-glyph {\n  display: grid;',
    );
    expect(broken).not.toBe(SHEET);
    const bad = vis1Rules(broken).filter(
      (r) => names.test(r.selector) && topLevel(r.selector).some((s) => !s.includes(EXCLUSION)),
    );
    expect(bad.length).toBeGreaterThan(0);
  });
});
