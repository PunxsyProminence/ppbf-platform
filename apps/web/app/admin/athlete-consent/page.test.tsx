/**
 * @jest-environment jsdom
 */

import type { ReactNode } from 'react';
import '@testing-library/jest-dom';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import AthleteConsentAuditPage from './page';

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

/* The role the page reads to decide whether to offer the guardian add
   (advisory; the server gate decides). Null = no session read yet, which is
   what jsdom gives, and what a coach's session must behave like here. */
let sessionRole: 'admin' | 'coach' | null = null;
jest.mock('@/components/roleSession', () => {
  // Stable objects: useSyncExternalStore re-renders forever on a snapshot
  // that is a fresh object each read, as the real module's cache knows.
  const SESSIONS = {
    admin: { role: 'admin', expiresAt: Number.MAX_SAFE_INTEGER },
    coach: { role: 'coach', expiresAt: Number.MAX_SAFE_INTEGER },
  } as const;
  return {
    getRoleSessionSnapshot: () => (sessionRole ? SESSIONS[sessionRole] : null),
    subscribeRoleSession: () => () => {},
  };
});

function jsonResponse(body: unknown, ok = true) {
  return { ok, json: async () => body } as Response;
}

/* One guardian row as the route projects it (athlete-consent/route.ts GET). */
function guardian(parentId: string, name: string, overrides: Record<string, unknown> = {}) {
  return {
    parent_id: parentId,
    parent_name: name,
    has_login: true,
    status: null,
    consented: false,
    covers_video: null,
    public_use_allowed: null,
    signed_at: null,
    ...overrides,
  };
}

/* The route always sends per_guardian, empty for an athlete with no links. */
const ITEMS = [
  { athlete_id: 'ath-1', athlete_name: 'Missing Consent Athlete', consent_ok: false, guardian_count: 0, missing_guardian_count: 0, per_guardian: [] },
  {
    athlete_id: 'ath-2', athlete_name: 'Cleared Athlete', consent_ok: true, guardian_count: 1, missing_guardian_count: 0,
    per_guardian: [guardian('p-2', 'Dana Reyes', { status: 'signed', consented: true, covers_video: true, public_use_allowed: false })],
  },
  {
    athlete_id: 'ath-3', athlete_name: 'Partial Athlete', consent_ok: false, guardian_count: 2, missing_guardian_count: 1,
    per_guardian: [
      guardian('p-3a', 'Sam Okafor', { status: 'signed', consented: true, covers_video: true, public_use_allowed: false }),
      guardian('par-paper-3b', 'Lee Paper', { has_login: false }),
    ],
  },
];

const originalFetch = global.fetch;

afterEach(() => {
  global.fetch = originalFetch;
  sessionRole = null;
  jest.clearAllMocks();
});

test('defaults to the "missing" filter, showing only athletes without full consent', async () => {
  global.fetch = jest.fn().mockResolvedValue(jsonResponse({ ok: true, items: ITEMS })) as unknown as typeof fetch;

  render(<AthleteConsentAuditPage />);

  await screen.findByText('Missing Consent Athlete');
  expect(screen.getByText('Partial Athlete')).toBeInTheDocument();
  expect(screen.queryByText('Cleared Athlete')).not.toBeInTheDocument();
});

test('an athlete with zero guardians on file reads "No guardians on file", not a false 0/0 cleared', async () => {
  global.fetch = jest.fn().mockResolvedValue(jsonResponse({ ok: true, items: ITEMS })) as unknown as typeof fetch;

  render(<AthleteConsentAuditPage />);

  await screen.findByText('Missing Consent Athlete');
  expect(screen.getByText('No guardians on file')).toBeInTheDocument();
});

test('a partially-consented athlete shows the guardian fraction', async () => {
  global.fetch = jest.fn().mockResolvedValue(jsonResponse({ ok: true, items: ITEMS })) as unknown as typeof fetch;

  render(<AthleteConsentAuditPage />);

  await screen.findByText('Partial Athlete');
  expect(screen.getByText('1/2 consented')).toBeInTheDocument();
});

test('switching to "Consent on file" shows only cleared athletes', async () => {
  global.fetch = jest.fn().mockResolvedValue(jsonResponse({ ok: true, items: ITEMS })) as unknown as typeof fetch;

  render(<AthleteConsentAuditPage />);
  await screen.findByText('Missing Consent Athlete');

  fireEvent.click(screen.getByRole('button', { name: 'Consent on file' }));

  await screen.findByText('Cleared Athlete');
  expect(screen.queryByText('Missing Consent Athlete')).not.toBeInTheDocument();
});

test('switching to "All athletes" shows every row', async () => {
  global.fetch = jest.fn().mockResolvedValue(jsonResponse({ ok: true, items: ITEMS })) as unknown as typeof fetch;

  render(<AthleteConsentAuditPage />);
  await screen.findByText('Missing Consent Athlete');

  fireEvent.click(screen.getByRole('button', { name: 'All athletes' }));

  await screen.findByText('Cleared Athlete');
  expect(screen.getByText('Missing Consent Athlete')).toBeInTheDocument();
  expect(screen.getByText('Partial Athlete')).toBeInTheDocument();
});

test('an empty filtered view renders "Nothing in this view", not a loading or error state', async () => {
  global.fetch = jest.fn().mockResolvedValue(jsonResponse({ ok: true, items: [ITEMS[1]] })) as unknown as typeof fetch;

  render(<AthleteConsentAuditPage />);

  await screen.findByText('Nothing in this view');
});

test('a failed load shows the error state, never a false empty view', async () => {
  global.fetch = jest.fn().mockResolvedValue(jsonResponse({ error: 'Database unavailable' }, false)) as unknown as typeof fetch;

  render(<AthleteConsentAuditPage />);

  await screen.findByText('Database unavailable');
  expect(screen.getByText('The audit could not be loaded')).toBeInTheDocument();
  expect(screen.queryByText('Nothing in this view')).not.toBeInTheDocument();
});


test('a failed read is not stamped as a medical emergency', async () => {
  global.fetch = jest.fn().mockResolvedValue(jsonResponse({ error: 'Database unavailable' }, false)) as unknown as typeof fetch;

  render(<AthleteConsentAuditPage />);

  // Room DNA: --locked red is what this room says when a clinician or a
  // safeguarding decision has stopped something. A read that failed is a
  // network fact. Law 3 keeps the glyph and the uppercase label doing the
  // work colour must never do alone.
  const alert = await screen.findByRole('alert');
  expect(alert.className).toContain('alert--warning');
  expect(alert.className).not.toContain('alert--critical');
  expect(within(alert).getByText('Attention')).toBeTruthy();
});


/* ---- The paper-only guardian (Jason 2026-10-07, OD-2026-10-07-009) ---- */

test('a guardian with no login is named "(paper only)" in the guardians column and in the recorder picker', async () => {
  global.fetch = jest.fn().mockResolvedValue(jsonResponse({ ok: true, items: ITEMS })) as unknown as typeof fetch;

  render(<AthleteConsentAuditPage />);
  await screen.findByText('Partial Athlete');

  expect(screen.getByText('Sam Okafor')).toBeInTheDocument();
  expect(screen.getByText('Lee Paper (paper only)')).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'Record' }));
  const picker = await screen.findByRole('combobox', { name: /Guardian/ });
  expect(within(picker).getByRole('option', { name: 'Lee Paper (paper only) — nothing on file' })).toBeInTheDocument();
  expect(within(picker).getByRole('option', { name: 'Sam Okafor — signed' })).toBeInTheDocument();
});

test('"Add paper-only guardian" is offered to an admin session and not to a coach or an unknown session', async () => {
  global.fetch = jest.fn().mockResolvedValue(jsonResponse({ ok: true, items: ITEMS })) as unknown as typeof fetch;

  sessionRole = 'coach';
  const coachView = render(<AthleteConsentAuditPage />);
  await screen.findByText('Missing Consent Athlete');
  expect(screen.queryByRole('button', { name: 'Add paper-only guardian' })).not.toBeInTheDocument();
  coachView.unmount();

  sessionRole = 'admin';
  render(<AthleteConsentAuditPage />);
  await screen.findByText('Missing Consent Athlete');
  // One per visible row: the zero-guardian athlete and the partial one.
  expect(screen.getAllByRole('button', { name: 'Add paper-only guardian' })).toHaveLength(2);
});

test('adding a paper-only guardian posts guardian_link to domain-upsert, re-reads, and opens the recorder on the new guardian', async () => {
  sessionRole = 'admin';
  // The re-read answers with the guardian under the id the page minted,
  // which only the add request knows.
  const sentParentId = () => (JSON.parse(String((fetchMock.mock.calls[1] as [string, RequestInit])[1].body)) as {
    payload: { parent_id: string };
  }).payload.parent_id;
  const fetchMock: jest.Mock = jest.fn()
    .mockResolvedValueOnce(jsonResponse({ ok: true, items: ITEMS })) // first load
    .mockResolvedValueOnce(jsonResponse({ ok: true, entity_type: 'guardian_link' })) // the add
    .mockImplementationOnce(async () => jsonResponse({ // re-read
      ok: true,
      items: [
        {
          ...ITEMS[0],
          guardian_count: 1,
          missing_guardian_count: 1,
          per_guardian: [guardian(sentParentId(), 'Jo Paper', { has_login: false })],
        },
        ITEMS[1],
        ITEMS[2],
      ],
    }));
  global.fetch = fetchMock as unknown as typeof fetch;

  render(<AthleteConsentAuditPage />);
  await screen.findByText('Missing Consent Athlete');

  fireEvent.click(screen.getAllByRole('button', { name: 'Add paper-only guardian' })[0]);
  fireEvent.change(screen.getByLabelText(/full name/), { target: { value: '  Jo Paper ' } });
  fireEvent.change(screen.getByLabelText(/Relationship to Missing Consent Athlete/), { target: { value: 'father' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add guardian' }));

  await screen.findByText('Guardians updated');

  const [url, init] = fetchMock.mock.calls[1] as [string, RequestInit];
  expect(url).toMatch(/\/api\/pilot\/intake\/domain-upsert$/);
  expect(init.method).toBe('POST');
  expect(init.credentials).toBe('include');
  const body = JSON.parse(String(init.body)) as {
    entity_type: string;
    athlete_id: string;
    payload: { parent_id: string; full_name: string; relationship_to_athlete: string };
  };
  expect(body.entity_type).toBe('guardian_link');
  expect(body.athlete_id).toBe('ath-1');
  // Trimmed name, chosen relationship, and an id kept out of the par-<account> space.
  expect(body.payload).toMatchObject({ full_name: 'Jo Paper', relationship_to_athlete: 'father' });
  expect(body.payload.parent_id).toMatch(/^par-paper-[0-9a-f-]{36}$/);
  // No account, no email: nothing in the payload can mint a login.
  expect(Object.keys(body.payload).sort()).toEqual(['full_name', 'parent_id', 'relationship_to_athlete']);

  // The recorder is open on the athlete, with the new guardian selected.
  const picker = await screen.findByRole('combobox', { name: /Guardian/ });
  expect((picker as HTMLSelectElement).value).toBe(sentParentId());
  expect(within(picker).getByRole('option', { name: 'Jo Paper (paper only) \u2014 nothing on file' })).toBeInTheDocument();
  expect(screen.getByText(/Jo Paper is now a paper-only guardian of Missing Consent Athlete/)).toBeInTheDocument();
});

test('a guardian already linked under the typed name is shown and needs a second press; nothing is sent on the first', async () => {
  sessionRole = 'admin';
  const fetchMock = jest.fn().mockResolvedValue(jsonResponse({ ok: true, items: ITEMS }));
  global.fetch = fetchMock as unknown as typeof fetch;

  render(<AthleteConsentAuditPage />);
  await screen.findByText('Partial Athlete');

  fireEvent.click(screen.getAllByRole('button', { name: 'Add paper-only guardian' })[1]);
  fireEvent.change(screen.getByLabelText(/full name/), { target: { value: 'lee paper' } });

  expect(await screen.findByText('Already linked')).toBeInTheDocument();
  expect(screen.getByText(/Lee Paper \(paper only\) is already a guardian of Partial Athlete/)).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'Add guardian' }));
  // Armed, not sent: still only the one load on the wire.
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('button', { name: 'Add anyway' })).toBeInTheDocument();

  // Changing the name disarms it.
  fireEvent.change(screen.getByLabelText(/full name/), { target: { value: 'Lee Papers' } });
  expect(screen.queryByText('Already linked')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Add guardian' })).toBeInTheDocument();
});

test("a refused add shows the server's own words and sends nothing else", async () => {
  sessionRole = 'admin';
  const fetchMock = jest.fn()
    .mockResolvedValueOnce(jsonResponse({ ok: true, items: ITEMS }))
    .mockResolvedValueOnce(jsonResponse({ error: 'Forbidden: this athlete is 18 or over' }, false));
  global.fetch = fetchMock as unknown as typeof fetch;

  render(<AthleteConsentAuditPage />);
  await screen.findByText('Missing Consent Athlete');

  fireEvent.click(screen.getAllByRole('button', { name: 'Add paper-only guardian' })[0]);
  fireEvent.change(screen.getByLabelText(/full name/), { target: { value: 'Jo Paper' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add guardian' }));

  expect(await screen.findByText('Forbidden: this athlete is 18 or over')).toBeInTheDocument();
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(screen.queryByText('Guardians updated')).not.toBeInTheDocument();
});

/* ---- Removing a paper-only guardian: the undo for a wrong-row add ---- */

test('"Remove" is offered beside a paper-only guardian to an admin, and beside nobody else', async () => {
  global.fetch = jest.fn().mockResolvedValue(jsonResponse({ ok: true, items: ITEMS })) as unknown as typeof fetch;

  sessionRole = 'coach';
  const coachView = render(<AthleteConsentAuditPage />);
  await screen.findByText('Partial Athlete');
  expect(screen.queryByRole('button', { name: /^Remove / })).not.toBeInTheDocument();
  coachView.unmount();

  sessionRole = 'admin';
  render(<AthleteConsentAuditPage />);
  await screen.findByText('Partial Athlete');
  // Lee Paper has no login; Sam Okafor has one and is unlinked on People.
  expect(screen.getByRole('button', { name: 'Remove Lee Paper as a guardian of Partial Athlete' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /Remove Sam Okafor/ })).not.toBeInTheDocument();
});

test('removing is a two-press act that sends DELETE with parent_id and athlete_id, then re-reads', async () => {
  sessionRole = 'admin';
  const fetchMock = jest.fn()
    .mockResolvedValueOnce(jsonResponse({ ok: true, items: ITEMS }))
    .mockResolvedValueOnce(jsonResponse({ ok: true, parent_id: 'par-paper-3b', athlete_id: 'ath-3' }))
    .mockResolvedValueOnce(jsonResponse({
      ok: true,
      items: [ITEMS[0], ITEMS[1], { ...ITEMS[2], guardian_count: 1, missing_guardian_count: 0, consent_ok: true, per_guardian: [ITEMS[2].per_guardian[0]] }],
    }));
  global.fetch = fetchMock as unknown as typeof fetch;

  render(<AthleteConsentAuditPage />);
  await screen.findByText('Partial Athlete');

  fireEvent.click(screen.getByRole('button', { name: 'Remove Lee Paper as a guardian of Partial Athlete' }));
  // Armed, not sent.
  expect(fetchMock).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: 'Confirm remove Lee Paper' }));

  await screen.findByText('Lee Paper is no longer a guardian of Partial Athlete.');
  const [url, init] = fetchMock.mock.calls[1] as [string, RequestInit];
  expect(url).toMatch(/\/api\/pilot\/admin\/staff$/);
  expect(init.method).toBe('DELETE');
  expect(JSON.parse(String(init.body))).toEqual({ parent_id: 'par-paper-3b', athlete_id: 'ath-3' });
  expect(fetchMock).toHaveBeenCalledTimes(3);
});

test('a refused removal (a standing withdrawal) is shown in the server\'s words and the guardian stays listed', async () => {
  sessionRole = 'admin';
  const fetchMock = jest.fn()
    .mockResolvedValueOnce(jsonResponse({ ok: true, items: ITEMS }))
    .mockResolvedValueOnce(jsonResponse({ error: 'Forbidden: this guardian has withdrawn media consent for this athlete.' }, false));
  global.fetch = fetchMock as unknown as typeof fetch;

  render(<AthleteConsentAuditPage />);
  await screen.findByText('Partial Athlete');
  fireEvent.click(screen.getByRole('button', { name: 'Remove Lee Paper as a guardian of Partial Athlete' }));
  fireEvent.click(screen.getByRole('button', { name: 'Confirm remove Lee Paper' }));

  expect(await screen.findByText('Forbidden: this guardian has withdrawn media consent for this athlete.')).toBeInTheDocument();
  expect(screen.getByText('Not removed')).toBeInTheDocument();
  expect(screen.getByText('Lee Paper (paper only)')).toBeInTheDocument();
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

/* Lane U1, SC2-5 (OD-2026-10-08-015): from 18 an athlete's own consent is the
   one that counts. The audit says so in words, and an adult with no guardians
   is not "Missing" for that. */
const ADULTS = [
  { athlete_id: 'ath-a1', athlete_name: 'Adult Without Own', consent_ok: false, consent_basis: 'own', own_state: 'none', guardian_count: 0, missing_guardian_count: 0, per_guardian: [] },
  { athlete_id: 'ath-a2', athlete_name: 'Adult With Own', consent_ok: true, consent_basis: 'own', guardian_count: 0, missing_guardian_count: 0, per_guardian: [] },
];

test('an adult row reads its own consent, and its guardians as not needed', async () => {
  // An admin session, which is offered "Add paper-only guardian" on a minor's row.
  sessionRole = 'admin';
  global.fetch = jest.fn().mockResolvedValue(jsonResponse({ ok: true, items: ADULTS })) as unknown as typeof fetch;

  render(<AthleteConsentAuditPage />);

  const without = (await screen.findByText('Adult Without Own')).closest('tr') as HTMLElement;
  expect(within(without).getByText('18 or over: no own consent on file')).toBeInTheDocument();
  expect(within(without).getByText('Not needed (18 or over)')).toBeInTheDocument();
  expect(within(without).queryByText('Missing')).not.toBeInTheDocument();
  expect(within(without).queryByText('No guardians on file')).not.toBeInTheDocument();
  // No paper-only guardian add on an adult row either: its recorder would be refused.
  expect(within(without).queryByRole('button', { name: 'Add paper-only guardian' })).not.toBeInTheDocument();
  // A guardian's consent cannot be recorded for an adult: no dead-end Record.
  const record = within(without).getByRole('button', { name: 'They record it, signed in' });
  expect(record).toBeDisabled();
  expect(within(without).queryByRole('button', { name: 'Record' })).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'All athletes' }));
  const withOwn = screen.getByText('Adult With Own').closest('tr') as HTMLElement;
  expect(within(withOwn).getByText('18 or over: own consent on file')).toBeInTheDocument();
  expect(within(withOwn).getByText('18 or over: own consent on file').closest('.badge')?.className).toContain('badge--cleared');
});

/* Overwatch (applying the hard floor): an adult who is not on file is told why,
   in the athlete panel's own states, and never "nothing on file" about a row
   that is on file. A missing state reads as the one wording true of all. */
test.each([
  ['none', '18 or over: no own consent on file'],
  ['said_no', '18 or over: said no'],
  ['photos_only', '18 or over: photos only, not video'],
  ['not_by_them', '18 or over: not recorded on their own account'],
  ['other', "18 or over: answer on file doesn't count"],
  [undefined, "18 or over: answer on file doesn't count"],
  ['a_state_this_page_does_not_know', "18 or over: answer on file doesn't count"],
])('an adult whose own state is %p reads %p, on the restricted rung', async (ownState, words) => {
  global.fetch = jest.fn().mockResolvedValue(jsonResponse({
    ok: true,
    items: [{ athlete_id: 'ath-s', athlete_name: 'Adult State', consent_ok: false, consent_basis: 'own', own_state: ownState, guardian_count: 0, missing_guardian_count: 0, per_guardian: [] }],
  })) as unknown as typeof fetch;
  render(<AthleteConsentAuditPage />);
  const rowEl = (await screen.findByText('Adult State')).closest('tr') as HTMLElement;
  const badge = within(rowEl).getByText(words);
  expect(badge.closest('.badge')?.className).toContain('badge--restricted');
  expect(badge.closest('.badge')?.textContent).toContain('▲');
});

/* CONSENTFIX-1, 8C-F4: a paper decision filled in for one guardian is never
   saved on another. Changing the Guardian select used to change only the
   guardian, so guardian A's decision, video, public use, date and notes were
   recorded on guardian B, and a carried-over withdraw ran B's takedown. */
test("changing the guardian clears the previous guardian's paper decision; Record saves only the defaults on the new one", async () => {
  const posts: Array<Record<string, unknown>> = [];
  global.fetch = jest.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      posts.push(JSON.parse(String(init.body)) as Record<string, unknown>);
      return jsonResponse({ ok: true });
    }
    return jsonResponse({ ok: true, items: ITEMS });
  }) as unknown as typeof fetch;

  render(<AthleteConsentAuditPage />);
  await screen.findByText('Partial Athlete');
  fireEvent.click(screen.getByRole('button', { name: 'Record' }));

  const picker = (await screen.findByRole('combobox', { name: /Guardian/ })) as HTMLSelectElement;
  // Preselected: the guardian still missing consent.
  expect(picker.value).toBe('par-paper-3b');

  // Guardian A's paper: photos only, public use, a date, a note, then withdrawn.
  fireEvent.click(screen.getByRole('checkbox', { name: 'The form covers video' }));
  fireEvent.click(screen.getByRole('checkbox', { name: 'The form allows public use' }));
  fireEvent.change(screen.getByLabelText(/Date on the form/), { target: { value: '2026-07-04' } });
  fireEvent.change(screen.getByLabelText(/Where the paper is held/), { target: { value: 'Blue folder' } });
  fireEvent.change(screen.getByRole('combobox', { name: /Decision/ }), { target: { value: 'withdraw' } });

  // Switch to guardian B.
  fireEvent.change(picker, { target: { value: 'p-3a' } });

  expect((screen.getByRole('combobox', { name: /Decision/ }) as HTMLSelectElement).value).toBe('grant');
  expect((screen.getByRole('checkbox', { name: 'The form covers video' }) as HTMLInputElement).checked).toBe(true);
  expect((screen.getByRole('checkbox', { name: 'The form allows public use' }) as HTMLInputElement).checked).toBe(false);
  expect((screen.getByLabelText(/Date on the form/) as HTMLInputElement).value).toBe('');
  expect((screen.getByLabelText(/Where the paper is held/) as HTMLInputElement).value).toBe('');

  fireEvent.click(screen.getByRole('button', { name: 'Record' }));
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(posts).toEqual([
    { athlete_id: 'ath-3', parent_id: 'p-3a', decision: 'grant', covers_video: true, public_use_allowed: false },
  ]);
});

/* CONSENTFIX-1, review of PR a: what a re-read or a late save answer does to
   the open recorder. */
describe('the open recorder after a re-read or a late save (CONSENTFIX-1)', () => {
  function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((r) => { resolve = r; });
    return { promise, resolve };
  }
  const WITHOUT_LEE = [
    ITEMS[0],
    ITEMS[1],
    { ...ITEMS[2], guardian_count: 1, missing_guardian_count: 0, consent_ok: true, per_guardian: [ITEMS[2].per_guardian[0]] },
  ];

  test("removing the guardian the recorder names re-opens it on the guardian who remains, with the defaults", async () => {
    sessionRole = 'admin';
    let items: unknown[] = ITEMS;
    const posts: Array<Record<string, unknown>> = [];
    global.fetch = jest.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'DELETE') {
        items = WITHOUT_LEE;
        return jsonResponse({ ok: true });
      }
      if (init?.method === 'POST') {
        posts.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        return jsonResponse({ ok: true });
      }
      return jsonResponse({ ok: true, items });
    }) as unknown as typeof fetch;

    render(<AthleteConsentAuditPage />);
    await screen.findByText('Partial Athlete');
    fireEvent.click(screen.getByRole('button', { name: 'All athletes' }));
    fireEvent.click(within(screen.getByText('Partial Athlete').closest('tr') as HTMLElement).getByRole('button', { name: 'Record' }));
    expect(((await screen.findByRole('combobox', { name: /Guardian/ })) as HTMLSelectElement).value).toBe('par-paper-3b');
    fireEvent.change(screen.getByRole('combobox', { name: /Decision/ }), { target: { value: 'withdraw' } });

    fireEvent.click(screen.getByRole('button', { name: 'Remove Lee Paper as a guardian of Partial Athlete' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm remove Lee Paper' }));
    await screen.findByText('Lee Paper is no longer a guardian of Partial Athlete.');

    await waitFor(() => expect((screen.getByRole('combobox', { name: /Guardian/ }) as HTMLSelectElement).value).toBe('p-3a'));
    expect((screen.getByRole('combobox', { name: /Decision/ }) as HTMLSelectElement).value).toBe('grant');
    const form = screen.getByRole('combobox', { name: /Guardian/ }).closest('td') as HTMLElement;
    fireEvent.click(within(form).getByRole('button', { name: 'Record' }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toMatchObject({ athlete_id: 'ath-3', parent_id: 'p-3a', decision: 'grant' });
  });

  test("a refusal for a guardian unlinked meanwhile is still shown, under that guardian's name, in the reopened recorder", async () => {
    let items: unknown[] = ITEMS;
    const posts: Array<Record<string, unknown>> = [];
    global.fetch = jest.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        posts.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        // Someone else unlinked this guardian before the press.
        items = WITHOUT_LEE;
        return jsonResponse({ error: 'That guardian is not linked to this athlete.' }, false);
      }
      return jsonResponse({ ok: true, items });
    }) as unknown as typeof fetch;

    render(<AthleteConsentAuditPage />);
    await screen.findByText('Partial Athlete');
    fireEvent.click(screen.getByRole('button', { name: 'All athletes' }));
    fireEvent.click(within(screen.getByText('Partial Athlete').closest('tr') as HTMLElement).getByRole('button', { name: 'Record' }));
    const picker = (await screen.findByRole('combobox', { name: /Guardian/ })) as HTMLSelectElement;
    fireEvent.change(screen.getByRole('combobox', { name: /Decision/ }), { target: { value: 'withdraw' } });
    fireEvent.click(within(picker.closest('td') as HTMLElement).getByRole('button', { name: 'Record' }));

    await waitFor(() => expect((screen.getByRole('combobox', { name: /Guardian/ }) as HTMLSelectElement).value).toBe('p-3a'));
    expect(posts[0]).toMatchObject({ parent_id: 'par-paper-3b', decision: 'withdraw' });
    expect(
      screen.getByText('Not recorded for Lee Paper (paper only): That guardian is not linked to this athlete.'),
    ).toBeTruthy();
    expect((screen.getByRole('combobox', { name: /Decision/ }) as HTMLSelectElement).value).toBe('grant');
  });

  test("a refusal because the athlete turned 18 keeps the recorder open with the refusal on it", async () => {
    let items: unknown[] = ITEMS;
    global.fetch = jest.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        items = [ITEMS[0], ITEMS[1], { ...ITEMS[2], consent_basis: 'own', own_state: 'none' }];
        return jsonResponse({ error: 'Guardian access has ended: this athlete is 18 or over.' }, false);
      }
      return jsonResponse({ ok: true, items });
    }) as unknown as typeof fetch;

    render(<AthleteConsentAuditPage />);
    await screen.findByText('Partial Athlete');
    fireEvent.click(screen.getByRole('button', { name: 'Record' }));
    const picker = (await screen.findByRole('combobox', { name: /Guardian/ })) as HTMLSelectElement;
    fireEvent.click(within(picker.closest('td') as HTMLElement).getByRole('button', { name: 'Record' }));

    await screen.findByText('Guardian access has ended: this athlete is 18 or over.');
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.getByText('Guardian access has ended: this athlete is 18 or over.')).toBeTruthy();
  });

  test("a save that fails after the guardian is switched shows its error under that guardian only", async () => {
    const save = deferred<Response>();
    global.fetch = jest.fn(async (_url: string, init?: RequestInit) =>
      init?.method === 'POST' ? save.promise : jsonResponse({ ok: true, items: ITEMS }),
    ) as unknown as typeof fetch;

    render(<AthleteConsentAuditPage />);
    await screen.findByText('Partial Athlete');
    fireEvent.click(screen.getByRole('button', { name: 'Record' }));
    const picker = (await screen.findByRole('combobox', { name: /Guardian/ })) as HTMLSelectElement;
    const form = picker.closest('td') as HTMLElement;
    fireEvent.click(within(form).getByRole('button', { name: 'Record' }));
    fireEvent.change(picker, { target: { value: 'p-3a' } });
    await act(async () => {
      save.resolve(jsonResponse({ error: 'Refused for the first guardian' }, false));
    });

    await waitFor(() => expect(within(form).getByRole('button', { name: 'Record' })).toBeTruthy());
    // Under the other guardian it names the guardian it was for, never read as theirs.
    await screen.findByText('Not recorded for Lee Paper (paper only): Refused for the first guardian');
    expect(screen.queryByText('Refused for the first guardian')).toBeNull();
    fireEvent.change(picker, { target: { value: 'par-paper-3b' } });
    expect(screen.getByText('Refused for the first guardian')).toBeTruthy();
  });

  test("a refusal that answers after another athlete's recorder was opened shows when the first athlete's recorder is opened again", async () => {
    const save = deferred<Response>();
    global.fetch = jest.fn(async (_url: string, init?: RequestInit) =>
      init?.method === 'POST' ? save.promise : jsonResponse({ ok: true, items: ITEMS }),
    ) as unknown as typeof fetch;

    render(<AthleteConsentAuditPage />);
    await screen.findByText('Partial Athlete');
    fireEvent.click(screen.getByRole('button', { name: 'All athletes' }));
    fireEvent.click(within(screen.getByText('Partial Athlete').closest('tr') as HTMLElement).getByRole('button', { name: 'Record' }));
    const firstForm = (await screen.findByRole('combobox', { name: /Guardian/ })).closest('td') as HTMLElement;
    fireEvent.click(within(firstForm).getByRole('button', { name: 'Record' }));
    fireEvent.click(within(screen.getByText('Cleared Athlete').closest('tr') as HTMLElement).getByRole('button', { name: 'Record' }));
    await act(async () => {
      save.resolve(jsonResponse({ error: 'Refused for the partial athlete' }, false));
    });
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    // Not under the other athlete.
    expect(screen.queryByText(/Refused for the partial athlete/)).toBeNull();

    fireEvent.click(within(screen.getByText('Partial Athlete').closest('tr') as HTMLElement).getByRole('button', { name: 'Record' }));
    expect(await screen.findByText('Refused for the partial athlete')).toBeTruthy();
  });

  test("a save that succeeds after another athlete's recorder was opened leaves that recorder open", async () => {
    const save = deferred<Response>();
    global.fetch = jest.fn(async (_url: string, init?: RequestInit) =>
      init?.method === 'POST' ? save.promise : jsonResponse({ ok: true, items: ITEMS }),
    ) as unknown as typeof fetch;

    render(<AthleteConsentAuditPage />);
    await screen.findByText('Partial Athlete');
    fireEvent.click(screen.getByRole('button', { name: 'All athletes' }));
    fireEvent.click(within(screen.getByText('Partial Athlete').closest('tr') as HTMLElement).getByRole('button', { name: 'Record' }));
    const firstForm = (await screen.findByRole('combobox', { name: /Guardian/ })).closest('td') as HTMLElement;
    fireEvent.click(within(firstForm).getByRole('button', { name: 'Record' }));

    // Meanwhile, the recorder for another athlete is opened.
    fireEvent.click(within(screen.getByText('Cleared Athlete').closest('tr') as HTMLElement).getByRole('button', { name: 'Record' }));
    expect(((await screen.findByRole('combobox', { name: /Guardian/ })) as HTMLSelectElement).value).toBe('p-2');

    await act(async () => {

      save.resolve(jsonResponse({ ok: true }));

    });
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    expect((screen.getByRole('combobox', { name: /Guardian/ }) as HTMLSelectElement).value).toBe('p-2');
  });
});

/* GUARDREC-1, 8C-F6 and 8C-F7: the screen says what is stored. */
describe('GUARDREC-1 what is on file is shown', () => {
  const SCOPE_ITEMS = [
    {
      athlete_id: 'ath-s', athlete_name: 'Scope Athlete', consent_ok: false, guardian_count: 3, missing_guardian_count: 2,
      per_guardian: [
        guardian('p-yes', 'Pat Video', { status: 'signed', consented: true, covers_video: false, public_use_allowed: true, signed_at: '2026-08-01T12:00:00.000Z' }),
        guardian('p-wd', 'Wren Withdrawn', { status: 'withdrawn', covers_video: true, public_use_allowed: false, signed_at: '2026-09-02T12:00:00.000Z' }),
        guardian('p-none', 'Nell Nothing'),
      ],
    },
    {
      // Older rows can hold a signed consent with no scope stored. Recorded
    // 02:00 UTC on Aug 4, which is still Aug 3 at the gym.
      athlete_id: 'ath-e', athlete_name: 'Empty Scope Athlete', consent_ok: true, guardian_count: 1, missing_guardian_count: 0,
      per_guardian: [guardian('p-e', 'Eli Empty', { status: 'signed', consented: true, covers_video: null, public_use_allowed: null, signed_at: '2026-08-04T02:00:00.000Z' })],
    },
  ];

  /* The day in the gym's timezone (America/New_York), whatever the machine
     running the suite is set to. */
  const AUG1 = 'Aug 1, 2026';
  const SEP2 = 'Sep 2, 2026';
  const AUG3 = 'Aug 3, 2026';

  function rowOf(name: string): HTMLElement {
    return screen.getByText(name).closest('tr') as HTMLElement;
  }

  test('each guardian shows the stored status, the day recorded, and video and public use as stored', async () => {
    global.fetch = jest.fn().mockResolvedValue(jsonResponse({ ok: true, items: SCOPE_ITEMS })) as unknown as typeof fetch;
    render(<AthleteConsentAuditPage />);
    await screen.findByText('Scope Athlete');
    const row = rowOf('Scope Athlete');
    expect(within(row).getByText(`On file: signed, recorded ${AUG1} · video: no · public use: yes`)).toBeInTheDocument();
    // A withdrawal limits nothing, so no scope is shown under it.
    expect(within(row).getByText(`On file: withdrawn, recorded ${SEP2}`)).toBeInTheDocument();
    expect(within(row).getByText('Nothing on file')).toBeInTheDocument();
  });

  test('an empty stored value reads "not recorded", never "no"', async () => {
    global.fetch = jest.fn().mockResolvedValue(jsonResponse({ ok: true, items: SCOPE_ITEMS })) as unknown as typeof fetch;
    render(<AthleteConsentAuditPage />);
    await screen.findByText('Scope Athlete');
    fireEvent.click(screen.getByRole('button', { name: 'All athletes' }));
    await screen.findByText('Empty Scope Athlete');
    const row = rowOf('Empty Scope Athlete');
    expect(within(row).getByText(`On file: signed, recorded ${AUG3} · video: not recorded · public use: not recorded`)).toBeInTheDocument();
  });

  test('the recorder shows what is on file for the guardian it names, and still sends its own defaults', async () => {
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse({ ok: true, items: SCOPE_ITEMS }));
    global.fetch = fetchMock as unknown as typeof fetch;
    render(<AthleteConsentAuditPage />);
    await screen.findByText('Scope Athlete');
    fireEvent.click(within(rowOf('Scope Athlete')).getByRole('button', { name: 'Record' }));

    // Opens on the first guardian still missing consent.
    expect(await screen.findByText(`On file for Wren Withdrawn: withdrawn, recorded ${SEP2}`)).toBeInTheDocument();
    fireEvent.change(screen.getByRole('combobox', { name: /Guardian/ }), { target: { value: 'p-yes' } });
    expect(screen.getByText(`On file for Pat Video: signed, recorded ${AUG1} · video: no · public use: yes`)).toBeInTheDocument();
    fireEvent.change(screen.getByRole('combobox', { name: /Guardian/ }), { target: { value: 'p-none' } });
    expect(screen.getByText('On file for Nell Nothing: nothing')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Record' }));
    await waitFor(() => expect(fetchMock.mock.calls.some(([, init]) => (init as RequestInit | undefined)?.method === 'POST')).toBe(true));
    const post = fetchMock.mock.calls.find(([, init]) => (init as RequestInit | undefined)?.method === 'POST');
    expect(JSON.parse(String((post![1] as RequestInit).body))).toEqual({
      athlete_id: 'ath-s', parent_id: 'p-none', decision: 'grant', covers_video: true, public_use_allowed: false,
    });
  });

  test("on an adult's row a guardian's form shows its status and day, and says it no longer counts (ADMINRECS-1, 32B-F6)", async () => {
    const items = [{
      athlete_id: 'ath-ad', athlete_name: 'Adult Linked', consent_ok: false, consent_basis: 'own', own_state: 'none', guardian_count: 1, missing_guardian_count: 0,
      per_guardian: [guardian('p-ad', 'Gil Former', { status: 'signed', consented: true, covers_video: true, public_use_allowed: true, signed_at: '2026-08-01T12:00:00.000Z' })],
    }];
    global.fetch = jest.fn().mockResolvedValue(jsonResponse({ ok: true, items })) as unknown as typeof fetch;
    render(<AthleteConsentAuditPage />);
    await screen.findByText('Adult Linked');
    const row = rowOf('Adult Linked');
    expect(within(row).getByText(`On file: signed, recorded ${AUG1} · no longer counts for a new publication (18 or over)`)).toBeInTheDocument();
    expect(within(row).queryByText(/video:/)).not.toBeInTheDocument();
  });

  test("a minor's row never says a guardian's form no longer counts", async () => {
    const items = [{
      athlete_id: 'ath-mn', athlete_name: 'Minor Linked', consent_ok: true, guardian_count: 1, missing_guardian_count: 0,
      per_guardian: [guardian('p-mn', 'Mo Current', { status: 'signed', consented: true, covers_video: true, public_use_allowed: false, signed_at: '2026-08-01T12:00:00.000Z' })],
    }];
    global.fetch = jest.fn().mockResolvedValue(jsonResponse({ ok: true, items })) as unknown as typeof fetch;
    render(<AthleteConsentAuditPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'All athletes' }));
    const row = rowOf('Minor Linked');
    expect(within(row).getByText(/^On file: signed/)).toBeInTheDocument();
    expect(within(row).queryByText(/no longer counts/)).not.toBeInTheDocument();
  });

  test.each([
    ["a former guardian's retained photos-only choice (ADMINRECS-1, 32B-F1)", true],
    ["a current guardian's photos-only choice (ADMINRECS-2, 36-F15)", false],
  ])('consent on file with %s: the badge carries the limit', async (_label, currentCoversVideo) => {
    const items = [
      {
        athlete_id: 'ath-po', athlete_name: 'Photo Athlete', consent_ok: true, photo_only: true, guardian_count: 1, missing_guardian_count: 0,
        per_guardian: [guardian('p-po', 'Po Current', { status: 'signed', consented: true, covers_video: currentCoversVideo, public_use_allowed: false })],
      },
      {
        athlete_id: 'ath-pl', athlete_name: 'Plain Athlete', consent_ok: true, guardian_count: 1, missing_guardian_count: 0,
        per_guardian: [guardian('p-pl', 'Pl Current', { status: 'signed', consented: true, covers_video: true, public_use_allowed: false })],
      },
    ];
    global.fetch = jest.fn().mockResolvedValue(jsonResponse({ ok: true, items })) as unknown as typeof fetch;
    render(<AthleteConsentAuditPage />);
    // Still under "Consent on file": photo consent is on file.
    fireEvent.click(await screen.findByRole('button', { name: 'Consent on file' }));
    const photo = rowOf('Photo Athlete');
    expect(within(photo).getByText('Consent on file: photos only, not video')).toBeInTheDocument();
    const plain = rowOf('Plain Athlete');
    expect(within(plain).getByText('Consent on file')).toBeInTheDocument();
    expect(within(plain).queryByText(/photos only/)).not.toBeInTheDocument();
  });

  test('a retained refusal reads as such, with its reason; a plain Missing row does not', async () => {
    const items = [
      {
        athlete_id: 'ath-r', athlete_name: 'Retained Athlete', consent_ok: false, retained_refusal: true, guardian_count: 1, missing_guardian_count: 0,
        per_guardian: [guardian('p-r', 'Ray Current', { status: 'signed', consented: true, covers_video: true, public_use_allowed: false })],
      },
      ITEMS[2],
    ];
    global.fetch = jest.fn().mockResolvedValue(jsonResponse({ ok: true, items })) as unknown as typeof fetch;
    render(<AthleteConsentAuditPage />);
    await screen.findByText('Retained Athlete');

    const retained = rowOf('Retained Athlete');
    expect(within(retained).getByText('1/1 consented')).toBeInTheDocument();
    expect(within(retained).getByText('Missing: a former guardian’s no stands').closest('.badge')?.className).toContain('badge--restricted');
    expect(within(retained).getByText(/A former guardian, whose account was deleted, did not consent\./)).toBeInTheDocument();

    const plain = rowOf('Partial Athlete');
    expect(within(plain).getByText('Missing')).toBeInTheDocument();
    expect(within(plain).queryByText(/former guardian/)).not.toBeInTheDocument();
  });
});
