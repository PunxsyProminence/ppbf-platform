/**
 * @jest-environment jsdom
 */

// The surface where a child's disclosure either gets picked up or gets lost in
// a list of feature requests. Three things are held here: safeguarding renders
// first and loudly, the platform owner's view carries no controls and no
// identity, and a triage that changed no row is reported as a failure rather
// than a tick.

import type { ReactNode } from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import FeedbackTriagePage from './page';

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

function jsonResponse(body: unknown, ok = true) {
  return { ok, json: async () => body } as Response;
}

const DISCLOSURE = 'someone at the gym keeps hurting me and im scared to come back';
const BUG = 'the attendance page loses my selection when i scroll';

function organizationItems() {
  return [
    {
      submission_id: 'sub-safeguarding',
      organization_id: 'org-1',
      submitted_by_role: 'athlete',
      submitter_name: 'Maya Alvarez',
      kind: 'other',
      body: DISCLOSURE,
      route: 'safeguarding',
      triage_status: 'new',
      triage_note: null,
      created_at: '2026-08-01T12:00:00.000Z',
    },
    {
      submission_id: 'sub-bug',
      organization_id: 'org-1',
      submitted_by_role: 'coach',
      submitter_name: 'coach@punxsyprominence.org',
      kind: 'bug',
      body: BUG,
      route: 'product',
      triage_status: 'new',
      triage_note: null,
      created_at: '2026-08-01T13:00:00.000Z',
    },
  ];
}

const originalFetch = global.fetch;

afterEach(() => {
  global.fetch = originalFetch;
  jest.clearAllMocks();
});

async function renderPage(fetchMock: jest.Mock) {
  global.fetch = fetchMock as unknown as typeof fetch;
  render(<FeedbackTriagePage />);
  await waitFor(() => expect(fetchMock).toHaveBeenCalled());
}

/** The gym's queue answer (queue: true): open reports, then the newest closed ones. */
function orgQueue(items: unknown[], closed: unknown[] = [], closedMore = false) {
  return { ok: true, scope: 'organization', items, closed, closed_more: closedMore };
}

function listOnly(payload: unknown) {
  return jest.fn(async () => jsonResponse(payload));
}

it('puts safeguarding above everything else and says how many need a person', async () => {
  await renderPage(listOnly(orgQueue(organizationItems())));

  await screen.findByText(DISCLOSURE);
  expect(screen.getByText('1 submission needs a person today')).toBeTruthy();
  expect(screen.getByText(/a person must read this/i)).toBeTruthy();

  const bodies = Array.from(document.querySelectorAll('article')).map((article) => article.textContent ?? '');
  expect(bodies[0]).toContain(DISCLOSURE);
  expect(bodies[1]).toContain(BUG);
});

// An empty safeguarding banner would be an empty state dressed as a finding,
// and after a week of seeing "0" nobody reads it at all.
it('shows no safeguarding banner at all when nothing is in that lane', async () => {
  const items = organizationItems().filter((item) => item.route === 'product');
  await renderPage(listOnly(orgQueue(items)));

  await screen.findByText(BUG);
  expect(screen.queryByText(/needs a person today/i)).toBeNull();
  expect(screen.queryByText(/need a person today/i)).toBeNull();
  expect(screen.queryByText(/a person must read this/i)).toBeNull();
});

it('renders no queue sections when nothing has been submitted', async () => {
  await renderPage(listOnly(orgQueue([])));

  await screen.findByText('Nobody has sent anything yet.');
  expect(document.querySelectorAll('article')).toHaveLength(0);
  expect(screen.queryByText(/bugs, frustrations and ideas/i)).toBeNull();
});

it('names the submitter for the gym that received it', async () => {
  await renderPage(listOnly(orgQueue(organizationItems())));

  await screen.findByText('Maya Alvarez');
  expect(screen.getByText('coach@punxsyprominence.org')).toBeTruthy();
});

// The platform payload has no name in it, because the query never selected
// one. What this asserts is that the page offers no action the owner could not
// honestly take, and shows the gym instead of the person.
//
// The body is NULL here, and that is not an arbitrary fixture choice: it is the
// only thing PLATFORM_FEEDBACK_SQL can send for a safeguarding row. This test
// used to pass the disclosure text, which the server withholds on every
// cross-gym read -- so it exercised a payload that cannot exist and left the
// real rendering path uncovered. That is how the page came to draw an empty
// card for every withheld body.
it('gives the platform owner the gym and the role, and no triage controls', async () => {
  const items = [
    {
      submission_id: 'sub-1',
      organization_id: 'org-7',
      organization_name: 'Northside Boxing',
      submitted_by_role: 'athlete',
      kind: 'other',
      body: null,
      route: 'safeguarding',
      triage_status: 'new',
      created_at: '2026-08-01T12:00:00.000Z',
    },
  ];

  await renderPage(listOnly({ ok: true, scope: 'platform', items }));

  expect(await screen.findByText('Northside Boxing')).toBeTruthy();
  expect(screen.getByText('athlete')).toBeTruthy();
  expect(screen.queryByRole('button', { name: /save triage/i })).toBeNull();
  expect(screen.queryByRole('combobox')).toBeNull();
});

// A withheld body must read as withheld. An empty card reads as a submission
// with no text, or as a page that failed to load -- and it invites the reader
// to go looking for the words somewhere they should not be found.
it('says a withheld safeguarding body is withheld, rather than drawing an empty card', async () => {
  const items = [
    {
      submission_id: 'sub-1',
      organization_id: 'org-7',
      organization_name: 'Northside Boxing',
      submitted_by_role: 'athlete',
      kind: 'other',
      body: null,
      route: 'safeguarding',
      triage_status: 'new',
      created_at: '2026-08-01T12:00:00.000Z',
    },
  ];

  await renderPage(listOnly({ ok: true, scope: 'platform', items }));

  expect(await screen.findByText(/withheld/i)).toBeTruthy();
  // Named, so the reader knows who is holding it. Twice on the page now: the
  // gym badge, and inside the withheld notice itself.
  expect(screen.getAllByText(/Northside Boxing/).length).toBeGreaterThanOrEqual(2);
  // And the words themselves are nowhere on the page.
  expect(screen.queryByText(DISCLOSURE)).toBeNull();
});

it('sends the chosen status and note, and shows the stored result', async () => {
  const fetchMock = jest.fn(async (_url: string, init?: RequestInit) => {
    if (String(_url).includes('/triage')) {
      return jsonResponse({
        ok: true,
        updated: true,
        submission: {
          submission_id: 'sub-safeguarding',
          triage_status: 'triaged',
          triage_note: 'Spoke with her and her guardian the same afternoon.',
          triaged_at: '2026-08-01T14:00:00.000Z',
        },
      });
    }
    return jsonResponse(orgQueue(organizationItems()));
  });

  await renderPage(fetchMock);
  await screen.findByText(DISCLOSURE);

  const card = document.querySelectorAll('article')[0] as HTMLElement;
  fireEvent.change(within(card).getByLabelText(/^status for submission sub-safeguarding$/i), {
    target: { value: 'triaged' },
  });
  fireEvent.change(within(card).getByLabelText(/^add a note for submission sub-safeguarding$/i), {
    target: { value: 'Spoke with her and her guardian the same afternoon.' },
  });
  fireEvent.click(within(card).getByRole('button', { name: /save triage/i }));

  await screen.findByText('Marked triaged.');
  expect(screen.getByText('Spoke with her and her guardian the same afternoon.')).toBeTruthy();

  const triageCall = fetchMock.mock.calls.find(([url]) => String(url).includes('/triage'));
  expect(JSON.parse(String((triageCall?.[1] as RequestInit).body))).toEqual({
    submission_id: 'sub-safeguarding',
    triage_status: 'triaged',
    triage_note: 'Spoke with her and her guardian the same afternoon.',
  });
});

it('refuses to report a disclosure as handled when the server changed no row', async () => {
  const fetchMock = jest.fn(async (_url: string) => {
    if (String(_url).includes('/triage')) {
      return jsonResponse({ ok: true, updated: false });
    }
    return jsonResponse(orgQueue(organizationItems()));
  });

  await renderPage(fetchMock);
  await screen.findByText(DISCLOSURE);

  const card = document.querySelectorAll('article')[0] as HTMLElement;
  fireEvent.click(within(card).getByRole('button', { name: /save triage/i }));

  await screen.findByText(/no longer in this gym/i);
  expect(screen.queryByText(/^Marked /)).toBeNull();
});

it('reports a failed load instead of rendering an empty queue as good news', async () => {
  const fetchMock = jest.fn(async () => jsonResponse({ error: 'Internal server error' }, false));

  await renderPage(fetchMock);

  await screen.findByText('Internal server error');
  expect(screen.queryByText('Nobody has sent anything yet.')).toBeNull();
});

it('reports that failure with a glyph and a label, not with colour alone', async () => {
  const fetchMock = jest.fn(async () => jsonResponse({ error: 'Internal server error' }, false));

  await renderPage(fetchMock);

  // This was the room's one true Law 3 break: --locked-ink as bare text, with
  // no glyph, no uppercase label and no .alert chassis -- and in the red this
  // room reserves for a medical or safeguarding fact, over a failed read.
  const alert = await screen.findByRole('alert');
  expect(alert.className).toContain('alert');
  expect(alert.className).toContain('alert--warning');
  expect(alert.className).not.toContain('alert--critical');
  expect(within(alert).getByText('Attention')).toBeTruthy();
  expect(within(alert).getByText('Internal server error')).toBeTruthy();
});

describe('SAFEQUEUE-1: open reports first, closed behind a control, the note and the banner', () => {
  const item = (id: string, route: 'product' | 'safeguarding', status: string, body: string) => ({
    submission_id: id,
    organization_id: 'org-1',
    submitted_by_role: 'athlete',
    submitter_name: 'An athlete',
    kind: 'other',
    body,
    route,
    triage_status: status,
    triage_note: null,
    created_at: '2026-08-01T12:00:00.000Z',
  });

  it('asks for the queue, and with only closed safeguarding reports shows no banner', async () => {
    const fetchMock = jest.fn(async () => jsonResponse(orgQueue([], [item('c1', 'safeguarding', 'done', 'CLOSED ONE')])));
    await renderPage(fetchMock);
    await screen.findByRole('button', { name: 'Show closed' });
    const firstInit = (fetchMock.mock.calls[0] as unknown[])[1] as RequestInit;
    expect(JSON.parse(String(firstInit.body))).toMatchObject({ queue: true });
    expect(screen.queryByText(/need(s)? a person today/)).toBeNull();
    expect(screen.queryByText('CLOSED ONE')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show closed' }));
    expect(screen.getByText('CLOSED ONE')).toBeTruthy();
    expect(screen.queryByText(/need(s)? a person today/)).toBeNull();
  });

  it('the banner counts only open safeguarding reports', async () => {
    await renderPage(listOnly(orgQueue(
      [item('o1', 'safeguarding', 'new', 'OPEN ONE'), item('o2', 'safeguarding', 'triaged', 'OPEN TWO')],
      [item('c1', 'safeguarding', 'done', 'CLOSED ONE')],
    )));
    expect(await screen.findByText('2 submissions need a person today')).toBeTruthy();
  });

  it('says when there are more closed reports than it shows', async () => {
    await renderPage(listOnly(orgQueue([], [item('c1', 'product', 'done', 'CLOSED ONE')], true)));
    fireEvent.click(await screen.findByRole('button', { name: 'Show closed' }));
    expect(screen.getByText(/Showing the newest 100 closed reports/)).toBeTruthy();
  });

  function withTriage(reply: () => Promise<Response>) {
    return jest.fn(async (url: string) => {
      if (String(url).includes('/triage')) return reply();
      return jsonResponse(orgQueue([item('o1', 'safeguarding', 'new', 'OPEN ONE')]));
    });
  }

  async function typeAndSave(note: string, status = 'triaged') {
    const card = (await screen.findByText('OPEN ONE')).closest('article') as HTMLElement;
    fireEvent.change(within(card).getByLabelText(/^status for submission o1$/i), { target: { value: status } });
    fireEvent.change(within(card).getByLabelText(/^add a note for submission o1$/i), { target: { value: note } });
    fireEvent.click(within(card).getByRole('button', { name: /save triage/i }));
    return card;
  }

  it('a refused save keeps the note, and says so on that report', async () => {
    await renderPage(withTriage(async () => jsonResponse({ error: 'Refused here' }, false)));
    const card = await typeAndSave('What was done.');
    expect(await within(card).findByText('Refused here')).toBeTruthy();
    expect((within(card).getByLabelText(/^add a note for submission o1$/i) as HTMLTextAreaElement).value).toBe('What was done.');
  });

  it('a lost answer keeps the note, reads the list again and says what it shows', async () => {
    await renderPage(withTriage(async () => { throw new TypeError('Failed to fetch'); }));
    const card = await typeAndSave('What was done.');
    expect(await within(card).findByText(/Not known whether this was saved\. The list was read again: this report reads new/)).toBeTruthy();
    expect((within(card).getByLabelText(/^add a note for submission o1$/i) as HTMLTextAreaElement).value).toBe('What was done.');
  });

  it('a report just closed stays where it is, with its answer, and the banner drops at once', async () => {
    await renderPage(withTriage(async () => jsonResponse({
      ok: true,
      updated: true,
      submission: { triage_status: 'done', triage_note: 'Handled.' },
    })));
    expect(await screen.findByText('1 submission needs a person today')).toBeTruthy();
    const card = await typeAndSave('Handled.', 'done');
    expect(await within(card).findByText('Marked done.')).toBeTruthy();
    expect(card.isConnected).toBe(true);
    expect(screen.queryByText(/need(s)? a person today/)).toBeNull();
    expect((within(card).getByLabelText(/^add a note for submission o1$/i) as HTMLTextAreaElement).value).toBe('');
  });

  it('a typed note survives a re-read that moves its report into the hidden closed list, or out of the list', async () => {
    let reads = 0;
    const fetchMock = jest.fn(async (url: string) => {
      if (String(url).includes('/triage')) throw new TypeError('Failed to fetch');
      reads += 1;
      return jsonResponse(reads === 1
        ? orgQueue([item('o1', 'safeguarding', 'new', 'OPEN ONE'), item('y', 'product', 'new', 'REPORT Y'), item('z', 'product', 'new', 'REPORT Z')])
        : orgQueue([item('o1', 'safeguarding', 'new', 'OPEN ONE')], [item('y', 'product', 'done', 'REPORT Y')]));
    });
    await renderPage(fetchMock);
    const cardY = (await screen.findByText('REPORT Y')).closest('article') as HTMLElement;
    fireEvent.change(within(cardY).getByLabelText(/^add a note for submission y$/i), { target: { value: 'Words on Y.' } });
    const cardZ = screen.getByText('REPORT Z').closest('article') as HTMLElement;
    fireEvent.change(within(cardZ).getByLabelText(/^add a note for submission z$/i), { target: { value: 'Words on Z.' } });
    await typeAndSave('What was done.');
    await screen.findByText(/Not known whether this was saved/);
    // Y is closed now, behind "Show closed", but shown with its note.
    const movedY = screen.getByText('REPORT Y').closest('article') as HTMLElement;
    expect((within(movedY).getByLabelText(/^add a note for submission y$/i) as HTMLTextAreaElement).value).toBe('Words on Y.');
    // Z is gone from the list: its words stay, with a line.
    expect(screen.getByText(/no longer in this list\. Your note was not sent/)).toBeTruthy();
    expect(screen.getByText('Words on Z.')).toBeTruthy();
  });

  it('a safeguarding report re-opened from "Show closed" brings the banner back', async () => {
    await renderPage(jest.fn(async (url: string) => {
      if (String(url).includes('/triage')) {
        return jsonResponse({ ok: true, updated: true, submission: { triage_status: 'triaged', triage_note: null } });
      }
      return jsonResponse(orgQueue([], [item('c1', 'safeguarding', 'done', 'CLOSED ONE')]));
    }));
    fireEvent.click(await screen.findByRole('button', { name: 'Show closed' }));
    expect(screen.queryByText(/need(s)? a person today/)).toBeNull();
    const card = screen.getByText('CLOSED ONE').closest('article') as HTMLElement;
    fireEvent.change(within(card).getByLabelText(/^status for submission c1$/i), { target: { value: 'triaged' } });
    fireEvent.click(within(card).getByRole('button', { name: /save triage/i }));
    expect(await screen.findByText('1 submission needs a person today')).toBeTruthy();
  });

  it('after a failed re-read the banner says its count is from the last list read', async () => {
    let reads = 0;
    await renderPage(jest.fn(async (url: string) => {
      if (String(url).includes('/triage')) throw new TypeError('Failed to fetch');
      reads += 1;
      if (reads > 1) throw new TypeError('Failed to fetch');
      return jsonResponse(orgQueue([item('o1', 'safeguarding', 'new', 'OPEN ONE')]));
    }));
    await typeAndSave('What was done.');
    expect(await screen.findByText(/this count is from the last list that could be read/)).toBeTruthy();
    expect(screen.getByText('1 submission needs a person today')).toBeTruthy();
  });

  it('an answer never goes into hiding: a lost "done" whose re-read shows it closed keeps its line on the page', async () => {
    let reads = 0;
    await renderPage(jest.fn(async (url: string) => {
      if (String(url).includes('/triage')) throw new TypeError('Failed to fetch');
      reads += 1;
      return jsonResponse(reads === 1
        ? orgQueue([item('o1', 'safeguarding', 'new', 'OPEN ONE')])
        : orgQueue([], [item('o1', 'safeguarding', 'done', 'OPEN ONE')]));
    }));
    const card = (await screen.findByText('OPEN ONE')).closest('article') as HTMLElement;
    fireEvent.change(within(card).getByLabelText(/^status for submission o1$/i), { target: { value: 'done' } });
    fireEvent.click(within(card).getByRole('button', { name: /save triage/i }));
    // Not under "Show closed": shown without pressing it, with its answer, and focus on that answer.
    const line = await screen.findByText(/Not known whether this was saved\. The list was read again: this report reads done/);
    expect(screen.getByRole('button', { name: 'Show closed' })).toBeTruthy();
    expect(screen.getByText('OPEN ONE')).toBeTruthy();
    expect(document.activeElement).toBe(line);
    expect(screen.getByText('No open reports.')).toBeTruthy();
  });

  it('says "No open reports." only after a read that worked', async () => {
    await renderPage(listOnly(orgQueue([], [item('c1', 'product', 'done', 'CLOSED ONE')])));
    expect(await screen.findByText('No open reports.')).toBeTruthy();
  });

  it('a 2xx without its lists is a failed read, never "nobody has sent anything"', async () => {
    await renderPage(listOnly({ ok: true, scope: 'organization' }));
    expect(await screen.findByText('Unable to load submissions.')).toBeTruthy();
    expect(screen.queryByText('Nobody has sent anything yet.')).toBeNull();
  });

  it('Save Triage is never disabled while it saves, and a second press sends nothing', async () => {
    const fetchMock = withTriage(() => new Promise<Response>(() => {}));
    await renderPage(fetchMock);
    const card = await typeAndSave('What was done.');
    const saving = await within(card).findByRole('button', { name: 'Saving…' }) as HTMLButtonElement;
    expect(saving.disabled).toBe(false);
    expect(saving.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(saving);
    expect(fetchMock.mock.calls.filter(([url]) => String(url).includes('/triage'))).toHaveLength(1);
  });
});

describe('SAFEQUEUE-1 b: notes are added, and the status box follows the report', () => {
  const item = (id: string, status: string, body: string, note: string | null = null) => ({
    submission_id: id,
    organization_id: 'org-1',
    submitted_by_role: 'athlete',
    submitter_name: 'An athlete',
    kind: 'other',
    body,
    route: 'product',
    triage_status: status,
    triage_note: note,
    created_at: '2026-08-01T12:00:00.000Z',
  });

  /* Two reports. Saving TWO lands with no row in the answer, so the list is
     read again: by then another admin has marked ONE planned. */
  function anotherAdminMovesOne(sent: Array<Record<string, unknown>>) {
    let reads = 0;
    return jest.fn(async (url: string, init?: RequestInit) => {
      if (String(url).includes('/triage')) {
        sent.push(JSON.parse(String(init?.body)));
        return jsonResponse({ ok: true, updated: true });
      }
      reads += 1;
      return jsonResponse(orgQueue([
        item('one', reads === 1 ? 'new' : 'planned', 'REPORT ONE'),
        item('two', 'new', 'REPORT TWO'),
      ]));
    });
  }

  const card = async (text: string) => (await screen.findByText(text)).closest('article') as HTMLElement;

  async function saveTwoSoTheListIsReadAgain() {
    const two = await card('REPORT TWO');
    fireEvent.click(within(two).getByRole('button', { name: /save triage/i }));
    await screen.findByText('Marked new.');
  }

  it('shows each note entry on its own, oldest first, and a box labelled "Add a note" that says earlier notes are kept', async () => {
    const note = 'Called the family.\n\nAdded Aug 2, 2026, 9:05 AM by Dana:\nMet them at pickup.\n\nAdded Aug 3, 2026, 4:10 PM by A gym admin:\nClosed the loop.';
    await renderPage(listOnly(orgQueue([item('one', 'triaged', 'REPORT ONE', note)])));
    const one = await card('REPORT ONE');
    const entries = within(one).getAllByText(/Called the family\.|^Added /);
    expect(entries.map((entry) => entry.textContent)).toEqual([
      'Called the family.',
      'Added Aug 2, 2026, 9:05 AM by Dana:\nMet them at pickup.',
      'Added Aug 3, 2026, 4:10 PM by A gym admin:\nClosed the loop.',
    ]);
    expect(within(one).getByText('Add a note')).toBeTruthy();
    const box = within(one).getByLabelText(/^add a note for submission one$/i);
    expect(document.getElementById(box.getAttribute('aria-describedby') ?? '')?.textContent).toMatch(/^Earlier notes are kept\./);
  });

  it('a box nobody changed follows the report: a note added after another admin moved it keeps their status', async () => {
    const sent: Array<Record<string, unknown>> = [];
    await renderPage(anotherAdminMovesOne(sent));
    await saveTwoSoTheListIsReadAgain();
    const one = await card('REPORT ONE');
    await waitFor(() => expect((within(one).getByLabelText(/^status for submission one$/i) as HTMLSelectElement).value).toBe('planned'));
    fireEvent.change(within(one).getByLabelText(/^add a note for submission one$/i), { target: { value: 'Seen.' } });
    fireEvent.click(within(one).getByRole('button', { name: /save triage/i }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]).toMatchObject({ submission_id: 'one', triage_status: 'planned', triage_note: 'Seen.' });
    expect(within(one).queryByText(/while you were here/)).toBeNull();
  });

  it('a box this person changed says the report moved, before anything is sent, and lets them choose', async () => {
    const sent: Array<Record<string, unknown>> = [];
    await renderPage(anotherAdminMovesOne(sent));
    let one = await card('REPORT ONE');
    fireEvent.change(within(one).getByLabelText(/^status for submission one$/i), { target: { value: 'done' } });
    await saveTwoSoTheListIsReadAgain();
    one = await card('REPORT ONE');
    expect(await within(one).findByText('This report was marked planned while you were here. You chose done.')).toBeTruthy();
    expect((within(one).getByLabelText(/^status for submission one$/i) as HTMLSelectElement).value).toBe('done');

    // Save first: nothing is sent; the person is taken to the choice.
    fireEvent.click(within(one).getByRole('button', { name: /save triage/i }));
    expect(sent).toHaveLength(1);
    const choice = within(one).getByText(/while you were here/).parentElement as HTMLElement;
    expect(document.activeElement).toBe(choice);

    fireEvent.click(within(one).getByRole('button', { name: 'Keep done' }));
    expect(within(one).queryByText(/while you were here/)).toBeNull();
    fireEvent.click(within(one).getByRole('button', { name: /save triage/i }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]).toMatchObject({ submission_id: 'one', triage_status: 'done' });
  });

  it('after this person\'s own save lands, the box follows the report again', async () => {
    await renderPage(jest.fn(async (url: string, init?: RequestInit) => {
      if (String(url).includes('/triage')) {
        const body = JSON.parse(String(init?.body)) as { submission_id: string; triage_status: string };
        if (body.submission_id === 'one') {
          return jsonResponse({ ok: true, updated: true, submission: { triage_status: body.triage_status, triage_note: null } });
        }
        return jsonResponse({ ok: true, updated: true });
      }
      // Every read shows ONE as new: after this person's save to planned, another admin put it back.
      return jsonResponse(orgQueue([item('one', 'new', 'REPORT ONE'), item('two', 'new', 'REPORT TWO')]));
    }));
    let one = await card('REPORT ONE');
    fireEvent.change(within(one).getByLabelText(/^status for submission one$/i), { target: { value: 'planned' } });
    fireEvent.click(within(one).getByRole('button', { name: /save triage/i }));
    expect(await within(one).findByText('Marked planned.')).toBeTruthy();
    await saveTwoSoTheListIsReadAgain();
    one = await card('REPORT ONE');
    await waitFor(() => expect((within(one).getByLabelText(/^status for submission one$/i) as HTMLSelectElement).value).toBe('new'));
    expect(within(one).queryByText(/while you were here/)).toBeNull();
  });

  it('after a lost answer, a new entry with the same words on the re-read is said, and the words are kept', async () => {
    let reads = 0;
    await renderPage(jest.fn(async (url: string) => {
      if (String(url).includes('/triage')) throw new TypeError('Failed to fetch');
      reads += 1;
      return jsonResponse(orgQueue([item('one', 'new', 'REPORT ONE', reads === 1
        ? 'Earlier words.'
        : 'Earlier words.\n\nAdded Aug 2, 2026, 9:05 AM by Dana:\nMet them at pickup.')]));
    }));
    const one = await card('REPORT ONE');
    fireEvent.change(within(one).getByLabelText(/^add a note for submission one$/i), { target: { value: 'Met them at pickup.' } });
    fireEvent.click(within(one).getByRole('button', { name: /save triage/i }));
    expect(await within(one).findByText(/so it may have been saved: look before saving again/)).toBeTruthy();
    expect((within(one).getByLabelText(/^add a note for submission one$/i) as HTMLTextAreaElement).value).toBe('Met them at pickup.');
  });

  it('words typed while a save is on its way stay; the words that went leave the box', async () => {
    let release: (value: Response) => void = () => {};
    await renderPage(jest.fn(async (url: string) => {
      if (String(url).includes('/triage')) return new Promise<Response>((resolve) => { release = resolve; });
      return jsonResponse(orgQueue([item('one', 'new', 'REPORT ONE')]));
    }));
    const one = await card('REPORT ONE');
    const box = () => within(one).getByLabelText(/^add a note for submission one$/i) as HTMLTextAreaElement;
    fireEvent.change(box(), { target: { value: 'Met them.' } });
    fireEvent.click(within(one).getByRole('button', { name: /save triage/i }));
    fireEvent.change(box(), { target: { value: 'Met them. Will call Friday.' } });
    release(jsonResponse({ ok: true, updated: true, submission: { triage_status: 'new', triage_note: 'Added Aug 2, 2026, 9:05 AM by Dana:\nMet them.' } }));
    expect(await within(one).findByText('Marked new.')).toBeTruthy();
    expect(box().value).toBe('Will call Friday.');
  });

  it('a choice made while the save is on its way is kept when the save lands', async () => {
    let release: (value: Response) => void = () => {};
    await renderPage(jest.fn(async (url: string) => {
      if (String(url).includes('/triage')) return new Promise<Response>((resolve) => { release = resolve; });
      return jsonResponse(orgQueue([item('one', 'new', 'REPORT ONE')]));
    }));
    const one = await card('REPORT ONE');
    const select = () => within(one).getByLabelText(/^status for submission one$/i) as HTMLSelectElement;
    fireEvent.change(select(), { target: { value: 'planned' } });
    fireEvent.click(within(one).getByRole('button', { name: /save triage/i }));
    fireEvent.change(select(), { target: { value: 'done' } });
    release(jsonResponse({ ok: true, updated: true, submission: { triage_status: 'planned', triage_note: null } }));
    expect(await within(one).findByText('Marked planned.')).toBeTruthy();
    expect(select().value).toBe('done');
  });

  it('the count of entries with these words is taken at the press, not after a read that landed meanwhile', async () => {
    let releaseOne: () => void = () => {};
    let reads = 0;
    const withEntry = 'Added Aug 2, 2026, 9:05 AM by Dana:\nMet them at pickup.';
    await renderPage(jest.fn(async (url: string, init?: RequestInit) => {
      if (String(url).includes('/triage')) {
        const body = JSON.parse(String(init?.body)) as { submission_id: string };
        if (body.submission_id === 'one') {
          await new Promise<void>((resolve) => { releaseOne = resolve; });
          throw new TypeError('Failed to fetch');
        }
        return jsonResponse({ ok: true, updated: true });
      }
      reads += 1;
      // From the second read on, ONE's notes hold the entry its save wrote.
      return jsonResponse(orgQueue([item('one', 'new', 'REPORT ONE', reads === 1 ? null : withEntry), item('two', 'new', 'REPORT TWO')]));
    }));
    const one = await card('REPORT ONE');
    fireEvent.change(within(one).getByLabelText(/^add a note for submission one$/i), { target: { value: 'Met them at pickup.' } });
    fireEvent.click(within(one).getByRole('button', { name: /save triage/i }));
    // Another report's save lands and the list is read again while ONE's answer is still out.
    await saveTwoSoTheListIsReadAgain();
    releaseOne();
    expect(await within(await card('REPORT ONE')).findByText(/so it may have been saved: look before saving again/)).toBeTruthy();
  });

  it('after a lost answer whose re-read shows the status sent, the box follows the report again', async () => {
    let reads = 0;
    await renderPage(jest.fn(async (url: string, init?: RequestInit) => {
      if (String(url).includes('/triage')) {
        const body = JSON.parse(String(init?.body)) as { submission_id: string };
        if (body.submission_id === 'one') throw new TypeError('Failed to fetch');
        return jsonResponse({ ok: true, updated: true });
      }
      reads += 1;
      // 1: new. 2 (after the lost answer): planned, as sent. 3: another admin marked it done.
      const status = reads === 1 ? 'new' : reads === 2 ? 'planned' : 'done';
      return jsonResponse(orgQueue([item('one', status, 'REPORT ONE'), item('two', 'new', 'REPORT TWO')]));
    }));
    let one = await card('REPORT ONE');
    fireEvent.change(within(one).getByLabelText(/^status for submission one$/i), { target: { value: 'planned' } });
    fireEvent.click(within(one).getByRole('button', { name: /save triage/i }));
    expect(await within(one).findByText(/this report reads planned/)).toBeTruthy();
    await saveTwoSoTheListIsReadAgain();
    one = await card('REPORT ONE');
    await waitFor(() => expect((within(one).getByLabelText(/^status for submission one$/i) as HTMLSelectElement).value).toBe('done'));
    expect(within(one).queryByText(/while you were here/)).toBeNull();
  });

  it('a landed save with no row in its answer shows the status sent, even when the re-read fails', async () => {
    let reads = 0;
    await renderPage(jest.fn(async (url: string) => {
      if (String(url).includes('/triage')) return jsonResponse({ ok: true, updated: true });
      reads += 1;
      if (reads > 1) return jsonResponse({ error: 'Service unavailable' }, false);
      return jsonResponse(orgQueue([item('one', 'new', 'REPORT ONE')]));
    }));
    const one = await card('REPORT ONE');
    fireEvent.change(within(one).getByLabelText(/^status for submission one$/i), { target: { value: 'planned' } });
    fireEvent.click(within(one).getByRole('button', { name: /save triage/i }));
    expect(await within(one).findByText('Marked planned.')).toBeTruthy();
    await screen.findByText('Service unavailable');
    expect((within(one).getByLabelText(/^status for submission one$/i) as HTMLSelectElement).value).toBe('planned');
  });

  it('a read that set out before a save landed cannot put the report back', async () => {
    let releaseRead: () => void = () => {};
    let reads = 0;
    await renderPage(jest.fn(async (url: string, init?: RequestInit) => {
      if (String(url).includes('/triage')) {
        const body = JSON.parse(String(init?.body)) as { submission_id: string; triage_status: string };
        if (body.submission_id === 'two') return jsonResponse({ ok: true, updated: true });
        return jsonResponse({ ok: true, updated: true, submission: { triage_status: body.triage_status, triage_note: null } });
      }
      reads += 1;
      // The second read (after TWO's save) is slow, and holds ONE as it was before ONE's save.
      if (reads === 2) await new Promise<void>((resolve) => { releaseRead = resolve; });
      return jsonResponse(orgQueue([item('one', 'new', 'REPORT ONE'), item('two', 'new', 'REPORT TWO')]));
    }));
    const two = await card('REPORT TWO');
    fireEvent.click(within(two).getByRole('button', { name: /save triage/i }));
    await within(two).findByText('Marked new.');
    let one = await card('REPORT ONE');
    fireEvent.change(within(one).getByLabelText(/^status for submission one$/i), { target: { value: 'done' } });
    fireEvent.click(within(one).getByRole('button', { name: /save triage/i }));
    await within(one).findByText('Marked done.');
    releaseRead();
    await waitFor(() => expect(reads).toBe(2));
    one = await card('REPORT ONE');
    await waitFor(() => expect(within(one).getAllByText('done').length).toBeGreaterThan(0));
    expect((within(one).getByLabelText(/^status for submission one$/i) as HTMLSelectElement).value).toBe('done');
  });

  it('a choice is kept when someone else moves the report into the closed list, and the card says so', async () => {
    let reads = 0;
    await renderPage(jest.fn(async (url: string) => {
      if (String(url).includes('/triage')) return jsonResponse({ ok: true, updated: true });
      reads += 1;
      return jsonResponse(reads === 1
        ? orgQueue([item('one', 'triaged', 'REPORT ONE'), item('two', 'new', 'REPORT TWO')])
        : orgQueue([item('two', 'new', 'REPORT TWO')], [item('one', 'declined', 'REPORT ONE')]));
    }));
    let one = await card('REPORT ONE');
    fireEvent.change(within(one).getByLabelText(/^status for submission one$/i), { target: { value: 'done' } });
    fireEvent.change(within(one).getByLabelText(/^add a note for submission one$/i), { target: { value: 'Handled.' } });
    await saveTwoSoTheListIsReadAgain();
    one = await card('REPORT ONE');
    expect(await within(one).findByText('This report was marked declined while you were here. You chose done.')).toBeTruthy();
    expect((within(one).getByLabelText(/^status for submission one$/i) as HTMLSelectElement).value).toBe('done');
  });

  it('"Use planned" puts the box back on the report and it follows again', async () => {
    const sent: Array<Record<string, unknown>> = [];
    await renderPage(anotherAdminMovesOne(sent));
    let one = await card('REPORT ONE');
    fireEvent.change(within(one).getByLabelText(/^status for submission one$/i), { target: { value: 'done' } });
    await saveTwoSoTheListIsReadAgain();
    one = await card('REPORT ONE');
    fireEvent.click(await within(one).findByRole('button', { name: 'Use planned' }));
    expect((within(one).getByLabelText(/^status for submission one$/i) as HTMLSelectElement).value).toBe('planned');
    fireEvent.click(within(one).getByRole('button', { name: /save triage/i }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]).toMatchObject({ submission_id: 'one', triage_status: 'planned' });
  });
});
