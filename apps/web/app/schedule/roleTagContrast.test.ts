import fs from 'node:fs';
import path from 'node:path';
import { readDesignSystemCss, DESIGN_SYSTEM_ENTRY } from '@/src/design/readDesignSystemCss';

/**
 * UI walk 2026-12-23, U-20: the "Role: ..." tag, read out of the page and the
 * sheets and computed (WCAG 2.x, 1.4.3).
 */

const PAGE = fs.readFileSync(path.join(__dirname, 'page.tsx'), 'utf8');
const CSS = readDesignSystemCss(DESIGN_SYSTEM_ENTRY).replace(/\/\*[\s\S]*?\*\//g, '');

function luminance(name: string): number {
  const hex = CSS.match(new RegExp(String.raw`(?:^|[;\s{])${name}\s*:\s*#([0-9a-fA-F]{6})\b`))![1];
  const [r, g, b] = [0, 2, 4]
    .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

test('the role tag reads at 4.5:1 or better on a solid ground, at the kiosk type size', () => {
  const classes = PAGE.match(/<span className="([^"]*)">\s*Role: /)![1];
  const ink = classes.match(/text-\[color:var\((--[a-z0-9-]+)\)\]/)![1];
  const ground = classes.match(/bg-\[var\((--[a-z0-9-]+)\)\]/)![1];
  expect(classes).not.toContain('mat-');
  expect(classes).toContain('text-[length:var(--t-md)]');
  const [hi, lo] = [luminance(ink), luminance(ground)].sort((x, y) => y - x);
  expect((hi + 0.05) / (lo + 0.05)).toBeGreaterThanOrEqual(4.5);
});
