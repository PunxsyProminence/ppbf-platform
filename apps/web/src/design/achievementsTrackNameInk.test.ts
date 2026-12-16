import fs from 'node:fs';
import path from 'node:path';
import { readDesignSystemCss, DESIGN_SYSTEM_ENTRY } from './readDesignSystemCss';

/**
 * VIS-1 a: THE TRACK NAMES IN THE EARNED PANEL ARE PAPER INK.
 *
 * `.t-label` is --bone-400, an ink written for leather. The Earned panel is
 * paper in both views (athlete .pap--card, family .mat-paper), and the athlete's
 * track names measured 2.14:1. The fix is a rule scoped to the track heading
 * only (`.t-label.ach-track-name`), not a change to `.t-label`. The ink is the
 * sheet's own paper label ink, #4A3B26 (5.6:1 on parchment; darkest point of the
 * card is #CFB88F). Computed here, not pinned: 4.5:1 is required.
 *
 * MUTATION CHECK: delete the `.t-label.ach-track-name` rule, point it at
 * var(--bone-400), or drop the `ach-track-name` class from the heading, and
 * this goes red.
 */

const CSS = readDesignSystemCss(DESIGN_SYSTEM_ENTRY);
const SRC = fs.readFileSync(path.join(__dirname, '../../components/AthleteAchievements.tsx'), 'utf8');

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5]
    .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const PAPER_INK = '#4A3B26';
const DARKEST_PAPER = '#CFB88F';

function ruleBody(selector: string): string | null {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = CSS.match(new RegExp(`(?:^|\\})\\s*${escaped}\\s*\\{([^}]*)\\}`, 'm'));
  return m ? m[1] : null;
}

describe('the Earned panel track names', () => {
  it('have a rule that sets a paper ink, not --bone-400', () => {
    const body = ruleBody('.t-label.ach-track-name');
    expect(body).not.toBeNull();
    const color = body!.match(/(?:^|;|\s)color\s*:\s*([^;]+);/)?.[1].trim();
    expect(color).toBeDefined();
    expect(color).not.toMatch(/bone-400/);
    expect(color!.toUpperCase()).toBe(PAPER_INK);
  });

  it('read at 4.5:1 or better on the darkest point of the paper', () => {
    expect(contrast(PAPER_INK, DARKEST_PAPER)).toBeGreaterThanOrEqual(4.5);
  });

  it('are scoped: the global .t-label is still the leather ink', () => {
    expect(ruleBody('.t-label')).toMatch(/color:\s*var\(--bone-400\)/);
  });

  it('are the headings that carry the class in the component', () => {
    expect(SRC).toMatch(/<h4 className="t-label ach-track-name\b/);
  });
});
