/**
 * @jest-environment jsdom
 */

// MY CREDENTIALS AND CERTIFIED & CLEARED IN BOTH LOOKS, through the pages themselves (issue #3131): one server, two
// drawings, the same words, tags, controls and requests, in the same order. A card and a frame are drawn the same
// whatever is on them, so the tag is the only thing that says how a clearance stands.

import { readFileSync } from 'node:fs';
import path from 'node:path';

import type { ReactElement, ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

import StaffCredentialsPage from '@/app/staff-credentials/page';
import { LOOK_KEY } from '@/components/look/looks';

import MyCredentialsPage from './page';

const gates: unknown[] = [];
jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ allowedRoles, children }: { allowedRoles: string[]; children: ReactNode }) => { gates.push(allowedRoles); return children; },
}));

const BANDS = ['current', 'expiring_soon', 'expired', 'submitted', 'revoked', 'not_required', 'missing', 'a_word_added_later'];
const SAYS = ['Current', 'Expiring soon', 'Expired', 'Awaiting review', 'Revoked', 'Not required', 'Not on file', 'Not on file'];
const MINE = BANDS.map((band, i) => ({
  clearance_type_id: `ct-${band}`, name: `Training ${i}`, issuing_authority: 'American Red Cross', validity_months: 12, status: band, band, issued_on: null, expires_on: i === 6 ? null : '2028-01-01', verification_note: i === 4 ? 'photo is illegible, please rescan' : null, has_document: i < 5,
}));
const STAFF = [
  { staff_key: 'a1', display_name: 'Jane Okafor', role: 'coach', credentials: BANDS.map((band, i) => ({ clearance_type_id: band, clearance_name: `Training ${i}`, band, expires_on: null })) },
  { staff_key: 'b2', display_name: 'Coach M.', role: 'timekeeper', credentials: [] },
];

type How = 'fails' | 'lost' | 'waiting';
interface Server { list?: unknown[] | How; write?: 'saved' | 'refused' | 'fails' | 'lost' | 'waiting'; again?: 'fails' }
let asked: string[] = [];
const settle = () => act(async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); });

async function open(look: 'old' | 'new', page: ReactElement, all: unknown[], server: Server) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look === 'old' ? 'old' : 'try');
  asked = [];
  gates.length = 0;
  let reads = 0;
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    const url = String(input).replace(/^https?:\/\/[^/]+/, '');
    const sent = init?.body instanceof FormData ? [...init.body.entries()].map(([name, one]) => `${name}=${one instanceof File ? one.name : one}`).join('&') : '';
    asked.push(`${init?.method ?? 'GET'} ${url} ${sent}`);
    const answer = (body: object, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => body });
    if (!init?.method) reads += 1;
    const how = init?.method ? server.write ?? 'saved' : reads > 1 && server.again ? server.again : server.list ?? all;
    if (how === 'waiting') return new Promise(() => {});
    if (how === 'lost') return Promise.reject(new TypeError('Failed to fetch'));
    if (how === 'fails') return answer({}, 500);
    if (how === 'refused') return answer({ error: 'That file is too big.' }, 413);
    return answer(init?.method ? { ok: true } : { items: how, staff: how });
  }) as unknown as typeof fetch;
  const { container } = render(page);
  await settle();
  return container;
}

/** Every word in its order, every tag and notice, every control, and every row as a screen reader has it. */
function told(box: HTMLElement) {
  const words: string[] = [];
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim()) words.push(walker.currentNode.textContent);
  const offers = [...box.querySelectorAll('a, button, input')].map((one) => [one.tagName, one.id, one.getAttribute('type'), one.getAttribute('accept'), (one as HTMLInputElement).labels?.[0]?.textContent, one.textContent, one.getAttribute('href'), (one as HTMLInputElement).disabled].join('|'));
  const tags = [...box.querySelectorAll('.badge, .working, [role="alert"], [role="status"]')].map((one) => `${one.className} ${one.textContent}`);
  const rows = screen.queryAllByRole('row').map((row) => [...within(row).queryAllByRole('columnheader'), ...within(row).queryAllByRole('cell')].map((cell) => cell.textContent));
  return { words, offers, tags, rows, gate: gates.at(-1), asked: [...asked] };
}
async function bothWays(page: ReactElement, all: unknown[], server: Server, then: () => Promise<void> | void = () => {}) {
  const seen = [];
  for (const look of ['old', 'new'] as const) {
    const box = await open(look, page, all, server);
    expect(box.querySelector('main > .room') !== null).toBe(look === 'new');
    await then();
    seen.push(told(box));
  }
  expect(seen[1]).toEqual(seen[0]);
  expect(seen[1].words.length).toBeGreaterThan(3);
  return seen[1];
}

const sight = jest.fn();
beforeEach(() => { window.localStorage.clear(); sight.mockClear(); Element.prototype.scrollIntoView = sight; });
afterEach(cleanup);

describe('My Credentials says, offers and asks for what the old look does', () => {
  const mine = (server: Server, then?: () => Promise<void> | void) => bothWays(<MyCredentialsPage />, MINE, server, then);
  const choose = () => fireEvent.change(document.getElementById('file-ct-missing')!, { target: { files: [new File(['x'], 'cert.pdf', { type: 'application/pdf' })] } });
  const press = async (nth: number) => { fireEvent.click(screen.getAllByRole('button')[nth]); await settle(); };

  it('with a card in every standing', async () => {
    const seen = await mine({});
    expect(seen.tags.map((one) => one.split('▣')[1])).toEqual(SAYS);
    expect(seen.words).toContain('photo is illegible, please rescan');
    expect(seen.words.filter((one) => one === 'Expires' || one === 'Expired')).toHaveLength(4);
    expect(seen.offers.filter((one) => one.startsWith('INPUT'))).toHaveLength(MINE.length);
    expect(seen.gate).toEqual(['coach', 'admin', 'staff', 'volunteer']);
    expect(seen.asked).toEqual(['GET /api/pilot/coach/credentials ']);
  });

  it.each([
    ['none set up', { list: [] }, 'No credential types are set up for this organization yet. Ask an administrator.'],
    ['the list on its way', { list: 'waiting' }, 'Loading your credentials...'],
    ['a list that failed', { list: 'fails' }, 'Your credentials could not be read. This is not a statement that none are set up, and not a statement that yours are current.'],
    ['a list that never came', { list: 'lost' }, 'Failed to fetch'],
  ] as [string, Server, string][])('with %s', async (_what, server, says) => {
    expect((await mine(server)).words).toContain(says);
  });

  it.each([
    ['saved', 'alert alert--success ✓UploadedUploaded. An administrator verifies it before it shows as current.'],
    ['refused', 'alert alert--warning ▲FailedThat file is too big.'],
    ['fails', 'alert alert--warning ▲Not knownIt is not known whether that document arrived. Reload the page and look at its card. A card that was awaiting review already looks the same either way: upload it again then, the newest one counts.'],
    ['lost', 'alert alert--warning ▲Not knownIt is not known whether that document arrived. Reload the page and look at its card. A card that was awaiting review already looks the same either way: upload it again then, the newest one counts.'],
    ['waiting', undefined],
  ] as const)('with an upload that is %s', async (how, says) => {
    const seen = await mine({ write: how }, async () => { choose(); await press(6); });
    expect(seen.asked[1]).toBe('POST /api/pilot/coach/credentials clearance_type_id=ct-missing&document=cert.pdf');
    expect(seen.tags.find((one) => one.startsWith('alert'))).toBe(says);
    expect(seen.words.includes('Uploading…')).toBe(how === 'waiting');
  });

  it('with no file chosen, and with a list that could not be read after an upload', async () => {
    const none = await mine({}, () => press(0));
    expect(none.words).toContain('Choose a file (PDF, JPG, or PNG) before uploading.');
    expect(none.asked).toHaveLength(1);
    const after = await mine({ again: 'fails' }, async () => { choose(); await press(6); });
    // The document is in: never "Failed".
    expect(after.words).toContain('Uploaded. An administrator verifies it before it shows as current. The list could not be read again: reload the page to see it there.');
    expect(after.words).not.toContain('Failed');
  });

  it('and the new look brings the answer into sight, each time', async () => {
    await open('new', <MyCredentialsPage />, MINE, {});
    expect(sight).not.toHaveBeenCalled();
    await press(7);
    await press(7);
    expect(sight).toHaveBeenCalledTimes(2);
    expect(sight.mock.contexts[1]).toBe(screen.getByRole('alert'));
  });
});

describe('Certified & Cleared says and asks for what the old look does', () => {
  it.each([
    ['people in the register', {}, 'Jane Okafor'],
    ['nobody in it', { list: [] }, 'No staff credential records yet.'],
    ['the register on its way', { list: 'waiting' }, 'Loading staff credentials...'],
    ['a register that failed', { list: 'fails' }, 'Staff credentials could not be loaded, so this is not a list of who is cleared.'],
    ['a register that never came', { list: 'lost' }, 'Failed to fetch'],
  ] as [string, Server, string][])('with %s', async (_what, server, says) => {
    const seen = await bothWays(<StaffCredentialsPage />, STAFF, server);
    expect(seen.words).toContain(says);
    expect(seen.asked).toEqual(['GET /api/pilot/staff-credentials ']);
    expect(seen.gate).toEqual(['athlete', 'coach', 'parent', 'admin', 'platform_owner', 'staff', 'volunteer', 'board']);
    if (server.list) return;
    expect(seen.rows[0]).toEqual(['Person', 'Role', 'Clearances']);
    expect(seen.rows[1]).toEqual(['Jane Okafor', 'Coach', SAYS.map((one, i) => `▣Training ${i}: ${one}`).join('')]);
    expect(seen.rows[2]).toEqual(['Coach M.', 'timekeeper', '']);
  });
});

it('draws every card, and every frame, the same whatever is on it', async () => {
  let box = await open('new', <MyCredentialsPage />, MINE, {});
  const cards = [...box.querySelectorAll('.wallet > li')];
  expect(cards).toHaveLength(MINE.length);
  expect(new Set(cards.map((one) => one.className)).size).toBe(1);
  box = await open('new', <StaffCredentialsPage />, STAFF, {});
  const frames = [...box.querySelectorAll('tbody > tr')];
  expect(frames).toHaveLength(2);
  expect(new Set(frames.map((one) => one.className)).size).toBe(1);
});

it('draws no card and no frame in green: that is the colour of the tag that says Current', () => {
  const css = readFileSync(path.join(__dirname, 'Licences.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const colours = [
    ...[...css.matchAll(/#([0-9a-f]{3}|[0-9a-f]{6})\b/gi)].map(([said, hex]) => ({ said, parts: (hex.length === 3 ? [...hex].map((one) => one + one) : hex.match(/../g)!).map((one) => parseInt(one, 16)) })),
    ...[...css.matchAll(/rgb\((\d+) (\d+) (\d+)/g)].map(([said, ...parts]) => ({ said, parts: parts.map(Number) })),
  ];
  expect(colours.length).toBeGreaterThan(40);
  expect(colours.filter(({ parts: [red, green, blue] }) => green > red && green > blue).map(({ said }) => said)).toEqual([]);
  // Nor in a colour with a name, or from the app's own list of them: every one is written out above.
  expect(css).not.toMatch(/green|--cleared|hsl|oklch/);
});
