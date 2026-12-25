/**
 * @jest-environment jsdom
 */
import fs from 'node:fs';
import path from 'node:path';
import type { ReactNode } from 'react';
import { cleanup, render, screen } from '@testing-library/react';

import GlobalRoleHeader from '../../components/GlobalRoleHeader';
import { getRoleSessionSnapshot } from '../../components/roleSession';
import { readDesignSystemCss, DESIGN_SYSTEM_ENTRY } from './readDesignSystemCss';

/**
 * UI WALK 2026-12-23, U-21: the focus ring on the session bar looked like the
 * resting brass rim of "Tell Us". The ring must differ from every resting
 * style, be at least 2px and clear 3:1 on what it lies against (WCAG 2.2
 * 1.4.11; 2.4.13 for the size).
 */

jest.mock('next/navigation', () => ({
  usePathname: () => '/dashboard',
  useRouter: () => ({ replace: jest.fn(), push: jest.fn() }),
}));
jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ children, href, ...rest }: { readonly children: ReactNode; readonly href: string }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));
jest.mock('../../components/roleSession', () => ({
  getRoleSessionSnapshot: jest.fn(),
  subscribeRoleSession: () => () => {},
  clearRoleSession: jest.fn(),
  loadAuthoritativeRoleSession: jest.fn(),
  persistAuthoritativeRoleSession: jest.fn(),
}));

const read = (file: string) => fs.readFileSync(path.join(__dirname, '../..', file), 'utf8').replace(/\r\n/g, '\n');
const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');
const GLOBALS = strip(read('app/globals.css'));
const SHEETS = strip(readDesignSystemCss(DESIGN_SYSTEM_ENTRY).replace(/\r\n/g, '\n'));

const RULE = /\n(\[data-session-bar\][^{]*:focus-visible[^{]*)\{([^}]*)\}/.exec(GLOBALS);
const SELECTOR = RULE?.[1].trim() ?? '';
const BODY = RULE?.[2] ?? '';

type Rgb = [number, number, number];
const rgb = (hex: string): Rgb => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb;
function contrast(a: Rgb, b: Rgb): number {
  const luminance = (colour: Rgb) => {
    const [r, g, bl] = colour.map((c) => c / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
/** A token as the bar resolves it: the :root value. The bar is outside every
    room, so no .ge-* ramp reaches it. */
function rootToken(name: string): Rgb {
  const found = [...SHEETS.matchAll(/\n:root\s*\{([^}]*)\}/g)]
    .flatMap((m) => [...m[1].matchAll(new RegExp(String.raw`${name}\s*:\s*(#[0-9a-fA-F]{6})\b`, 'g'))])
    .pop();
  if (!found) throw new Error(`token ${name} not found`);
  return rgb(found[1]);
}

afterEach(cleanup);

describe('U-21: the session bar focus ring', () => {
  it('is a solid ring of at least 2px, standing off the control', () => {
    expect(BODY).toMatch(/outline:\s*3px solid var\(--brass-200\)/);
    expect(BODY).toMatch(/outline-offset:\s*3px/);
  });

  it('clears 3:1 on every stop of the leather, and on the brass glow inside it', () => {
    const leather = /\n\.mat-leather \{([^}]*)\}/.exec(SHEETS)![1];
    const grounds = (leather.match(/#[0-9a-fA-F]{6}\b/g) ?? []).map(rgb);
    expect(grounds.length).toBeGreaterThanOrEqual(3);
    // The shared controls also carry --focus: brass-400 at .55, 3px, filling the offset.
    const glow = rootToken('--brass-400');
    const glowed = grounds.map((ground) => glow.map((c, i) => c * 0.55 + ground[i] * 0.45) as Rgb);
    const ink = rootToken('--brass-200');
    for (const ground of [...grounds, ...glowed]) expect(contrast(ink, ground)).toBeGreaterThanOrEqual(3);
  });

  it('wears a colour no header control rests or hovers in', () => {
    const css = `${SHEETS}\n${GLOBALS}`;
    const ruleColours = ['.corridor-trigger', '.catalog-hint', '.corridor-door', '.job-bar__link', '.leather-tag'].flatMap((name) => {
      const selector = name.replace('.', String.raw`\.`);
      const found = [...css.matchAll(new RegExp(String.raw`\n${selector}(?![\w-])[^{};]*\{([^}]*)\}`, 'g'))];
      // A selector that matches no rule would let its colours go unchecked.
      expect([name, found.length > 0]).toEqual([name, true]);
      return found.flatMap((m) => m[1].match(/(?:border|outline)[a-z-]*:[^;]*/g) ?? []);
    });
    expect(ruleColours.length).toBeGreaterThanOrEqual(5);
    const resting = [read('components/sessionBarControls.ts'), ...ruleColours].join('\n');
    expect(resting).toMatch(/brass-500/);
    expect(resting).not.toMatch(/(?:border|outline)[^\n]*brass-200/);
  });

  it.each(['athlete', 'coach', 'parent', 'admin', 'platform_owner', 'staff', 'volunteer', 'board'])(
    'reaches every control on a %s header',
    (role) => {
      (getRoleSessionSnapshot as jest.Mock).mockReturnValue({ role, expiresAt: Date.now() + 60_000 });
      render(<GlobalRoleHeader />);
      const header = screen.getByRole('banner');
      const controls = [...header.querySelectorAll('a[href], button')];
      expect(controls.length).toBeGreaterThanOrEqual(4);
      const unreached = controls.filter((control) => !control.matches(SELECTOR.replace(':focus-visible', '')));
      expect(unreached.map((control) => control.textContent)).toEqual([]);
    },
  );
});
