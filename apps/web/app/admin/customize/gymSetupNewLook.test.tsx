/**
 * @jest-environment jsdom
 */

// SETTING UP THE GYM IN BOTH LOOKS (issue #3131, lane P), through the page itself and every panel on it. The new look
// is a drawing: the same reads, words, presses and refusals. So the page is drawn both ways from one server, and
// whatever the old one says or offers the new one must too, in the same order. The one thing left out is the small
// "Customize the gym" line over the same title.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';

import CustomizePage from './page';

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => <a href={href} {...rest}>{children}</a>,
}));
jest.mock('@/lib/apiBase', () => ({ apiBase: () => '' }));

type Answer = object | 'fails' | 'waiting' | 'lost';
/** What the server says to "METHOD address", the first part of it that fits. */
type Server = Record<string, Answer>;
const GYM: Server = {
  'auth/session': { authenticated: true, role: 'organization_admin', organization_id: 'o', auth_provider: 'microsoft', account_id: 'me' },
  'POST /api/pilot/admin/gym-photos': { ok: true, message: 'On the wall.' },
  'DELETE /api/pilot/admin/gym-photos': { ok: true },
  'admin/gym-photos': { ok: true, uploaded: ['floor'] },
  'admin/organization-profile': { ok: true, legal_name: 'Example Gym', public_pages: false, profile: {} },
  'PUT /api/pilot/gym-tablet/idle': { ok: true, idle_minutes: 30, is_default: false },
  'gym-tablet/idle': { ok: true, idle_minutes: 60, is_default: true },
  'stopped-coming/gap': { ok: true, gap_days: 14, is_default: true, choices: [7, 14, 21, 28, 42, 56] },
  'email-alerts/gym': { ok: true, events: [
    ...['safety_escalation', 'parent_reply', 'guardian_message', 'gym_notice'].map((event_kind) => ({ user_type: 'staff', event_kind, ticked: event_kind !== 'parent_reply', is_default: true })),
    ...['family_note', 'gym_notice'].map((event_kind) => ({ user_type: 'parent', event_kind, ticked: true, is_default: true })),
    ...['coach_message', 'gym_notice'].map((event_kind) => ({ user_type: 'adult_athlete', event_kind, ticked: true, is_default: true })),
  ] },
  'announcements/get': { ok: true, announcements: [] },
};
let asked: string[] = [];
const settle = () => act(async () => { for (let i = 0; i < 15; i += 1) await Promise.resolve(); });

async function open(look: 'old' | 'new', server: Server) {
  cleanup();
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  asked = [];
  global.fetch = jest.fn((url: string, init?: RequestInit) => {
    const line = `${init?.method ?? 'GET'} ${url}`;
    const body = init?.body instanceof FormData ? [...init.body].map(([key, value]) => `${key}=${value instanceof File ? value.name : String(value)}`).join('&') : String(init?.body ?? '');
    asked.push(`${line} ${body} ${init?.credentials}`);
    const said = server[Object.keys(server).find((part) => line.includes(part)) ?? ''] ?? {};
    if (said === 'waiting') return new Promise(() => {});
    if (said === 'lost') return Promise.reject(new TypeError('Failed to fetch'));
    const status = said === 'fails' ? 500 : (said as { status?: number }).status ?? 200;
    return Promise.resolve({ ok: status < 300, status, json: async () => (said === 'fails' ? {} : said) });
  }) as unknown as typeof fetch;
  const { container } = render(<CustomizePage />);
  await settle();
  return container;
}

const clean = (text: string | null) => (text ?? '').replace(/\s+/g, ' ').trim();
function told(box: HTMLElement) {
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  const words: string[] = [];
  while (walker.nextNode()) { const text = clean(walker.currentNode.textContent); if (text) words.push(text); }
  return {
    words,
    headings: [...box.querySelectorAll('h1, h2, h3, h4')].map((one) => `${one.tagName} ${one.id} ${clean(one.textContent)}`),
    parts: [...box.querySelectorAll('section, nav, fieldset')].map((one) => `${one.tagName} ${one.getAttribute('aria-label') ?? one.getAttribute('aria-labelledby')}`),
    pictures: [...box.querySelectorAll('img')].map((one) => `${one.getAttribute('src')} ${one.alt}`),
    offers: [...box.querySelectorAll('a, button, input, select, option, textarea')].map((one) => [
      one.tagName, one.getAttribute('aria-label') ?? (one as HTMLInputElement).labels?.[0]?.textContent ?? clean(one.textContent), one.getAttribute('href'), one.id, one.getAttribute('type'),
      (one as HTMLInputElement).disabled, (one as HTMLInputElement).value, (one as HTMLInputElement).checked, one.getAttribute('accept'), one.getAttribute('aria-busy'), one.getAttribute('aria-describedby'),
    ].join('|')),
    // A photograph's state is a tag in words: its colour says no more than they do, and nothing is hidden.
    tags: [...box.querySelectorAll('.badge')].map((one) => `${one.className} ${clean(one.textContent)}`),
    hidden: [...box.querySelectorAll('[hidden], .hidden, .sr-only, .invisible')].map((one) => clean(one.textContent)),
    notices: [...box.querySelectorAll('[role="alert"], [role="status"]')].map((one) => `${one.getAttribute('role')}: ${clean(one.textContent)}`),
    asked: [...asked],
  };
}
async function bothWays(server: Server = {}, then: () => Promise<void> = async () => {}, desk = true) {
  const seen = [];
  for (const look of ['old', 'new'] as const) {
    const box = await open(look, { ...server, ...GYM, ...server });
    expect(box.querySelector('.tags') !== null).toBe(desk && look === 'new');
    await then();
    seen.push(told(box));
  }
  if (desk) expect(seen[0].words.shift()).toBe('Customize the gym');
  expect(seen[1]).toEqual(seen[0]);
  return seen[1];
}
const press = async (name: string | RegExp, nth = 0) => { fireEvent.click(screen.getAllByRole('button', { name })[nth]); await settle(); };
/** Chooses a made-up file for the first frame. */
const choose = () => {
  const box = screen.getAllByLabelText(/JPEG or PNG/)[0] as HTMLInputElement;
  Object.defineProperty(box, 'files', { configurable: true, value: [new File(['x'], 'door.jpg', { type: 'image/jpeg' })] });
};

afterEach(cleanup);

it('says, offers and asks for what the old look does', async () => {
  const seen = await bothWays();
  expect(seen.words).toEqual(expect.arrayContaining(['PLACEHOLDER ILLUSTRATION', 'PHOTOGRAPH UP', 'Not set yet: the default, 1 hour, applies.']));
  expect(seen.headings.filter((one) => one.startsWith('H2 customize-'))).toHaveLength(7);
  expect(seen.pictures).toHaveLength(6);
  expect(seen.words.join(' ')).toContain('not of people — you are the release decision, so look at the photograph before you hang it.');
  expect(readFileSync(path.join(__dirname, 'GymSetupRoom.module.css'), 'utf8')).not.toMatch(/display: none|visibility: hidden|opacity: 0[;.]/);
  expect(seen.offers.filter((one) => one.includes('|checkbox|'))).toHaveLength(8);
});

it('when every setting is still being read, and when none could be', async () => {
  const reads = ['admin/organization-profile', 'gym-tablet/idle', 'stopped-coming/gap', 'email-alerts/gym', 'announcements/get'];
  const all = (answer: Answer) => Object.fromEntries(reads.map((one) => [one, answer]));
  const waiting = await bothWays(all('waiting'));
  expect(waiting.words).toEqual(expect.arrayContaining(['Reading the gym profile…', 'Reading the setting…', 'Reading the email alert choices…']));
  const failed = await bothWays(all('fails'));
  expect(failed.notices.join()).toContain('The setting could not be read. Reload to try again.');
  // A setting that was not read is offered neither on nor off.
  for (const seen of [waiting, failed]) expect(seen.offers.filter((one) => one.includes('|checkbox|') || one.includes('gym-tablet-idle') || one.includes('stopped-coming-gap'))).toEqual([]);
});

it.each([
  ['while the desk opens', { 'admin/gym-photos': 'waiting' }, 'Opening the customization drawer'],
  ['to someone it refuses', { 'admin/gym-photos': { status: 403 } }, 'ADMINS ONLY'],
  ['when the photographs could not be read', { 'admin/gym-photos': 'lost' }, 'ADMINS ONLY'],
  ['to the platform owner', { 'auth/session': { authenticated: true, role: 'platform_owner' } }, 'ADMINS ONLY'],
] as [string, Server, string][])('%s, it is the same page', async (_who, server, says) => {
  expect((await bothWays(server, undefined, false)).words).toContain(says);
});

describe('a photograph', () => {
  it('asks for a file first, says it is being hung, and hangs', async () => {
    expect((await bothWays({}, () => press('Hang the photograph'))).notices).toContain('alert: ▲ NOT HUNGChoose a photograph first.');
    const hang = async () => { choose(); await press('Hang the photograph'); };
    const hanging = await bothWays({ 'POST /api/pilot/admin/gym-photos': 'waiting' }, hang);
    expect(hanging.offers.filter((one) => one.startsWith('BUTTON|Hanging it…|') && one.includes('|true|'))).toHaveLength(1);
    const hung = await bothWays({}, hang);
    expect(hung.words.filter((one) => one === 'PHOTOGRAPH UP')).toHaveLength(2);
    expect(hung.asked.filter((one) => one.startsWith('POST /api/pilot/admin/gym-photos slot=entrance&photo=door.jpg'))).toHaveLength(1);
  });

  it('that is refused says so, and keeps the frame as it was', async () => {
    const refused = await bothWays({ 'POST /api/pilot/admin/gym-photos': { status: 400, ok: false, error: 'That file is not a JPEG or a PNG.' } }, async () => { choose(); await press('Hang the photograph'); });
    expect(refused.notices.join()).toContain('That file is not a JPEG or a PNG.');
    expect(refused.words.filter((one) => one === 'PHOTOGRAPH UP')).toHaveLength(1);
  });

  it('comes down, or says it could not', async () => {
    const down = await bothWays({}, () => press('Take it down'));
    expect(down.notices.join()).toContain('Taken down. The placeholder illustration is back in the frame.');
    expect(down.words).not.toContain('PHOTOGRAPH UP');
    const coming = await bothWays({ 'DELETE /api/pilot/admin/gym-photos': 'waiting' }, () => press('Take it down'));
    expect(coming.offers.find((one) => one.startsWith('BUTTON|Take it down|'))).toMatch(/\|button\|true\|.*\|true\|$/); // disabled, and busy
    const stuck = await bothWays({ 'DELETE /api/pilot/admin/gym-photos': 'lost' }, () => press('Take it down'));
    expect(stuck.notices.join()).toContain('Could not take it down. Try again.');
    expect(stuck.words).toContain('PHOTOGRAPH UP');
  });
});

it('saves the profile on a second press, and the tablet time on one', async () => {
  const armed = await bothWays({}, () => press(/save/i));
  expect(armed.asked.some((one) => one.startsWith('POST /api/pilot/admin/organization-profile'))).toBe(false);
  const saved = await bothWays({}, async () => { await press(/save/i); await press(/save/i); });
  expect(saved.asked.filter((one) => one.startsWith('POST /api/pilot/admin/organization-profile'))).toHaveLength(1);
  const tablet = await bothWays({}, async () => {
    fireEvent.change(screen.getByLabelText('Sign out after'), { target: { value: '30' } });
    const save = document.getElementById('gym-tablet-idle')!.parentElement!.querySelector('button')!;
    fireEvent.click(save); await settle();
  });
  expect(tablet.asked.join('\n')).toContain('PUT /api/pilot/gym-tablet/idle {"idle_minutes":30} include');
  expect((await bothWays({}, () => press('Mark this device as a gym tablet'))).words.join()).not.toContain('Mark this device as a gym tablet');
});

describe('the tags', () => {
  it('lead to the parts in the order of the page, and Quotes, another page, has no number', async () => {
    const box = await open('new', GYM);
    const tags = [...box.querySelectorAll('.tags > a')].map((one) => one.getAttribute('href'));
    expect(tags.slice(0, 7)).toEqual([...box.querySelectorAll('.part > h2')].map((one) => `#${one.id}`));
    expect(tags.slice(7)).toEqual(['/admin/quotes']);
    // The numbers are drawn, for the parts alone, and are not read out as words.
    const sheet = readFileSync(path.join(__dirname, 'GymSetupRoom.module.css'), 'utf8');
    expect(sheet).toMatch(/\.tag\[href\^='#'\]::before \{ counter-increment: tag; content: counter\(tag\); content: counter\(tag\) \/ '';/);
    expect(sheet).toMatch(/\.part > h2::before \{ content: counter\(part\); content: counter\(part\) \/ '';/);
  });
});
