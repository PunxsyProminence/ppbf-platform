/**
 * @jest-environment jsdom
 */

// ATHLETE RECORDS IN BOTH LOOKS, through the page itself (issue #3131): one server, two drawings, the same words,
// controls, notices, questions and requests, in the same order.

import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';
import { type PilotSessionState, usePilotSession } from '@/components/usePilotSession';

import AthleteRecordsPage from './page';

jest.mock('@/components/RoleSessionGate', () => ({ __esModule: true, default: ({ children, allowedRoles }: { children: ReactNode; allowedRoles: string[] }) => <div data-gate={allowedRoles.join()}>{children}</div> }));
jest.mock('@/components/usePilotSession', () => ({ ...jest.requireActual('@/components/usePilotSession'), usePilotSession: jest.fn() }));

const LONG = 'Wilhelmina Josephine Featherstonehaugh-Nakamura-Vanderwoude';
const athlete = (athlete_id: string, full_name: string, more: object = {}) => ({
  athlete_id, full_name, dob: '2012-04-07T00:00:00.000Z', weight_class: '106', gym_status: 'training', emergency_contact: 'A note', active_flag: true,
  coach_id: 'coach-1', created_at: '2026-07-01T12:00:00.000Z', updated_at: '2026-07-01T12:00:00.000Z', name_for_families: null, name_for_families_confirmed_at: null, ...more,
});
const ROSTER = [athlete('a1', 'Ace Example'), athlete('a2', LONG, { gym_status: 'as it was' }), athlete('a3', 'Cruz Example', { active_flag: false, coach_id: 'gone' })];
const CONTACT = { contact_id: 'c1', full_name: 'Pat Example', relationship_to_athlete: '', phone: '555-0100', email: null, is_primary: true };
type Read = object[] | 'fails' | 'waiting';
interface Server { roster?: Read; again?: Read; staff?: Read; contacts?: Read; tracks?: Read; write?: 'refused' | 'changed' | 'lost' | 'saved' | 'waiting' }
let asked: string[] = [];
const settle = () => act(async () => { for (let i = 0; i < 25; i += 1) await Promise.resolve(); });

async function open(look: 'old' | 'new', server: Server) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  asked = [];
  let wrote = false;
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    const url = String(input).replace(/^https?:\/\/[^/]+/, '');
    asked.push(`${init?.method ?? 'GET'} ${url} ${String(init?.body ?? '')}`);
    const answer = (body: object, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => body });
    const read = (what: Read, body: (rows: object[]) => object) => (what === 'waiting' ? new Promise(() => {}) : what === 'fails' ? answer({}, 500) : answer(body(what)));
    if (url.includes('/athletes/update')) {
      wrote = true;
      if (server.write === 'waiting') return new Promise(() => {});
      if (server.write === 'lost') return Promise.reject(new TypeError('Failed to fetch'));
      if (server.write === 'saved') return answer({ ok: true });
      return server.write === 'changed' ? answer({ code: 'ATHLETE_RECORD_CHANGED' }, 409) : answer({ error: 'That cannot be done.' }, 400);
    }
    if (url.includes('/athletes/list')) return read((wrote && server.again) || server.roster || ROSTER, (items) => ({ items }));
    if (url.includes('/admin/staff')) return read(server.staff ?? [{ account_id: 'coach-1', login_email: 'rosa@example.org', role: 'coach', active_flag: true, membership_active: true }], (members) => ({ ok: true, members }));
    if (url.includes('/intake/domain-get')) return read(server.contacts ?? [CONTACT], (emergency_contacts) => ({ emergency_contacts }));
    if (url.includes('/track-assignments')) return read(server.tracks ?? [], () => ({ assignments: { a1: ['non_contact'] } }));
    if (url.includes('/attendance-summary')) return answer({ athletes: [{ athlete_id: 'a1', attendance_rate: 0.5 }] });
    return answer({}, 500);
  }) as unknown as typeof fetch;
  const { container } = render(<AthleteRecordsPage />);
  await settle();
  return container;
}
const press = async (name: string | RegExp, nth = 0) => { fireEvent.click(screen.getAllByRole('button', { name })[nth]); await settle(); };
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const record = (nth = 0) => press('Correct Record', nth);
const correct = async () => { await record(); type('Weight class', '112'); await press('Save Correction'); };

/** Every word with the kind of part it stands in, every control, what is wired to what, every notice and every request. */
function told(box: HTMLElement) {
  const words: string[] = [];
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim()) words.push(`${walker.currentNode.parentElement?.tagName} ${walker.currentNode.textContent}`);
  const offers = [...box.querySelectorAll('a, button, input, select, textarea')].map((one) => [
    one.tagName, one.id, one.getAttribute('aria-label') ?? one.textContent, one.getAttribute('href'), one.getAttribute('type'), one.getAttribute('placeholder'),
    (one as HTMLInputElement).value, (one as HTMLInputElement).disabled, (one as HTMLInputElement).required, one.getAttribute('aria-disabled'), one.getAttribute('aria-expanded'), one.getAttribute('aria-pressed'),
  ].join('|'));
  const named = [...box.querySelectorAll('[title], [aria-labelledby], [aria-describedby], label[for]')].map((one) => ['title', 'aria-labelledby', 'aria-describedby', 'for'].map((what) => one.getAttribute(what)).join('|'));
  const notices = [...box.querySelectorAll('.alert, .badge, [role="alert"], [role="status"]')].map((one) => `${one.getAttribute('role')} ${one.textContent}`);
  // React counts the ids it hands out from the first page on, so the count itself is left out.
  const uncounted = (all: string[]) => all.map((one) => one.replace(/_r_[0-9a-z]+_/g, '_r_'));
  return { words, offers: uncounted(offers), named: uncounted(named), notices, asked: [...asked] };
}
async function bothWays(server: Server, then: () => Promise<void> = async () => {}) {
  const seen = [];
  for (const look of ['old', 'new'] as const) {
    const box = await open(look, server);
    expect(box.querySelector('main > .room') !== null).toBe(look === 'new');
    await then();
    seen.push(told(box));
  }
  expect(seen[1]).toEqual(seen[0]);
  return seen[1];
}

beforeEach(() => {
  window.localStorage.clear();
  (usePilotSession as jest.Mock).mockReturnValue({ role: 'organization_admin', organizationId: 'org-ppbf', authProvider: 'microsoft', accountId: 'a', mustChangePin: false, loading: false } as PilotSessionState);
});
afterEach(cleanup);

describe('says, offers and asks for what the old look does', () => {
  it.each([
    ['a roster with a long name, and one who has left', {}, `P ${LONG}`],
    ['everything on its way', { roster: 'waiting', staff: 'waiting', tracks: 'waiting' }, 'P Loading your athlete records...'],
    ['nothing that could be read', { roster: 'fails', staff: 'fails', tracks: 'fails' }, 'BUTTON Try Again'],
    ['a gym with nobody in it', { roster: [] }, 'P There are no athlete records in your gym yet. Add one on Gym Office first.'],
    ['a record that could not be read', { roster: [...ROSTER, { athlete_id: 'a4' }] }, 'P  could not be read and '],
  ] as [string, Server, string][])('with %s', async (_what, server, says) => {
    expect((await bothWays(server)).words).toContain(says);
  });

  it('with a name nobody has', async () => {
    const seen = await bothWays({}, async () => { type('Find an athlete', 'zzz'); });
    expect(seen.words).toContain('P No athlete matches “');
  });

  it.each([
    ['a contact on file', {}, 'P Pat Example'],
    ['no contact on file', { contacts: [] }, 'P No structured emergency contact on file'],
    ['contacts on their way', { contacts: 'waiting' }, 'P Loading...'],
    ['contacts and coaches that could not be read', { contacts: 'fails', staff: 'fails' }, 'P Your coach list could not be read, so the only choice offered is the coach already on this record. Everything else on this form still saves.'],
  ] as [string, Server, string][])('with a record open: %s', async (_what, server, says) => {
    expect((await bothWays(server, () => record())).words).toContain(says);
  });

  it('with a stored status outside the list, and an athlete who has left', async () => {
    expect((await bothWays({}, () => record(1))).words).toContain('OPTION  (as stored)');
    expect((await bothWays({}, () => record(2))).words).toContain('BUTTON Mark as back');
  });

  it('with typing not saved: the question before another record is opened, and its two answers', async () => {
    const ask = async () => { await record(); type('Weight class', '112'); await record(); };
    const seen = await bothWays({}, ask);
    expect(seen.words.join()).toContain('P Discard changes to ');
    expect(seen.offers.join()).toContain(`Discard and open ${LONG}`);
    expect((await bothWays({}, async () => { await ask(); await press('Keep editing'); })).offers.join()).toContain('|112|');
    expect((await bothWays({}, async () => { await ask(); await press(/^Discard and open/); })).words).toContain(`H2 ${LONG}`);
  });

  it.each([
    ['refused', {}, 'That cannot be done.'],
    ['refused because the record changed', { write: 'changed', again: [{ ...ROSTER[0], full_name: 'Ace Examples' }] }, 'Someone changed this record since you opened it: name.'],
    ['lost', { write: 'lost' }, 'It is not known whether this saved. The record does not show your change yet.'],
    ['lost, and not read again', { write: 'lost', again: 'fails' }, 'It is not known whether this saved, and the record could not be read again.'],
    ['saved', { write: 'saved', again: [{ ...ROSTER[0], weight_class: '112' }] }, 'Ace Example is saved.'],
    ['saved, and not read again', { write: 'saved', again: 'fails' }, 'The athlete list could not be read again.'],
    ['on its way', { write: 'waiting' }, 'null Ace Example'],
  ] as [string, Server, string][])('with a correction that is %s', async (what, server, says) => {
    const seen = await bothWays(server, correct);
    expect(seen.asked.filter((one) => one.startsWith('POST') && one.includes('/athletes/update'))).toHaveLength(1);
    if (what === 'on its way') expect(seen.words).toContain('BUTTON Saving...');
    else expect([...seen.notices, ...seen.words].join()).toContain(says);
  });

  it('asks before it marks anyone as left, sends nothing until yes, and says so when it is refused', async () => {
    const writes = (one: string) => one.includes('/athletes/update');
    const asks = await bothWays({}, async () => { await record(); await press('Mark as left the gym'); });
    expect(asks.words).toContain('P Mark Ace Example as left the gym?');
    expect(asks.asked.filter(writes)).toHaveLength(0);
    const no = await bothWays({}, async () => { await record(); await press('Mark as left the gym'); await press('Cancel'); });
    expect(no.asked.filter(writes)).toHaveLength(0);
    const yes = await bothWays({}, async () => { await record(); await press('Mark as left the gym'); await press('Yes, mark as left'); });
    expect(yes.asked.filter(writes)).toHaveLength(1);
    expect(yes.notices.join()).toContain('That cannot be done.');
  });
});

describe('whose record it is', () => {
  it('stands on the folder every button is in, and on the open file round every paper', async () => {
    const box = await open('new', {});
    for (const button of screen.getAllByRole('button', { name: 'Correct Record' })) {
      expect(button.closest('li')?.querySelector('.tab')?.textContent).toBe(ROSTER[screen.getAllByRole('button', { name: 'Correct Record' }).indexOf(button)].full_name);
    }
    await record(1);
    const file = box.querySelector('[data-name]') as HTMLElement;
    expect(file.dataset.name).toBe(LONG);
    for (const name of ['Nothing To Save', 'Session notes', 'Mark as left the gym']) expect(within(file).getByRole('button', { name })).toBeTruthy();
    // Who Trains On What is about whoever is picked in it, so it is not in this athlete's folder.
    expect(within(file).queryByText('Who Trains On What')).toBeNull();
    // Until a correction of the name is saved, the tab says what the record says.
    type('Full name', 'Somebody Else');
    expect(file.dataset.name).toBe(LONG);
  });

  it('keeps marking somebody as left on a sheet of its own, last in the file', async () => {
    const box = await open('new', {});
    await record();
    const sheet = screen.getByRole('button', { name: 'Mark as left the gym' }).closest('section') as HTMLElement;
    expect(within(sheet).getAllByRole('button')).toHaveLength(1);
    expect(box.querySelector('[data-name]')?.lastElementChild).toBe(sheet);
  });

  it('brings the question asked in a folder into sight, once', async () => {
    const seen = jest.fn();
    Element.prototype.scrollIntoView = seen;
    try {
      await open('new', {});
      await record(); type('Weight class', '112'); await record();
      expect(seen).toHaveBeenCalledTimes(1);
      type('Weight class', '113');
      expect(seen).toHaveBeenCalledTimes(1);
    } finally {
      delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });
});

it.each(['old', 'new'] as const)('stands behind the same door in the %s look', async (look) => {
  const box = await open(look, {});
  expect([...box.querySelectorAll('[data-gate]')].map((one) => one.getAttribute('data-gate'))).toEqual(['admin,platform_owner']);
});
