/**
 * @jest-environment jsdom
 */

// THE WEAR OF A PROGRAM: nothing at the start and nothing in the old look, more as the
// weeks go by and never less, never in a room that is kept clean, and never a request.
// How it looks, and that no word is harder to read, is measured in a browser.

import '@testing-library/jest-dom';
import { act, render, waitFor } from '@testing-library/react';
import { usePathname } from 'next/navigation';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { LOOK_KEY } from './looks';
import { ROOMS } from './roomOf';
import WallWear from './WallWear';
import { boards, buttons, post, rope, sheets, wall } from './wear/compose';
import { landed, MARKS, staysClean } from './wear/marks';
import { OWN_SHEETS, rules } from './wear/rules';

jest.mock('next/navigation', () => ({ usePathname: jest.fn(() => '/coach') }));
const at = usePathname as unknown as jest.Mock;
const WEB = path.join(__dirname, '../..');
const read = (file: string) => readFileSync(path.join(WEB, file), 'utf8');
const asked = jest.fn();

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  at.mockReturnValue('/coach');
  asked.mockClear();
  global.fetch = asked as unknown as typeof fetch;
});
afterEach(() => {
  jest.restoreAllMocks();
  window.history.replaceState(null, '', '/');
});

/** The page at an address, after whatever was going to be drawn is drawn. */
async function open(address: string) {
  window.history.replaceState(null, '', address);
  at.mockReturnValue(address.split('?')[0]);
  const page = render(<><WallWear /><main>the page</main></>);
  await act(async () => { await import('./wear/DrawnWear'); });
  return page;
}
const layer = (page: { container: HTMLElement }) => page.container.querySelector<HTMLElement>('.wear-wall');

describe('when there is nothing', () => {
  it.each(['/coach', '/coach?wear=0', '/coach?wear=lots', '/coach?wear=-5', '/coach?wear=1e2', '/coach?wear=100&look=old'])('adds nothing to the page at %s', async (address) => {
    const page = await open(address);
    expect(page.container.innerHTML).toBe('<main>the page</main>');
    expect(asked).not.toHaveBeenCalled();
  });

  it('adds nothing on a device that keeps the old look', async () => {
    window.localStorage.setItem(LOOK_KEY, 'old');
    expect((await open('/coach?wear=100')).container.innerHTML).toBe('<main>the page</main>');
  });

  it('adds nothing where a tab may keep nothing', async () => {
    jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
    expect((await open('/coach?wear=100')).container.innerHTML).toBe('<main>the page</main>');
  });
});

describe('the share', () => {
  it('is what the address said, kept for this tab, until an address says another', async () => {
    const page = await open('/coach?wear=50');
    await waitFor(() => expect(layer(page)).toHaveAttribute('data-landed', String(landed(0.5))));
    page.unmount();
    const later = await open('/admin/people');
    await waitFor(() => expect(layer(later)).toHaveAttribute('data-landed', String(landed(0.5))));
    later.unmount();
    expect(layer(await open('/admin/people?wear=0'))).toBeNull();
    expect(window.localStorage.getItem('ppbf.wear')).toBeNull();
  });

  it('is never more than the whole', async () => {
    const page = await open('/coach?wear=400');
    await waitFor(() => expect(layer(page)).toHaveAttribute('data-landed', String(MARKS.length)));
  });

  it('draws a layer that says nothing, takes nothing and asks for nothing', async () => {
    const page = await open('/coach?wear=100');
    await waitFor(() => expect(layer(page)).not.toBeNull());
    expect(layer(page)).toHaveAttribute('aria-hidden', 'true');
    expect(layer(page)).toBeEmptyDOMElement();
    expect(page.container.querySelectorAll('.wear-wall, style')).toHaveLength(2);
    expect(page.getByRole('main')).toHaveTextContent(/^the page$/);
    expect(asked).not.toHaveBeenCalled();
  });
});

/** Every mark in a picture, one by one. */
const pieces = (picture: string) => (picture === 'none' ? [] : decodeURIComponent(picture.slice(picture.indexOf(',') + 1)).replace(/<defs>.*?<\/defs>/, '').split(/(?=<svg x=)/).slice(1).map((one) => one.replace(/<\/svg>"\)$/, '')));
const hundred = Array.from({ length: 101 }, (_, i) => i / 100);

describe('the marks', () => {
  it('come one after another, often, and never go away', () => {
    expect(landed(0)).toBe(0);
    expect(landed(1)).toBe(78);
    const counts = hundred.map(landed);
    counts.forEach((count, i) => expect(count).toBeGreaterThanOrEqual(counts[Math.max(0, i - 1)]));
    // Never a long wait for the next.
    MARKS.forEach(([time], i) => expect(time - (MARKS[i - 1]?.[0] ?? 0)).toBeLessThanOrEqual(0.045));
    expect(MARKS.map(([time]) => time)).toEqual([...MARKS.map(([time]) => time)].sort((a, b) => a - b));
  });

  it('are the ones of the mockup, at the times the owner approved', () => {
    expect(MARKS.slice(0, 6).map(([time]) => time)).toEqual([0.012, 0.016, 0.018, 0.02, 0.022, 0.026]);
    expect(MARKS.slice(-4).map(([time]) => time)).toEqual([0.95, 0.96, 0.97, 0.98]);
  });

  it.each(['floor', 'corner', 'frontdesk', 'family'] as const)('stay where they landed on the wall of %s, with the new ones beside them', (room) => {
    let before: string[] = [];
    for (const share of [0, 0.03, 0.2, 0.5, 0.8, 1]) {
      const now = pieces(wall(share, room));
      expect(now).toHaveLength(MARKS.filter(([time, on]) => share > 0 && time <= share && (on === 'wall' || on === 'post')).length);
      expect(now.slice(0, before.length)).toEqual(before);
      before = now;
    }
  });

  it('are on sheets, buttons, leather, posts and ropes too, more and more of them', () => {
    const count = (share: number) => [...sheets(share, 'floor'), ...buttons(share, 'floor'), ...boards(share, 'floor'), post(share), rope(share, 0)].map((one) => pieces(one).length);
    const [few, half, all] = [0.2, 0.5, 1].map(count);
    few.forEach((one, i) => { expect(half[i]).toBeGreaterThanOrEqual(one); expect(all[i]).toBeGreaterThan(half[i]); });
    expect(count(0).every((one) => one === 0)).toBe(true);
    // Sheets beside each other are not copies.
    expect(new Set(sheets(1, 'floor')).size).toBe(5);
  });

  it('lie in other places in every room, and in the same places every time', () => {
    const where = ROOMS.filter((room) => !['clinic', 'safety', 'plain'].includes(room)).map((room) => pieces(wall(1, room)).map((one) => one.match(/^<svg x='[^']*' y='[^']*'/)?.[0]).join());
    expect(where[0].length).toBeGreaterThan(500);
    expect(new Set(where).size).toBe(where.length);
    expect(wall(1, 'floor')).toBe(wall(1, 'floor'));
  });

  it('say nothing: no letter, no number and no picture from anywhere is in one', () => {
    const all = decodeURIComponent([wall(1, 'floor'), wall(1, 'corner'), ...sheets(1, 'floor'), ...buttons(1, 'floor'), ...boards(1, 'floor'), post(1), rope(1, 0)].join(''));
    expect(all.length).toBeGreaterThan(100_000);
    expect(all).not.toMatch(/<(?:text|tspan|image|foreignObject|script|animate|filter|a)\b|NaN|undefined|Infinity/);
    expect([...all.matchAll(/url\(([^)]{0,30})/g)].map(([, one]) => one).filter((one) => !/^(?:#|"data:image)/.test(one))).toEqual([]);
  });
});

/** Every page that is kept clean. A page that joins or leaves this list does so on purpose. */
const CLEAN = [
  '/activate', '/admin/athlete-consent', '/admin/compliance-center', '/admin/consent', '/admin/credentials', '/admin/data-deletion', '/admin/escalations',
  '/admin/feedback', '/admin/safety-escalations', '/admin/safety-flags', '/admin/safety-review', '/admin/video-compliance', '/admin/waiver-status',
  '/athlete/dashboard/sparring', '/athlete/sign-in', '/auth/link', '/board/compliance-monitoring', '/board/escalation-monitoring',
  '/board/safety-director', '/change-pin', '/coach/athlete-limits', '/coach/athlete-safety', '/coach/credentials', '/coach/injuries',
  '/coach/medical-restrictions', '/coach/pressure-contact-steps', '/coach/sparring-caps', '/coach/sparring-exposure', '/coach/sports-medicine',
  '/coach/usa-boxing', '/director/dashboard', '/login', '/parent/consent', '/parent/safety', '/print', '/privacy', '/refund-policy', '/staff-credentials',
  '/wall',
];

describe('where wear never goes', () => {
  const pages = (readdirSync(path.join(WEB, 'app'), { recursive: true }) as string[])
    .filter((file) => path.basename(file) === 'page.tsx')
    .map((file) => `/${path.dirname(file).split(path.sep).join('/')}`.replace(/^\/\.$/, '/'));

  it('is the clinic, the safety desk, whatever is about health, consent or papers, the TV, print and the ways in', () => {
    expect(pages.length).toBeGreaterThan(150);
    expect(pages.filter(staysClean).sort()).toEqual(CLEAN);
  });

  it.each(['/coach/medical-restrictions', '/coach/injuries', '/admin/consent', '/admin/waiver-status', '/admin/safety-flags', '/director/dashboard', '/parent/consent', '/parent/safety', '/wall', '/print', '/login'])('%s stays clean at the very end', async (address) => {
    expect((await open(`${address}?wear=100`)).container.innerHTML).toBe('<main>the page</main>');
  });
});

describe('the sheet it is written in', () => {
  const css = rules({ share: 0.5, wall: 'url("data:w")', sheets: ['url("data:0")', 'url("data:1")'], buttons: ['url("data:b")'], boards: ['none', 'url("data:d")'], ropes: ['url("data:r")'], post: undefined });
  const each = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, on, says]) => ({ on: on.replace('@media screen', '').trim(), says }));

  it('is for a screen, for the new look, and moves, hides or covers nothing', () => {
    expect(css.trim()).toMatch(/^@media screen\{[\s\S]*\}$/);
    expect(each.length).toBeGreaterThan(10);
    expect(each.filter(({ on }) => !on.startsWith(":root[data-look='new']") && on !== '.wear-wall').map(({ on }) => on)).toEqual([]);
    expect(css).not.toMatch(/animation|transition|filter|!important|[;{](?:display|opacity|content|visibility):|(?:^|[;{])(?:margin|padding|width|height|color|font)[\w-]*:/);
    expect(each.filter(({ says }) => /position|z-index/.test(says)).map(({ on }) => on)).toEqual(['.wear-wall']);
    expect(each.find(({ on }) => on === '.wear-wall')?.says).toMatch(/z-index:-1;pointer-events:none/);
  });

  it('gives a word on a bare wall more shade, and a dark word on paper none', () => {
    // --under-stamp is 'none' on paper, so a shade in that colour is no shade there.
    const heading = each.find(({ on }) => on.includes('h1, h2, h3'))?.says ?? '';
    expect(heading.match(/var\(--under-stamp\)/g)).toHaveLength(5);
    expect(heading).not.toMatch(/#|rgb\(/);
    expect(read('app/house-look.css')).toMatch(/--mark: var\(--paper-mark\); --under-stamp: none;/);
  });

  it('names no tag, stamp, notice, field or photo', () => {
    expect(css).not.toMatch(/\.(?:badge|stamp|alert|plaque|input|select|textarea|photo|frame-in)|video|img/);
  });

  it('leaves a button that is picked, busy, off or dangerous its own plain ground', () => {
    const button = each.find(({ says }) => says.includes('data:b'))?.on ?? '';
    for (const state of ['.btn--danger', ':disabled', "[aria-disabled='true']", "[aria-busy='true']", "[aria-pressed='true']", '[aria-current]', "[aria-selected='true']"]) expect(button).toContain(state);
  });

  it('still fits the house look: a sheet there has one strip for a border, and --stock first on its ground', () => {
    const house = read('app/house-look.css');
    expect(house).toContain('background: var(--stock) 0 0 / 512px, var(--stock-color); background-blend-mode: normal; color: #17120e; border: 0; border-top: 5px solid var(--edge);');
    expect(house).toContain(':is(.tile, .stat) { background: var(--stock) 0 0 / 512px, var(--stock-color); border: 0; border-bottom: 5px solid var(--edge);');
  });

  it("takes no border from a room's own sheet: the ones it names have none", () => {
    const files = readdirSync(WEB, { recursive: true }) as string[];
    for (const [sheet, name, inside] of OWN_SHEETS) {
      const file = files.find((one) => !one.includes('node_modules') && one.endsWith(`${sheet}.module.css`));
      expect([sheet, file]).toEqual([sheet, expect.any(String)]);
      const text = read(file!).replace(/\/\*[\s\S]*?\*\//g, '').replace(/@media \(forced-colors: active\)[^{]*\{(?:[^{}]|\{[^{}]*\})*\}/g, '');
      const on = new RegExp(`\\.${name}${(inside ?? '').replace(/ > /g, ' (?:> )?').replace('(?:> )?tbody', 'tbody')}\\s*$`);
      const own = [...text.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, where]) => where.split(',').some((one) => on.test(one.trim())));
      expect([sheet, name, own.length > 0]).toEqual([sheet, name, true]);
      expect([sheet, name, own.map(([, , says]) => says).join(';').match(/(?:^|[;\s])border(?:-(?:top|right|bottom|left|image|width|style))?:(?!\s*(?:0|none))[^;]*/)]).toEqual([sheet, name, null]);
    }
  });
});

it('hangs once, in the layout, before everything else that is drawn', () => {
  const layout = read('app/layout.tsx');
  expect(layout.match(/<WallWear \/>/g)).toHaveLength(1);
  expect(layout.indexOf('<WallWear />')).toBeLessThan(layout.indexOf('<GlobalRoleHeader />'));
  expect(layout.indexOf('<WallWear />')).toBeGreaterThan(layout.indexOf('<PlateVariantGround>'));
});
