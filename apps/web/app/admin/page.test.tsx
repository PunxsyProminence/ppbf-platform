/**
 * @jest-environment jsdom
 */

// The capability console persists governance in the background, so a refused or
// failed request has no visible symptom of its own: the screen keeps showing the
// edit that was never stored. These cover the two ways that goes wrong.

import { StrictMode, type ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import AdminCapabilitiesPage from './page';
import { usePilotSession, type PilotSessionState } from '@/components/usePilotSession';

jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ children }: { readonly children: ReactNode }) => children,
}));

jest.mock('@/components/RevenueFundingCenter', () => ({
  __esModule: true,
  default: () => null,
}));

jest.mock('@/components/ShadowChatButton', () => ({
  __esModule: true,
  default: () => null,
}));

jest.mock('@/components/usePilotSession', () => ({
  ...jest.requireActual('@/components/usePilotSession'),
  usePilotSession: jest.fn(),
}));

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ children, href }: { readonly children: ReactNode; readonly href: string }) => (
    <a href={href}>{children}</a>
  ),
}));

const mockUsePilotSession = usePilotSession as jest.Mock;

const originalFetch = global.fetch;

function session(role: PilotSessionState['role']): PilotSessionState {
  return {
    role,
    organizationId: 'org-1',
    authProvider: 'microsoft',
    accountId: 'someone@punxsyprominence.org',
    mustChangePin: false,
    loading: false,
  };
}

function jsonResponse(body: unknown, ok = true, status = 200) {
  return { ok, status, json: async () => body } as Response;
}

function callsTo(fetchMock: jest.Mock, path: string, method: string) {
  return fetchMock.mock.calls.filter(
    ([url, init]) => String(url).includes(path) && ((init as RequestInit | undefined)?.method ?? 'GET') === method,
  );
}

afterEach(() => {
  global.fetch = originalFetch;
  jest.clearAllMocks();
});

async function renderPage(fetchMock: jest.Mock, role: PilotSessionState['role'] = 'organization_admin') {
  mockUsePilotSession.mockReturnValue(session(role));
  global.fetch = fetchMock as unknown as typeof fetch;
  render(<AdminCapabilitiesPage />);
  await waitFor(() => expect(fetchMock).toHaveBeenCalled());
}

// The platform owner's page sends nothing, so there is no call to wait on.
async function renderAsPlatformOwner(fetchMock: jest.Mock) {
  mockUsePilotSession.mockReturnValue(session('platform_owner'));
  global.fetch = fetchMock as unknown as typeof fetch;
  render(<AdminCapabilitiesPage />);
  await screen.findByRole('heading', { name: 'Capabilities are set per gym' });
}

// Every read behind this room is refused to the platform owner
// (OD-2026-10-10-004 ruling 3): it is shown where its work is instead, and
// no gym read or save goes out on its behalf.
describe('the platform owner', () => {
  it('is pointed at the platform screens and sends no gym read or save', async () => {
    const fetchMock = jest.fn(async () => jsonResponse({ ok: true, capabilities: [] }));

    await renderAsPlatformOwner(fetchMock);
    // Give any mount effect a turn to run before counting.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.getByRole('link', { name: 'Omega' }).getAttribute('href')).toBe('/admin/platform');
    expect(screen.getByRole('link', { name: 'Get Your Gym Online' }).getAttribute('href')).toBe('/admin/organizations');
    expect(screen.queryByRole('button', { name: 'Capability Library' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Capabilities' })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each(['organization_admin', 'admin'] as const)('%s still gets the console and both reads', async (role) => {
    const fetchMock = jest.fn(async () => jsonResponse({ ok: true, capabilities: [] }));

    await renderPage(fetchMock, role);

    await waitFor(() => expect(callsTo(fetchMock, '/api/pilot/admin/capabilities', 'GET')).toHaveLength(1));
    await waitFor(() => expect(callsTo(fetchMock, '/api/pilot/admin/gym-capabilities', 'GET')).toHaveLength(1));
    expect(screen.getByRole('heading', { name: 'Capabilities' })).toBeTruthy();
    expect(screen.queryByText('Capabilities are set per gym')).toBeNull();
  });
});

/* Lane L31 (Overwatch Q2 A): no feature reads these switches, so the screen
   says so instead of promising to turn features on or off. */
it('the switchboard says it is a record only and promises no feature switching', async () => {
  const fetchMock = jest.fn(async () => jsonResponse({ ok: true, capabilities: [] }));
  await renderPage(fetchMock, 'organization_admin');
  await screen.findByRole('heading', { name: 'The Switchboard' });

  expect(screen.getByText('Record Only')).toBeTruthy();
  expect(screen.getByText(/These switches are a record only: no feature reads them, and switching one off does not turn that feature off\./)).toBeTruthy();
  const page = document.body.textContent ?? '';
  expect(page).not.toMatch(/Turn platform capabilities on or off/);
  expect(page).not.toMatch(/Decide what this gym can do/);
  expect(page).not.toMatch(/let them flip it on or off/);
});

it('reports a refused capability load and stops saving over the stored registry', async () => {
  const fetchMock = jest.fn(async (url: string) => {
    if (String(url).includes('/api/pilot/admin/capabilities')) {
      return jsonResponse({ error: 'Forbidden: role not allowed' }, false, 403);
    }
    return jsonResponse({ ok: true });
  });

  await renderPage(fetchMock);

  await screen.findByText(/Forbidden: role not allowed\. The list below is a starting template/);
  await waitFor(() => expect(callsTo(fetchMock, '/api/pilot/admin/capabilities', 'GET')).toHaveLength(1));
  expect(callsTo(fetchMock, '/api/pilot/admin/capabilities', 'POST')).toHaveLength(0);
});

// A failed read of which capabilities gym admins may flip used to leave every
// row saying "not yet toggle" and "Disabled" -- a claim nobody read.
it('a failed gym-capability read shows each row as unknown, never "Disabled"', async () => {
  const fetchMock = jest.fn(async (url: string) => {
    if (String(url).includes('/api/pilot/admin/gym-capabilities')) {
      return jsonResponse({ error: 'Server error' }, false, 500);
    }
    if (String(url).includes('/api/pilot/admin/capabilities')) {
      return jsonResponse({ ok: true, capabilities: [] });
    }
    return jsonResponse({ ok: true });
  });

  await renderPage(fetchMock);

  const unread = await screen.findAllByText('Gym admin access could not be read.');
  expect(unread.length).toBeGreaterThan(0);
  expect(screen.queryByText(/Recorded as not marked for gym admins/)).toBeNull();
  expect(screen.queryByRole('button', { name: 'Not Marked' })).toBeNull();
  for (const button of screen.getAllByRole('button', { name: 'Unknown' })) {
    expect((button as HTMLButtonElement).disabled).toBe(true);
  }
});

it('after a gym-capability read comes back, each row states its access and can be flipped', async () => {
  const fetchMock = jest.fn(async (url: string) => {
    if (String(url).includes('/api/pilot/admin/gym-capabilities')) {
      return jsonResponse({ capabilityAccess: {} });
    }
    if (String(url).includes('/api/pilot/admin/capabilities')) {
      return jsonResponse({ ok: true, capabilities: [] });
    }
    return jsonResponse({ ok: true });
  });

  await renderPage(fetchMock);

  const buttons = await screen.findAllByRole('button', { name: 'Not Marked' });
  expect(buttons.every((button) => !(button as HTMLButtonElement).disabled)).toBe(true);
  expect(screen.queryByRole('button', { name: 'Unknown' })).toBeNull();
  expect(screen.queryByText('Gym admin access could not be read.')).toBeNull();
});

// THE AUTOSAVE LANE (useAutosaveLane), which still carries the capability
// registry and the gym-capability switches. These two cases used to ride on
// the tracks panel, back when tracks saved on every click; tracks now save on
// a button (components/trackAssignmentControl.test.tsx), so they ride on the gym-capability
// switches instead. What they assert about the lane is unchanged.
//
// Found by review on #618: every state change used to start its own
// overlapping whole-record POST, so an older request finishing last could
// write its snapshot over a newer one AND clear the banner a newer failed save
// had just earned. The lane serializes sends and lets only the newest speak.
it('a stale save cannot outrun a newer one or speak over its banner', async () => {
  let releaseFirstPost: (response: Response) => void = () => undefined;
  let postCount = 0;
  const postBodies: string[] = [];

  const fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
    if (String(url).includes('/api/pilot/admin/gym-capabilities')) {
      if ((init?.method ?? 'GET') === 'POST') {
        postCount += 1;
        postBodies.push(String(init?.body));
        if (postCount === 1) {
          // The first click's save, held open so the clicks below land while a
          // request is genuinely in flight.
          return new Promise<Response>((resolve) => {
            releaseFirstPost = resolve;
          });
        }
        return jsonResponse({ error: 'Forbidden: role not allowed' }, false, 403);
      }
      return jsonResponse({ capabilityAccess: {} });
    }
    if (String(url).includes('/api/pilot/admin/capabilities')) {
      return jsonResponse({ ok: true, capabilities: [] });
    }
    return jsonResponse({ ok: true });
  });

  await renderPage(fetchMock);

  const [first, second, third] = await screen.findAllByRole('button', { name: 'Not Marked' });
  fireEvent.click(first);
  await waitFor(() => expect(postCount).toBe(1));

  // Two clicks while the first POST is still out: both must wait, and only
  // the NEWEST combined snapshot may be sent when the lane frees up.
  fireEvent.click(second);
  fireEvent.click(third);
  expect(postCount).toBe(1);

  // The stale save now succeeds -- its outcome is superseded, so it must not
  // clear or set anything; the queued newest snapshot goes out and is refused.
  releaseFirstPost(jsonResponse({ ok: true }));

  await screen.findByText(/Forbidden: role not allowed\. This change is not saved and will be lost on reload/);
  expect(postCount).toBe(2);
  const finalBody = JSON.parse(postBodies[1]) as { capabilityAccess: Record<string, boolean> };
  // All three clicks are in the one snapshot that went out, not one each in two.
  expect(Object.values(finalBody.capabilityAccess).filter((allowed) => allowed === true)).toHaveLength(3);
});

it('a network error reports an unconfirmed save, never a definite loss', async () => {
  // A thrown fetch has no response: the server may have committed the write
  // before the connection died. The banner may only claim what is known.
  const fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
    if (String(url).includes('/api/pilot/admin/gym-capabilities')) {
      if ((init?.method ?? 'GET') === 'POST') {
        throw new Error('Network request failed');
      }
      return jsonResponse({ capabilityAccess: {} });
    }
    if (String(url).includes('/api/pilot/admin/capabilities')) {
      return jsonResponse({ ok: true, capabilities: [] });
    }
    return jsonResponse({ ok: true });
  });

  await renderPage(fetchMock);

  fireEvent.click((await screen.findAllByRole('button', { name: 'Not Marked' }))[0]);

  await screen.findByText(/Network request failed\. The save was not confirmed -- it may or may not have been stored/);
  expect(screen.queryByText(/will be lost on reload/)).toBeNull();
});

/* OFF-12 (lane U1). Controls that did not do what they said: a "Tutorial
   Access" card whose button opens SHADOW chat, a "Manage Login Announcements"
   link to /login (which sends a signed-in admin home; the sign-in page shows no
   announcements), and the working Compliance Center filed as "Planned". */
it('the overview names SHADOW Chat, links no sign-in page, and files the Compliance Center in its note only', async () => {
  const fetchMock = jest.fn(async () => jsonResponse({ ok: true, capabilities: [] }));
  await renderPage(fetchMock, 'organization_admin');
  await screen.findByRole('heading', { name: 'SHADOW Chat' });

  expect(screen.getByText('Questions about a screen? Open SHADOW Chat with this button.')).toBeTruthy();
  expect(screen.queryByRole('heading', { name: 'Tutorial Access' })).toBeNull();
  expect(screen.queryByText(/tutorial center/i)).toBeNull();
  expect(screen.queryByText('Manage Login Announcements')).toBeNull();
  expect(document.querySelector('a[href="/login"]')).toBeNull();
  // AS10-2b (OFF-05, Q4 A): the header's Compliance Center link moved to Gym Office, under Safety.
  expect(document.querySelectorAll('a[href="/admin/compliance-center"]')).toHaveLength(0);
  expect(screen.queryByText('Automated Compliance Monitoring Surface')).toBeNull();
  expect(screen.getByText('Automated compliance monitoring: not built yet. Violations are filed by hand from Video Analysis; the Compliance Center is where they are reviewed and closed.')).toBeTruthy();
  expect(screen.queryByText(/records violations by hand/)).toBeNull();
});

it('reports a capability save that the server refused', async () => {
  const fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
    if (String(url).includes('/api/pilot/admin/capabilities')) {
      if (init?.method === 'POST') {
        return jsonResponse({ error: 'Capability registry could not be saved' }, false, 500);
      }
      return jsonResponse({ ok: true, capabilities: [] });
    }
    return jsonResponse({ ok: true });
  });

  await renderPage(fetchMock);
  await editFirstCapability();

  await screen.findByText(/Capability registry could not be saved\. This change is not saved/);
});

/** One real edit to the registry: archive the first row in the library. */
async function editFirstCapability() {
  fireEvent.click(screen.getByRole('button', { name: 'Capability Library' }));
  // The stored (or template) rows are on screen once the load has settled.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  fireEvent.click((await screen.findAllByRole('button', { name: /^ARCHIVE$/ }))[0]);
}

/*
 * Opening the page used to POST both records back as soon as they loaded: a
 * view was a write, and a tab left open overwrote another admin's settings.
 */
describe('only a change is saved', () => {
  const stored = {
    id: 1,
    capabilityId: 'CAP-001',
    name: 'Safety Gate',
    group: 'Safety',
    status: 'ACTIVE',
    assignedRoles: ['coach'],
  };
  const posts = (fetchMock: jest.Mock, path: string) => callsTo(fetchMock, path, 'POST');
  const settle = () =>
    act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  const serve = (capabilities: unknown[], capabilityAccess: Record<string, boolean>) =>
    jest.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') return jsonResponse({ ok: true });
      if (String(url).includes('/api/pilot/admin/gym-capabilities')) return jsonResponse({ capabilityAccess });
      return jsonResponse({ ok: true, capabilities });
    });

  it.each([
    ['a stored registry', [stored], { 'CAP-001': true }],
    ['a gym with nothing stored', [], {}],
  ])('opening the page over %s makes no POST', async (_name, capabilities, access) => {
    const fetchMock = serve(capabilities, access as Record<string, boolean>);

    await renderPage(fetchMock);
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Capability Library' }));
    await settle();

    expect(fetchMock.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === 'POST')).toHaveLength(0);
  });

  it('saves an edit, and saves again when it is put back', async () => {
    const fetchMock = serve([stored], {});
    await renderPage(fetchMock);

    fireEvent.click((await screen.findAllByRole('button', { name: 'Not Marked' }))[0]);
    await settle();
    expect(posts(fetchMock, '/api/pilot/admin/gym-capabilities')).toHaveLength(1);

    // The server now holds the edit, so putting it back is a change too.
    fireEvent.click(screen.getByRole('button', { name: 'Marked' }));
    await settle();
    expect(posts(fetchMock, '/api/pilot/admin/gym-capabilities')).toHaveLength(2);
    // Each record has its own lane: the registry was not touched.
    expect(posts(fetchMock, '/api/pilot/admin/capabilities')).toHaveLength(0);
  });

  it('after a failed save, putting the loaded value back is still sent', async () => {
    // A failed answer does not prove nothing was stored.
    let sent = 0;
    const fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        sent += 1;
        return sent === 1 ? jsonResponse({ error: 'Server error' }, false, 502) : jsonResponse({ ok: true });
      }
      if (String(url).includes('/api/pilot/admin/gym-capabilities')) {
        return jsonResponse({ capabilityAccess: { 'CAP-001': true } });
      }
      return jsonResponse({ ok: true, capabilities: [stored] });
    });
    await renderPage(fetchMock);

    const [button] = await screen.findAllByRole('button', { name: 'Marked' });
    fireEvent.click(button);
    await screen.findByText(/Server error\. This change is not saved/);
    fireEvent.click(button);
    await settle();

    expect(posts(fetchMock, '/api/pilot/admin/gym-capabilities')).toHaveLength(2);
    expect(screen.queryByText(/This change is not saved/)).toBeNull();
  });

  it('sends the newest value again when the save carrying that same value fails', async () => {
    let release: (response: Response) => void = () => undefined;
    let sent = 0;
    const fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        sent += 1;
        if (sent === 1) {
          return new Promise<Response>((resolve) => {
            release = resolve;
          });
        }
        return jsonResponse({ ok: true });
      }
      if (String(url).includes('/api/pilot/admin/gym-capabilities')) return jsonResponse({ capabilityAccess: {} });
      return jsonResponse({ ok: true, capabilities: [stored] });
    });
    await renderPage(fetchMock);

    const [button] = await screen.findAllByRole('button', { name: 'Not Marked' });
    fireEvent.click(button);
    fireEvent.click(button);
    fireEvent.click(button);
    release(jsonResponse({ error: 'Server error' }, false, 502));
    await settle();

    expect(posts(fetchMock, '/api/pilot/admin/gym-capabilities')).toHaveLength(2);
  });

  it('sends the loaded value again when an edit is undone after its save went out', async () => {
    const fetchMock = serve([stored], {});
    await renderPage(fetchMock);
    fireEvent.click(screen.getByRole('button', { name: 'Capability Library' }));
    await screen.findAllByText('Safety Gate');

    // Select all, set blocked, undo: the registry is the loaded one again, but
    // the BLOCKED save already went, so the loaded value must follow it.
    fireEvent.click(screen.getByRole('checkbox', { name: /select all .* shown/i }));
    fireEvent.click(screen.getByRole('button', { name: /^SET BLOCKED$/ }));
    fireEvent.click(screen.getByRole('button', { name: /^UNDO$/ }));
    await settle();

    const sent = posts(fetchMock, '/api/pilot/admin/capabilities').map(
      ([, init]) => (JSON.parse(String((init as RequestInit).body)) as { capabilities: Array<{ status: string }> }).capabilities[0].status,
    );
    expect(sent).toEqual(['BLOCKED', 'ACTIVE']);
  });

  it('sends nothing for a queued change that matches what the save in flight stored', async () => {
    let release: (response: Response) => void = () => undefined;
    let held = false;
    const fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        if (!held) {
          held = true;
          return new Promise<Response>((resolve) => {
            release = resolve;
          });
        }
        return jsonResponse({ ok: true });
      }
      if (String(url).includes('/api/pilot/admin/gym-capabilities')) return jsonResponse({ capabilityAccess: {} });
      return jsonResponse({ ok: true, capabilities: [stored] });
    });
    await renderPage(fetchMock);

    const [button] = await screen.findAllByRole('button', { name: 'Not Marked' });
    fireEvent.click(button);
    // Off and on again while that save is out: the newest equals what it carries.
    fireEvent.click(button);
    fireEvent.click(button);
    release(jsonResponse({ ok: true }));
    await settle();

    expect(posts(fetchMock, '/api/pilot/admin/gym-capabilities')).toHaveLength(1);
  });
});

/* A load React has torn down, the edits it must not swallow, and a registry
   saved empty. */
const REGISTRY = '/api/pilot/admin/capabilities';
const GYM = '/api/pilot/admin/gym-capabilities';
const row = (name: string) => ({ id: 1, capabilityId: 'CAP-001', name, group: 'Safety', status: 'ACTIVE', assignedRoles: ['coach'] });
const flush = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
const writes = (fetchMock: jest.Mock) =>
  fetchMock.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === 'POST');

/** A fetch whose GETs are held until the test answers each one, in any order. */
function heldFetch() {
  const held: Record<string, Array<{ resolve: (response: Response) => void; reject: (error: Error) => void }>> = {
    [REGISTRY]: [],
    [GYM]: [],
  };
  const fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
    const path = String(url).includes(GYM) ? GYM : String(url).includes(REGISTRY) ? REGISTRY : null;
    if (path === null || init?.method === 'POST') return jsonResponse({ ok: true });
    return new Promise<Response>((resolve, reject) => {
      held[path].push({ resolve, reject });
    });
  });
  return { fetchMock, held };
}

const registryBody = (name: string) => jsonResponse({ ok: true, stored: true, capabilities: [row(name)] });
const gymBody = (marked: boolean) => jsonResponse({ capabilityAccess: { 'CAP-001': marked } });

describe('a load React has torn down sets nothing', () => {
  async function renderStrict() {
    const { fetchMock, held } = heldFetch();
    mockUsePilotSession.mockReturnValue(session('organization_admin'));
    global.fetch = fetchMock as unknown as typeof fetch;
    render(
      <StrictMode>
        <AdminCapabilitiesPage />
      </StrictMode>,
    );
    await waitFor(() => expect(held[REGISTRY]).toHaveLength(2));
    await waitFor(() => expect(held[GYM]).toHaveLength(2));
    return { fetchMock, held };
  }

  it.each([
    ['the torn-down answer first', [0, 1]],
    ['the torn-down answer last', [1, 0]],
  ])('keeps only the live load and POSTs nothing, %s', async (_name, order) => {
    const { fetchMock, held } = await renderStrict();
    for (const index of order) {
      held[REGISTRY][index].resolve(registryBody(index === 0 ? 'Torn Down Read' : 'Live Read'));
      held[GYM][index].resolve(gymBody(index === 0));
      await flush();
    }

    expect(screen.queryByText(/Torn Down Read/)).toBeNull();
    expect(screen.getAllByText(/Live Read/).length).toBeGreaterThan(0);
    // The live gym read says not marked; the torn-down one said marked.
    expect(screen.getByRole('button', { name: 'Not Marked' })).toBeTruthy();
    expect(writes(fetchMock)).toHaveLength(0);
  });

  it.each([
    ['refused', (load: { resolve: (response: Response) => void }) => load.resolve(jsonResponse({ error: 'Stale refusal' }, false, 500))],
    ['dropped', (load: { reject: (error: Error) => void }) => load.reject(new Error('Stale refusal'))],
  ])('says nothing when the torn-down load is %s', async (_name, fail) => {
    const { held } = await renderStrict();
    held[REGISTRY][1].resolve(registryBody('Live Read'));
    held[GYM][1].resolve(gymBody(false));
    await flush();
    fail(held[REGISTRY][0]);
    fail(held[GYM][0]);
    await flush();

    expect(screen.queryByText(/Stale refusal/)).toBeNull();
  });
});

describe('the registry cannot be edited before it is read', () => {
  /** Every control that picks or changes a registry row, across the tabs. */
  function registryControls() {
    const found: HTMLElement[][] = [];
    found.push(screen.getAllByRole('button', { name: /^(On|Off)$/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Capability Library' }));
    found.push(screen.getAllByRole('checkbox', { name: /select/i }));
    found.push(screen.getAllByRole('button', { name: /^(EDIT|ARCHIVE)$/ }));
    if (screen.queryAllByRole('button', { name: /^DELETE$/ }).length === 0) {
      fireEvent.click(screen.getAllByRole('button', { name: /^ASSIGN$/ })[0]);
    }
    found.push(screen.getAllByRole('button', { name: /^(SET DRAFT|SET ACTIVE|SET BLOCKED|DELETE)$/ }));
    found.push(screen.getAllByRole('button', { name: /^(✓|—) / }));
    fireEvent.click(screen.getByRole('button', { name: 'Assignment Board' }));
    found.push(within(screen.getByRole('table', { name: 'Assignment board' })).getAllByRole('button'));
    fireEvent.click(screen.getByRole('button', { name: 'Capability Builder' }));
    found.push([screen.getByRole('button', { name: 'SAVE CAPABILITY' })]);
    fireEvent.click(screen.getByRole('button', { name: 'Overview' }));
    return found.flat() as Array<HTMLButtonElement | HTMLInputElement>;
  }

  it('holds every edit control while the read is out, then opens them', async () => {
    const { fetchMock, held } = heldFetch();
    await renderPage(fetchMock);

    expect(screen.getByRole('status').textContent).toMatch(/Loading the capability registry/);
    expect(registryControls().filter((control) => !control.disabled)).toEqual([]);

    held[REGISTRY][0].resolve(registryBody('Stored Gate'));
    await flush();

    expect(screen.queryByText(/Loading the capability registry/)).toBeNull();
    expect(registryControls().filter((control) => control.disabled)).toEqual([]);
    expect(writes(fetchMock)).toHaveLength(0);
  });

  it('keeps them held when the read is refused', async () => {
    const { fetchMock, held } = heldFetch();
    await renderPage(fetchMock);
    held[REGISTRY][0].resolve(jsonResponse({ error: 'Server error' }, false, 500));

    await screen.findByText(/Server error\. .* editing is off until the registry loads/);
    expect(screen.queryByText(/Loading the capability registry/)).toBeNull();
    expect(registryControls().filter((control) => !control.disabled)).toEqual([]);
  });
});

/* The switch rows come from the registry, so a gym mark made against the
   placeholder would be saved under an ID the stored registry may not have. */
describe('gym access switches wait for both reads', () => {
  const switches = () => screen.getAllByRole('button', { name: 'Not Marked' }) as HTMLButtonElement[];
  const tryOne = async () => {
    fireEvent.click(switches()[0]);
    await flush();
  };
  async function gymReadFirst() {
    const { fetchMock, held } = heldFetch();
    await renderPage(fetchMock);
    held[GYM][0].resolve(jsonResponse({ capabilityAccess: {} }));
    await flush();
    return { fetchMock, held };
  }

  it('stay off while the registry read is out', async () => {
    const { fetchMock } = await gymReadFirst();

    expect(switches().every((button) => button.disabled)).toBe(true);
    expect(screen.getByRole('status').textContent).toMatch(/Loading the capability registry/);
    await tryOne();
    expect(writes(fetchMock)).toHaveLength(0);
  });

  it('stay off when the registry read is refused', async () => {
    const { fetchMock, held } = await gymReadFirst();
    held[REGISTRY][0].resolve(jsonResponse({ error: 'Server error' }, false, 500));

    await screen.findByText(/editing is off until the registry loads/);
    expect(switches().every((button) => button.disabled)).toBe(true);
    await tryOne();
    expect(writes(fetchMock)).toHaveLength(0);
  });

  it('work and save once both reads succeed', async () => {
    const { fetchMock, held } = await gymReadFirst();
    held[REGISTRY][0].resolve(registryBody('Stored Gate'));
    await flush();

    expect(switches().some((button) => button.disabled)).toBe(false);
    await tryOne();
    expect(writes(fetchMock).map(([url]) => String(url))).toEqual([expect.stringContaining(GYM)]);
  });
});

it('a registry emptied by the admin stays empty on reopening, and one new row is all that is saved', async () => {
  let stored: unknown[] | null = [row('Safety Gate')];
  const fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
    if (String(url).includes(GYM)) return jsonResponse({ capabilityAccess: {} });
    if (init?.method === 'POST') {
      stored = (JSON.parse(String(init.body)) as { capabilities: unknown[] }).capabilities;
      return jsonResponse({ ok: true });
    }
    return jsonResponse({ ok: true, stored: stored !== null, capabilities: stored ?? [] });
  });

  await renderPage(fetchMock);
  await flush();
  fireEvent.click(screen.getByRole('button', { name: 'Capability Library' }));
  fireEvent.click(screen.getByRole('checkbox', { name: /select all .* shown/i }));
  fireEvent.click(screen.getByRole('button', { name: /^DELETE 1 CAPABILITY$/ }));
  fireEvent.click(screen.getByRole('button', { name: /YES, DELETE/ }));
  await flush();
  expect(stored).toEqual([]);

  cleanup();
  await renderPage(fetchMock);
  await flush();
  fireEvent.click(screen.getByRole('button', { name: 'Capability Library' }));
  expect(screen.getByText('The library is empty')).toBeTruthy();
  expect(writes(fetchMock)).toHaveLength(1);

  fireEvent.click(screen.getByRole('button', { name: 'Capability Builder' }));
  fireEvent.change(screen.getByLabelText('Capability Name'), { target: { value: 'Only One' } });
  fireEvent.click(screen.getByRole('button', { name: 'SAVE CAPABILITY' }));
  await flush();

  expect((stored as unknown as Array<{ name: string }>).map((item) => item.name)).toEqual(['Only One']);
});

// The console used to merge its seed blueprints into whatever the registry
// returned, then immediately save the merged list back. That made deletion
// impossible: an archived capability came back on the next load and was written
// to the registry again, so the stored governance record drifted toward the
// template no matter what an administrator did to it.
it('does not resurrect capabilities an administrator archived', async () => {
  const stored = {
    id: 1,
    capabilityId: 'CAP-001',
    name: 'Safety Gate',
    group: 'Safety',
    status: 'ACTIVE',
    owner: 'Operations',
    assignedRoles: ['coach'],
    description: 'The one capability this gym kept.',
  };

  const fetchMock = jest.fn(async (url: string) => {
    if (String(url).includes('/api/pilot/admin/capabilities')) {
      return jsonResponse({ ok: true, capabilities: [stored] });
    }
    return jsonResponse({ ok: true });
  });

  await renderPage(fetchMock);
  await editFirstCapability();

  await waitFor(() => expect(callsTo(fetchMock, '/api/pilot/admin/capabilities', 'POST')).toHaveLength(1));

  const [, init] = callsTo(fetchMock, '/api/pilot/admin/capabilities', 'POST')[0];
  const saved = JSON.parse(String((init as RequestInit).body)) as { capabilities: Array<{ capabilityId: string }> };

  // What the gym stored is what gets written back -- not the template.
  expect(saved.capabilities.map((item) => item.capabilityId)).toEqual(['CAP-001']);
  expect(saved.capabilities).toHaveLength(1);
});

// A table filtered down to nothing used to render as nothing at all, which
// reads as "the data is gone" rather than "your filters are narrow". The two
// causes have to stay distinguishable, and the recoverable one has to offer the
// recovery -- an empty state that does not say which case it is, or that leaves
// the administrator to hunt down seven filter controls, is the original defect
// wearing a panel.
it('tells a filtered-empty library apart from an empty one, and clears back', async () => {
  const fetchMock = jest.fn(async () => jsonResponse({ ok: true }));

  await renderPage(fetchMock);

  fireEvent.click(screen.getByRole('button', { name: 'Capability Library' }));
  fireEvent.change(screen.getByPlaceholderText('SEARCH CAPABILITIES'), {
    target: { value: 'no-capability-is-named-this' },
  });

  await screen.findByText('No capability matches those filters');
  expect(screen.queryByText('The library is empty')).toBeNull();
  expect(document.body.textContent).toContain('Showing 0 of 20 on file.');

  fireEvent.click(screen.getAllByRole('button', { name: 'CLEAR ALL FILTERS' })[0]);

  await waitFor(() => expect(screen.queryByText('No capability matches those filters')).toBeNull());
  expect(document.body.textContent).toContain('Showing 20 of 20 on file.');
});

// Background colour alone carried the selection, so the row read as five
// identical chips. The visual treatment is not assertable here; the programmatic
// half of the same signal is, and it is what a screen reader gets.
it('marks the open section on the tab that opened it', async () => {
  const fetchMock = jest.fn(async () => jsonResponse({ ok: true }));

  await renderPage(fetchMock);

  expect(screen.getByRole('button', { name: 'Overview' }).getAttribute('aria-current')).toBe('true');
  expect(screen.getByRole('button', { name: 'Assignment Board' }).getAttribute('aria-current')).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: 'Assignment Board' }));

  expect(screen.getByRole('button', { name: 'Assignment Board' }).getAttribute('aria-current')).toBe('true');
  expect(screen.getByRole('button', { name: 'Overview' }).getAttribute('aria-current')).toBeNull();
});

it('shows a platform owner no compliance center link; a gym admin finds it on Gym Office now (AS10-2b)', async () => {
  const fetchMock = jest.fn(async () => jsonResponse({ ok: true, capabilities: [] }));

  await renderAsPlatformOwner(fetchMock);
  expect(screen.queryByRole('link', { name: /compliance/i })).toBeNull();

  // The gym admin's link moved to Gym Office (app/admin/people/officeLauncher.test.tsx), which a
  // platform owner is not shown.
  jest.clearAllMocks();
  await renderPage(fetchMock, 'organization_admin');
  expect(screen.queryAllByRole('link', { name: /compliance/i })).toHaveLength(0);
});

/*
 * AS10-2b (lane AS-10; app scrub OFF-05; plan #2018 Q4 A, Q19 A). The header's launcher moved to
 * Gym Office: grouped by the admin's job sections, then Video Analysis, Drill Library, Waivers &
 * Consent and System in one row (they sit in no section). Gym Setup was already linked from Gym
 * Office's header (AS10-1), so it is not repeated there. Gym Office (the way back) and Export JSON
 * (this page's own export) stay.
 */
it('the header no longer launches the office pages that moved to Gym Office', async () => {
  const fetchMock = jest.fn(async () => jsonResponse({ ok: true, capabilities: [] }));
  await renderPage(fetchMock, 'organization_admin');
  await screen.findByRole('heading', { name: 'Capabilities' });

  for (const href of [
    '/admin/setup', '/admin/athletes', '/admin/export', '/admin/import', '/admin/gear', '/admin/customize', '/operations',
    '/admin/compliance-center', '/coach/video-analysis', '/coach/drills', '/admin/consent', '/admin/system',
  ]) {
    expect(document.querySelectorAll(`a[href="${href}"]`)).toHaveLength(0);
  }
  expect(document.querySelectorAll('a[href="/admin/people"]')).toHaveLength(1);
  expect(screen.getByRole('button', { name: 'EXPORT JSON' })).toBeTruthy();
});

// The plan named a kept label that did not say its page's title (OFF-15; admin:1473 on c27c581c):
// PEOPLE opens Gym Office. (CONSENT, :1554, moved to Gym Office under Q19 A, worded by its door.)
it('the kept Gym Office link says the title of the page it opens', async () => {
  const fetchMock = jest.fn(async () => jsonResponse({ ok: true, capabilities: [] }));
  await renderPage(fetchMock, 'organization_admin');
  await screen.findByRole('heading', { name: 'Capabilities' });
  expect(document.querySelector('a[href="/admin/people"]')?.textContent?.trim()).toBe('Gym Office');
});

// R2-F-004: /admin/organizations admits the platform owner only, so an
// organization admin shown either provisioning link was sent to a refusal.
it.each(['organization_admin', 'admin'] as const)(
  'shows %s no link to organization provisioning',
  async (role) => {
    const fetchMock = jest.fn(async () => jsonResponse({ ok: true, capabilities: [] }));
    await renderPage(fetchMock, role);
    const provisioning = screen
      .queryAllByRole('link')
      .filter((link) => link.getAttribute('href') === '/admin/organizations');
    expect(provisioning).toHaveLength(0);
  },
);

it('keeps the Get Your Gym Online link for a platform owner', async () => {
  const fetchMock = jest.fn(async () => jsonResponse({ ok: true, capabilities: [] }));
  await renderAsPlatformOwner(fetchMock);
  expect(screen.getByRole('link', { name: /get your gym online/i }).getAttribute('href'))
    .toBe('/admin/organizations');
});

/**
 * THE SESSION LOG IS AN OFFICE RECORD, IN AN OFFICE HAND.
 *
 * "Show what changed this session" used to print `[{timestamp}] {action} -
 * {detail}` in font-mono on a dark slab, newest first -- the same shape the
 * After Hours event feed prints, inside .room--office. ROOM-PURPOSE-DNA names
 * night telemetry as forbidden chrome in the front office. The record it keeps
 * is genuinely the office's own, so the record stays and the hand changes:
 * .ledger, which ppbf.css defines as "a ruled paper record ... because every
 * row is auditable".
 *
 * The eyebrow above it is here for the same reason: it read "PPBF ADMIN
 * AUTHORITY CONSOLE", and "console" is the word the night room uses for itself.
 */
describe('the office writes its own record in its own hand', () => {
  /** The new look opens with it unfolded; the old one is asked. */
  function unfoldTheLog() {
    const folded = screen.queryByRole('button', { name: /Show what changed this session/i });
    if (folded) fireEvent.click(folded);
  }

  async function openTheLog() {
    const fetchMock = jest.fn(async (url: string) => {
      if (String(url).includes('/api/pilot/admin/capabilities')) {
        return jsonResponse({ ok: true, capabilities: [] });
      }
      return jsonResponse({ ok: true });
    });
    await renderPage(fetchMock);
    // Any tracked action writes a row; a filter change is the cheapest.
    fireEvent.click(await screen.findByRole('button', { name: 'Assignment Board' }));
    unfoldTheLog();
  }

  it('prints the session log as a ruled ledger, not a bracketed mono line', async () => {
    await openTheLog();

    const caption = await screen.findByText('This session');
    const table = caption.closest('table');
    expect(table).not.toBeNull();
    expect(table?.className).toContain('ledger');
    expect(table?.parentElement?.className).toContain('mat-paper');
    expect(screen.getByRole('columnheader', { name: 'Time' })).toBeTruthy();
    expect(screen.getByRole('columnheader', { name: 'What changed' })).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/\[\d{1,2}:\d{2}/);
  });

  it('keeps the clerk-voiced empty state it already had', async () => {
    const fetchMock = jest.fn(async (url: string) => {
      if (String(url).includes('/api/pilot/admin/capabilities')) {
        return jsonResponse({ ok: true, capabilities: [] });
      }
      return jsonResponse({ ok: true });
    });
    await renderPage(fetchMock);

    await screen.findByRole('button', { name: /what changed this session/i });
    unfoldTheLog();
    expect(screen.getByText('Nothing logged yet')).toBeTruthy();
  });

  it('does not call the desk a console', async () => {
    const fetchMock = jest.fn(async (url: string) => {
      if (String(url).includes('/api/pilot/admin/capabilities')) {
        return jsonResponse({ ok: true, capabilities: [] });
      }
      return jsonResponse({ ok: true });
    });
    await renderPage(fetchMock);

    await screen.findByRole('heading', { name: 'Capabilities' });
    expect(screen.queryByText(/authority console/i)).toBeNull();
    expect(screen.getByText('PPBF ADMIN DESK').className).toContain('t-eyebrow');
  });
});

// Lane AS-10, PR AS10-4 (app scrub OFF-13; Overwatch Q8 A): Who Trains On What
// moved to Athlete Records. Its own tests moved with it
// (components/trackAssignmentControl.test.tsx).
it('the Capabilities overview no longer carries Who Trains On What, and asks for no tracks or roster', async () => {
  const fetchMock = jest.fn(async () => jsonResponse({ ok: true, capabilities: [] }));
  await renderPage(fetchMock, 'organization_admin');
  await screen.findByRole('heading', { name: 'SHADOW Chat' });

  expect(screen.queryByRole('heading', { name: 'Who Trains On What' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Save tracks' })).toBeNull();
  expect(callsTo(fetchMock, '/api/pilot/admin/track-assignments', 'GET')).toHaveLength(0);
  expect(callsTo(fetchMock, '/api/pilot/athletes/list', 'GET')).toHaveLength(0);
});
