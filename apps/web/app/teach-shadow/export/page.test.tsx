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
// Review fixes: the select's kiosk class, announcements and focus, refusals in
// plain words, the loading and failed-list lines, the pending Export, the
// released object URL, and a confirm step a reload closes.

import '@testing-library/jest-dom';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import fs from 'node:fs';
import path from 'node:path';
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
  default: ({ children, href, className }: { readonly children: ReactNode; readonly href: string; readonly className?: string }) => (
    <a href={href} className={className}>{children}</a>
  ),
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
  held_out_since_in_training: true,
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
  held_out_since_in_training: false,
};

interface Reply { status: number; body?: unknown; wait?: Promise<void>; notJson?: boolean; network?: boolean }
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
    if (reply.wait) await reply.wait;
    if (reply.network) throw new TypeError('Failed to fetch');
    const json = async () => {
      if (reply.notJson) throw new SyntaxError('Unexpected token < in JSON');
      return reply.body;
    };
    return { ok: reply.status < 300, status: reply.status, json } as unknown as Response;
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
  revokeObjectURL.mockClear();
});

function deferred(): { wait: Promise<void>; release: () => void } {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => { release = resolve; });
  return { wait, release };
}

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

async function openConfirm() {
  fireEvent.change(screen.getByLabelText('Boxer'), { target: { value: 'group-c' } });
  await press('Hold out this boxer');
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
    ['busy', 'An export or a hold-out is running. Try again when it finishes.'],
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
  test('shows date, versions, files per split and the three flags in plain words', async () => {
    await renderPage();
    const [first, second] = within(screen.getByRole('list', { name: 'Exports' })).getAllByRole('listitem');

    expect(first).toHaveTextContent('December 1, 2026');
    expect(first).toHaveTextContent('Label versions: boxing-ontology-0.4, boxing-ontology-0.5');
    expect(first).toHaveTextContent('Files: 7 train, 2 validation, 3 test');
    expect(first).toHaveTextContent('Footage withdrawn since: yes');
    expect(first).toHaveTextContent('A take no longer confirmed adults-only: no');
    // 11F-F2 (Q2 A on #2746): a boxer held out since this export trained on them.
    expect(first).toHaveTextContent('Trained on a boxer held out since: yes');

    expect(second).toHaveTextContent('November 20, 2026');
    expect(second).toHaveTextContent('Files: 1 train, 0 validation, 0 test');
    expect(second).toHaveTextContent('Footage withdrawn since: no');
    expect(second).toHaveTextContent('A take no longer confirmed adults-only: yes');
    expect(second).toHaveTextContent('Trained on a boxer held out since: no');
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

  test('a refused read says why, in plain words', async () => {
    replies[`GET ${EXPORTS}`] = { status: 403, body: { error: 'Forbidden' } };
    await renderPage();
    expect(screen.getByRole('alert')).toHaveTextContent('This page is for organization admins.');
    expect(screen.queryByText('Forbidden')).not.toBeInTheDocument();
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

describe('announced, and the focus moved (review fix 2)', () => {
  test('a saved export is announced', async () => {
    await renderPage();
    await press('Export');
    expect(screen.getByRole('status')).toHaveTextContent('Saved as training-export.json.');
  });

  test('the confirm step is announced and its question takes the focus', async () => {
    await renderPage();
    await openConfirm();
    const question = screen.getByText(/^Hold out Boxer C\?/);
    expect(question).toHaveFocus();
    expect(question.closest('[aria-live="polite"]')).not.toBeNull();
  });

  test('Cancel puts the focus back on Hold out this boxer', async () => {
    await renderPage();
    await openConfirm();
    await press('Cancel');
    expect(screen.getByRole('button', { name: 'Hold out this boxer' })).toHaveFocus();
  });

  test('a hold-out is announced and the focus moves to it', async () => {
    await renderPage();
    await openConfirm();
    await press('Yes, hold out Boxer C');
    const status = screen.getByRole('status');
    expect(status).toHaveTextContent('Boxer C is held out.');
    expect(status).toHaveFocus();
  });
});

describe('refusals in plain words (review fix 4)', () => {
  const SIGNED_OUT = 'Your sign-in has ended. Sign in again.';
  const WENT_WRONG = 'Something went wrong. Try again.';

  test('a 401 says the sign-in has ended and offers the way back to sign in', async () => {
    replies[`POST ${EXPORTS}`] = { status: 401, body: { error: 'Unauthorized' } };
    await renderPage();
    await press('Export');
    expect(screen.getByRole('alert')).toHaveTextContent(SIGNED_OUT);
    expect(screen.queryByText(/Unauthorized/)).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to sign in' })).toHaveAttribute('href', '/login');
  });

  test('a 403 says the page is for organization admins, with no sign-in link', async () => {
    replies[`GET ${HELD_OUT}`] = { status: 403, body: { error: 'Forbidden' } };
    await renderPage();
    expect(screen.getByRole('alert')).toHaveTextContent('This page is for organization admins.');
    expect(screen.queryByRole('link', { name: 'Back to sign in' })).not.toBeInTheDocument();
  });

  test.each<[string, Reply]>([
    ['a 500', { status: 500, body: { error: 'Internal server error' } }],
    ['a reply that is not JSON', { status: 502, notJson: true }],
    ['a 200 that is not JSON', { status: 200, notJson: true }],
    ['no answer at all', { status: 0, network: true }],
  ])('%s says something went wrong', async (_kind, reply) => {
    replies[`POST ${EXPORTS}`] = reply;
    await renderPage();
    await press('Export');
    expect(screen.getByRole('alert')).toHaveTextContent(WENT_WRONG);
    expect(screen.queryByText(/Internal server error/)).not.toBeInTheDocument();
    expect(createObjectURL).not.toHaveBeenCalled();
  });

  test("a 503 keeps the server's own words", async () => {
    replies[`GET ${HELD_OUT}`] = { status: 503, body: { error: 'Held-out boxers are not set up yet' } };
    await renderPage();
    expect(screen.getByRole('alert')).toHaveTextContent('Held-out boxers are not set up yet');
  });

});

/* A HOLD-OUT'S LOST REPLY (11F-F2, Q3 B on #2746). A hold-out now waits for a
   running export before it answers, so a gateway timeout or a dropped
   connection is likelier. After a 5xx or no answer it is not known whether
   the boxer was held out: the page says so, reads the held-out list again and
   says what it shows. Only a 4xx is a refusal (the 404 test above). */
describe('a hold-out whose reply is lost', () => {
  const NOT_KNOWN = 'It is not known whether that hold-out went through.';
  const HELD_B_AND_C = {
    status: 200,
    body: { ok: true, boxers: [{ boxer: 'Boxer B', held_out_at: '2026-11-03T15:00:00.000Z' }, { boxer: 'Boxer C', held_out_at: '2026-12-14T15:00:00.000Z' }] },
  };

  async function holdOutC() {
    await renderPage();
    await openConfirm();
    expect(calls('GET', HELD_OUT)).toHaveLength(1);
  }

  test.each<[string, Reply]>([
    ['a 500', { status: 500, body: { error: 'Internal server error' } }],
    ['a gateway 504 that is not JSON', { status: 504, notJson: true }],
    ['no answer at all', { status: 0, network: true }],
  ])('%s: says it is not known, reads the list again and says it shows the boxer held out', async (_kind, reply) => {
    replies[`POST ${HELD_OUT}`] = reply;
    await holdOutC();
    replies[`GET ${HELD_OUT}`] = HELD_B_AND_C;
    await press('Yes, hold out Boxer C');

    expect(calls('GET', HELD_OUT).length).toBeGreaterThanOrEqual(2);
    expect(screen.getByRole('status')).toHaveTextContent(`${NOT_KNOWN} The held-out list now shows Boxer C held out.`);
    expect(screen.queryByText('Something went wrong. Try again.')).not.toBeInTheDocument();
    expect(screen.queryByText(/Internal server error/)).not.toBeInTheDocument();
    expect(within(screen.getByRole('list', { name: 'Held-out boxers' })).getAllByRole('listitem')).toHaveLength(2);
  });

  test('the list read again does not show the boxer: says so, not as a failure, since it may still land', async () => {
    replies[`POST ${HELD_OUT}`] = { status: 502, body: {} };
    await holdOutC();
    await press('Yes, hold out Boxer C');

    expect(screen.getByRole('status')).toHaveTextContent(
      `${NOT_KNOWN} The held-out list does not show Boxer C held out yet. It may still go through: reload the page to check before you try again.`,
    );
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  test('the list cannot be read again either: says that, never held out or not', async () => {
    replies[`POST ${HELD_OUT}`] = { status: 0, network: true };
    await holdOutC();
    replies[`GET ${HELD_OUT}`] = { status: 0, network: true };
    await press('Yes, hold out Boxer C');

    const said = screen.getAllByRole('alert').map((node) => node.textContent).join(' ');
    expect(said).toContain(`${NOT_KNOWN} The held-out list could not be read again. Reload the page to see it.`);
    expect(said).not.toMatch(/is held out\.|now shows|does not show/);
    // The list still on screen is the one read before, and says it may be out of date.
    const section = screen.getByRole('heading', { name: 'Held-out boxers' }).closest('section') as HTMLElement;
    expect(within(section).getByRole('list', { name: 'Held-out boxers' })).toBeInTheDocument();
    expect(within(section).getByText('The held-out list could not be read again. It may be out of date.')).toBeInTheDocument();
  });
});

describe('loading, and a boxer list that cannot be read (review fix 5)', () => {
  test('each list section says Loading… until it is read', async () => {
    const gate = deferred();
    for (const url of [EXPORTS, HELD_OUT, BOXERS]) replies[`GET ${url}`].wait = gate.wait;
    await renderPage();
    expect(within(screen.getByRole('region', { name: 'Exports' })).getByText('Loading…')).toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: 'Held-out boxers' })).getByText('Loading…')).toBeInTheDocument();

    await act(async () => { gate.release(); });
    expect(screen.queryByText('Loading…')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Boxer')).toBeInTheDocument();
  });

  test.each<[string, Reply]>([
    ['refused', { status: 500, body: { error: 'Internal server error' } }],
    ['not set up', { status: 200, body: { ok: true, available: false, boxers: [] } }],
  ])('a boxer list that is %s says so instead of an empty picker', async (_kind, reply) => {
    replies[`GET ${BOXERS}`] = reply;
    await renderPage();
    expect(screen.getByText('The boxer list could not be read. Try again.')).toBeInTheDocument();
    expect(screen.queryByLabelText('Boxer')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Hold out this boxer' })).not.toBeInTheDocument();
  });
});

describe('the pending export and the saved file (review fix 6)', () => {
  test('Export is disabled while its request is pending', async () => {
    const gate = deferred();
    replies[`POST ${EXPORTS}`].wait = gate.wait;
    await renderPage();
    await press('Export');
    expect(screen.getByRole('button', { name: 'Export' })).toBeDisabled();

    await act(async () => { gate.release(); });
    expect(screen.getByRole('button', { name: 'Export' })).toBeEnabled();
  });

  test('the object URL is released once the file is handed over', async () => {
    await renderPage();
    await press('Export');
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 1100)); });
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:export');
  });
});

describe('a confirm step cannot go stale (review fix 7)', () => {
  test('a reload closes it, and a boxer no longer offered cannot be held out', async () => {
    await renderPage();
    await openConfirm();
    replies[`GET ${HELD_OUT}`] = {
      status: 200,
      body: { ok: true, boxers: [{ boxer: 'Boxer B', held_out_at: '2026-11-03T15:00:00.000Z' }, { boxer: 'Boxer C', held_out_at: '2026-12-04T15:00:00.000Z' }] },
    };
    await press('Export');

    expect(screen.queryByText(/^Hold out Boxer C\?/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Yes, hold out/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Hold out this boxer' })).toBeDisabled();
  });
});

describe('no warning or disclaimer (8-Q3 A), in every state (review fix 8)', () => {
  const WORDS = /warning|caution|disclaimer|minor|careful|beware|attention|are you sure|danger|risk|please note|important|under 18|child|youth|!/i;
  const FOR_GOOD = /irreversible|cannot be undone|can't be undone|can not be undone|permanent|no way back|for good/i;
  // 8c-Q2 (to Overwatch): whether the confirm step keeps this sentence. Until it is answered this exact
  // sentence is the one let past FOR_GOOD; any other such wording, or this one changed, fails.
  const Q2_SENTENCE = "Boxer C's takes then go to testing only, never to training, and a hold-out cannot be undone.";
  const STYLE = /alert--warning|alert--danger|badge--|ember/;

  const STATES: [string, { before?: () => void; run?: () => Promise<void> }][] = [
    ['first read', {}],
    ['export saved', { run: () => press('Export') }],
    ['export refused (409)', {
      before: () => { replies[`POST ${EXPORTS}`] = { status: 409, body: { error: 'An export or a hold-out is running. Try again when it finishes.', left_out: { 'not confirmed adults-only': 1 } } }; },
      run: () => press('Export'),
    }],
    ['export failed (500)', { before: () => { replies[`POST ${EXPORTS}`] = { status: 500, body: { error: 'Internal server error' } }; }, run: () => press('Export') }],
    ['signed out (401)', { before: () => { replies[`POST ${EXPORTS}`] = { status: 401, body: { error: 'Unauthorized' } }; }, run: () => press('Export') }],
    ['confirm step', { run: openConfirm }],
    ['boxer held out', { run: async () => { await openConfirm(); await press('Yes, hold out Boxer C'); } }],
    ['hold-out reply lost (502)', {
      before: () => { replies[`POST ${HELD_OUT}`] = { status: 502, body: {} }; },
      run: async () => { await openConfirm(); await press('Yes, hold out Boxer C'); },
    }],
    ['hold-out refused', {
      before: () => { replies[`POST ${HELD_OUT}`] = { status: 404, body: { error: 'Not found: no such boxer in this organization' } }; },
      run: async () => { await openConfirm(); await press('Yes, hold out Boxer C'); },
    }],
    ['held-out list failed', { before: () => { replies[`GET ${HELD_OUT}`] = { status: 503, body: { error: 'Held-out boxers are not set up yet' } }; } }],
    ['boxer list failed', { before: () => { replies[`GET ${BOXERS}`] = { status: 500, body: {} }; } }],
  ];

  test.each(STATES)('%s: no warning words and no warning style', async (_state, { before, run }) => {
    before?.();
    const { container } = await renderPage();
    await run?.();

    const text = container.textContent ?? '';
    expect(text).not.toMatch(WORDS);
    expect(text.replace(Q2_SENTENCE, '')).not.toMatch(FOR_GOOD);
    expect(text).not.toMatch(/▲/);
    const classes = [...container.querySelectorAll('[class]')].map((element) => element.getAttribute('class')).join(' ');
    expect(classes).not.toMatch(STYLE);
  });

  test('the check sees the confirm step it lets through', async () => {
    await renderPage();
    await openConfirm();
    expect(screen.getByText(/^Hold out Boxer C\?/).textContent).toContain(Q2_SENTENCE);
  });
});

describe('the floor sizes (review fixes 1 and 3)', () => {
  // `.input, .select` (design-system/legacy/ppbf-leather-brass.css:913-914) and `.btn` (:836-837) set a
  // min-height outside any layer, so a min-h-[var(--tap)] utility (in `@layer utilities`) never applies
  // to them. The floor comes from the sheet: `.input--kiosk` (:923) for an input or select, and
  // `[data-surface="kiosk"] .btn` (:908) for a .btn on a kiosk surface; the type from
  // `[data-surface="kiosk"] .btn, .input, .select` (design-system/foundation/ppbf-foundation.css:399-410).
  test('the boxer select carries the kiosk input class, as the other kiosk inputs do', async () => {
    await renderPage();
    expect(screen.getByLabelText('Boxer')).toHaveClass('input', 'input--kiosk');
  });

  test('the page is a kiosk surface and every button and link wears .btn', async () => {
    replies[`POST ${EXPORTS}`] = { status: 401, body: {} };
    const { container } = await renderPage();
    expect(container.querySelector('main')).toHaveAttribute('data-surface', 'kiosk');
    await press('Export');
    await openConfirm();
    const controls = [...screen.getAllByRole('button'), ...screen.getAllByRole('link')];
    expect(controls.length).toBeGreaterThanOrEqual(5);
    for (const control of controls) expect(control).toHaveClass('btn');
  });

  // kioskTapFloor checks layouts and kioskTypeFloor checks the CSS and named components; neither reads
  // this page, so this reads its source.
  const SOURCE = fs.readFileSync(path.join(__dirname, 'page.tsx'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/^\s*\/\/.*$/gm, ' ');

  test('no text size below the floor (--t-md, 19.1px) in the page source', () => {
    // Under 19.1px: Tailwind's named sizes text-xs to text-lg (12px to 18px); --t-xs 11.8px and --t-sm
    // 15px (ppbf-foundation.css:44-45); and .t-hand, 14px (ppbf-leather-brass.css:692), a voice the
    // kiosk floor does not raise (it is not in kioskTypeFloor.test.ts FLOOR). The other voices are raised.
    expect(SOURCE.match(/\btext-(?:xs|sm|base|lg)\b|--t-(?:2xs|xs|sm)\b|\bt-hand\b/g) ?? []).toEqual([]);
    const literal = [...SOURCE.matchAll(/(?:text-\[(?:length:)?|fontSize:\s*['"]?)(\d+(?:\.\d+)?)(px|rem)?/g)]
      .filter(([, size, unit]) => Number(size) * (unit === 'rem' ? 16 : 1) < 19.1)
      .map(([found]) => found);
    expect(literal).toEqual([]);
  });

  test('every button and link in the source wears .btn, and every select .input--kiosk', () => {
    expect(SOURCE).toMatch(/<main[^>]*data-surface="kiosk"/);
    expect(/const BUTTON = '([^']*)'/.exec(SOURCE)?.[1]).toMatch(/(^|\s)btn(\s|$)/);
    const tags = [...SOURCE.matchAll(/<(button|select|a|Link)\b/g)];
    expect(tags.length).toBeGreaterThanOrEqual(6);
    const short = tags.flatMap((tag) => {
      const rest = SOURCE.slice((tag.index ?? 0) + tag[0].length);
      const found = /className=(?:"([^"]*)"|\{([^}]*)\})/.exec(rest.slice(0, rest.indexOf('<')));
      const value = found?.[1] ?? found?.[2] ?? '';
      const floored = tag[1] === 'select' ? /(^|\s)input--kiosk(\s|$)/.test(value) : /\bBUTTON\b|(^|\s)btn(\s|$)/.test(value);
      return floored ? [] : [`<${tag[1]} className=${value}`];
    });
    expect(short).toEqual([]);
  });
});
