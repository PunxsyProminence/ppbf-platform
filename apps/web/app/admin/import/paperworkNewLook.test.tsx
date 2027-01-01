/**
 * @jest-environment jsdom
 */

// THE MAIL ROOM IN BOTH LOOKS, through the pages themselves (issue #3131): load a roster, take the roster out, and
// duplicate guardians. One server, two drawings: the same words, controls, notices, gate and requests, in the same
// order, whatever the server answers. And in the new one a plan never wears the paper of what was loaded.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { ReactElement, ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';

import DataQualityPage from '../data-quality/page';
import RosterExportPage from '../export/page';
import RosterImportPage from './page';

jest.mock('@/components/RoleSessionGate', () => ({ __esModule: true, default: ({ children, allowedRoles }: { children: ReactNode; allowedRoles: string[] }) => <div data-gate={allowedRoles.join()}>{children}</div> }));
let mockSession: { role: string; expiresAt: number } | null = null;
jest.mock('@/components/roleSession', () => ({ getRoleSessionSnapshot: () => mockSession, subscribeRoleSession: () => () => {} }));

const LONG = 'Wilhelmina Josephine Featherstonehaugh-Nakamura-Vanderwoude-Oppenheimer-Lee';
const CSV = `Athlete ID,Full name\nath-1,Ace Example\nath-2,${LONG}\n`;
const ROWS = [
  { line: 1, athlete_id: 'ath-1', full_name: 'Ace Example', outcome: 'create', reason: '' },
  { line: 2, athlete_id: 'ath-2', full_name: LONG, outcome: 'create', reason: '' },
  { line: 3, athlete_id: 'ath-7', full_name: 'Bo Example', outcome: 'skip_exists', reason: 'Already on the roster. Left exactly as it is.' },
  { line: 4, athlete_id: '', full_name: '', outcome: 'reject', reason: 'No athlete id.' },
];
const COUNTS = { create: 2, skip_exists: 1, reject: 1 };
const pair = (email: string, hidden_athlete_ids: string[]) => ({ email, record_count: 2, claimed_count: 1, unclaimed_count: 1, account_ids: ['acct-1'], parent_ids: [`${email}-a`, `${email}-b`], hidden_athlete_ids });

/** 'late' answers when the test says so: land(), with the plan or with whatever it is given. */
type How = 'refused' | 'bare' | 'lost' | 'waiting' | 'late' | { readonly body?: object; readonly headers?: Record<string, string> };
interface Server { check?: How; add?: How; file?: How; pairs?: How; role?: string }
let asked: string[] = [];
let handed: string[] = [];
let land: (how?: How) => Promise<void> = async () => {};
const settle = () => act(async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); });

async function open(look: 'old' | 'new', page: ReactElement, server: Server) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  mockSession = { role: server.role ?? 'admin', expiresAt: Date.now() + 60_000 };
  asked = [];
  handed = [];
  URL.createObjectURL = jest.fn(() => 'blob:roster');
  URL.revokeObjectURL = jest.fn();
  global.fetch = jest.fn((input: unknown, init: RequestInit = {}) => {
    const url = String(input).replace(/^https?:\/\/[^/]+/, '');
    asked.push([init.method ?? 'GET', url, init.credentials, JSON.stringify(init.headers ?? {}), String(init.body ?? '')].join(' '));
    const answer = (body: object, status = 200, headers = {}) => Promise.resolve({ ok: status < 400, status, headers: new Headers(headers), json: async () => body, blob: async () => new Blob(['x']) });
    const adds = String(init.body).includes('"commit":true');
    const plan = { body: { ok: true, committed: adds, rows: ROWS, counts: COUNTS } };
    const how: How = (url.includes('roster-import') ? (adds ? server.add : server.check) ?? plan : url.includes('export') ? server.file : server.pairs) ?? {};
    const reply = (one: How): Promise<unknown> => {
      if (one === 'waiting') return new Promise(() => {});
      if (one === 'late') return new Promise((done) => { land = async (then = plan) => { done(reply(then)); await settle(); }; });
      if (one === 'lost') return Promise.reject(new TypeError('Failed to fetch'));
      if (one === 'refused') return answer({ error: 'That cannot be done.' }, 400);
      if (one === 'bare') return answer({}, 503);
      return answer(one.body ?? {}, 200, one.headers);
    };
    return reply(how);
  }) as unknown as typeof fetch;
  const { container } = render(page);
  await settle();
  return container;
}
const press = async (name: string | RegExp) => { fireEvent.click(screen.getByRole('button', { name })); await settle(); };
const paste = (text = CSV) => fireEvent.change(screen.getByLabelText('Roster CSV'), { target: { value: text } });
const check = async () => { paste(); await press('Check this file'); };
const add = async () => { await check(); await press('Add 2 athletes'); };

/** Every word with the kind of part it stands in, every control, every notice, who is let in, every request and every file. */
function told(box: HTMLElement) {
  const words: string[] = [];
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim()) words.push(`${walker.currentNode.parentElement?.tagName} ${walker.currentNode.textContent}`);
  const offers = [...box.querySelectorAll('a, button, input, textarea')].map((one) => [
    one.tagName, one.getAttribute('aria-label') ?? one.textContent, one.getAttribute('href'), one.getAttribute('type'), one.getAttribute('accept'), one.getAttribute('placeholder'), (one as HTMLInputElement).value, (one as HTMLInputElement).disabled,
  ].join('|'));
  const notices = [...box.querySelectorAll('.alert, .badge, .empty, .working, [role="alert"], [role="status"]')].map((one) => `${one.getAttribute('role')} ${one.textContent}`);
  return { words, offers, notices, gate: box.querySelector('[data-gate]')?.getAttribute('data-gate'), asked: [...asked], handed: [...handed] };
}
async function bothWays(page: ReactElement, server: Server = {}, then: () => Promise<void> | void = () => {}) {
  const seen = [];
  for (const look of ['old', 'new'] as const) {
    const box = await open(look, page, server);
    expect(box.querySelector('main > .room') !== null).toBe(look === 'new');
    await then();
    seen.push(told(box));
  }
  expect(seen[1]).toEqual(seen[0]);
  expect(seen[1].words.length).toBeGreaterThan(5);
  expect(seen[1].offers.length).toBeGreaterThan(0);
  return seen[1];
}

beforeEach(() => jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function saved(this: HTMLAnchorElement) { handed.push(`${this.download} ${this.href}`); }));
afterEach(() => { cleanup(); jest.restoreAllMocks(); window.localStorage.clear(); });

const SENT = (commit: boolean, csv = CSV) => `POST /api/pilot/admin/roster-import include {"Content-Type":"application/json"} ${JSON.stringify({ csv, commit })}`;

describe('load a roster', () => {
  it('before anything is chosen: nothing can be pressed, nothing is asked for', async () => {
    const seen = await bothWays(<RosterImportPage />);
    expect(seen.gate).toBe('admin,coach');
    expect(seen.asked).toEqual([]);
    expect(seen.offers.filter((one) => one.startsWith('BUTTON'))).toEqual(['BUTTON|Check this file||button||||true', 'BUTTON|Add athletes||button||||true']);
    expect(seen.offers).toContain('A|Export the roster first|/admin/export|||||');
  });

  it('for a coach: no way to the export, and none to Gym Office', async () => {
    const seen = await bothWays(<RosterImportPage />, { role: 'coach' });
    expect(seen.offers.filter((one) => one.startsWith('A|'))).toHaveLength(1);
  });

  it('checked: a dry run and nothing else is sent, and the plan says what would happen', async () => {
    const seen = await bothWays(<RosterImportPage />, {}, check);
    expect(seen.asked).toEqual([SENT(false)]);
    expect(seen.words).toEqual(expect.arrayContaining(['H2 What this would do', 'SPAN Will be added', 'SPAN Cannot be added', 'P No athlete id.', 'STRONG (no name)']));
    expect(seen.words).not.toContain('H2 What was loaded');
    expect(seen.offers).toContain('BUTTON|Add 2 athletes||button||||false');
  });

  it('added: the same file goes a second time, for real, and what was left out is said', async () => {
    const seen = await bothWays(<RosterImportPage />, {}, add);
    expect(seen.asked).toEqual([SENT(false), SENT(true)]);
    expect(seen.words).toEqual(expect.arrayContaining(['H2 What was loaded', 'SPAN Added', 'SPAN Not added']));
    expect(seen.words.join()).toContain('The rest of the file was loaded.');
    expect(seen.offers).toContain('BUTTON|Add athletes||button||||true');
  });

  it.each(['refused', 'bare', 'lost'] as const)('a check that is %s: said, no plan, and what was pasted is still there', async (how) => {
    const seen = await bothWays(<RosterImportPage />, { check: how }, check);
    expect(seen.words).toContain(`P ${{ refused: 'That cannot be done.', bare: 'That file could not be read.', lost: 'Failed to fetch' }[how]}`);
    expect(seen.words.join()).not.toContain('What this would do');
    expect(seen.offers.find((one) => one.startsWith('TEXTAREA'))).toContain(CSV);
  });

  it.each(['refused', 'lost'] as const)('an add that is %s: the plan goes, so it cannot be pressed again unread', async (how) => {
    const seen = await bothWays(<RosterImportPage />, { add: how }, add);
    expect(seen.asked).toHaveLength(2);
    expect(seen.words.join()).not.toContain('What was loaded');
    expect(seen.offers).toContain('BUTTON|Add athletes||button||||true');
  });

  it('on its way: neither button can be pressed twice', async () => {
    const seen = await bothWays(<RosterImportPage />, { check: 'waiting' }, async () => { await check(); await press('Checking...'); });
    expect(seen.asked).toHaveLength(1);
    const adding = await bothWays(<RosterImportPage />, { add: 'waiting' }, async () => { await add(); await press('Add 2 athletes'); });
    expect(adding.asked).toHaveLength(2);
    expect(adding.words).toContain('H2 What this would do');
  });

  it('a chosen file is put in the box, and the plan for the one before it goes', async () => {
    const seen = await bothWays(<RosterImportPage />, {}, async () => {
      await check();
      fireEvent.change(screen.getByLabelText('Choose a CSV file'), { target: { files: [{ name: 'roster.csv', text: async () => 'Athlete ID,Full name\nath-9,Dee Example' }] } });
      await settle();
    });
    expect(seen.offers.find((one) => one.startsWith('TEXTAREA'))).toContain('ath-9,Dee Example');
    expect(seen.words.join()).not.toContain('What this would do');
  });

  describe('while a check is still out', () => {
    const NEW = 'Athlete ID,Full name\nath-9,Dee Example\n';
    const chooses = (text: () => Promise<string>) => fireEvent.change(screen.getByLabelText('Choose a CSV file'), { target: { files: [{ name: 'roster.csv', text }] } });
    const nothingToAdd = () => {
      expect(screen.queryByText('What this would do')).toBeNull();
      expect((screen.getByRole('button', { name: 'Add athletes' }) as HTMLButtonElement).disabled).toBe(true);
    };

    it('another roster is pasted: the plan for the first one never shows, and what is added is what was checked', async () => {
      const server: Server = {};
      const seen = await bothWays(<RosterImportPage />, server, async () => {
        server.check = 'late';
        await check();
        paste(NEW);
        await land();
        nothingToAdd();
        server.check = undefined;
        await press('Check this file');
        await press('Add 2 athletes');
      });
      expect(seen.asked).toEqual([SENT(false), SENT(false, NEW), SENT(true, NEW)]);
      expect(seen.words).toContain('H2 What was loaded');
    });

    it('another file is chosen: no plan from the moment it is chosen, however long the file takes to read', async () => {
      const seen = await bothWays(<RosterImportPage />, { check: 'late' }, async () => {
        await check();
        let read: (text: string) => void = () => {};
        chooses(() => new Promise((done) => { read = done; }));
        await land();
        nothingToAdd();
        read(NEW);
        await settle();
        nothingToAdd();
      });
      expect(seen.asked).toEqual([SENT(false)]);
      expect(seen.offers.find((one) => one.startsWith('TEXTAREA'))).toContain('ath-9,Dee Example');
    });

    it('another roster is pasted, and the first is refused: nothing is said of the one in the box', async () => {
      const seen = await bothWays(<RosterImportPage />, { check: 'late' }, async () => { await check(); paste(NEW); await land('refused'); });
      expect(seen.words.join()).not.toContain('That cannot be done.');
      expect(seen.offers).toContain('BUTTON|Check this file||button||||false');
    });

    it('nothing is changed: the plan shows when it lands', async () => {
      const seen = await bothWays(<RosterImportPage />, { check: 'late' }, async () => { await check(); await land(); });
      expect(seen.words).toContain('H2 What this would do');
    });
  });

  it('what an Add loaded is said even when another roster was pasted before it landed', async () => {
    const seen = await bothWays(<RosterImportPage />, { add: 'late' }, async () => { await add(); paste('Athlete ID,Full name\nath-9,Dee Example\n'); await land(); });
    expect(seen.words).toContain('H2 What was loaded');
    expect(seen.offers).toContain('BUTTON|Add athletes||button||||true');
  });

  it('a corrected file with the same name can be chosen again, and one that cannot be read says so', async () => {
    const emptied: string[] = [];
    const seen = await bothWays(<RosterImportPage />, {}, async () => {
      paste();
      const input = screen.getByLabelText('Choose a CSV file');
      // Emptying it is what lets a browser say "changed" for the same name: the test DOM has no such rule, so the write is watched.
      Object.defineProperty(input, 'value', { configurable: true, get: () => '', set: (next: string) => { emptied.push(next); Object.defineProperty(input, 'files', { configurable: true, value: [] }); } });
      fireEvent.click(input);
      const pressed = emptied.length;
      fireEvent.change(input, { target: { files: [{ name: 'roster.csv', text: async () => { throw new Error('gone'); } }] } });
      await settle();
      expect(emptied).toHaveLength(pressed); // the file's name stays in the box: nothing else says which file was read
    });
    expect(emptied).toEqual(['', '']);
    expect(seen.words).toContain('P That file could not be read.');
    expect(seen.offers.find((one) => one.startsWith('TEXTAREA'))).toContain(CSV);
  });

  it('a load that added nobody is on neither: a plain plate, not a green one and not a dashed one', async () => {
    const box = await open('new', <RosterImportPage />, { add: { body: { committed: true, rows: ROWS.slice(2), counts: { create: 0, skip_exists: 1, reject: 1 } } } });
    await add();
    expect(screen.getByRole('heading', { name: 'What was loaded' }).parentElement?.className).toBe('sorted nobody');
    expect(box.querySelectorAll('.plan, .done')).toHaveLength(0);
    const plate = (of: string) => readFileSync(path.join(__dirname, 'MailRoom.module.css'), 'utf8').match(new RegExp(`\\.${of} > h2 \\{([^}]*)\\}`))?.[1];
    expect(plate('done')).toContain('background: #1c5230');
    expect(plate('plan')).toContain('dashed');
    expect(plate('nobody')).toContain('solid');
    expect(plate('nobody')).not.toMatch(/dashed|#1c5230/);
  });

  it('a plan and what was loaded are on different paper, and only an athlete who was added is a parcel', async () => {
    const box = await open('new', <RosterImportPage />, {});
    const result = () => box.querySelector('.sorted') as HTMLElement;
    await check();
    expect(result().className).toBe('sorted plan');
    expect([...box.querySelectorAll('.plan .row')].map((one) => one.className)).toEqual(['row create', 'row create', 'row skip_exists', 'row reject']);
    await press('Add 2 athletes');
    expect(result().className).toBe('sorted done');
    expect(box.querySelectorAll('.plan')).toHaveLength(0);
    expect(box.querySelectorAll('.done .create')).toHaveLength(COUNTS.create);
  });

  it('the answer is brought into sight', async () => {
    const seen: string[] = [];
    Element.prototype.scrollIntoView = function into(this: Element) { seen.push(this.className); };
    await open('new', <RosterImportPage />, {});
    await check();
    expect(seen).toEqual(['holes']);
    await open('new', <RosterImportPage />, { check: 'refused' });
    await check();
    expect(seen).toEqual(['holes', 'refused']);
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  });
});

describe('take the roster out', () => {
  const download = () => press('Download roster (CSV)');
  const NAMED = { 'content-disposition': 'attachment; filename="roster-of-the-day.csv"' };

  it('before the press: every column and every caution, and no word that a file was saved', async () => {
    const seen = await bothWays(<RosterExportPage />);
    expect(seen.gate).toBe('admin');
    expect(seen.asked).toEqual([]);
    expect(seen.words).toEqual(expect.arrayContaining(['LI Date of birth', 'H2 What is not in the file', 'H2 Before you open it']));
    expect(seen.words.join()).not.toMatch(/✓|Nothing was downloaded/);
  });

  it.each([
    ['41 athletes', { ...NAMED, 'x-roster-row-count': '41' }, ' with 41 athletes.'],
    ['nobody in it', { ...NAMED, 'x-roster-row-count': '0' }, ' with 0 athletes.'],
    ['a count that was not sent', NAMED, '. The file downloaded, but the server did not report how many athletes it holds.'],
  ])('handed over with %s', async (_what, headers, says) => {
    const seen = await bothWays(<RosterExportPage />, { file: { headers } }, download);
    expect(seen.words).toEqual(expect.arrayContaining(['P ✓ Saved ', 'SPAN roster-of-the-day.csv', `P ${says}`]));
    expect(seen.handed).toEqual(['roster-of-the-day.csv blob:roster']);
    expect(seen.asked).toEqual(['GET /api/pilot/admin/export/roster include {} ']);
  });

  it.each([['refused', 'That cannot be done.'], ['bare', 'The export failed (HTTP 503).'], ['lost', 'Failed to fetch']] as const)('%s: nothing was downloaded, and it says so', async (how, says) => {
    const seen = await bothWays(<RosterExportPage />, { file: how }, download);
    expect(seen.words).toEqual(expect.arrayContaining(['P ▲ Nothing was downloaded. ', `P ${says}`]));
    expect(seen.handed).toEqual([]);
  });

  it('on its way: pressed twice, asked once', async () => {
    const seen = await bothWays(<RosterExportPage />, { file: 'waiting' }, async () => { await download(); await press('Preparing the file...'); });
    expect(seen.asked).toHaveLength(1);
  });
});

describe('duplicate guardians', () => {
  it.each([
    ['hidden children and harmless splits', { body: { items: [pair('g***@example.org', ['ath-2', 'ath-3']), pair(`${LONG}@example.org`, ['ath-9']), pair('m***@example.org', [])] } }, 'P Hidden athlete ids: ', 'null ◉informational'],
    ['none', { body: { items: [] } }, 'DIV No split guardian records', 'null No split guardian recordsEvery guardian email maps to exactly one record.'],
    ['a check on its way', 'waiting', 'SPAN Running the check...', 'null Running the check...'],
    ['a check that failed', 'bare', 'P Check failed', 'alert ▲Check failedUnable to run the duplicate-guardian check. Duplicates may exist that are not shown here.'],
    ['a check that never came', 'lost', 'P Failed to fetch', 'alert ▲Check failedFailed to fetch Duplicates may exist that are not shown here.'],
  ] as [string, How, string, string][])('with %s', async (_what, pairs, says, notice) => {
    const seen = await bothWays(<DataQualityPage />, { pairs });
    expect(seen.gate).toBe('admin');
    expect(seen.words).toContain(says);
    expect(seen.notices).toContain(notice);
    expect(seen.asked).toEqual(['GET /api/pilot/admin/data-quality/duplicate-guardians include {} ']);
    if (pairs === 'waiting' || pairs === 'bare') expect(seen.words.join()).not.toContain('No split guardian records');
  });

  it('a letter is marked as holding somebody back only when it does', async () => {
    const box = await open('new', <DataQualityPage />, { pairs: { body: { items: [pair('g', ['ath-2']), pair('m', [])] } } });
    expect([...box.querySelectorAll('.letter')].map((one) => [one.classList.contains('hidden'), one.textContent?.includes('1 hidden')])).toEqual([[true, true], [false, false]]);
  });
});
