/**
 * @jest-environment jsdom
 */

// STAFF CREDENTIALS IN BOTH LOOKS, through the page itself: one queue, two drawings, the same words, controls and
// requests. On the counter each refusal lies on the paper it is about, and nothing looks verified that the page does not
// call current.

import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';
import { toldBy } from '@/src/testing/bothLooks';

import AdminCredentialsPage from './page';

let gate: string[] | null = null;
jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ allowedRoles, children }: { allowedRoles: string[]; children: ReactNode }) => { gate = allowedRoles; return children; },
}));

const row = (id: string, name: string, band: string, more: object = {}) => ({
  clearance_id: id, person_account_id: `acct-${id}`, person_display_name: name, person_role: 'coach', clearance_type_id: `ct-${id}`, clearance_name: 'SafeSport Training', issuing_authority: 'U.S. Center for SafeSport',
  validity_months: 12, status: band === 'submitted' ? 'submitted' : 'current', band, issued_on: null, expires_on: '2027-01-01', has_document: true, verified_by_account_id: null, verified_at: null, verification_note: null, ...more,
});
const BANDS = ['submitted', 'expired', 'expiring_soon', 'revoked', 'current', 'missing', 'not_required', 'something_new'];
const QUEUE = [
  row('1', 'Jane Okafor', 'submitted', { expires_on: null }), row('2', 'Sam Reyes', 'expired', { verification_note: 'Photographed at an angle.' }), row('3', 'Bo Demo', 'expiring_soon'), row('4', 'Cruz Demo', 'revoked'),
  row('5', 'Dee Demo', 'current'), row('6', 'Eli Demo', 'missing', { has_document: false, expires_on: null }), row('7', 'Finn Demo', 'not_required'), row('8', 'Gia Demo', 'something_new'),
];
type Answer = { status: number; body: object } | 'lost' | 'waiting';
const ok = (body: object): Answer => ({ status: 200, body });
const LIST = ok({ items: QUEUE });
interface Server { reads?: Answer[]; post?: Answer }
let asked: string[] = [];
const settle = () => act(async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); });

async function open(look: 'old' | 'new', server: Server = {}) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  asked = [];
  gate = null;
  const reads = [...(server.reads ?? [LIST])];
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    asked.push(`${init?.method ?? 'GET'} ${String(input).replace(/^https?:\/\/[^/]+/, '')} ${String(init?.body ?? '')}`);
    const answer = init?.method === 'POST' ? server.post ?? ok({ ok: true }) : reads.length > 1 ? reads.shift() as Answer : reads[0];
    if (answer === 'lost') return Promise.reject(new TypeError('Failed to fetch'));
    if (answer === 'waiting') return new Promise(() => {});
    return Promise.resolve({ ok: answer.status < 400, status: answer.status, json: async () => answer.body });
  }) as unknown as typeof fetch;
  const { container } = render(<AdminCredentialsPage />);
  await settle();
  return container;
}
const paper = (name: string) => screen.getByText(name).closest('li') as HTMLElement;
const press = async (name: string, button: string) => { fireEvent.click(within(paper(name)).getByRole('button', { name: button })); await settle(); };
const reason = (name: string, value: string) => fireEvent.change(within(paper(name)).getByPlaceholderText('Reason for rejecting (required)'), { target: { value } });

/** `placed`: a refusal lies on its paper in the new look and at the head of the page in the old, so the order of the words differs and nothing else. */
async function bothWays(server: Server, then: () => Promise<void> | void = () => {}, placed = false) {
  const seen = [];
  for (const look of ['old', 'new'] as const) {
    const box = await open(look, server);
    expect(box.querySelector('main > .room') !== null).toBe(look === 'new');
    await then();
    const told = toldBy(box);
    if (placed) { told.words.sort(); told.notices.sort(); }
    seen.push({ ...told, rows: [...box.querySelectorAll('li')].map((one) => within(one).getAllByText(/Demo|Okafor|Reyes/)[0].textContent), asked: [...asked], gate });
  }
  expect(seen[1]).toEqual(seen[0]);
  expect(seen[1].gate).toEqual(['admin']);
  return seen[1];
}

beforeEach(() => window.localStorage.clear());
afterEach(cleanup);

describe('says, offers and asks for what the old look does', () => {
  it('with a paper of every standing', async () => {
    const seen = await bothWays({});
    expect(seen.rows).toHaveLength(BANDS.length);
    expect(seen.headings).toEqual(['H1 Staff Credentials', 'H2 Needs attention', 'H2 Everything else']);
    expect(seen.offers.filter((one) => one.includes('View document'))).toHaveLength(7);
    expect(seen.offers.filter((one) => one.includes('|Verify|'))).toHaveLength(3);
    for (const word of ['Awaiting review', 'Expired', 'Expiring soon', 'Revoked', 'Current', 'Not on file', 'Not required', 'something_new']) expect(seen.words).toContain(word);
  });

  it.each([
    ['nothing on file', { reads: [ok({ items: [] })] }, 'No staff credential records yet.'],
    ['nothing that needs review', { reads: [ok({ items: [QUEUE[4]] })] }, 'Nothing needs review right now.'],
    ['the queue on its way', { reads: ['waiting'] }, 'Loading the credential queue...'],
    ['a queue that was refused', { reads: [{ status: 500, body: {} }] }, 'The credential queue could not be loaded, so this is not a list of what is on file.'],
    ['a queue that never came', { reads: ['lost'] }, 'Failed to fetch'],
  ] as [string, Server, string][])('with %s', async (_what, server, says) => {
    const seen = await bothWays(server);
    expect(seen.words).toContain(says);
    expect(seen.asked).toEqual(['GET /api/pilot/admin/credentials ']);
  });

  it('with a paper verified: the same request, the same word, and the queue read again', async () => {
    const seen = await bothWays({}, async () => {
      fireEvent.change(within(paper('Jane Okafor')).getByLabelText('Issued on'), { target: { value: '2026-01-02' } });
      fireEvent.change(within(paper('Jane Okafor')).getByLabelText('Expires on (suggested 2027-01-02)'), { target: { value: '2027-01-02' } });
      fireEvent.change(within(paper('Jane Okafor')).getByLabelText('Note (optional)'), { target: { value: 'Seen.' } });
      await press('Jane Okafor', 'Verify');
    });
    expect(seen.words).toContain('Jane Okafor\'s SafeSport Training is now current.');
    expect(seen.asked.slice(1)).toEqual([
      'POST /api/pilot/admin/credentials {"action":"verify","person_account_id":"acct-1","clearance_type_id":"ct-1","issued_on":"2026-01-02","expires_on":"2027-01-02","note":"Seen."}',
      'GET /api/pilot/admin/credentials ',
    ]);
  });

  it('with a paper sent back', async () => {
    const seen = await bothWays({}, async () => { reason('Sam Reyes', ' Too dark. '); await press('Sam Reyes', 'Reject'); });
    expect(seen.words).toContain('Sam Reyes\'s SafeSport Training was sent back for resubmission.');
    expect(seen.asked[1]).toBe('POST /api/pilot/admin/credentials {"action":"reject","person_account_id":"acct-2","clearance_type_id":"ct-2","note":"Too dark."}');
  });

  it.each([
    ['refused by the server', { post: { status: 409, body: { error: 'That date is in the future.' } } }, 'That date is in the future.', 'Verify'],
    ['refused without a word', { post: { status: 500, body: {} } }, 'Unable to verify this credential. (500)', 'Verify'],
    ['lost on the way', { post: 'lost' }, 'Failed to fetch', 'Verify'],
    ['rejected without a reason', {}, 'A rejection needs a note so the person knows what to fix.', 'Reject'],
  ] as [string, Server, string, string][])('with a paper that is %s, said on that paper', async (_what, server, says, button) => {
    const seen = await bothWays(server, () => press('Bo Demo', button), true);
    expect(seen.notices).toContain(`alert ▲Failed${says}`);
    expect(within(paper('Bo Demo')).getByRole('alert').textContent).toContain(says);
    expect(screen.getAllByRole('alert')).toHaveLength(1);
  });

  it('with an answer still out: the button says so, and what was sent stays as it was', async () => {
    const seen = await bothWays({ post: 'waiting' }, async () => { await press('Jane Okafor', 'Verify'); });
    expect(seen.words.filter((one) => one === 'Verifying…')).toHaveLength(1);
    const boxes = [...paper('Jane Okafor').querySelectorAll('input')];
    expect(boxes).toHaveLength(4);
    expect(boxes.every((one) => one.readOnly)).toBe(true);
    expect([...paper('Sam Reyes').querySelectorAll('input')].some((one) => one.readOnly)).toBe(false);
  });
});

describe('on the counter', () => {
  it('only a paper the page calls current looks verified', async () => {
    const box = await open('new');
    const cards = [...box.querySelectorAll('li')];
    expect(cards.map((one) => one.className)).toEqual(['paper waiting', 'paper over', 'paper ending', 'paper refused', 'paper current', 'paper none', 'paper none', 'paper none']);
    expect([...box.querySelectorAll('.badge--cleared')].map((one) => one.closest('li')?.className)).toEqual(['paper current']);
  });

  it('a flagged paper leads with its standing, in words and with a sign, as the old one does', async () => {
    const box = await open('new');
    expect(box.querySelector('.alert--critical, .badge--locked')).toBeNull();
    for (const [name, sign, word] of [['Sam Reyes', '▲', 'Expired'], ['Bo Demo', '!', 'Expiring soon'], ['Cruz Demo', '▲', 'Revoked']]) {
      expect(paper(name).textContent?.startsWith(`${sign}${word}${name}`)).toBe(true);
    }
  });

  it('two papers can be on their way at once, and the first to come back lets go of itself alone', async () => {
    await open('new');
    const answers: Record<string, (value: unknown) => void> = {};
    const read = global.fetch;
    global.fetch = jest.fn((input: unknown, init?: RequestInit) => (init?.method === 'POST'
      ? new Promise((done) => { answers[(JSON.parse(String(init.body)) as { person_account_id: string }).person_account_id] = done; })
      : read(input as string, init))) as unknown as typeof fetch;
    await press('Jane Okafor', 'Verify');
    reason('Sam Reyes', 'Too dark.');
    await press('Sam Reyes', 'Reject');
    // The one being sent back does not say it is being verified.
    expect(screen.getAllByText('Verifying…')).toHaveLength(1);
    for (const name of ['Jane Okafor', 'Sam Reyes']) expect(within(paper(name)).getByRole('button', { name: 'Reject' })).toHaveProperty('disabled', true);
    answers['acct-2']({ ok: false, status: 409, json: async () => ({ error: 'Already sent back.' }) });
    await settle();
    expect(within(paper('Sam Reyes')).getByRole('alert').textContent).toContain('Already sent back.');
    expect(within(paper('Sam Reyes')).getByRole('button', { name: 'Reject' })).toHaveProperty('disabled', false);
    expect(within(paper('Jane Okafor')).getByRole('button', { name: 'Verifying…' })).toHaveProperty('disabled', true);
    answers['acct-1']({ ok: true, status: 200, json: async () => ({ ok: true }) });
    await settle();
    expect(screen.getByText('Jane Okafor\'s SafeSport Training is now current.')).toBeTruthy();
    // A paper that went through takes no other paper's refusal away.
    expect(within(paper('Sam Reyes')).getByRole('alert').textContent).toContain('Already sent back.');
  });

  it('a queue that cannot be read after a paper was recorded is the queue\'s failure, not the paper\'s', async () => {
    await open('new', { reads: [LIST, { status: 500, body: {} }] });
    await press('Jane Okafor', 'Verify');
    expect(screen.getByRole('status').textContent).toContain('Jane Okafor\'s SafeSport Training is now current.');
    expect(screen.getByRole('alert').textContent).toContain('Unable to load the credential queue.');
    expect(screen.getByText('The credential queue could not be loaded, so this is not a list of what is on file.')).toBeTruthy();
    expect(screen.queryByText('Verifying…')).toBeNull();
  });
});
