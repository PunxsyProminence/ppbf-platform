/**
 * @jest-environment jsdom
 */

// TRAINING EXPORT PAGE (PUNCH-1 8c; item 8 design 7412497158, 8-Q3 A).
//
// What this suite pins: the gate admits admin only; Export posts once and
// saves manifest_json byte for byte (never re-serialized), with the takes left
// out by reason; a 409 shows the server's words; the list shows date,
// versions, files per split and both flags in plain words, and no id but
// export_id; held-out boxers show by letter and date; "Hold out this boxer"
// posts only after the plain confirm step; no warning words; floor sizes.

import '@testing-library/jest-dom';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { TextEncoder } from 'node:util';

import TrainingExportPage from './page';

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
  default: ({ children, href }: { readonly children: ReactNode; readonly href: string }) => <a href={href}>{children}</a>,
}));

const EXPORTS = '/api/pilot/teach-shadow/training-exports';
const HELD_OUT = '/api/pilot/calibration/held-out-boxers';
const BOXERS = '/api/pilot/teach-shadow/boxer-groups';

// Key order, spacing and a non-ASCII character a parse-and-stringify would change.
const MANIFEST = '{"format_version":1,"export_id":"e1","note":"caf\\u00e9 é","readings":[ ]}';

const ROW_FLAGGED = {
  export_id: '11111111-2222-4333-8444-555555555555',
  exported_at: '2026-12-01T15:00:00.000Z',
  ontology_versions: ['boxing-ontology-0.4', 'boxing-ontology-0.5'],
  files_by_split: { train: 7, validation: 2, test: 3 },
  footage_withdrawn_since: true,
  no_longer_confirmed_adults_only: false,
  // Not sent by the route; here so a page that copies rows whole is caught.
  capture_take_id: 'take-id-should-not-show',
  account_id: 'account-id-should-not-show',
};
const ROW_CLEAN = {
  export_id: '99999999-8888-4777-8666-555555555555',
  exported_at: '2026-11-20T15:00:00.000Z',
  ontology_versions: ['boxing-ontology-0.5'],
  files_by_split: { train: 1, validation: 0, test: 0 },
  footage_withdrawn_since: false,
  no_longer_confirmed_adults_only: true,
};

interface Reply { status: number; body: unknown }
let replies: Record<string, Reply>;
let fetchMock: jest.Mock;
const originalFetch = global.fetch;
const createObjectURL = jest.fn((blob: Blob) => { void blob; return 'blob:export'; });
const revokeObjectURL = jest.fn();
let downloads: string[];

beforeEach(() => {
  mockGate.allowedRoles = null;
  downloads = [];
  replies = {
    [`GET ${EXPORTS}`]: { status: 200, body: { ok: true, exports: [ROW_FLAGGED, ROW_CLEAN] } },
    [`POST ${EXPORTS}`]: { status: 200, body: { ok: true, manifest_json: MANIFEST, left_out: { 'not confirmed adults-only': 2, 'no boxer marked as Fighter 1': 1 } } },
    [`GET ${HELD_OUT}`]: { status: 200, body: { ok: true, boxers: [{ boxer: 'Boxer B', held_out_at: '2026-11-03T15:00:00.000Z' }] } },
    [`POST ${HELD_OUT}`]: { status: 200, body: { ok: true, boxer: 'Boxer C', gold_records_tightened: 0 } },
    [`GET ${BOXERS}`]: {
      status: 200,
      body: {
        ok: true,
        available: true,
        boxers: [
          { boxer_group_id: 'group-b', label: 'Boxer B', last_filmed_at: null },
          { boxer_group_id: 'group-c', label: 'Boxer C', last_filmed_at: '2026-11-10T15:00:00.000Z' },
        ],
      },
    },
  };
  fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
    const reply = replies[`${init?.method ?? 'GET'} ${String(url)}`];
    if (!reply) throw new Error(`unexpected fetch ${init?.method ?? 'GET'} ${String(url)}`);
    return { ok: reply.status < 300, status: reply.status, json: async () => reply.body } as unknown as Response;
  });
  global.fetch = fetchMock as unknown as typeof fetch;
  Object.assign(URL, { createObjectURL, revokeObjectURL });
  jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    downloads.push(this.download);
  });
});

afterEach(() => {
  global.fetch = originalFetch;
  jest.restoreAllMocks();
  createObjectURL.mockClear();
});

function calls(method: string, url: string): RequestInit[] {
  return (fetchMock.mock.calls as [string, RequestInit | undefined][])
    .filter(([called, init]) => String(called) === url && (init?.method ?? 'GET') === method)
    .map(([, init]) => init ?? {});
}

async function renderPage() {
  let utils!: ReturnType<typeof render>;
  await act(async () => {
    utils = render(<TrainingExportPage />);
  });
  return utils;
}

async function press(name: string | RegExp) {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name }));
  });
}

async function blobText(blob: Blob): Promise<string> {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.readAsText(blob);
  });
}

async function blobBytes(blob: Blob): Promise<number[]> {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve([...new Uint8Array(reader.result as ArrayBuffer)]);
    reader.readAsArrayBuffer(blob);
  });
}

test('the gate admits the organization admin only', async () => {
  await renderPage();
  expect(mockGate.allowedRoles).toEqual(['admin']);
});

describe('Export', () => {
  test('posts once and saves manifest_json exactly as returned, as training-export.json', async () => {
    await renderPage();
    await press('Export');

    expect(calls('POST', EXPORTS)).toHaveLength(1);
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    const blob = createObjectURL.mock.calls[0][0];
    expect(await blobText(blob)).toBe(MANIFEST);
    expect(await blobBytes(blob)).toEqual([...new TextEncoder().encode(MANIFEST)]);
    expect(downloads).toEqual(['training-export.json']);
  });

  test('shows the takes left out, by reason, in the words returned', async () => {
    await renderPage();
    await press('Export');

    const leftOut = screen.getByRole('list', { name: 'Takes left out' });
    expect(within(leftOut).getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      '2 takes left out: not confirmed adults-only',
      '1 take left out: no boxer marked as Fighter 1',
    ]);
  });

  test('says when no take was left out', async () => {
    replies[`POST ${EXPORTS}`] = { status: 200, body: { ok: true, manifest_json: MANIFEST, left_out: {} } };
    await renderPage();
    await press('Export');
    expect(screen.getByText('No take was left out.')).toBeInTheDocument();
  });

  test('re-reads the list after an export', async () => {
    await renderPage();
    expect(calls('GET', EXPORTS)).toHaveLength(1);
    await press('Export');
    expect(calls('GET', EXPORTS)).toHaveLength(2);
  });

  test.each([
    ['busy', 'An export is already running. Try again when it finishes.'],
    ['changed', 'The footage changed while the export was being built. Try again.'],
  ])('a 409 (%s) shows the server message and saves nothing', async (_kind, message) => {
    replies[`POST ${EXPORTS}`] = { status: 409, body: { error: message, code: 'X' } };
    await renderPage();
    await press('Export');

    expect(screen.getByRole('alert')).toHaveTextContent(message);
    expect(createObjectURL).not.toHaveBeenCalled();
  });

  test('nothing to export shows the server message with its left-out counts', async () => {
    replies[`POST ${EXPORTS}`] = {
      status: 409,
      body: { error: 'There is nothing to export: no take meets every condition yet', left_out: { 'not confirmed adults-only': 4 } },
    };
    await renderPage();
    await press('Export');

    expect(screen.getByRole('alert')).toHaveTextContent('There is nothing to export: no take meets every condition yet');
    expect(screen.getByText('4 takes left out: not confirmed adults-only')).toBeInTheDocument();
    expect(createObjectURL).not.toHaveBeenCalled();
  });
});

describe('the export list', () => {
  test('shows date, versions, files per split and both flags in plain words', async () => {
    await renderPage();
    const [first, second] = within(screen.getByRole('list', { name: 'Exports' })).getAllByRole('listitem');

    expect(first).toHaveTextContent('December 1, 2026');
    expect(first).toHaveTextContent('Label versions: boxing-ontology-0.4, boxing-ontology-0.5');
    expect(first).toHaveTextContent('Files: 7 train, 2 validation, 3 test');
    expect(first).toHaveTextContent('Footage withdrawn since: yes');
    expect(first).toHaveTextContent('A take no longer confirmed adults-only: no');

    expect(second).toHaveTextContent('November 20, 2026');
    expect(second).toHaveTextContent('Files: 1 train, 0 validation, 0 test');
    expect(second).toHaveTextContent('Footage withdrawn since: no');
    expect(second).toHaveTextContent('A take no longer confirmed adults-only: yes');
  });

  test('shows export_id, which the saved file carries, and no other id', async () => {
    const { container } = await renderPage();
    const list = screen.getByRole('list', { name: 'Exports' });
    expect(list).toHaveTextContent(`export_id in its file: ${ROW_FLAGGED.export_id}`);
    expect(container).not.toHaveTextContent('take-id-should-not-show');
    expect(container).not.toHaveTextContent('account-id-should-not-show');
    expect(container).not.toHaveTextContent('group-');
  });

  test('says when there is no export yet', async () => {
    replies[`GET ${EXPORTS}`] = { status: 200, body: { ok: true, exports: [] } };
    await renderPage();
    expect(screen.getByText('No export yet.')).toBeInTheDocument();
  });

  test('a refused read says why', async () => {
    replies[`GET ${EXPORTS}`] = { status: 403, body: { error: 'Forbidden' } };
    await renderPage();
    expect(screen.getByRole('alert')).toHaveTextContent('Forbidden');
  });
});

describe('held-out boxers', () => {
  test('lists each by letter and date', async () => {
    await renderPage();
    const items = within(screen.getByRole('list', { name: 'Held-out boxers' })).getAllByRole('listitem');
    expect(items.map((item) => item.textContent)).toEqual(['Boxer B, held out November 3, 2026']);
  });

  test('offers only boxers not yet held out', async () => {
    await renderPage();
    const options = Array.from((screen.getByLabelText('Boxer') as HTMLSelectElement).options).map((option) => option.text);
    expect(options).toEqual(['Choose a boxer…', 'Boxer C · last filmed Nov 10, 2026']);
  });

  test('posts the chosen boxer only after the confirm step, then re-reads the list', async () => {
    await renderPage();
    fireEvent.change(screen.getByLabelText('Boxer'), { target: { value: 'group-c' } });
    await press('Hold out this boxer');

    expect(calls('POST', HELD_OUT)).toHaveLength(0);
    expect(screen.getByText(
      "Hold out Boxer C? Boxer C's takes then go to testing only, never to training, and a hold-out cannot be undone.",
    )).toBeInTheDocument();

    await press('Yes, hold out Boxer C');
    const posts = calls('POST', HELD_OUT);
    expect(posts).toHaveLength(1);
    expect(JSON.parse(String(posts[0].body))).toEqual({ boxer_group_id: 'group-c' });
    expect(calls('GET', HELD_OUT)).toHaveLength(2);
    expect(screen.getByText('Boxer C is held out.')).toBeInTheDocument();
  });

  test('Cancel posts nothing', async () => {
    await renderPage();
    fireEvent.change(screen.getByLabelText('Boxer'), { target: { value: 'group-c' } });
    await press('Hold out this boxer');
    await press('Cancel');
    expect(calls('POST', HELD_OUT)).toHaveLength(0);
    expect(screen.getByRole('button', { name: 'Hold out this boxer' })).toBeInTheDocument();
  });

  test('the button does nothing until a boxer is chosen', async () => {
    await renderPage();
    expect(screen.getByRole('button', { name: 'Hold out this boxer' })).toBeDisabled();
  });

  test('a refused hold-out shows the server message', async () => {
    replies[`POST ${HELD_OUT}`] = { status: 404, body: { error: 'Not found: no such boxer in this organization' } };
    await renderPage();
    fireEvent.change(screen.getByLabelText('Boxer'), { target: { value: 'group-c' } });
    await press('Hold out this boxer');
    await press('Yes, hold out Boxer C');
    expect(screen.getByRole('alert')).toHaveTextContent('Not found: no such boxer in this organization');
  });
});

describe('no warning or disclaimer (8-Q3 A), and the floor sizes', () => {
  const WORDS = /warning|caution|disclaimer|minor|careful|beware|attention|are you sure|danger|risk/i;

  test('no warning words in any state, and no warning style', async () => {
    replies[`POST ${EXPORTS}`] = { status: 409, body: { error: 'Busy', left_out: { 'not confirmed adults-only': 1 } } };
    const { container } = await renderPage();
    await press('Export');
    fireEvent.change(screen.getByLabelText('Boxer'), { target: { value: 'group-c' } });
    await press('Hold out this boxer');

    expect(container.textContent).not.toMatch(WORDS);
    expect(container.innerHTML).not.toMatch(/alert--warning|▲/);
  });

  test('the page is a kiosk surface and every control is at least the tap floor', async () => {
    const { container } = await renderPage();
    expect(container.querySelector('main')).toHaveAttribute('data-surface', 'kiosk');
    fireEvent.change(screen.getByLabelText('Boxer'), { target: { value: 'group-c' } });
    await press('Hold out this boxer');
    const controls = [...screen.getAllByRole('button'), screen.getByLabelText('Boxer')];
    expect(controls.length).toBeGreaterThanOrEqual(4);
    for (const control of controls) {
      expect(control.className).toMatch(/min-h-\[var\(--tap\)\]/);
      expect(control.className).toMatch(/text-\[length:var\(--t-md\)\]/);
    }
  });
});
