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
import { beside, buttons, post, rope, sheets, wall, WAYS } from './wear/compose';
import { landed, MARKS, MOCKUP, staysClean } from './wear/marks';
import { FREE, OWN_BRASS, OWN_CARDS, OWN_FRAMES, OWN_SHEETS, OWN_STEEL, places, rules } from './wear/rules';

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
/** How much is drawn in one: its shapes. */
const shapes = (picture: string) => picture.split('<path ').length - 1;
/** Everything that hangs in a room but its wall. */
const hung = (share: number, room: 'floor' | 'corner') => { const { hides, frames, brass, steel, pad, tags, card } = beside(share, room); return [...sheets(share, room), ...buttons(share, room), ...hides, ...Object.values(frames), brass, steel, pad, ...tags, card, post(share), rope(share, 0)]; };
const hundred = Array.from({ length: 101 }, (_, i) => i / 100);

describe('the marks', () => {
  it('come one after another, often, and never go away', () => {
    expect(landed(0)).toBe(0);
    expect(landed(1)).toBe(MARKS.length);
    const counts = hundred.map(landed);
    counts.forEach((count, i) => expect(count).toBeGreaterThanOrEqual(counts[Math.max(0, i - 1)]));
    // Never a long wait for the next.
    MARKS.forEach(([time], i) => expect(time - (MARKS[i - 1]?.[0] ?? 0)).toBeLessThanOrEqual(0.045));
    expect(MARKS.map(([time]) => time)).toEqual([...MARKS.map(([time]) => time)].sort((a, b) => a - b));
  });

  it('are the ones of the mockup, at the times the owner approved', () => {
    expect(MOCKUP).toHaveLength(78);
    expect(MOCKUP.slice(0, 6).map(([time]) => time)).toEqual([0.012, 0.016, 0.018, 0.02, 0.022, 0.026]);
    expect(MOCKUP.slice(-4).map(([time]) => time)).toEqual([0.95, 0.96, 0.97, 0.98]);
    expect(MARKS.filter((mark) => MOCKUP.includes(mark))).toEqual(MOCKUP);
  });

  it('stay small and often to the half, and come faster and larger to the end', () => {
    // The owner: "even more gradual, more often, and more wear and tear at the end".
    expect(MARKS.filter(([time]) => time <= 0.6)).toEqual(MOCKUP.filter(([time]) => time <= 0.6));
    const between = (from: number, to: number) => MARKS.filter(([time]) => time > from && time <= to);
    for (const from of [0.6, 0.8]) expect(between(from, from + 0.2).length).toBeGreaterThan(between(0.4, 0.6).length * 1.5);
    const large = (from: number, to: number) => between(from, to).filter(([, , , size]) => size > 3).length;
    expect(large(0.8, 1)).toBeGreaterThan(large(0.6, 0.8));
    const largest = (from: number, to: number) => Math.max(...between(from, to).map(([, , , size]) => size));
    expect([largest(0, 0.5), largest(0.6, 0.8), largest(0.8, 1)]).toEqual([3, 5, 6]);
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

  it('are on sheets, buttons, leather, boards, brass, tags, posts and ropes too, and never fewer', () => {
    const [none, few, half, all] = [0, 0.2, 0.5, 1].map((share) => hung(share, 'floor').map(shapes));
    expect(all.length).toBeGreaterThan(18);
    expect(none.every((one) => one === 0)).toBe(true);
    all.forEach((one, i) => { expect(half[i]).toBeGreaterThanOrEqual(few[i]); expect(one).toBeGreaterThanOrEqual(half[i]); expect(one).toBeGreaterThan(0); });
    expect(all.reduce((sum, one) => sum + one)).toBeGreaterThan(half.reduce((sum, one) => sum + one) * 1.3);
  });

  it('are other ones on each sheet beside another: seven ways, and no two torn alike', () => {
    const worn = sheets(1, 'floor');
    expect(worn).toHaveLength(WAYS);
    expect(new Set(worn).size).toBe(WAYS);
    // What is torn is drawn in the dark of the wall behind it: no such shape is on two of them.
    const tears = worn.flatMap((one) => [...decodeURIComponent(one).matchAll(/fill='#120b07'[^>]*d='([^']+)'/g)].map(([, d]) => d));
    expect(tears.length).toBeGreaterThan(WAYS * 2);
    expect(new Set(tears).size).toBe(tears.length);
  });

  it.each([
    ['side by side in one box', (n: number) => Array.from({ length: n }, () => '<i class="sheet"></i>').join('')],
    ['each in a box of its own', (n: number) => Array.from({ length: n }, () => '<div><i class="sheet"></i></div>').join('')],
    ['each in a box in a box', (n: number) => Array.from({ length: n }, () => '<section><div><i class="sheet"></i></div></section>').join('')],
  ])('are dealt out so that neighbours differ, %s', (_how, page) => {
    document.body.innerHTML = `<main><div>${page(16)}</div></main>`;
    const dealt = [...document.querySelectorAll('.sheet')].map((one) => Array.from({ length: WAYS }, (_, way) => way).filter((way) => one.matches(`:is(${places(way)})`)));
    document.body.innerHTML = '';
    expect(dealt).toHaveLength(16);
    expect(dealt.every((ways) => ways.length === 1)).toBe(true);
    // Not its neighbour's, and not the one's under it in rows of two to six.
    dealt.forEach(([way], i) => { for (const apart of [1, 2, 3, 4, 5, 6]) if (i >= apart) expect([i, apart, dealt[i - apart][0] === way]).toEqual([i, apart, false]); });
  });

  it('lie in other places in every room, and in the same places every time', () => {
    const where = ROOMS.filter((room) => !['clinic', 'safety', 'plain'].includes(room)).map((room) => pieces(wall(1, room)).map((one) => one.match(/^<svg x='[^']*' y='[^']*'/)?.[0]).join());
    expect(where[0].length).toBeGreaterThan(500);
    expect(new Set(where).size).toBe(where.length);
    expect(wall(1, 'floor')).toBe(wall(1, 'floor'));
  });

  it('say nothing: no letter, no number and no picture from anywhere is in one', () => {
    const all = [wall(1, 'floor'), wall(1, 'corner'), ...hung(1, 'floor'), ...hung(1, 'corner')].map((one) => decodeURIComponent(one)).join('');
    expect(all.length).toBeGreaterThan(100_000);
    expect(all).not.toMatch(/<(?:text|tspan|image|foreignObject|script|animate|filter|a)\b|NaN|undefined|Infinity/);
    expect([...all.matchAll(/url\(([^)]{0,30})/g)].map(([, one]) => one).filter((one) => !/^(?:#|"data:image)/.test(one))).toEqual([]);
  });
});

/** The parts and cards that are kept up wherever they stand, and in how many places each says so. */
const KEPT: [file: string, marks: number][] = [
  ['components/RefusalStamp.tsx', 2], ['components/SafetyAttentionBadge.tsx', 2], ['components/MedicalRestrictionNotice.tsx', 2], ['components/MedicalRestrictionsPanel.tsx', 1], ['components/TrainingHoldBanner.tsx', 2],
  ['components/PastTrainingHolds.tsx', 1], ['components/PainReportsPanel.tsx', 1], ['components/PainNoteReader.tsx', 2], ['components/MyInjuries.tsx', 1], ['components/ReturnPlanBlock.tsx', 1], ['components/AthletePhysicalsPanel.tsx', 1],
  ['components/SparringIncidentsPanel.tsx', 1], ['components/SparringSymptomCheck.tsx', 1], ['components/SessionContactLevels.tsx', 3], ['components/MinorLimitsPanel.tsx', 1], ['components/AthleteMediaConsentPanel.tsx', 1], ['components/UsabMembershipPanel.tsx', 1],
  // The Morning check on the gym office, with its slips and Open Safety Review; the Safety & Consent card on the family home; what needs a coach; how an athlete feels.
  ['components/GymOfficeSafetyStrip.tsx', 1], ['components/ParentHub.tsx', 1], ['components/CoachNeedsYouStrip.tsx', 1], ['components/CoachHomeBoard.tsx', 1], ['components/RoleSummaryPanels.tsx', 1], ['app/shadow/scout/page.tsx', 1],
];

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

describe('what is kept up on a page that wears', () => {
  /** A sheet with this in it, or this itself: whether wear may be laid on it. */
  const mayWear = (inside: string, on = '<div class="mat-paper" id="it">') => {
    document.body.innerHTML = `<main>${on}${inside}</div></main>`;
    const may = document.getElementById('it')!.matches(`#it${FREE}`);
    document.body.innerHTML = '';
    return may;
  };

  it('is not an ordinary sheet', () => {
    for (const plain of ['', '<h2>Class tonight</h2><a href="/schedule">Open Schedule</a>', '<span class="badge badge--filed">Filed</span>', '<span class="badge badge--cleared">Done</span>']) expect([plain, mayWear(plain)]).toEqual([plain, true]);
  });

  it.each([
    ['a part that says so', '<section data-kept=""></section>'],
    ['the medical stop', '<span class="badge badge--locked">Not cleared</span>'],
    ['a restriction', '<span class="badge badge--restricted">Restricted</span>'],
    ['a warning', '<div class="alert alert--warning"></div>'],
    ['a critical notice', '<div class="alert alert--critical"></div>'],
    ['words in the colour of a warning', '<p class="text-[color:var(--restricted-ink)]">Not saved</p>'],
    ...['/parent/safety', '/parent/consent', '/admin/waiver-status', '/coach/medical-restrictions', '/coach/injuries', '/coach/sparring-caps', '/admin/compliance-center', '/admin/escalations', '/coach/athlete-limits', '/coach/credentials'].map((to): [string, string] => [`a way to ${to}`, `<a class="btn" href="${to}">Open</a>`]),
  ])('is a sheet with %s on it', (_what, inside) => expect(mayWear(inside)).toBe(false));

  it.each([
    ['a notice', '<div class="alert mat-paper" id="it">'], ['something that is called out', '<div role="alert" class="mat-paper" id="it">'], ['a tag', '<div class="badge" id="it">'], ['a stamp', '<div class="stamp" id="it">'],
    ['a plate', '<div class="plaque" id="it">'], ['an unread flag', '<div data-unread="" id="it">'], ['a sheet inside a part that is kept', '<section data-kept=""><div class="mat-paper" id="it">'], ['a sheet inside a notice', '<div class="alert"><div class="mat-paper" id="it">'],
    ['a sheet that leads to safety', '<a href="/coach/athlete-safety" class="tile" id="it">'],
  ])('is %s', (_what, on) => expect(mayWear('', on)).toBe(false));

  it.each(KEPT)('is %s, in the markup of each', (file, marks) => {
    // The part or the card is about nothing else: it says so on the outside of every form it takes.
    expect(read(file).match(/\bdata-kept=""/g)).toHaveLength(marks);
  });

  it('is every part whose name says what it is about', () => {
    const names = (readdirSync(path.join(WEB, 'components')) as string[]).filter((file) => /^(?!.*\.test\.).*\.tsx$/.test(file) && /Safety|Medical|Consent|Waiver|Injur|Pain(?!t)|Refusal|TrainingHold|Physicals|Sparring(?!Report)|ReturnPlan|MinorLimits|ContactLevels/.test(file));
    expect(names.length).toBeGreaterThan(12);
    const known = KEPT.map(([file]) => path.basename(file));
    expect(names.filter((name) => !known.includes(name))).toEqual([]);
  });
});

describe('the sheet it is written in', () => {
  const nine = (name: string) => `url("data:${name}") 4 4 / 4px 4px`;
  const css = rules({
    share: 0.5, wall: 'url("data:w")', sheets: Array.from({ length: WAYS }, (_, i) => nine(`s${i}`)), buttons: [nine('b')], ropes: ['url("data:r")'], post: undefined,
    beside: { hides: ['none', nine('h')], frames: { 8: nine('f8'), 14: nine('f14') }, brass: nine('m'), steel: nine('i'), pad: nine('p'), tags: [nine('t')], card: nine('c') },
  });
  const each = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, on, says]) => ({ on: on.replace('@media screen and (forced-colors: none)', '').trim(), says }));

  it('is for a screen, for the new look, and moves, hides or covers nothing', () => {
    expect(css.trim()).toMatch(/^@media screen and \(forced-colors: none\)\{[\s\S]*\}$/);
    expect(each.length).toBeGreaterThan(10);
    expect(each.filter(({ on }) => !on.startsWith(":root[data-look='new']") && on !== '.wear-wall').map(({ on }) => on)).toEqual([]);
    expect(css).not.toMatch(/animation|transition|filter|!important|[;{](?:display|opacity|visibility):|(?:^|[;{])(?:margin|padding|width|height|color|font)[\w-]*:/);
    // The wall's own layer, and the ones that lie over a frame and under its words.
    const layers = each.filter(({ says }) => /z-index/.test(says));
    expect(layers).toHaveLength(5);
    layers.forEach(({ on, says }) => { expect([on, says.includes('z-index:-1') && says.includes('pointer-events:none')]).toEqual([on, true]); expect(on === '.wear-wall' || on.endsWith('::after')).toBe(true); });
    expect(each.filter(({ says }) => /position:(?!fixed|absolute)/.test(says)).every(({ says }) => says === 'position:relative;isolation:isolate')).toBe(true);
    expect(each.find(({ on }) => on === '.wear-wall')?.says).toMatch(/z-index:-1;pointer-events:none/);
  });

  it('gives a word on a bare wall more shade, and a dark word on paper none', () => {
    // --under-stamp is 'none' on paper, so a shade in that colour is no shade there.
    const heading = each.find(({ on }) => on.includes('h1, h2, h3'))?.says ?? '';
    expect(heading.match(/var\(--under-stamp\)/g)).toHaveLength(5);
    expect(heading).not.toMatch(/#|rgb\(/);
    expect(read('app/house-look.css')).toMatch(/--mark: var\(--paper-mark\); --under-stamp: none;/);
  });

  it('names no tag, stamp, notice, field or photo but to leave it out', () => {
    const named = css.replaceAll(FREE, '').replaceAll(FREE.slice(0, FREE.indexOf(':not(:has(')), '').replace(/:has\(\[data-kept\][^{]*?\) \*\)/g, '');
    expect(named).not.toMatch(/\.(?:badge|stamp|alert|plaque|input|select|textarea|photo|frame-in)|video|img|data-refusal/);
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

  it.each([...OWN_CARDS, ...OWN_FRAMES, ...OWN_STEEL].map(([sheet, name]): [string, string] => [sheet, name]))("draws over nothing a room has drawn there itself: %s %s", (sheet, name) => {
    // It borrows the ::after and makes a layer of the thing, so neither may be in use.
    const file = (readdirSync(WEB, { recursive: true }) as string[]).find((one) => !one.includes('node_modules') && one.endsWith(`/${sheet}.module.css`));
    const text = read(file!).replace(/\/\*[\s\S]*?\*\//g, '');
    expect(text).toMatch(new RegExp(`\\.${name}(?![\\w-])`));
    expect(text).not.toMatch(new RegExp(`\\.${name}(?![\\w-])[^,{ ]*::after`));
    expect([...text.matchAll(new RegExp(`(?:^|[}\\s])\\.${name}\\s*\\{([^}]*)`, 'g'))].map(([, says]) => says).join(';')).not.toMatch(/position:\s*(?:absolute|fixed|sticky)|overflow:\s*(?:hidden|auto|scroll)/);
  });

  it("takes no border from a room's own sheet: the ones it names have none", () => {
    const files = readdirSync(WEB, { recursive: true }) as string[];
    for (const [sheet, name, inside] of [...OWN_SHEETS, ...OWN_BRASS]) {
      const file = files.find((one) => !one.includes('node_modules') && one.endsWith(`/${sheet}.module.css`));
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
