/**
 * @jest-environment jsdom
 */

// TEST DAY IN BOTH LOOKS, through the page itself (issue #3131): one server, two drawings, the same words, controls,
// notices and requests, in the same order. What the page does with an answer is held in page.test.tsx.

import { createHash, webcrypto } from 'node:crypto';
import { TextEncoder as NodeTextEncoder } from 'node:util';
import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';
import { gymDayIso } from '@/src/lib/gymTime';

import TestDayPage from './page';

jest.mock('@/components/RoleStandaloneView', () => ({
  __esModule: true,
  default: ({ children, allowedRoles }: { children: ReactNode; allowedRoles: string[] }) => <main data-gate={allowedRoles.join()}>{children}</main>,
}));

const LONG = 'Wilhelmina Josephine Featherstonehaugh-Nakamura-Vanderwoude';
const ROSTER = [{ athlete_id: 'ath-1', full_name: 'Ana Boxer' }, { athlete_id: 'ath-2', full_name: LONG }, { athlete_id: 'ath-3' }];
const FIELDS = ['Height (cm)', 'CMJ (cm)', 'Broad jump (cm)', 'Shuttle level', 'Shuttle number'];
const TODAY = gymDayIso() as string;
const CLASS = { class_id: 'c1', title: 'Youth boxing', start_at: `${TODAY}T17:00:00Z`, end_at: `${TODAY}T18:00:00Z`, status: 'scheduled' };
const SIGNED_IN = { authenticated: true, account_id: 'coach-a@example.com', organization_id: 'gym-1' };
const STORE = `ppbf.testDay.pendingSave:${createHash('sha256').update(JSON.stringify(['gym-1', 'coach-a@example.com'])).digest('hex')}`;
type Answer = 'fails' | 'waiting' | 'lost' | { status?: number; body: object };
interface Server { who?: Answer; roster?: Answer; classes?: Answer; save?: Answer; held?: string[] }

globalThis.TextEncoder ??= NodeTextEncoder as unknown as typeof TextEncoder;
if (!globalThis.crypto) Object.defineProperty(globalThis, 'crypto', { value: { randomUUID: () => webcrypto.randomUUID() }, configurable: true });
Object.defineProperty(globalThis.crypto, 'subtle', { configurable: true, value: { digest: async (_name: string, data: Uint8Array) => new Uint8Array(createHash('sha256').update(Buffer.from(data)).digest()).buffer } });

let asked: string[] = [];
const settle = () => act(async () => { for (let i = 0; i < 40; i += 1) await Promise.resolve(); });
async function open(look: 'old' | 'new', server: Server) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  window.sessionStorage.clear();
  if (server.held) window.sessionStorage.setItem(STORE, JSON.stringify(Object.fromEntries(server.held.map((day) => [day, { key: `k-${day}`, uncertain: true }]))));
  asked = [];
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    const url = String(input).replace(/^https?:\/\/[^/]+/, '');
    asked.push(`${init?.method ?? 'GET'} ${url} ${String(init?.body ?? '').replace(/"request_key":"[^"]+"/, '"request_key":"one"')}`);
    const give = (answer: Answer) => {
      if (answer === 'waiting') return new Promise(() => {});
      if (answer === 'lost') return Promise.reject(new TypeError('Failed to fetch'));
      const { status = 200, body } = answer === 'fails' ? { status: 500, body: {} } : answer;
      return Promise.resolve({ ok: status < 400, status, json: async () => body });
    };
    if (url.includes('/auth/session')) return give(server.who ?? { body: SIGNED_IN });
    if (url.includes('/scheduler')) return give(server.classes ?? { body: { classes: [CLASS], registrations: [{ class_id: 'c1', athlete_id: 'ath-2', status: 'registered' }], attendance: [] } });
    if (String(init?.body).includes('accessible_athletes')) return give(server.roster ?? { body: { ok: true, athletes: ROSTER } });
    return give(server.save ?? { body: { ok: true, written: 2, already_saved: 0, earlier_not_on_form: [] } });
  }) as unknown as typeof fetch;
  const { container } = render(<TestDayPage />);
  await settle();
  return container;
}
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const save = async () => { fireEvent.click(screen.getByRole('button', { name: 'Save test day' })); await settle(); };

/** Every word with the kind of part it stands in, every control, what is read out, every notice and every request. */
function told(box: HTMLElement) {
  const words: string[] = [];
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim()) words.push(`${walker.currentNode.parentElement?.tagName} ${walker.currentNode.textContent}`);
  const offers = [...box.querySelectorAll('a, button, input, select')].map((one) => [
    one.tagName, one.getAttribute('aria-label') ?? one.textContent, one.getAttribute('href'), one.getAttribute('type'), one.getAttribute('inputmode'), one.getAttribute('autocomplete'), one.getAttribute('max'),
    one.getAttribute('placeholder'), (one as HTMLInputElement).value, (one as HTMLInputElement).disabled, one.closest('label')?.querySelector('span')?.textContent,
  ].join('|'));
  const readOut = [...box.querySelectorAll('.alert, [role], [aria-live]')].map((one) => `${one.getAttribute('role')} ${one.getAttribute('aria-live')} ${one.getAttribute('data-testid')} ${one.textContent}`);
  return { words, offers, readOut, asked: [...asked] };
}
async function bothWays(server: Server, then: () => Promise<void> | void = () => {}) {
  const seen = [];
  for (const look of ['old', 'new'] as const) {
    const box = await open(look, server);
    expect(box.querySelector('.table') !== null).toBe(look === 'new');
    await act(async () => { await then(); });
    await settle();
    seen.push(told(box));
  }
  expect(seen[1]).toEqual(seen[0]);
  return seen[1];
}
beforeEach(() => window.localStorage.clear());
afterEach(cleanup);

describe('says, offers and asks for what the old look does', () => {
  it.each([
    ['a roster with a long name and one with none', {}, 'P ath-3'],
    ['the sign-in on its way', { who: 'waiting' }, 'P Checking your sign-in…'],
    ['a sign-in that could not be checked', { who: 'fails' }, 'P Your sign-in could not be checked. Reload to try again.'],
    ['the roster and the classes on their way', { roster: 'waiting', classes: 'waiting' }, 'P Loading the roster…'],
    ['a roster and classes that could not be read', { roster: 'fails', classes: 'fails' }, 'P The roster could not be loaded. Reload to try again.'],
    ['classes that could not be read', { classes: 'fails' }, 'P The classes could not be loaded, so everyone you can record for is listed.'],
    ['no class on the date', { classes: { body: { classes: [], registrations: [], attendance: [] } } }, 'P No class on this date has a register you can pick from here, so everyone you can record for is listed.'],
    ['nobody to record for', { roster: { body: { athletes: [] } } }, 'P No athletes you can record a test day for.'],
  ] as [string, Server, string][])('with %s', async (_what, server, says) => {
    expect((await bothWays(server)).words).toContain(says);
  });

  it('with a press nobody answered, on a day before today and on one after it', async () => {
    const before = await bothWays({ held: ['2026-01-05', '2026-01-12'] });
    expect(before.words.join()).toContain('The test date is set to');
    expect(before.words.join()).toContain('An earlier press for');
    expect((await bothWays({ held: ['2999-01-05'] })).words).toContain('P Check the date on this device');
  });

  it('with one class chosen: only its athletes, and anyone with a number typed', async () => {
    const seen = await bothWays({}, () => { type('Ana Boxer: CMJ (cm)', '31.5'); fireEvent.change(screen.getByLabelText('Whose numbers'), { target: { value: 'c1' } }); });
    expect(seen.words).toContain('P Ana Boxer');
    expect(seen.words).not.toContain('P ath-3');
    expect(seen.offers.join()).toContain('|31.5|');
  });

  it.each([
    ['nothing filled in', {}, () => {}, 'Fill in at least one box first.', 0],
    ['a number out of its range', {}, () => type('Ana Boxer: Shuttle level', '22'), 'Ana Boxer: Shuttle level "22" must be a whole number from 1 to 21. Nothing was sent.', 0],
    ['half a shuttle score', {}, () => type('Ana Boxer: Shuttle level', '5'), 'Ana Boxer: enter both the shuttle level and the shuttle number, or neither. Nothing was sent.', 0],
    ['a good answer', {}, () => type('Ana Boxer: Height (cm)', '150'), 'saved: 2 results.', 1],
    ['a good answer that names an earlier press', { save: { body: { ok: true, written: 1, already_saved: 1, earlier_not_on_form: [{ athlete_id: 'ath-2', measure: 'height' }] } } }, () => type('Ana Boxer: Height (cm)', '150'), 'Still saved from an earlier press, though not on this form:', 1],
    ['no answer', { save: 'lost' }, () => type('Ana Boxer: Height (cm)', '150'), 'That did not go through, and it may or may not have saved.', 1],
    ['a refusal', { save: { status: 403, body: { error: 'x' } } }, () => type('Ana Boxer: Height (cm)', '150'), 'Your account cannot do this here.', 1],
    ['a sign-in that changed', { save: { status: 409, body: { code: 'TEST_DAY_SIGN_IN_CHANGED' } } }, () => type('Ana Boxer: Height (cm)', '150'), 'Signed-in account changed; check who is signed in, then save again.', 1],
    ['the answer on its way', { save: 'waiting' }, () => type('Ana Boxer: Height (cm)', '150'), 'BUTTON Saving…', 1],
  ] as [string, Server, () => void, string, number][])('with a press of save and %s', async (_what, server, fill, says, sent) => {
    const seen = await bothWays(server, async () => { fill(); await save(); });
    expect([...seen.words, ...seen.readOut].join()).toContain(says);
    expect(seen.asked.filter((one) => one.includes('administered_on'))).toHaveLength(sent);
  });
});

describe('the table', () => {
  it('has a card for each athlete, with the centimetres on the tape and the shuttle on its lane, and an untested box left empty', async () => {
    const box = await open('new', {});
    const cards = [...box.querySelectorAll('li.card')] as HTMLElement[];
    expect(cards.map((card) => card.querySelector('p')?.textContent)).toEqual(['Ana Boxer', LONG, 'ath-3']);
    for (const card of cards) {
      const on = (part: string) => within(card.querySelector(part) as HTMLElement).getAllByRole('textbox').map((one) => one.getAttribute('aria-label')?.split(': ')[1]);
      expect(on('.tape')).toEqual(FIELDS.slice(0, 3));
      expect(on('.lane')).toEqual(FIELDS.slice(3));
      for (const one of within(card).getAllByRole('textbox') as HTMLInputElement[]) expect([one.value, one.placeholder]).toEqual(['', '']);
    }
  });

  it('says what came of a press right under the button', async () => {
    const box = await open('new', {});
    await save();
    expect(box.querySelector('.save')?.nextElementSibling).toBe(screen.getByRole('alert'));
  });
});

it.each(['old', 'new'] as const)('stands behind the same door in the %s look', async (look) => {
  const box = await open(look, {});
  expect(box.querySelector('[data-gate]')?.getAttribute('data-gate')).toBe('coach,admin');
});
