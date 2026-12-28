/**
 * @jest-environment jsdom
 */

import type { ReactNode } from 'react';
import '@testing-library/jest-dom';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import VideoCompliancePage from './page';

jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ children }: { readonly children: ReactNode }) => children,
}));

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ children, href }: { readonly children: ReactNode; readonly href: string }) => (
    <a href={href}>{children}</a>
  ),
}));

// A good first read carries both lists and both "more" flags (VIDREVIEW-1 PR b2); tests that only care about one list leave
// the rest at these defaults. A body without `items` (an error, a malformed answer) is passed through untouched.
function jsonResponse(body: unknown, ok = true) {
  const filled =
    body && typeof body === 'object' && 'items' in (body as object) && !('items_more' in (body as object))
      ? { items_more: false, items_next_cursor: null, drafts: [], drafts_more: false, drafts_next_cursor: null, ...(body as object) }
      : body;
  return { ok, json: async () => filled } as Response;
}

const PENDING = [
  {
    publication_id: 'pub-1',
    title: 'Sparring Round 1',
    description: 'Session footage.',
    athlete_id: 'ath-1',
    athlete_name: 'Sample Athlete One',
    uploader_account_id: 'acct-coach',
    uploader_name: 'Coach Alice',
    created_at: '2026-08-01T12:00:00Z',
    compliance_check_status: 'pending',
    previous_review_note: null,
    stream_url: 'https://blob.example/vs-1',
  },
  {
    publication_id: 'pub-2',
    title: 'Footwork Drill',
    description: 'Drill footage.',
    athlete_id: 'ath-2',
    athlete_name: 'Sample Athlete Two',
    uploader_account_id: 'acct-coach-2',
    uploader_name: 'Coach Bob',
    created_at: '2026-08-02T12:00:00Z',
    compliance_check_status: 'pending',
    previous_review_note: null,
    stream_url: null,
  },
];

// Both rows playable, so both offer Approve (VIDPRIV-1 10B-F8: Approve needs
// a playback link).
const BOTH_PLAYABLE = PENDING.map((item) => ({ ...item, stream_url: item.stream_url ?? `https://blob.example/${item.publication_id}` }));

const originalFetch = global.fetch;
const originalPrompt = window.prompt;

afterEach(() => {
  global.fetch = originalFetch;
  window.prompt = originalPrompt;
  jest.clearAllMocks();
});

/**
 * Reject, request-changes and retract each take a written reason about
 * footage of a child. That reason used to be collected in window.prompt();
 * it is a role="dialog" in the room now. Every test below drives the dialog,
 * and window.prompt stays mocked throughout so `expect(window.prompt).not
 * .toHaveBeenCalled()` still means something: if anyone reinstates the
 * browser prompt, these fail rather than quietly passing.
 */
async function reasonDialog() {
  return screen.findByRole('dialog');
}

async function giveReason(text: string, confirmName: string) {
  const dialog = await reasonDialog();
  fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: text } });
  fireEvent.click(within(dialog).getByRole('button', { name: confirmName }));
}

test('lists the pending-review queue with every ticket-mandated field: title, description, athlete, uploader, and upload date', async () => {
  global.fetch = jest.fn().mockResolvedValue(jsonResponse({ ok: true, items: PENDING })) as unknown as typeof fetch;

  render(<VideoCompliancePage />);

  await screen.findByText('Sparring Round 1');
  expect(screen.getByText('Session footage.')).toBeInTheDocument();
  expect(screen.getByText('Sample Athlete One')).toBeInTheDocument();
  expect(screen.getByText('Coach Alice')).toBeInTheDocument();
  // Not an exact formatted-string match -- toLocaleString's output shifts
  // with the runner's timezone. The month name is enough to prove
  // formatDate(item.created_at) actually rendered, not an empty cell. Both
  // fixture rows are in August, so at least one match is expected.
  expect(screen.getAllByText(/Aug/).length).toBeGreaterThan(0);
  expect(screen.getByText('Footwork Drill')).toBeInTheDocument();
});

test('an item whose identity lookup failed: the athlete id, and for the uploader a phrase, never the account id', async () => {
  const noNames = [
    { ...PENDING[0], athlete_name: null, uploader_name: null },
  ];
  global.fetch = jest.fn().mockResolvedValue(jsonResponse({ ok: true, items: noNames })) as unknown as typeof fetch;

  render(<VideoCompliancePage />);

  await screen.findByText('Sparring Round 1');
  expect(screen.getByText('ath-1')).toBeInTheDocument();
  expect(screen.getByText('Gym member')).toBeInTheDocument();
  expect(document.body.textContent).not.toContain('acct-coach');
});

test('a draft, a published and a retracted row with no uploader name print the phrase, never the account id', async () => {
  const row = (id: string) => ({ ...PENDING[0], publication_id: id, title: id, uploader_account_id: `acct-${id}`, uploader_name: null });
  global.fetch = jest.fn().mockResolvedValue(jsonResponse({
    ok: true, items: [], drafts: [row('draft')], published: [row('live')], retracted: [row('back')],
  })) as unknown as typeof fetch;

  render(<VideoCompliancePage />);

  expect(await screen.findAllByText('Gym member')).toHaveLength(3);
  expect(document.body.textContent).not.toMatch(/acct-(draft|live|back)/);
});

test('a re-queued item (manual_review) shows the previous-review badge and note', async () => {
  const requeued = [
    { ...PENDING[0], compliance_check_status: 'manual_review', previous_review_note: 'Trim the last 10 seconds.' },
  ];
  global.fetch = jest.fn().mockResolvedValue(jsonResponse({ ok: true, items: requeued })) as unknown as typeof fetch;

  render(<VideoCompliancePage />);

  await screen.findByText('Sparring Round 1');
  expect(screen.getByText('Changes were previously requested on this video')).toBeInTheDocument();
  expect(screen.getByText(/Trim the last 10 seconds\./)).toBeInTheDocument();
});

test('a first-pass item (pending) shows neither the previous-review badge nor a note', async () => {
  global.fetch = jest.fn().mockResolvedValue(jsonResponse({ ok: true, items: PENDING })) as unknown as typeof fetch;

  render(<VideoCompliancePage />);

  await screen.findByText('Sparring Round 1');
  expect(screen.queryByText('Changes were previously requested on this video')).not.toBeInTheDocument();
});

test('a video with no stream_url shows the not-playable state instead of a broken player', async () => {
  global.fetch = jest.fn().mockResolvedValue(jsonResponse({ ok: true, items: PENDING })) as unknown as typeof fetch;

  render(<VideoCompliancePage />);

  await screen.findByText('Footwork Drill');
  expect(screen.getByText('Video not playable')).toBeInTheDocument();
});

test('an empty queue renders the empty state, not a blank list', async () => {
  global.fetch = jest.fn().mockResolvedValue(jsonResponse({ ok: true, items: [] })) as unknown as typeof fetch;

  render(<VideoCompliancePage />);

  await screen.findByText('Nothing pending');
});

test('a failed load is not stamped as a medical emergency', async () => {
  global.fetch = jest.fn().mockResolvedValue(jsonResponse({ error: 'Database unavailable' }, false)) as unknown as typeof fetch;

  render(<VideoCompliancePage />);

  // Room DNA: --locked red is what this room says when a clinician or a
  // safeguarding decision has stopped something. A queue that would not load
  // is a network fact, and Law 3 keeps the glyph and the uppercase label
  // doing the work colour must never do alone.
  const alert = await screen.findByRole('alert');
  expect(alert.className).toContain('alert--warning');
  expect(alert.className).not.toContain('alert--critical');
  expect(within(alert).getByText('Attention')).toBeInTheDocument();
});

test('a failed load shows the error state, never a false "nothing pending"', async () => {
  global.fetch = jest.fn().mockResolvedValue(jsonResponse({ error: 'Database unavailable' }, false)) as unknown as typeof fetch;

  render(<VideoCompliancePage />);

  await screen.findByText('Database unavailable');
  expect(screen.getByText('The queue could not be loaded')).toBeInTheDocument();
  expect(screen.queryByText('Nothing pending')).not.toBeInTheDocument();
});

test('approving posts decision=approve with no note prompt', async () => {
  window.prompt = jest.fn();
  const fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      const body = JSON.parse(String(init.body));
      expect(body).toEqual({ publication_id: 'pub-1', decision: 'approve', note: undefined });
      return jsonResponse({ ok: true, status: 'approved' });
    }
    return jsonResponse({ ok: true, items: PENDING });
  });
  global.fetch = fetchMock as unknown as typeof fetch;

  render(<VideoCompliancePage />);
  await screen.findByText('Sparring Round 1');

  fireEvent.click(screen.getAllByRole('button', { name: 'Approve' })[0]);

  await waitFor(() => expect(screen.getByText('Video approved for publication.')).toBeInTheDocument());
  expect(window.prompt).not.toHaveBeenCalled();
});

test('rejecting asks for a reason in the room, not in browser chrome, and sends it as the note', async () => {
  window.prompt = jest.fn();
  const fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      const body = JSON.parse(String(init.body));
      expect(body).toEqual({ publication_id: 'pub-1', decision: 'reject', note: 'Off-topic subject visible in frame.' });
      return jsonResponse({ ok: true, status: 'rejected' });
    }
    return jsonResponse({ ok: true, items: PENDING });
  });
  global.fetch = fetchMock as unknown as typeof fetch;

  render(<VideoCompliancePage />);
  await screen.findByText('Sparring Round 1');

  fireEvent.click(screen.getAllByRole('button', { name: 'Reject' })[0]);
  await giveReason('Off-topic subject visible in frame.', 'Reject');

  await waitFor(() => expect(screen.getByText('Video rejected.')).toBeInTheDocument());
  expect(window.prompt).not.toHaveBeenCalled();
});

test('the reason dialog is a real modal: labelled, aria-modal, and focus starts in the field', async () => {
  window.prompt = jest.fn();
  global.fetch = jest.fn().mockResolvedValue(jsonResponse({ ok: true, items: PENDING })) as unknown as typeof fetch;

  render(<VideoCompliancePage />);
  await screen.findByText('Sparring Round 1');

  fireEvent.click(screen.getAllByRole('button', { name: 'Reject' })[0]);

  const dialog = await screen.findByRole('dialog');
  expect(dialog).toHaveAttribute('aria-modal', 'true');
  expect(within(dialog).getByRole('heading', { name: 'Reject this video' })).toBeInTheDocument();
  expect(document.activeElement).toBe(within(dialog).getByRole('textbox'));
});

test('rejecting with an empty reason sends no request and says so inside the dialog', async () => {
  window.prompt = jest.fn();
  const fetchMock = jest.fn().mockResolvedValue(jsonResponse({ ok: true, items: PENDING }));
  global.fetch = fetchMock as unknown as typeof fetch;

  render(<VideoCompliancePage />);
  await screen.findByText('Sparring Round 1');

  fireEvent.click(screen.getAllByRole('button', { name: 'Reject' })[0]);
  await giveReason('   ', 'Reject');

  const dialog = await screen.findByRole('dialog');
  expect(within(dialog).getByText(/needs a stated reason/)).toBeInTheDocument();
  // The dialog stays open with the work still in it, and no POST was sent.
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

test('cancelling the reason dialog sends no request', async () => {
  window.prompt = jest.fn();
  const fetchMock = jest.fn().mockResolvedValue(jsonResponse({ ok: true, items: PENDING }));
  global.fetch = fetchMock as unknown as typeof fetch;

  render(<VideoCompliancePage />);
  await screen.findByText('Sparring Round 1');

  fireEvent.click(screen.getAllByRole('button', { name: 'Reject' })[0]);
  const dialog = await screen.findByRole('dialog');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));

  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(window.prompt).not.toHaveBeenCalled();
});

test('requesting changes asks what needs to change and sends it as the note', async () => {
  window.prompt = jest.fn();
  const fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      const body = JSON.parse(String(init.body));
      expect(body).toEqual({ publication_id: 'pub-1', decision: 'request_changes', note: 'Trim the last 10 seconds.' });
      return jsonResponse({ ok: true, status: 'pending_review' });
    }
    return jsonResponse({ ok: true, items: PENDING });
  });
  global.fetch = fetchMock as unknown as typeof fetch;

  render(<VideoCompliancePage />);
  await screen.findByText('Sparring Round 1');

  fireEvent.click(screen.getAllByRole('button', { name: 'Request Changes' })[0]);
  await giveReason('Trim the last 10 seconds.', 'Request changes');

  await waitFor(() => expect(screen.getByText('Changes requested.')).toBeInTheDocument());
  expect(window.prompt).not.toHaveBeenCalled();
});

test("a pending decision on one row never disables another row's buttons", async () => {
  window.prompt = jest.fn();
  let resolveFirstPost: (value: Response) => void = () => {};
  const firstPostPromise = new Promise<Response>((resolve) => {
    resolveFirstPost = resolve;
  });

  const fetchMock = jest.fn((url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      const body = JSON.parse(String(init.body));
      if (body.publication_id === 'pub-1') {
        return firstPostPromise;
      }
      return Promise.resolve(jsonResponse({ ok: true, status: 'approved' }));
    }
    return Promise.resolve(jsonResponse({ ok: true, items: BOTH_PLAYABLE }));
  });
  global.fetch = fetchMock as unknown as typeof fetch;

  render(<VideoCompliancePage />);
  await screen.findByText('Sparring Round 1');

  const approveButtons = screen.getAllByRole('button', { name: 'Approve' });
  fireEvent.click(approveButtons[0]); // pub-1 -- stays in flight

  await waitFor(() => expect(approveButtons[0]).toBeDisabled());
  expect(approveButtons[1]).not.toBeDisabled();

  resolveFirstPost(jsonResponse({ ok: true, status: 'approved' }));
  await waitFor(() => expect(approveButtons[0]).not.toBeDisabled());
});

// Round-6 review finding: two decisions on two different rows can each
// trigger their own reload, and nothing guaranteed the responses landed in
// the order they were sent. Simulates R1 (issued first, for pub-1's
// decision) resolving AFTER R2 (issued second, for pub-2's decision) --
// the fresher R2 must win, not be overwritten by the stale R1.
test('an out-of-order reload response never overwrites a fresher one', async () => {
  window.prompt = jest.fn();
  let resolveFirstReload: (value: Response) => void = () => {};
  const firstReloadPromise = new Promise<Response>((resolve) => {
    resolveFirstReload = resolve;
  });

  let getCount = 0;
  const fetchMock = jest.fn((url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      const body = JSON.parse(String(init.body));
      return Promise.resolve(jsonResponse({ ok: true, status: 'approved', publication_id: body.publication_id }));
    }
    getCount += 1;
    if (getCount === 1) {
      // Initial mount load -- resolves immediately.
      return Promise.resolve(jsonResponse({ ok: true, items: BOTH_PLAYABLE }));
    }
    if (getCount === 2) {
      // R1: triggered by deciding pub-1. Stays pending until released below.
      return firstReloadPromise;
    }
    // R2: triggered by deciding pub-2, arrives before R1 resolves.
    return Promise.resolve(
      jsonResponse({
        ok: true,
        items: [{ ...PENDING[0], title: 'Sparring Round 1 (fresher)' }],
      }),
    );
  });
  global.fetch = fetchMock as unknown as typeof fetch;

  render(<VideoCompliancePage />);
  await screen.findByText('Sparring Round 1');

  const approveButtons = screen.getAllByRole('button', { name: 'Approve' });
  fireEvent.click(approveButtons[0]); // decide pub-1 -> fires R1, left pending
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3)); // mount GET, pub-1 POST, R1 GET

  fireEvent.click(approveButtons[1]); // decide pub-2 -> fires R2, resolves immediately
  await screen.findByText('Sparring Round 1 (fresher)');

  // R1 (stale) resolves last -- it must NOT stomp the fresher state R2 set.
  resolveFirstReload(jsonResponse({ ok: true, items: BOTH_PLAYABLE }));
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(screen.getByText('Sparring Round 1 (fresher)')).toBeInTheDocument();
});

test('a failed decision surfaces the server error rather than silently reloading', async () => {
  window.prompt = jest.fn();
  const fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      return jsonResponse({ error: 'Unsupported: publication was already decided by another reviewer' }, false);
    }
    return jsonResponse({ ok: true, items: PENDING });
  });
  global.fetch = fetchMock as unknown as typeof fetch;

  render(<VideoCompliancePage />);
  await screen.findByText('Sparring Round 1');

  fireEvent.click(screen.getAllByRole('button', { name: 'Approve' })[0]);

  await screen.findByText('Unsupported: publication was already decided by another reviewer');
});

const DRAFTS = [
  {
    publication_id: 'pub-draft-1',
    title: 'Orphaned Draft',
    description: 'Created by a coach who left.',
    athlete_id: 'ath-3',
    athlete_name: 'Sample Athlete Three',
    uploader_account_id: 'acct-departed',
    uploader_name: 'Coach Departed',
    created_at: '2026-08-03T12:00:00Z',
  },
];

test('stranded drafts are listed with their creator and a submit-for-review lever', async () => {
  global.fetch = jest.fn().mockResolvedValue(jsonResponse({ ok: true, items: [], drafts: DRAFTS })) as unknown as typeof fetch;

  render(<VideoCompliancePage />);

  await screen.findByText('Drafts not yet submitted');
  expect(screen.getByText('Orphaned Draft')).toBeInTheDocument();
  expect(screen.getByText('Coach Departed')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Submit for review' })).toBeInTheDocument();
});

test('no drafts means no drafts section at all', async () => {
  global.fetch = jest.fn().mockResolvedValue(jsonResponse({ ok: true, items: PENDING, drafts: [] })) as unknown as typeof fetch;

  render(<VideoCompliancePage />);

  await screen.findByText('Sparring Round 1');
  expect(screen.queryByText('Drafts not yet submitted')).not.toBeInTheDocument();
});

test('submitting a draft posts to the submit route and moves it into the queue on reload', async () => {
  let submitted = false;
  const fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
    if (String(url).includes('/api/pilot/publications/submit')) {
      submitted = true;
      expect(JSON.parse(String(init?.body))).toEqual({ publication_id: 'pub-draft-1' });
      return jsonResponse({ ok: true, publication_id: 'pub-draft-1', status: 'pending_review' });
    }
    return jsonResponse(
      submitted
        ? { ok: true, items: PENDING, drafts: [] }
        : { ok: true, items: [], drafts: DRAFTS },
    );
  });
  global.fetch = fetchMock as unknown as typeof fetch;

  render(<VideoCompliancePage />);
  await screen.findByText('Orphaned Draft');

  fireEvent.click(screen.getByRole('button', { name: 'Submit for review' }));

  await screen.findByText('Draft submitted into the review queue.');
  await waitFor(() => expect(screen.queryByText('Drafts not yet submitted')).not.toBeInTheDocument());
  expect(screen.getByText('Sparring Round 1')).toBeInTheDocument();
});

test("a refused draft submit surfaces the server's reason", async () => {
  const fetchMock = jest.fn(async (url: string) => {
    if (String(url).includes('/api/pilot/publications/submit')) {
      return jsonResponse({ error: 'Only a draft can be submitted for review.' }, false);
    }
    return jsonResponse({ ok: true, items: [], drafts: DRAFTS });
  });
  global.fetch = fetchMock as unknown as typeof fetch;

  render(<VideoCompliancePage />);
  await screen.findByText('Orphaned Draft');

  fireEvent.click(screen.getByRole('button', { name: 'Submit for review' }));

  await screen.findByText('Only a draft can be submitted for review.');
});

const PUBLISHED = [
  {
    publication_id: 'pub-live-1',
    title: 'Live On Shelf',
    description: 'Published item.',
    athlete_id: 'ath-4',
    athlete_name: 'Sample Athlete Four',
    uploader_account_id: 'acct-coach',
    uploader_name: 'Coach Alice',
    created_at: '2026-08-04T12:00:00Z',
  },
];

const RETRACTED = [
  {
    publication_id: 'pub-gone-1',
    title: 'Pulled From Shelf',
    description: 'Retracted item.',
    athlete_id: 'ath-5',
    athlete_name: 'Sample Athlete Five',
    uploader_account_id: 'acct-coach',
    uploader_name: 'Coach Alice',
    created_at: '2026-08-05T12:00:00Z',
  },
];

test('published items offer a retract lever that requires a stated reason', async () => {
  window.prompt = jest.fn();
  const fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      expect(body).toEqual({
        publication_id: 'pub-live-1',
        decision: 'retract',
        note: 'Guardian asked us to pull it.',
      });
      return jsonResponse({ ok: true, publication_id: 'pub-live-1', status: 'retracted' });
    }
    return jsonResponse({ ok: true, items: [], drafts: [], published: PUBLISHED, retracted: [] });
  });
  global.fetch = fetchMock as unknown as typeof fetch;

  render(<VideoCompliancePage />);
  await screen.findByText('Live On Shelf');

  fireEvent.click(screen.getByRole('button', { name: 'Retract from distribution' }));
  await giveReason('Guardian asked us to pull it.', 'Retract');

  await screen.findByText('Publication retracted from distribution.');
  expect(window.prompt).not.toHaveBeenCalled();
});

test('retract with the reason dialog cancelled sends no request', async () => {
  window.prompt = jest.fn();
  const fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
    expect(init?.method).not.toBe('POST');
    return jsonResponse({ ok: true, items: [], drafts: [], published: PUBLISHED, retracted: [] });
  });
  global.fetch = fetchMock as unknown as typeof fetch;

  render(<VideoCompliancePage />);
  await screen.findByText('Live On Shelf');

  fireEvent.click(screen.getByRole('button', { name: 'Retract from distribution' }));
  const dialog = await screen.findByRole('dialog');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));

  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(fetchMock.mock.calls.every(([, init]) => (init as RequestInit | undefined)?.method !== 'POST')).toBe(true);
});

test('retract with an empty reason keeps the dialog open and sends nothing', async () => {
  window.prompt = jest.fn();
  const fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
    expect(init?.method).not.toBe('POST');
    return jsonResponse({ ok: true, items: [], drafts: [], published: PUBLISHED, retracted: [] });
  });
  global.fetch = fetchMock as unknown as typeof fetch;

  render(<VideoCompliancePage />);
  await screen.findByText('Live On Shelf');

  fireEvent.click(screen.getByRole('button', { name: 'Retract from distribution' }));
  await giveReason('  ', 'Retract');

  const dialog = await screen.findByRole('dialog');
  expect(within(dialog).getByText(/needs a stated reason/)).toBeInTheDocument();
  expect(fetchMock.mock.calls.every(([, init]) => (init as RequestInit | undefined)?.method !== 'POST')).toBe(true);
});

test('retracted items offer reopen into review, and the copy says consent cannot be restored here', async () => {
  let reopened = false;
  const fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      expect(body.decision).toBe('reopen_review');
      reopened = true;
      return jsonResponse({ ok: true, publication_id: 'pub-gone-1', status: 'pending_review' });
    }
    return jsonResponse(
      reopened
        ? { ok: true, items: PENDING, drafts: [], published: [], retracted: [] }
        : { ok: true, items: [], drafts: [], published: [], retracted: RETRACTED },
    );
  });
  global.fetch = fetchMock as unknown as typeof fetch;

  render(<VideoCompliancePage />);
  await screen.findByText('Pulled From Shelf');
  expect(screen.getByText(/Nothing here can restore a guardian/)).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'Reopen for review' }));

  await screen.findByText('Publication reopened into the review queue.');
  await waitFor(() => expect(screen.queryByText('Pulled From Shelf')).not.toBeInTheDocument());
});

// VIDPRIV-1 10B-F8: Approve is offered only for footage the admin can watch
// here. A video that is not released yet has no playback link, and the server
// would refuse the approve; Reject and Request Changes stay.
test('a video that is not released offers no Approve, only Reject and Request Changes', async () => {
  global.fetch = jest.fn().mockResolvedValue(jsonResponse({ ok: true, items: [PENDING[1]] })) as unknown as typeof fetch;

  render(<VideoCompliancePage />);

  await screen.findByText('Footwork Drill');
  expect(screen.getByText('Video not playable')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Reject' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Request Changes' })).toBeInTheDocument();
});

test('a playable video still offers Approve', async () => {
  global.fetch = jest.fn().mockResolvedValue(jsonResponse({ ok: true, items: [PENDING[0]] })) as unknown as typeof fetch;

  render(<VideoCompliancePage />);

  await screen.findByText('Sparring Round 1');
  expect(screen.getByRole('button', { name: 'Approve' })).toBeInTheDocument();
});

// VIDREVIEW-1 PR b2: the two waiting lists page, oldest first; a failed reset after a decision keeps the rows, marked not current.
describe('the waiting lists page (VIDREVIEW-1 PR b2)', () => {
  const row = (n: number, extra: Record<string, unknown> = {}) => ({
    ...PENDING[0],
    publication_id: `pub-w${n}`,
    title: `Waiting ${n}`,
    created_at: new Date(Date.UTC(2026, 7, 1) + n * 1000).toISOString(),
    stream_url: `https://blob.example/w${n}`,
    ...extra,
  });
  const draftRow = (n: number) => ({
    publication_id: `pub-d${n}`,
    title: `Draft ${n}`,
    description: 'd',
    athlete_id: 'ath-1',
    athlete_name: 'Sample Athlete One',
    uploader_account_id: 'acct-coach',
    uploader_name: 'Coach Alice',
    created_at: new Date(Date.UTC(2026, 7, 1) + n * 1000).toISOString(),
  });
  const cursorFor = (n: number, prefix: string) => ({ after_at: new Date(Date.UTC(2026, 7, 1) + n * 1000).toISOString(), after_id: `pub-${prefix}${n}` });
  const first = (overrides: Record<string, unknown> = {}) => ({
    ok: true,
    items: [row(1), row(2)],
    items_more: true,
    items_next_cursor: cursorFor(2, 'w'),
    drafts: [draftRow(1)],
    drafts_more: true,
    drafts_next_cursor: cursorFor(1, 'd'),
    published: [],
    retracted: [],
    ...overrides,
  });

  it('"Show more" on the waiting list sends its own cursor, appends, skips a repeat, and leaves the drafts alone', async () => {
    const urls: string[] = [];
    global.fetch = jest.fn(async (url: string) => {
      urls.push(String(url));
      if (String(url).includes('list=waiting')) {
        return jsonResponse({ ok: true, items: [row(2), row(3)], items_more: false, items_next_cursor: null });
      }
      return jsonResponse(first());
    }) as unknown as typeof fetch;
    render(<VideoCompliancePage />);
    await screen.findByText('Waiting 1');
    expect(screen.getByText('More videos are waiting. The ones waiting longest are shown first.')).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: 'Show more' })[0]);
    expect(await screen.findByText('Waiting 3')).toBeInTheDocument();
    expect(urls[1]).toContain('list=waiting');
    expect(urls[1]).toContain(`after_id=pub-w2`);
    expect(screen.getAllByText('Waiting 2')).toHaveLength(1);
    expect(screen.getByText('Draft 1')).toBeInTheDocument();
    expect(screen.getByText('That is all of them.')).toHaveAttribute('role', 'status');
    // The button went away: focus stays in the list, on the first added row's first control.
    expect(document.activeElement?.closest('[data-queue-row]')?.getAttribute('data-queue-row')).toBe('waiting:pub-w3');
    // The drafts list still has its own button.
    expect(screen.getAllByRole('button', { name: 'Show more' })).toHaveLength(1);
  });

  it('"Show more" on the drafts list reads only the drafts and says each warning separately', async () => {
    const urls: string[] = [];
    global.fetch = jest.fn(async (url: string) => {
      urls.push(String(url));
      if (String(url).includes('list=drafts')) return jsonResponse({ ok: true, drafts: [draftRow(2)], drafts_more: false, drafts_next_cursor: null });
      return jsonResponse(first());
    }) as unknown as typeof fetch;
    render(<VideoCompliancePage />);
    await screen.findByText('Draft 1');
    expect(screen.getByText('More drafts are waiting. The oldest are shown first.')).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: 'Show more' })[1]);
    expect(await screen.findByText('Draft 2')).toBeInTheDocument();
    expect(urls[1]).toContain('list=drafts');
    expect(urls[1]).toContain('after_id=pub-d1');
    expect(screen.getByText('Waiting 2')).toBeInTheDocument();
    expect(screen.getByText('More videos are waiting. The ones waiting longest are shown first.')).toBeInTheDocument();
  });

  it('a second press while one is running sends nothing, and a failed read keeps the list and says so as an alert', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let calls = 0;
    global.fetch = jest.fn(async (url: string) => {
      if (String(url).includes('list=waiting')) {
        calls += 1;
        await gate;
        return jsonResponse({ error: 'no' }, false);
      }
      return jsonResponse(first());
    }) as unknown as typeof fetch;
    render(<VideoCompliancePage />);
    await screen.findByText('Waiting 1');
    const button = screen.getAllByRole('button', { name: 'Show more' })[0];
    fireEvent.click(button);
    fireEvent.click(screen.getByRole('button', { name: 'Loading…' }));
    expect(calls).toBe(1);
    release();
    const alert = await screen.findByText('More could not be read. Try again.');
    expect(alert).toHaveAttribute('role', 'alert');
    expect(screen.getByText('Waiting 2')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Show more' })).toHaveLength(2);
  });

  it('a first read without a flag, an array or a good cursor is a failed read, never "Nothing pending"', async () => {
    for (const body of [
      { ok: true, items: [row(1)], drafts: [] },
      { ok: true, items: [row(1)], items_more: false, drafts: [], drafts_more: 'no' },
      { ok: true, items: [row(1)], items_more: true, drafts: [], drafts_more: false },
      { ok: true, items: [row(1)], items_more: true, items_next_cursor: { after_at: 'nope', after_id: 'x' }, drafts: [], drafts_more: false },
      { ok: true, items_more: false, drafts: [], drafts_more: false },
    ]) {
      global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => body } as Response) as unknown as typeof fetch;
      const view = render(<VideoCompliancePage />);
      await screen.findByText('The queue could not be loaded');
      expect(screen.queryByText('Nothing pending')).not.toBeInTheDocument();
      view.unmount();
    }
  });

  it('a failed reset after a decision removes the decided row, keeps the rest marked not current, and disables play and decide', async () => {
    let reads = 0;
    global.fetch = jest.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'POST') return jsonResponse({ ok: true, status: 'approved' });
      reads += 1;
      return reads === 1 ? jsonResponse(first({ items_more: false, items_next_cursor: null })) : jsonResponse({ error: 'down' }, false);
    }) as unknown as typeof fetch;
    render(<VideoCompliancePage />);
    await screen.findByText('Waiting 1');
    fireEvent.click(screen.getAllByRole('button', { name: 'Approve' })[0]);
    expect(await screen.findByText('The queue could not be refreshed. Try again.')).toBeInTheDocument();
    expect(screen.getByText('Out of date. Disabled until the queue is refreshed.')).toBeInTheDocument();
    expect(screen.queryByText('Waiting 1')).not.toBeInTheDocument();
    const remaining = screen.getByText('Waiting 2');
    expect(remaining).toBeInTheDocument();
    // Not current: aria-disabled (still focusable), not the HTML disabled attribute, and a press sends nothing.
    const approve = screen.getByRole('button', { name: 'Approve' });
    expect(approve).toHaveAttribute('aria-disabled', 'true');
    expect(approve).not.toBeDisabled();
    const postsBefore = (global.fetch as jest.Mock).mock.calls.filter(([, init]) => init?.method === 'POST').length;
    fireEvent.click(approve);
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect((global.fetch as jest.Mock).mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(postsBefore);
    // Try again repeats the reset, and a good answer clears the mark.
    (global.fetch as jest.Mock).mockImplementation(async () => jsonResponse(first({ items: [row(2)], items_more: false, items_next_cursor: null })));
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.queryByText('Out of date. Disabled until the queue is refreshed.')).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Approve' })).toHaveAttribute('aria-disabled', 'false');
  });

  it('while not current, published and retracted rows allow no action, and a video has no source to play', async () => {
    let reads = 0;
    const PUB = [{ publication_id: 'pub-live', title: 'Live', description: 'd', athlete_id: 'ath-1', athlete_name: 'A', uploader_account_id: 'c', uploader_name: 'C', created_at: '2026-08-01T00:00:00.000Z' }];
    global.fetch = jest.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'POST') return jsonResponse({ ok: true, status: 'approved' });
      reads += 1;
      return reads === 1
        ? jsonResponse(first({ items_more: false, items_next_cursor: null, published: PUB, retracted: [{ ...PUB[0], publication_id: 'pub-gone', title: 'Gone' }] }))
        : jsonResponse({ error: 'down' }, false);
    }) as unknown as typeof fetch;
    const view = render(<VideoCompliancePage />);
    await screen.findByText('Waiting 1');
    fireEvent.click(screen.getAllByRole('button', { name: 'Approve' })[0]);
    await screen.findByText('The queue could not be refreshed. Try again.');
    const retract = screen.getByRole('button', { name: 'Retract from distribution' });
    const reopen = screen.getByRole('button', { name: 'Reopen for review' });
    expect(retract).toHaveAttribute('aria-disabled', 'true');
    expect(reopen).toHaveAttribute('aria-disabled', 'true');
    const posts = () => (global.fetch as jest.Mock).mock.calls.filter(([, init]) => init?.method === 'POST').length;
    const before = posts();
    fireEvent.click(retract);
    fireEvent.click(reopen);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(posts()).toBe(before);
    expect(view.container.querySelector('video')?.getAttribute('src')).toBeNull();
  });

  it('while not current, Show more is disabled too', async () => {
    let reads = 0;
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') return jsonResponse({ ok: true, status: 'approved' });
      if (String(url).includes('list=')) return jsonResponse({ ok: true, items: [], items_more: false, items_next_cursor: null });
      reads += 1;
      return reads === 1 ? jsonResponse(first()) : jsonResponse({ error: 'down' }, false);
    }) as unknown as typeof fetch;
    render(<VideoCompliancePage />);
    await screen.findByText('Waiting 1');
    fireEvent.click(screen.getAllByRole('button', { name: 'Approve' })[0]);
    await screen.findByText('The queue could not be refreshed. Try again.');
    const calls = (global.fetch as jest.Mock).mock.calls.length;
    fireEvent.click(screen.getAllByRole('button', { name: 'Show more' })[0]);
    expect((global.fetch as jest.Mock).mock.calls).toHaveLength(calls);
  });

  it('after a decision focus moves to the next row\'s first control, or to the list heading when none is left', async () => {
    let reads = 0;
    global.fetch = jest.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'POST') return jsonResponse({ ok: true, status: 'approved' });
      reads += 1;
      if (reads === 1) return jsonResponse(first({ items_more: false, items_next_cursor: null }));
      if (reads === 2) return jsonResponse(first({ items: [row(2)], items_more: false, items_next_cursor: null }));
      return jsonResponse(first({ items: [], items_more: false, items_next_cursor: null }));
    }) as unknown as typeof fetch;
    render(<VideoCompliancePage />);
    await screen.findByText('Waiting 1');
    fireEvent.click(screen.getAllByRole('button', { name: 'Approve' })[0]);
    await waitFor(() => expect(screen.queryByText('Waiting 1')).not.toBeInTheDocument());
    await waitFor(() => expect(document.activeElement?.closest('[data-queue-row]')?.getAttribute('data-queue-row')).toBe('waiting:pub-w2'));
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    await screen.findByText('Nothing pending');
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Waiting for review' }));
  });
});
