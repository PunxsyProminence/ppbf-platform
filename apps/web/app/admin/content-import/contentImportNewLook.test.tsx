/**
 * @jest-environment jsdom
 */

// LOAD GYM CONTENT IN BOTH LOOKS, through the page itself (issue #3131): one server, two drawings, the same words,
// controls, notices, gate and requests, in the same order, whatever the server answers. And in the new one a plan never
// wears the paper of what was loaded.

import type { ReactNode } from 'react';
import { TextDecoder as NodeTextDecoder } from 'node:util';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';

import ContentImportPage from './page';

// The jsdom test DOM has no TextDecoder; every browser the gym has does.
if (typeof globalThis.TextDecoder === 'undefined') Object.assign(globalThis, { TextDecoder: NodeTextDecoder });
jest.mock('@/components/RoleSessionGate', () => ({ __esModule: true, default: ({ children, allowedRoles }: { children: ReactNode; allowedRoles: string[] }) => <div data-gate={allowedRoles.join()}>{children}</div> }));

const LONG = 'Wilhelmina Josephine Featherstonehaugh-Nakamura-Vanderwoude-Oppenheimer-Lee drill';
const HASH = 'c'.repeat(64);
const CSV = 'drill_id,name\nnew:jab-ladder,Jab Ladder\n';
const FIXED = 'drill_id,name\ndrl_1,Jab Ladder\n';
const PROMPT = 'You are turning a workout into two CSV files.\nTHE WORKOUT DOCUMENT:\n';
const unit = (outcome: string, key: string, more: object = {}) => ({ dataset: 'drill-library', key, outcome, ...more });
const UNITS = [
  unit('new', 'drl_1', { label: 'Jab Ladder' }), unit('new', 'drl_2', { label: LONG }), unit('unchanged', 'drl_3', { label: 'Shadow Rounds' }), unit('absent', 'drl_4'),
  unit('new_version', 'drl_5', { label: 'Slip Line', from_version: 1, to_version: 2, changes: [{ field: 'notes', before: '', after: 'Slip twice.' }], row_changes: [{ row: 'cue 1', change: 'added', fields: [{ field: 'text', before: '', after: 'Chin down' }] }] }),
  unit('new_version', 'drl_6', { label: 'Old Drill', retires: true }), unit('reject', 'drl_7', { reasons: ['no name'] }),
  unit('held', 'drl_8', { label: 'Coach Drill', held_by: 'in_app_edit', reasons: ['edited in the app'] }), unit('held', 'drl_9', { held_by: 'held_dependency', reasons: ['uses drl_8'] }),
];
const planned = (more: object = {}) => ({
  organization_id: 'org-1', actor: { account_id: 'admin-1', role: 'organization_admin' }, datasets: ['drill-library'], changes: 4, plan_hash: HASH, units: UNITS, blocking: [],
  counts: { 'drill-library': { new: 2, new_version: 2, unchanged: 1, absent: 1, reject: 1, held: 2 } }, totals: {}, warnings: [{ code: 'repeated_text', file: 'seed.csv', column: 'note', message: 'the same text in 12 rows', samples: ['one'] }], ...more,
});
const BLOCKING = [{ code: 'literal_organization', file: 'seed.csv', line: 2, column: 'organization_id', key: 'drl_1', message: 'a real organization id is refused' }];
const APPLIED = {
  committed: true, plan: planned(), import_id: 'imp-1', audit_id: 'aud-1', audit_mirror: 'failed', written: { 'drill-library': { inserted: ['drl_1'], updated: ['drl_5'], ledgerRows: 4, counts: { drills_added: 2, drills_revised: 2 } } },
  minted: [{ kind: 'drill', from: 'new:jab-ladder', to: 'drl_1' }], rewritten_files: [{ name: 'seed.csv', text: FIXED }],
};

type How = { readonly status: number; readonly body?: object } | 'lost' | 'waiting';
interface Server { check?: How; apply?: How; prompt?: How; copies?: boolean }
let asked: string[] = [];
let copied: string[] = [];
const settle = () => act(async () => { for (let i = 0; i < 25; i += 1) await Promise.resolve(); });

async function open(look: 'old' | 'new', server: Server) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  asked = [];
  copied = [];
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => { if (server.copies === false) throw new Error('denied'); copied.push(text); } } });
  global.fetch = jest.fn((input: unknown, init: RequestInit = {}) => {
    asked.push([init.method, String(input).replace(/^https?:\/\/[^/]+/, ''), init.credentials, JSON.stringify(init.headers ?? {}), String(init.body ?? '')].join(' '));
    const how: How = init.method === 'GET' ? server.prompt ?? { status: 200, body: { prompt: PROMPT } }
      : String(init.body).includes('"commit":true') ? server.apply ?? { status: 200, body: APPLIED } : server.check ?? { status: 200, body: { committed: false, plan: planned() } };
    if (how === 'waiting') return new Promise(() => {});
    if (how === 'lost') return Promise.reject(new TypeError('Failed to fetch'));
    return Promise.resolve({ ok: how.status < 400, status: how.status, json: async () => how.body ?? {} });
  }) as unknown as typeof fetch;
  const { container } = render(<ContentImportPage />);
  await settle();
  return container;
}
const press = async (name: string | RegExp) => { fireEvent.click(screen.getByRole('button', { name })); await settle(); };
/** The device reads a file in its own time, so this waits until the list, or the refusal, is on the screen. */
const choose = async (files = [new File([CSV], 'seed.csv', { type: 'text/csv' }), new File(['x'], 'clip.mp4', { type: 'video/mp4' })]) => {
  fireEvent.change(screen.getByLabelText('Content files (CSV)'), { target: { files } });
  await waitFor(() => expect((screen.getByLabelText('Content files (CSV)') as HTMLInputElement).disabled).toBe(false));
};
const check = async () => { await choose(); await press('Check these files'); };
const apply = async () => { await check(); await press('Apply 4 changes'); };
const copy = () => press('Copy the workout prompt');

/** Every word with the kind of part it stands in, every control, every named part and notice, who is let in, and every request. */
function told(box: HTMLElement) {
  const words: string[] = [];
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim()) words.push(`${walker.currentNode.parentElement?.tagName} ${walker.currentNode.textContent}`);
  const offers = [...box.querySelectorAll('a, button, input, textarea, summary')].map((one) => [
    one.tagName, one.id, one.textContent, one.getAttribute('href'), one.getAttribute('download'), one.getAttribute('type'), one.getAttribute('accept'), one.hasAttribute('multiple'), (one as HTMLInputElement).value, (one as HTMLInputElement).disabled, (one as HTMLInputElement).readOnly,
  ].join('|'));
  const notices = [...box.querySelectorAll('.badge, .stamp, [data-refusal-stamp], [role="alert"], [role="status"]')].map((one) => `${one.getAttribute('role')} ${one.textContent}`);
  const named = [...box.querySelectorAll('[aria-label], [aria-labelledby], label[for]')].map((one) => `${one.tagName} ${one.getAttribute('aria-label') ?? one.getAttribute('aria-labelledby') ?? one.getAttribute('for')}`);
  return { words, offers, notices, named, open: box.querySelectorAll('details[open]').length, gate: box.querySelector('[data-gate]')?.getAttribute('data-gate'), asked: [...asked], copied: [...copied] };
}
async function bothWays(server: Server = {}, then: () => Promise<void> = async () => {}) {
  const seen = [];
  for (const look of ['old', 'new'] as const) {
    const box = await open(look, server);
    expect(box.querySelector('main > .room') !== null).toBe(look === 'new');
    await then();
    seen.push(told(box));
  }
  expect(seen[1]).toEqual(seen[0]);
  expect(seen[1].words.length).toBeGreaterThan(12);
  expect(seen[1].offers.length).toBeGreaterThan(3);
  return seen[1];
}
const FILES = [{ name: 'seed.csv', text: CSV }, { name: 'clip.mp4', text: '' }];
const SENT = (more: object = {}, files: object = FILES) => `POST /api/pilot/admin/content-import include {"content-type":"application/json"} ${JSON.stringify({ files, ...more })}`;
const FOR_REAL = SENT({ commit: true, plan_hash: HASH });

afterEach(() => { cleanup(); window.localStorage.clear(); });

describe('says, offers and asks for what the old look does', () => {
  it('before anything is chosen: nothing is asked for and nothing can be checked', async () => {
    const seen = await bothWays();
    expect(seen.gate).toBe('admin');
    expect(seen.asked).toEqual([]);
    expect(seen.offers).toContain('BUTTON||Check these files|||button||false||true|');
    expect(seen.words.join()).toContain('Nothing is written until you have');
  });

  it('chosen: each file by name and size, and one that is not a CSV is said to go by name only', async () => {
    const seen = await bothWays({}, choose);
    expect(seen.words).toEqual(expect.arrayContaining(['SPAN seed.csv', 'SPAN clip.mp4', 'SPAN  — not a CSV; sent by name only']));
    expect(seen.asked).toEqual([]);
  });

  it('checked: a dry run and nothing else is sent, and every kind of item is under its own heading', async () => {
    const seen = await bothWays({}, check);
    expect(seen.asked).toEqual([SENT()]);
    expect(seen.words).toContain('H2 What this would do');
    expect(seen.words.join()).not.toContain('What was loaded');
    for (const title of ['Cannot be loaded', 'Kept: edited in the app', 'Not loaded: depends on an item kept from the app', 'New', 'New version (the old one is kept)', 'Retire (left out of the file; kept, marked inactive)', 'Absent', 'Unchanged']) expect(seen.words).toContain(`H3 ${title}`);
    expect(seen.open).toBe(0);
    expect(seen.offers).toContain('BUTTON||Apply 4 changes|||button||false||false|');
  });

  it.each([
    ['something that blocks', { blocking: BLOCKING }, 'Apply 4 changes', 'P Apply is off: '],
    ['nothing to write', { changes: 0, units: UNITS.filter((one) => one.outcome === 'unchanged') }, 'Apply 0 changes', 'P Nothing to apply: every item is unchanged or absent.'],
    ['only held items', { changes: 0, units: UNITS.filter((one) => one.outcome === 'held') }, 'Apply 0 changes', 'P Nothing to apply: 2 items are held (listed above), and every other item is unchanged or absent. The held items are why nothing applies.'],
  ])('checked, with %s: Apply is off and says why', async (_what, more, button, why) => {
    const seen = await bothWays({ check: { status: 200, body: { plan: planned(more) } } }, check);
    expect(seen.offers).toContain(`BUTTON||${button}|||button||false||true|`);
    expect(seen.words).toContain(why);
  });

  it('applied: the same files and the hash of the plan that was shown, and what was written', async () => {
    const seen = await bothWays({}, apply);
    expect(seen.asked).toEqual([SENT(), FOR_REAL]);
    expect(seen.words).toEqual(expect.arrayContaining(['H2 What was loaded', 'P ✓ Applied: 4 items written.', 'SPAN 2 drills added, 2 drills revised, 4 history rows', 'P . The content is saved; only the SHADOW copy of the audit record failed.']));
    expect(seen.offers.join()).not.toContain('Apply 4 changes');
    expect(seen.offers).toContain(`A||Download seed.csv|data:text/csv;charset=utf-8,${encodeURIComponent(FIXED)}|seed.csv|||false|||`);
  });

  it('applied, then the files with their new ids are used here and checked again', async () => {
    const seen = await bothWays({}, async () => { await apply(); await press('Use these files here'); await press('Check these files'); });
    expect(seen.asked[2]).toBe(SENT({}, [{ name: 'seed.csv', text: FIXED }, FILES[1]]));
    expect(seen.words).toContain('H2 What this would do');
  });

  it.each([
    ['a check refused', 'check', { status: 400, body: { error: 'no such file is known.' } }, 'P Nothing was written.'],
    ['a check signed out', 'check', { status: 401 }, 'P Nothing was written.'],
    ['a check the server fell over on', 'check', { status: 503 }, 'P The server answered with an error (HTTP 503: HTTP 503). Nothing was checked.'],
    ['a check that never came back', 'check', 'lost', 'P The server could not be reached. Nothing was checked.'],
    ['an Apply on a plan that is out of date', 'apply', { status: 409, body: { error: 'the content moved.' } }, 'P  Check the files again to see the plan as it stands now.'],
    ['an Apply the server fell over on', 'apply', { status: 500 }, 'P The server answered with an error (HTTP 500: HTTP 500) and could not confirm whether the content was applied. Check the files again: anything that went through shows as unchanged.'],
    ['an Apply that never came back', 'apply', 'lost', 'P The screen could not tell whether the content was applied. Check the files again: anything that went through shows as unchanged.'],
  ] as [string, 'check' | 'apply', How, string][])('%s: the plan goes, the files stay', async (_what, which, how, says) => {
    const seen = await bothWays({ [which]: how }, which === 'check' ? check : apply);
    expect(seen.asked).toEqual(which === 'check' ? [SENT()] : [SENT(), FOR_REAL]);
    expect(seen.words).toContain(says);
    expect(seen.words).toContain('SPAN seed.csv');
    expect(seen.named).not.toContain('SECTION Plan');
  });

  it('on its way: pressed twice, sent once', async () => {
    const checking = await bothWays({ check: 'waiting' }, async () => { await check(); await press('Checking...'); });
    expect(checking.asked).toHaveLength(1);
    const applying = await bothWays({ apply: 'waiting' }, async () => { await apply(); await press('Applying...'); });
    expect(applying.asked).toHaveLength(2);
    expect(applying.words).toContain('H2 What this would do');
  });

  it('a file that is not UTF-8 is turned away before anything is sent', async () => {
    const seen = await bothWays({}, () => choose([new File([new Uint8Array([0x61, 0xff, 0x62])], 'seed.csv')]));
    expect(seen.asked).toEqual([]);
    expect(seen.words).toContain('P Nothing was written.');
  });

  it.each([
    ['fetched and copied', {}, 'P Copied. Paste it into the AI assistant, then paste your workout under it.'],
    ['fetched but not copied', { copies: false }, 'P This device would not copy it. Press the button again, or tap the text below to select all of it and copy it yourself.'],
    ['on its way', { prompt: 'waiting' }, 'BUTTON Getting the prompt...'],
    ['signed out', { prompt: { status: 401 } }, 'BUTTON Copy the workout prompt'],
    ['refused', { prompt: { status: 403, body: { error: 'Forbidden: role not permitted' } } }, 'BUTTON Copy the workout prompt'],
    ['failed', { prompt: { status: 500 } }, 'P The server answered with an error (HTTP '],
    ['never came back', { prompt: 'lost' }, 'P The server could not be reached. The prompt was not fetched.'],
  ] as [string, Server, string][])('the workout prompt, %s', async (what, server, says) => {
    const seen = await bothWays(server, copy);
    expect(seen.asked).toEqual(['GET /api/pilot/admin/content-import include {} ']);
    expect(seen.words).toContain(says);
    expect(seen.copied).toEqual(what === 'fetched and copied' ? [PROMPT] : []);
  });

  it('the workout prompt after an Apply is said to be out of date', async () => {
    const seen = await bothWays({}, async () => { await copy(); await apply(); });
    expect(seen.notices.join()).toContain('An import was applied after this was fetched');
  });
});

describe('in the new look', () => {
  it('a plan and what was loaded are on different paper', async () => {
    await open('new', {});
    await check();
    expect(screen.getByRole('region', { name: 'Plan' }).className).toBe('list plan');
    await press('Apply 4 changes');
    expect(screen.getByRole('region', { name: 'Plan' }).className).toBe('list done');
    await press('Check these files');
    expect(screen.getByRole('region', { name: 'Plan' }).className).toBe('list plan');
  });

  it('what the server said is brought into sight: the plan, a refused Apply up on the crate, and what was written', async () => {
    const seen: string[] = [];
    Element.prototype.scrollIntoView = function into(this: Element) { seen.push(`${this.tagName} ${this.className}`.trim()); };
    await open('new', { apply: { status: 409 } });
    await check();
    expect(seen.at(-1)).toBe('H2');
    await press('Apply 4 changes');
    expect(seen.at(-1)).toBe('DIV said');
    await open('new', {});
    await copy();
    expect(seen.at(-1)).toBe('P t-body');
    await apply();
    expect(seen.at(-1)).toBe('DIV receipt');
    // Checked again: "What was loaded" stays on the page while that is out, and is not gone back to.
    const server: Server = {};
    await open('new', server);
    await apply();
    const before = seen.length;
    server.check = 'waiting';
    await press('Check these files');
    expect(screen.getByRole('heading', { name: 'What was loaded' })).toBeTruthy();
    expect(seen).toHaveLength(before);
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  });
});
