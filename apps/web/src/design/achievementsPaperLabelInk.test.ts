import fs from 'node:fs';
import path from 'node:path';
import { readDesignSystemCss, DESIGN_SYSTEM_ENTRY } from './readDesignSystemCss';

/**
 * EARNED-INK-1: THE OTHER THREE HEADINGS ON THE EARNED CARD ARE PAPER INK.
 *
 * VIS-1 a fixed the track names only. Three more section headings on the
 * athlete's paper card are `.t-label` (--bone-400 #B5A688, an ink made for
 * leather): "What your coaches have said", the who-you-train-with heading and
 * "What you came here for". Before: 2.14:1 on the card base #F7F2E2 and 1.24:1
 * on its darkest point #CFB88F. They take `.t-label.ach-paper-label` with the
 * sheet's paper label ink #4A3B26 (5.61:1 on #CFB88F). `.t-label` is unchanged.
 *
 * MUTATION CHECK: delete the `.t-label.ach-paper-label` rule, change its ink,
 * or drop the class from any of the three headings, and this goes red.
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

describe('the Earned card section headings', () => {
  it('have a rule that sets the paper ink, not --bone-400', () => {
    const body = ruleBody('.t-label.ach-paper-label');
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

  it('are the three headings that carry the class in the component', () => {
    const tags = SRC.match(/<h4 className=[^>]*ach-paper-label[^>]*>/g) ?? [];
    expect(tags).toHaveLength(3);
    expect(SRC).toMatch(/<h4 className=\{isFamily \? 't-label ach-paper-label' : 't-label ach-paper-label'\}>\s*\{isFamily \? 'What the coaches have said' : 'What your coaches have said'\}/);
    expect(SRC).toMatch(/<h4 className="t-label ach-paper-label">\{isFamily \? names\.name\('card:who-they-train-with'\)/);
    expect(SRC).toMatch(/<h4 className="t-label ach-paper-label">What you came here for<\/h4>/);
    expect(SRC).not.toMatch(/<h4 className="t-label">/);
  });
});
