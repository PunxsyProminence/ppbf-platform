/**
 * @jest-environment jsdom
 */

// The content-import screen loads the gym's reference content. Pinned here:
// the role it admits; that choosing files and checking sends the files and
// nothing else (no commit, no organization); that the plan is shown -- new,
// new version, unchanged, absent, blocking findings, warnings; that Apply is
// off while anything blocks and when there is nothing to write; that Apply
// sends the hash of the plan on screen; that a refusal clears the plan
// rather than leaving a stale one beside it; that a Check after an Apply is a
// proposal again, never "loaded"; that the file input is emptied once read, so
// an edited file chosen again is read again; and that outcomes are contract
// badges (Law 3).

import type { ReactNode } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import { TextDecoder as NodeTextDecoder } from 'node:util';

import ContentImportPage from './page';

// The jsdom test DOM has no TextDecoder; every browser the gym has does.
if (typeof globalThis.TextDecoder === 'undefined') Object.assign(globalThis, { TextDecoder: NodeTextDecoder });

const mockGate: { allowedRoles: string[] | null } = { allowedRoles: null };

jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ allowedRoles, children }: { readonly allowedRoles: string[]; readonly children: ReactNode }) => {
    mockGate.allowedRoles = allowedRoles;
    return children;
  },
}));

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ children, href, className }: { readonly children: ReactNode; readonly href: string; readonly className?: string }) => (
    <a href={href} className={className}>{children}</a>
  ),
}));

const originalFetch = global.fetch;

type Reply = { status: number; body?: unknown } | 'network-error';

const HASH = 'c'.repeat(64);
const DRILLS_CSV = 'drill_id,name\ndrl_0000000000000a,Jab Ladder\n';

function planBody(overrides: Record<string, unknown> = {}) {
  return {
    ok: true,
    committed: false,
    plan: {
      organization_id: 'org-1',
      actor: { account_id: 'admin-1', role: 'organization_admin' },
      datasets: ['drill-library'],
      counts: { 'drill-library': { new: 1, new_version: 1, unchanged: 1, absent: 1, reject: 0 } },
      totals: { new: 1, new_version: 1, unchanged: 1, absent: 1, reject: 0 },
      changes: 2,
      plan_hash: HASH,
      units: [
        { dataset: 'drill-library', key: 'drl_0000000000000a', outcome: 'new', label: 'Jab Ladder', to_version: 1 },
        { dataset: 'drill-library', key: 'drl_0000000000000b', outcome: 'new_version', label: 'Slip Line', from_version: 1, to_version: 2 },
        { dataset: 'drill-library', key: 'drl_0000000000000c', outcome: 'unchanged', label: 'Shadow Rounds' },
        { dataset: 'drill-library', key: 'drl_0000000000000d', outcome: 'absent' },
      ],
      blocking: [],
      warnings: [{ code: 'repeated_text', file: 'seed_drill_cues.csv', column: 'evidence_note', count: 12, message: 'the same text in 12 rows' }],
      ...overrides,
    },
  };
}

// Two changes AND a blocking finding: Apply must be off because of the
// finding, not because there is nothing to write. With changes: 0 here, a page
// that ignored blocking findings still passed (mutation M6, 2026-09-29).
const BLOCKED = planBody({
  changes: 2,
  blocking: [
    {
      code: 'literal_organization',
      file: 'seed_drill_library.csv',
      line: 2,
      column: 'organization_id',
      key: 'drl_0000000000000a',
      message: "a real organization id ('org-2') is refused; write {{PPBF_ORG_ID}} or leave it blank",
    },
  ],
});

let reply: Reply;
let fetchMock: jest.Mock;

function respond(next: Reply): Response {
  if (next === 'network-error') throw new TypeError('Failed to fetch');
  return {
    ok: next.status >= 200 && next.status < 300,
    status: next.status,
    json: async () => next.body,
  } as unknown as Response;
}

beforeEach(() => {
  mockGate.allowedRoles = null;
  reply = { status: 200, body: planBody() };
  fetchMock = jest.fn(async (url: string) => {
    if (String(url).includes('/api/pilot/admin/content-import')) return respond(reply);
    throw new Error(`unexpected fetch ${String(url)}`);
  });
  global.fetch = fetchMock as unknown as typeof fetch;
});

afterEach(() => {
  global.fetch = originalFetch;
  jest.clearAllMocks();
});

function sent(index = 0): Record<string, unknown> {
  const init = fetchMock.mock.calls[index][1] as RequestInit;
  return JSON.parse(String(init.body)) as Record<string, unknown>;
}

async function chooseFiles(list: File[]) {
  const input = screen.getByLabelText('Content files (CSV)');
  await act(async () => {
    fireEvent.change(input, { target: { files: list } });
  });
  await screen.findByRole('list', { name: 'Chosen files' });
}

async function checkFiles() {
  fireEvent.click(screen.getByRole('button', { name: 'Check these files' }));
  await screen.findByRole('heading', { name: 'What this would do' });
}

test('admits the organization-admin client role only, the route\'s own list', () => {
  render(<ContentImportPage />);

  expect(mockGate.allowedRoles).toEqual(['admin']);
});

test('nothing is sent until Check, and Check sends the files as text with no commit and no organization', async () => {
  render(<ContentImportPage />);
  expect((screen.getByRole('button', { name: 'Check these files' }) as HTMLButtonElement).disabled).toBe(true);

  await chooseFiles([
    new File([DRILLS_CSV], 'seed_drill_library.csv', { type: 'text/csv' }),
    new File(['not text'], 'clip.mp4', { type: 'video/mp4' }),
  ]);
  expect(fetchMock).not.toHaveBeenCalled();

  await checkFiles();

  expect(fetchMock).toHaveBeenCalledTimes(1);
  const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
  expect(url).toContain('/api/pilot/admin/content-import');
  expect(init.method).toBe('POST');
  // The video goes by name only: the core refuses it as media, and its bytes
  // never leave the device.
  expect(sent()).toEqual({
    files: [
      { name: 'seed_drill_library.csv', text: DRILLS_CSV },
      { name: 'clip.mp4', text: '' },
    ],
  });
});

test('the plan shows new, new version, unchanged, absent and warnings, and Apply sends the plan\'s hash', async () => {
  render(<ContentImportPage />);
  await chooseFiles([new File([DRILLS_CSV], 'seed_drill_library.csv', { type: 'text/csv' })]);
  await checkFiles();

  const plan = screen.getByRole('region', { name: 'Plan' });
  // The gym the server planned for -- the session's -- is named before Apply.
  expect(plan.textContent).toContain('Gym org-1, as admin-1 (organization_admin)');
  expect(within(plan).getByText(/1 new · 1 new version · 1 unchanged · 1 absent · 0 reject/)).not.toBeNull();
  expect(within(plan).getByText(/Jab Ladder · drl_0000000000000a/)).not.toBeNull();
  expect(within(plan).getByText(/Slip Line · drl_0000000000000b/)).not.toBeNull();
  expect(within(plan).getByText('(history v1 → v2)', { exact: false })).not.toBeNull();
  expect(within(plan).getByText(/UNCHANGED \(1\)/)).not.toBeNull();
  expect(within(plan).getByText(/drl_0000000000000d/)).not.toBeNull();
  expect(within(plan).getByText(/Left alone; nothing is removed/)).not.toBeNull();
  expect(within(plan).getByRole('region', { name: 'Warnings' }).textContent).toContain('repeated_text');
  expect(within(plan).queryByRole('region', { name: 'Blocking findings' })).toBeNull();

  const apply = screen.getByRole('button', { name: 'Apply 2 changes' });
  expect((apply as HTMLButtonElement).disabled).toBe(false);

  reply = {
    status: 200,
    body: {
      ...planBody(),
      committed: true,
      import_id: 'imp_1',
      audit_id: '42',
      written: { 'drill-library': { inserted: ['drl_0000000000000a'], updated: ['drl_0000000000000b'], ledgerRows: 0 } },
      ledger_rows: 0,
      audit_mirror: 'written',
    },
  };
  fireEvent.click(apply);

  await screen.findByText('✓ Applied: 2 items written.');
  expect(sent(1)).toEqual({
    files: [{ name: 'seed_drill_library.csv', text: DRILLS_CSV }],
    commit: true,
    plan_hash: HASH,
  });
  expect(screen.getByText(/1 added, 1 revised, 0 history rows/)).not.toBeNull();
  expect(screen.getByRole('heading', { name: 'What was loaded' })).not.toBeNull();
  expect(screen.queryByRole('button', { name: /^Apply/ })).toBeNull();
});

// 27A-F6: after an import that added new items, their ids and the files rewritten with them.
test('after Apply, the new ids are listed, the rewritten files offered, and "Use these files here" makes the next Check send them', async () => {
  const NEW_CSV = 'drill_id,name\nnew:jab-ladder,Jab Ladder\n';
  const REWRITTEN = 'drill_id,name\ndrl_0000000000000a,Jab Ladder\n';
  render(<ContentImportPage />);
  await chooseFiles([new File([NEW_CSV], 'seed_drill_library.csv', { type: 'text/csv' })]);
  await checkFiles();

  reply = {
    status: 200,
    body: {
      ...planBody(),
      committed: true,
      import_id: 'imp_1',
      audit_id: '42',
      written: { 'drill-library': { inserted: ['drl_0000000000000a'], updated: [], ledgerRows: 0 } },
      ledger_rows: 0,
      audit_mirror: 'written',
      minted: [{ kind: 'drill', from: 'new:jab-ladder', to: 'drl_0000000000000a' }],
      rewritten_files: [{ name: 'seed_drill_library.csv', text: REWRITTEN }],
    },
  };
  fireEvent.click(screen.getByRole('button', { name: 'Apply 2 changes' }));
  await screen.findByText('✓ Applied: 2 items written.');

  const ids = screen.getByRole('region', { name: 'New ids' });
  expect(ids.textContent).toContain('new:jab-ladder → drl_0000000000000a');
  const download = within(ids).getByRole('link', { name: 'Download seed_drill_library.csv' });
  expect(download.getAttribute('download')).toBe('seed_drill_library.csv');
  expect(decodeURIComponent(String(download.getAttribute('href')))).toBe(`data:text/csv;charset=utf-8,${REWRITTEN}`);

  fireEvent.click(within(ids).getByRole('button', { name: 'Use these files here' }));
  expect(within(ids).queryByRole('button', { name: 'Use these files here' })).toBeNull();
  expect(ids.textContent).toContain('now carry these ids');

  reply = { status: 200, body: planBody() };
  await checkFiles();
  expect(sent(2)).toEqual({ files: [{ name: 'seed_drill_library.csv', text: REWRITTEN }] });
  // A Check after Apply does not lose the new ids or the files; only choosing new files does.
  expect(screen.getByRole('region', { name: 'New ids' }).textContent).toContain('new:jab-ladder → drl_0000000000000a');
  await chooseFiles([new File([DRILLS_CSV], 'seed_drill_library.csv', { type: 'text/csv' })]);
  expect(screen.queryByRole('region', { name: 'New ids' })).toBeNull();
});

test('after Apply with no new items, no New ids block is shown', async () => {
  render(<ContentImportPage />);
  await chooseFiles([new File([DRILLS_CSV], 'seed_drill_library.csv', { type: 'text/csv' })]);
  await checkFiles();
  reply = { status: 200, body: { ...planBody(), committed: true, import_id: 'imp_1', audit_id: '42', written: {}, ledger_rows: 0, audit_mirror: 'written' } };
  fireEvent.click(screen.getByRole('button', { name: 'Apply 2 changes' }));
  await screen.findByText('✓ Applied: 2 items written.');
  expect(screen.queryByRole('region', { name: 'New ids' })).toBeNull();
});

test('blocking findings are listed and Apply is disabled', async () => {
  reply = { status: 200, body: BLOCKED };
  render(<ContentImportPage />);
  await chooseFiles([new File([DRILLS_CSV], 'seed_drill_library.csv', { type: 'text/csv' })]);
  await checkFiles();

  const blocking = screen.getByRole('region', { name: 'Blocking findings' });
  expect(blocking.textContent).toContain('BLOCKING (1)');
  expect(blocking.textContent).toContain('literal_organization · seed_drill_library.csv:2 organization_id (drl_0000000000000a)');
  expect(blocking.textContent).toContain("a real organization id ('org-2') is refused");

  const apply = screen.getByRole('button', { name: 'Apply 2 changes' });
  expect((apply as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByText('Apply is off: 1 blocking finding above.')).not.toBeNull();

  fireEvent.click(apply);
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

test('Apply is off when every item is unchanged or absent', async () => {
  reply = {
    status: 200,
    body: planBody({
      changes: 0,
      counts: { 'drill-library': { new: 0, new_version: 0, unchanged: 1, absent: 0, reject: 0 } },
      units: [{ dataset: 'drill-library', key: 'drl_0000000000000c', outcome: 'unchanged' }],
      warnings: [],
    }),
  };
  render(<ContentImportPage />);
  await chooseFiles([new File([DRILLS_CSV], 'seed_drill_library.csv', { type: 'text/csv' })]);
  await checkFiles();

  expect((screen.getByRole('button', { name: 'Apply 0 changes' }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByText('Nothing to apply: every item is unchanged or absent.')).not.toBeNull();
});

test('a package whose only differences are held items says the held items are why nothing applies (27A-F7)', async () => {
  reply = {
    status: 200,
    body: planBody({
      changes: 0,
      counts: { 'drill-library': { new: 0, new_version: 0, unchanged: 0, held: 2, absent: 0, reject: 0 } },
      units: [
        { dataset: 'drill-library', key: 'drl_0000000000000c', outcome: 'held', held_by: 'in_app_edit', reasons: ['edited in the app'] },
        { dataset: 'drill-library', key: 'drl_0000000000000e', outcome: 'held', held_by: 'in_app_edit', reasons: ['edited in the app'] },
      ],
      warnings: [],
    }),
  };
  render(<ContentImportPage />);
  await chooseFiles([new File([DRILLS_CSV], 'seed_drill_library.csv', { type: 'text/csv' })]);
  await checkFiles();
  expect(screen.getByText(/2 items are held \(listed above\).*The held items are why nothing applies/)).not.toBeNull();
  expect(screen.queryByText('Nothing to apply: every item is unchanged or absent.')).toBeNull();
});

test('applied counts are per kind of record, and a revised drill is counted once (27A-F9)', async () => {
  render(<ContentImportPage />);
  await chooseFiles([new File([DRILLS_CSV], 'seed_drill_library.csv', { type: 'text/csv' })]);
  await checkFiles();
  reply = {
    status: 200,
    body: {
      ...planBody(), committed: true, import_id: 'imp_1', audit_id: '42', ledger_rows: 0, audit_mirror: 'written',
      written: {
        'drill-library': {
          inserted: ['drl_0000000000000a', 'drl_0000000000000f', 'labels x v1'],
          updated: ['drl_0000000000000b', 'stage link x a ended'],
          ledgerRows: 0,
          counts: { drills_added: 1, drills_revised: 1, label_sets: 1, stage_links_ended: 1 },
        },
      },
    },
  };
  fireEvent.click(screen.getByRole('button', { name: 'Apply 2 changes' }));
  await screen.findByText('✓ Applied: 2 items written.');
  expect(screen.getByText('1 drills added, 1 drills revised, 1 label sets, 1 stage links ended, 0 history rows')).not.toBeNull();
});

test('a dataset that also writes labels still shows its own added and revised rows (27A-F9)', async () => {
  render(<ContentImportPage />);
  await chooseFiles([new File([DRILLS_CSV], 'seed_drill_library.csv', { type: 'text/csv' })]);
  await checkFiles();
  reply = {
    status: 200,
    body: {
      ...planBody(), committed: true, import_id: 'imp_1', audit_id: '42', ledger_rows: 0, audit_mirror: 'written',
      written: { 'workout-templates': { inserted: ['wtp_1', 'wtp_2', 'labels wtp_1 v1'], updated: ['wtp_0'], ledgerRows: 0, counts: { label_sets: 1 } } },
    },
  };
  fireEvent.click(screen.getByRole('button', { name: 'Apply 2 changes' }));
  await screen.findByText('✓ Applied: 2 items written.');
  expect(screen.getByText('2 added, 1 revised, 1 label sets, 0 history rows')).not.toBeNull();
});

test('after an import the shown prompt says it may be out of date (27A-F8)', async () => {
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: jest.fn(async () => undefined) } });
  reply = { status: 200, body: { ok: true, dataset: 'workout-templates', prompt: 'OLD CATALOG' } };
  render(<ContentImportPage />);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Copy the workout prompt' })); });
  reply = { status: 200, body: planBody() };
  await chooseFiles([new File([DRILLS_CSV], 'seed_drill_library.csv', { type: 'text/csv' })]);
  await checkFiles();
  reply = { status: 200, body: { ...planBody(), committed: true, import_id: 'imp_1', audit_id: '42', written: {}, audit_mirror: 'written' } };
  fireEvent.click(screen.getByRole('button', { name: 'Apply 2 changes' }));
  await screen.findByText('✓ Applied: 2 items written.');
  expect(screen.getByText(/may be out of date/)).not.toBeNull();
  expect(screen.queryByText(/would not copy it/)).toBeNull();
});

test('the workout prompt is fetched again after an import applies (27A-F8)', async () => {
  const writeText = jest.fn(async () => undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  reply = { status: 200, body: { ok: true, dataset: 'workout-templates', prompt: 'OLD CATALOG' } };
  render(<ContentImportPage />);
  const copy = () => act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Copy the workout prompt' })); });
  await copy();
  expect(fetchMock).toHaveBeenCalledTimes(1);
  reply = { status: 200, body: planBody() };
  await chooseFiles([new File([DRILLS_CSV], 'seed_drill_library.csv', { type: 'text/csv' })]);
  await checkFiles();
  reply = { status: 200, body: { ...planBody(), committed: true, import_id: 'imp_1', audit_id: '42', written: {}, audit_mirror: 'written' } };
  fireEvent.click(screen.getByRole('button', { name: 'Apply 2 changes' }));
  await screen.findByText('✓ Applied: 2 items written.');
  reply = { status: 200, body: { ok: true, dataset: 'workout-templates', prompt: 'NEW CATALOG' } };
  const before = fetchMock.mock.calls.length;
  await copy();
  expect(fetchMock.mock.calls.length).toBe(before + 1);
  expect((screen.getByLabelText('Workout prompt') as HTMLTextAreaElement).value).toBe('NEW CATALOG');
  // Without an import in between, the cached text is copied with no fetch.
  await copy();
  expect(fetchMock.mock.calls.length).toBe(before + 1);
});

test('a stale plan at Apply is refused: the plan goes, the reason shows, and it says to check again', async () => {
  render(<ContentImportPage />);
  await chooseFiles([new File([DRILLS_CSV], 'seed_drill_library.csv', { type: 'text/csv' })]);
  await checkFiles();

  reply = {
    status: 409,
    body: { error: 'the database changed after the plan was made (plan cccccccccccc, now dddddddddddd); nothing was written.', code: 'STALE_PLAN' },
  };
  fireEvent.click(screen.getByRole('button', { name: 'Apply 2 changes' }));

  await screen.findByText(/the database changed after the plan was made/);
  expect(screen.getByText(/Nothing was written\. Check the files again/)).not.toBeNull();
  expect(screen.queryByRole('region', { name: 'Plan' })).toBeNull();
  expect(screen.queryByRole('button', { name: /^Apply/ })).toBeNull();
});

test('a lost connection at Apply never reads as "nothing happened"', async () => {
  render(<ContentImportPage />);
  await chooseFiles([new File([DRILLS_CSV], 'seed_drill_library.csv', { type: 'text/csv' })]);
  await checkFiles();

  reply = 'network-error';
  fireEvent.click(screen.getByRole('button', { name: 'Apply 2 changes' }));

  await screen.findByText(/could not tell whether the content was applied/);
  expect(screen.queryByText(/Nothing was written/)).toBeNull();
  expect(screen.queryByRole('region', { name: 'Plan' })).toBeNull();
});

test('a cap refusal at Check shows the server\'s number', async () => {
  reply = { status: 413, body: { error: 'Unsupported upload: the files hold 10,001 rows, and this accepts 10,000 at a time.', code: 'UPLOAD_TOO_MANY_ROWS' } };
  render(<ContentImportPage />);
  await chooseFiles([new File([DRILLS_CSV], 'seed_drill_library.csv', { type: 'text/csv' })]);
  fireEvent.click(screen.getByRole('button', { name: 'Check these files' }));

  await screen.findByText(/10,001 rows, and this accepts 10,000 at a time/);
  expect(screen.queryByRole('region', { name: 'Plan' })).toBeNull();
});

test('Check pressed after an Apply shows the new plan as a proposal, with its own Apply', async () => {
  render(<ContentImportPage />);
  await chooseFiles([new File([DRILLS_CSV], 'seed_drill_library.csv', { type: 'text/csv' })]);
  await checkFiles();
  reply = {
    status: 200,
    body: { ...planBody(), committed: true, import_id: 'imp_1', audit_id: '42', written: {}, audit_mirror: 'written' },
  };
  fireEvent.click(screen.getByRole('button', { name: 'Apply 2 changes' }));
  await screen.findByRole('heading', { name: 'What was loaded' });

  // "Did it go through?" -- and in the meantime the gym's content moved, so
  // this plan has changes of its own. It was NOT applied: it must not read
  // as loaded, and it must be appliable without choosing the files again.
  const NEXT = 'd'.repeat(64);
  reply = { status: 200, body: planBody({ plan_hash: NEXT }) };
  fireEvent.click(screen.getByRole('button', { name: 'Check these files' }));

  await screen.findByRole('heading', { name: 'What this would do' });
  expect(screen.queryByRole('heading', { name: 'What was loaded' })).toBeNull();
  expect(screen.queryByText(/✓ Applied/)).toBeNull();
  expect(sent(2)).toEqual({ files: [{ name: 'seed_drill_library.csv', text: DRILLS_CSV }] });
  const apply = screen.getByRole('button', { name: 'Apply 2 changes' });
  expect((apply as HTMLButtonElement).disabled).toBe(false);

  fireEvent.click(apply);
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(4));
  expect(sent(3)).toMatchObject({ commit: true, plan_hash: NEXT });
});

test('the file input is emptied after its files are read, so the same file edited and chosen again is read again', async () => {
  render(<ContentImportPage />);
  const input = screen.getByLabelText('Content files (CSV)') as HTMLInputElement;
  // A browser fires no change event when the path chosen is the one already
  // selected, and setting value to '' empties the selection. Both are browser
  // behaviour the test DOM does not have, so the second is stood in for here:
  // a page that emptied the input BEFORE taking its files would read none.
  const emptied: string[] = [];
  Object.defineProperty(input, 'value', {
    configurable: true,
    get: () => '',
    set: (next: string) => {
      emptied.push(next);
      Object.defineProperty(input, 'files', { configurable: true, writable: true, value: [] });
    },
  });

  await chooseFiles([new File([DRILLS_CSV], 'seed_drill_library.csv', { type: 'text/csv' })]);
  expect(emptied).toEqual(['']);
  await checkFiles();
  expect(sent(0)).toEqual({ files: [{ name: 'seed_drill_library.csv', text: DRILLS_CSV }] });

  const EDITED = 'drill_id,name\ndrl_0000000000000a,Jab Ladder (fixed)\n';
  await act(async () => {
    fireEvent.change(input, { target: { files: [new File([EDITED], 'seed_drill_library.csv', { type: 'text/csv' })] } });
  });
  expect(emptied).toEqual(['', '']);
  await waitFor(() => expect(screen.queryByRole('region', { name: 'Plan' })).toBeNull());
  // Check is off while the files are being read.
  const check = screen.getByRole('button', { name: 'Check these files' }) as HTMLButtonElement;
  await waitFor(() => expect(check.disabled).toBe(false));
  fireEvent.click(check);
  await screen.findByRole('heading', { name: 'What this would do' });
  expect(sent(1)).toEqual({ files: [{ name: 'seed_drill_library.csv', text: EDITED }] });
});

test('every outcome is a .badge with one of the contract\'s four glyphs and an uppercase label, never colour alone', async () => {
  reply = {
    status: 200,
    body: planBody({
      units: [
        ...planBody().plan.units,
        { dataset: 'drill-library', key: 'drl_0000000000000e', outcome: 'reject', label: 'Bad Row', reasons: ['refused'] },
      ],
    }),
  };
  render(<ContentImportPage />);
  await chooseFiles([new File([DRILLS_CSV], 'seed_drill_library.csv', { type: 'text/csv' })]);
  await checkFiles();

  const plan = screen.getByRole('region', { name: 'Plan' });
  const badges = Array.from(plan.querySelectorAll('.badge'));
  // docs/FRONTEND_STYLE_CONTRACT.md:43-45 (Law 3). Administrative rung only:
  // no plan outcome is a safety state (Law 2).
  expect(badges.map((badge) => badge.textContent)).toEqual(['✕REJECT', '✓NEW', '✓NEW VERSION', '◉ABSENT', '✓UNCHANGED']);
  for (const badge of badges) {
    expect(badge.className).toBe('badge badge--filed');
    expect(['✓', '◉', '▲', '✕']).toContain(badge.querySelector('i')?.textContent);
  }
});

test('an item a coach edited in the app is listed as kept, with its reason, and does not stop Apply (lane IG)', async () => {
  reply = {
    status: 200,
    body: planBody({
      datasets: ['drill-library', 'workout-templates'],
      counts: {
        'drill-library': { new: 1, new_version: 0, unchanged: 0, absent: 0, reject: 0, held: 1 },
        'workout-templates': { new: 0, new_version: 0, unchanged: 0, absent: 0, reject: 0, held: 1 },
      },
      totals: { new: 1, new_version: 0, unchanged: 0, absent: 0, reject: 0, held: 2 },
      changes: 1,
      units: [
        { dataset: 'drill-library', key: 'drl_0000000000000a', outcome: 'new', label: 'Jab Ladder', to_version: 1 },
        {
          dataset: 'drill-library',
          key: 'drl_0000000000000g',
          outcome: 'held',
          held_by: 'in_app_edit',
          label: 'Coach Drill',
          reasons: ["kept: its current version v2 holds an in-app edit (purpose) by coach, 2026-11-19; the package's version was not loaded."],
        },
        {
          dataset: 'workout-templates',
          key: 'wtp_0000000000000h',
          outcome: 'held',
          held_by: 'held_dependency',
          label: 'New Template',
          reasons: ['not loaded: seed_workout_template_items.csv row 1 links drill drl_0000000000000g is held (its in-app-edited version is kept)'],
        },
      ],
    }),
  };
  render(<ContentImportPage />);
  await chooseFiles([new File([DRILLS_CSV], 'seed_drill_library.csv', { type: 'text/csv' })]);
  await checkFiles();

  const plan = screen.getByRole('region', { name: 'Plan' });
  expect(plan.textContent).toContain('1 new · 0 new version · 0 unchanged · 0 absent · 0 reject · 1 held');
  expect(within(plan).getByRole('heading', { name: 'Kept: edited in the app (1)' })).toBeTruthy();
  // Held only for linking a held drill: nobody edited it, so it is never called KEPT or "edited in the app".
  expect(within(plan).getByRole('heading', { name: 'Not loaded: depends on an item kept from the app (1)' })).toBeTruthy();
  const badges = Array.from(plan.querySelectorAll('.badge'));
  expect(badges.map((badge) => badge.textContent)).toEqual(['◉KEPT', '◉NOT LOADED', '✓NEW']);
  for (const badge of badges) expect(badge.className).toBe('badge badge--filed');
  expect((badges[1].closest('li') as HTMLElement).textContent).toContain('New Template');
  expect((badges[1].closest('section') as HTMLElement).textContent).not.toContain('Coach Drill');
  const kept = badges[0].closest('li') as HTMLElement;
  expect(kept.textContent).toContain('Coach Drill');
  expect(kept.textContent).toContain('holds an in-app edit (purpose) by coach');
  expect((screen.getByRole('button', { name: 'Apply 1 change' }) as HTMLButtonElement).disabled).toBe(false);
});

test('a retirement is a RETIRE badge with the CLI wording and its versions, never NEW VERSION, and still obeys Law 3', async () => {
  reply = {
    status: 200,
    body: planBody({
      units: [
        { dataset: 'drill-library', key: 'drl_0000000000000b', outcome: 'new_version', label: 'Slip Line', from_version: 1, to_version: 2 },
        { dataset: 'drill-library', key: 'drl_0000000000000f', outcome: 'new_version', label: 'Old Stage', from_version: 3, to_version: 4, retires: true },
      ],
    }),
  };
  render(<ContentImportPage />);
  await chooseFiles([new File([DRILLS_CSV], 'seed_drill_library.csv', { type: 'text/csv' })]);
  await checkFiles();

  const plan = screen.getByRole('region', { name: 'Plan' });
  const badges = Array.from(plan.querySelectorAll('.badge'));
  expect(badges.map((badge) => badge.textContent)).toEqual(['✓NEW VERSION', '◉RETIRE']);
  for (const badge of badges) {
    expect(badge.className).toBe('badge badge--filed');
    expect(['✓', '◉', '▲', '✕']).toContain(badge.querySelector('i')?.textContent);
  }
  const retire = badges[1].closest('li') as HTMLElement;
  expect(retire.textContent).toContain('Old Stage');
  expect(retire.textContent).toContain('left out of the file; kept, marked inactive');
  expect(retire.textContent).toContain('history v3 → v4');
  expect((badges[0].closest('li') as HTMLElement).textContent).not.toContain('left out of the file');
});

test('choosing other files clears the plan, so Apply can never run against files no longer on screen', async () => {
  render(<ContentImportPage />);
  await chooseFiles([new File([DRILLS_CSV], 'seed_drill_library.csv', { type: 'text/csv' })]);
  await checkFiles();
  expect((screen.getByRole('button', { name: 'Apply 2 changes' }) as HTMLButtonElement).disabled).toBe(false);

  await chooseFiles([new File(['drill_id,name\n'], 'seed_drill_cues.csv', { type: 'text/csv' })]);

  await waitFor(() => expect(screen.queryByRole('region', { name: 'Plan' })).toBeNull());
  expect(screen.queryByRole('button', { name: /^Apply/ })).toBeNull();
});

describe('the workout prompt', () => {
  const PROMPT = 'You are turning a workout into two CSV files.\nTHE WORKOUT DOCUMENT:\n';
  const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  let writeText: jest.Mock;

  function setClipboard(value: unknown) {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value });
  }

  beforeEach(() => {
    writeText = jest.fn(async () => undefined);
    setClipboard({ writeText });
    reply = { status: 200, body: { ok: true, dataset: 'workout-templates', prompt: PROMPT } };
  });

  afterEach(() => {
    if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard);
    else delete (navigator as unknown as { clipboard?: unknown }).clipboard;
  });

  async function pressCopy() {
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copy the workout prompt' }));
    });
  }

  test('the screen says the drill list goes to the AI and nothing about athletes does (OD-2026-10-02-012)', () => {
    render(<ContentImportPage />);
    expect(screen.getByText(/lists your gym's current drills by name, id, skill code and most contact/)).toBeTruthy();
    expect(screen.getByText(/That list goes to the AI you paste it into\. Nothing about athletes is in it\./)).toBeTruthy();
  });

  test('nothing is fetched until asked; asking is a GET with the session and no body, and the prompt is copied and shown', async () => {
    render(<ContentImportPage />);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.queryByLabelText('Workout prompt')).toBeNull();

    await pressCopy();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toContain('/api/pilot/admin/content-import');
    expect(init).toEqual({ method: 'GET', credentials: 'include' });
    expect(writeText).toHaveBeenCalledWith(PROMPT);
    expect((screen.getByLabelText('Workout prompt') as HTMLTextAreaElement).value).toBe(PROMPT);
    expect((screen.getByLabelText('Workout prompt') as HTMLTextAreaElement).readOnly).toBe(true);
    expect(screen.getByText(/^Copied\./)).toBeTruthy();
  });

  test.each([
    ['refuses the clipboard', () => setClipboard({ writeText: jest.fn(async () => { throw new Error('denied'); }) })],
    ['has no clipboard at all', () => setClipboard(undefined)],
  ])('a device that %s still shows the prompt, and says it was not copied', async (_what, arrange) => {
    arrange();
    render(<ContentImportPage />);

    await pressCopy();

    expect((screen.getByLabelText('Workout prompt') as HTMLTextAreaElement).value).toBe(PROMPT);
    expect(screen.getByText(/would not copy it/)).toBeTruthy();
    expect(screen.queryByText(/^Copied\./)).toBeNull();
  });

  test('a refusal shows the server\'s reason and no prompt, and copies nothing', async () => {
    reply = { status: 403, body: { error: 'Forbidden: role not permitted' } };
    render(<ContentImportPage />);

    await pressCopy();

    expect(screen.queryByLabelText('Workout prompt')).toBeNull();
    expect(document.querySelector('[data-refusal-stamp="cannot_be_done"]')?.textContent).toContain('Forbidden: role not permitted');
    expect(writeText).not.toHaveBeenCalled();
  });

  test.each([
    ['the server cannot be reached', 'network-error' as Reply, /could not be reached\. The prompt was not fetched/],
    ['the server errors', { status: 500, body: { error: 'boom' } } as Reply, /HTTP 500\)\. The prompt was not fetched/],
    ['the answer carries no prompt', { status: 200, body: { ok: true } } as Reply, /could not be reached\. The prompt was not fetched/],
  ])('when %s it says the prompt was not fetched and copies nothing', async (_what, next, message) => {
    reply = next;
    render(<ContentImportPage />);

    await pressCopy();

    expect(screen.getByText(message)).toBeTruthy();
    expect(screen.queryByLabelText('Workout prompt')).toBeNull();
    expect(writeText).not.toHaveBeenCalled();
  });

  test('fetching the prompt leaves the chosen files and the Check button as they were', async () => {
    render(<ContentImportPage />);
    await chooseFiles([new File([DRILLS_CSV], 'seed_drill_library.csv', { type: 'text/csv' })]);

    await pressCopy();

    expect(screen.getByRole('list', { name: 'Chosen files' }).textContent).toContain('seed_drill_library.csv');
    expect((screen.getByRole('button', { name: 'Check these files' }) as HTMLButtonElement).disabled).toBe(false);
  });

  test('and leaves a plan on screen appliable: the prompt and the upload do not share state', async () => {
    reply = { status: 200, body: planBody() };
    render(<ContentImportPage />);
    await chooseFiles([new File([DRILLS_CSV], 'seed_drill_library.csv', { type: 'text/csv' })]);
    await checkFiles();
    reply = { status: 200, body: { ok: true, dataset: 'workout-templates', prompt: PROMPT } };

    await pressCopy();

    expect(screen.getByRole('region', { name: 'Plan' })).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Apply 2 changes' }) as HTMLButtonElement).disabled).toBe(false);
  });

  test('a second press copies the text already on screen without fetching again, so a tablet that refused the first copy can take the second', async () => {
    const refuseOnce = jest.fn()
      .mockRejectedValueOnce(new Error('not in a user gesture'))
      .mockResolvedValue(undefined);
    setClipboard({ writeText: refuseOnce });
    render(<ContentImportPage />);
    await pressCopy();
    expect(screen.getByText(/would not copy it/)).toBeTruthy();

    reply = 'network-error';
    await pressCopy();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(refuseOnce).toHaveBeenLastCalledWith(PROMPT);
    expect(screen.getByText(/^Copied\./)).toBeTruthy();
    expect((screen.getByLabelText('Workout prompt') as HTMLTextAreaElement).value).toBe(PROMPT);
  });

  test('a signed-out session is told to sign in again, not shown a server message', async () => {
    reply = { status: 401, body: { error: 'Unauthorized' } };
    render(<ContentImportPage />);

    await pressCopy();

    expect(document.querySelector('[data-refusal-stamp="signed_out"]')).not.toBeNull();
    expect(screen.queryByLabelText('Workout prompt')).toBeNull();
  });

  test('says how a loaded workout is changed: by the id the check names, never by sending the name again', () => {
    render(<ContentImportPage />);

    expect(screen.getByText(/already loaded is changed by its id, not by its name/).textContent).toContain('the finding names the id (it starts wtp_)');
  });
});

test('34A-F1: a file not saved as UTF-8 is refused before anything is sent, naming the line and "CSV UTF-8"', async () => {
  render(<ContentImportPage />);
  // Windows-1252 smart quotes (0x93, 0x94) on line 2: not valid UTF-8.
  const bytes = new Uint8Array([...Buffer.from('id,name\n'), 0x93, ...Buffer.from('Jab'), 0x94, ...Buffer.from('\n')]);
  const input = screen.getByLabelText('Content files (CSV)');
  await act(async () => {
    fireEvent.change(input, { target: { files: [new File([bytes], 'seed_drill_library.csv', { type: 'text/csv' })] } });
  });

  const refusal = (await screen.findByText(/CSV UTF-8/)).textContent ?? '';
  expect(refusal).toContain('seed_drill_library.csv');
  expect(refusal).toContain('line 2');
  expect((screen.getByRole('button', { name: 'Check these files' }) as HTMLButtonElement).disabled).toBe(true);
  expect(fetchMock).not.toHaveBeenCalled();
});

test('34A-F1: a file that already holds the replacement character is refused the same way', async () => {
  render(<ContentImportPage />);
  const input = screen.getByLabelText('Content files (CSV)');
  await act(async () => {
    fireEvent.change(input, { target: { files: [new File(['id,name\n1,Jab � Cross\n'], 'seed_drill_library.csv', { type: 'text/csv' })] } });
  });

  expect((await screen.findByText(/CSV UTF-8/)).textContent).toContain('line 2');
  expect(fetchMock).not.toHaveBeenCalled();
});

test('34A-F1: valid UTF-8 with accents and a leading byte order mark is accepted', async () => {
  render(<ContentImportPage />);
  await chooseFiles([new File(['﻿id,name\n1,Café – “Jab”\n'], 'seed_drill_library.csv', { type: 'text/csv' })]);
  await checkFiles();

  expect((sent() as { files: { text: string }[] }).files[0].text).toContain('Café – “Jab”');
});

test('a revised drill or template lists what changes, old then new; other kinds say only that they changed (27A-F1)', async () => {
  reply = {
    status: 200,
    body: planBody({
      units: [
        {
          dataset: 'workout-templates', key: 'wtp_0000000000000a', outcome: 'new_version', label: 'Guard Day', from_version: 1, to_version: 2,
          changes: [{ field: 'intent', before: 'Old intent.', after: 'New intent.' }],
          row_changes: [
            { row: 'step 2', change: 'changed', fields: [{ field: 'coach_note', before: 'Chin.', after: '' }] },
            { row: 'step 3', change: 'added', fields: [{ field: 'block', before: '', after: 'cooldown' }] },
            { row: 'step 4', change: 'removed', fields: [{ field: 'block', before: 'warmup', after: '' }] },
          ],
        },
        { dataset: 'session-scripts', key: 'ssc_0000000000000b', outcome: 'new_version', label: 'Plan B', from_version: 1, to_version: 2 },
        { dataset: 'assessment-catalog', key: 'ac_c', outcome: 'new_version', label: 'Retired Test', retires: true },
        { dataset: 'drill-library', key: 'drl_0000000000000d', outcome: 'new', label: 'Fresh Drill' },
      ],
    }),
  };
  render(<ContentImportPage />);
  await chooseFiles([new File([DRILLS_CSV], 'seed_drill_library.csv', { type: 'text/csv' })]);
  await checkFiles();

  expect(screen.getByText(/Drills and workout templates list what changes, field by field, old then new/)).toBeTruthy();
  const changes = screen.getByRole('list', { name: /Changes to Guard Day/ });
  const text = changes.textContent ?? '';
  expect(text).toContain('intent: Old intent. → New intent.');
  expect(text).toContain('step 2: changed');
  expect(text).toContain('coach_note: Chin. → (blank)');
  expect(text).toContain('step 3: added');
  expect(text).toContain('block: cooldown');
  expect(text).toContain('step 4: removed');
  expect(text).toContain('block: warmup');
  // Only the session plan: a retirement says so in its own words, a new item has nothing before it.
  const without = screen.getAllByText('changed (details not shown)');
  expect(without).toHaveLength(1);
  expect(without[0].closest('li')?.textContent).toContain('Plan B');
});
