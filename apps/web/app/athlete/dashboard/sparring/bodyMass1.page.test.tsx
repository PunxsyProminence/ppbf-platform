/**
 * @jest-environment jsdom
 */

// BODYMASS-1, 19A-F4 (OVERWATCH GO on #2725, Q1 A): a weight of 0 or below
// is refused, in the words "Enter a weight above 0.", and nothing typed is
// lost. Overwatch's check to record: a log already waiting to be sent, with a
// weight the server refuses, is not lost -- the person sees why, fixes the
// weight and sends again, and what already went through is not sent twice.

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';

import SparringTelemetryPage from './page';

jest.mock('@/components/RoleStandaloneView', () => ({
  __esModule: true,
  default: ({ children }: { readonly children: ReactNode }) => <div>{children}</div>,
}));
jest.mock('@/components/MedicalRestrictionNotice', () => ({
  __esModule: true,
  default: () => <div data-testid="medical-restriction-notice-mount" />,
}));

interface Sent { kind: string; value: unknown; contextId: string; idempotencyKey: string }

let sent: Sent[];
let refuseWeight: (value: unknown) => boolean;

function install() {
  sent = [];
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith('/api/pilot/auth/session')) {
      return {
        ok: true,
        json: async () => ({ authenticated: true, role: 'athlete', account_id: 'acct-athlete-001', athlete_id: 'athlete-001' }),
      } as Response;
    }
    if (url.includes('/api/pilot/shadow/formulas/observations?')) {
      return { ok: true, json: async () => ({ ok: true, partner_note_allowed: false, entries: [] }) } as Response;
    }
    const body = JSON.parse(String(init?.body)) as Sent;
    sent.push(body);
    if (body.kind === 'body_weight' && refuseWeight(body.value)) {
      return {
        ok: false,
        status: 400,
        json: async () => ({ ok: false, error: 'Enter a weight above 0.', code: 'BODY_MASS_AT_OR_BELOW_ZERO' }),
      } as Response;
    }
    return { ok: true, status: 200, json: async () => ({ ok: true }) } as Response;
  }) as unknown as typeof fetch;
}

async function renderPage() {
  const view = render(<SparringTelemetryPage />);
  const submit = await screen.findByRole('button', { name: 'Log This Session' });
  await waitFor(() => expect((submit as HTMLButtonElement).disabled).toBe(false));
  return view;
}

const weightBox = () => screen.getByLabelText('Your weight (kg, if you want)') as HTMLInputElement;

async function press(container: HTMLElement) {
  fireEvent.submit(container.querySelector('form') as HTMLFormElement);
  await waitFor(() => expect((screen.getByRole('button', { name: 'Log This Session' }) as HTMLButtonElement).disabled).toBe(false));
}

beforeEach(() => {
  refuseWeight = () => false;
  install();
});

afterEach(() => jest.restoreAllMocks());

test.each(['0', '-2'])('a weight of %s is refused before anything is sent, and every box stays as typed', async (typed) => {
  const { container } = await renderPage();
  fireEvent.change(weightBox(), { target: { value: typed } });
  await press(container);

  expect(await screen.findByText('Enter a weight above 0.')).toBeTruthy();
  expect(sent).toEqual([]);
  expect(weightBox().value).toBe(typed);
  expect(screen.getByText('None found')).toBeTruthy();
  expect(screen.queryByText('Last saved')).toBeNull();
});

test('a weight above 0 is sent as before', async () => {
  const { container } = await renderPage();
  fireEvent.change(weightBox(), { target: { value: '70.5' } });
  await press(container);

  await screen.findByText('Saved to your training record.');
  expect(sent.filter((body) => body.kind === 'body_weight').map((body) => body.value)).toEqual([70.5]);
});

test('a weight the server refuses is said as refused, the rest is on record, and a fixed weight finishes the same entry', async () => {
  // The server refuses this weight: a try that reached it without the page's
  // own check (the waiting log Overwatch named). Nothing else is refused.
  refuseWeight = (value) => value === 0.04;
  const { container } = await renderPage();
  fireEvent.change(weightBox(), { target: { value: '0.04' } });
  await press(container);

  const first = await screen.findByText(/The weight was not saved\. Enter a weight above 0\./);
  expect(first.textContent).toContain('Everything else is on your record.');
  expect(first.textContent).toContain('Fix the weight, or clear it, and press Log This Session again');
  expect(first.textContent).not.toMatch(/check your connection|Nothing saved/);
  expect(screen.getByText('Last saved')).toBeTruthy();
  expect(weightBox().value).toBe('0.04');

  const firstTry = [...sent];
  const contextId = firstTry[0].contextId;
  expect(firstTry.every((body) => body.contextId === contextId)).toBe(true);

  sent = [];
  fireEvent.change(weightBox(), { target: { value: '68' } });
  await press(container);

  await screen.findByText('Saved to your training record.');
  // Only the weight goes again, under the same entry and key: nothing that
  // already went through is sent twice.
  expect(sent).toEqual([expect.objectContaining({
    kind: 'body_weight',
    value: 68,
    contextId,
    idempotencyKey: `${contextId}-body_weight`,
  })]);
});

test('after a refused weight, clearing it finishes the entry without a weight', async () => {
  refuseWeight = () => true;
  const { container } = await renderPage();
  fireEvent.change(weightBox(), { target: { value: '3' } });
  await press(container);
  await screen.findByText(/The weight was not saved\./);

  sent = [];
  fireEvent.change(weightBox(), { target: { value: '' } });
  await press(container);

  await screen.findByText('Saved to your training record.');
  expect(sent).toEqual([]);
});

test('a refused weight still says what the numbers that went through raised', async () => {
  refuseWeight = () => true;
  const fetchBefore = global.fetch as jest.Mock;
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const answer = await fetchBefore(input, init);
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Sent) : null;
    if (body && body.kind !== 'body_weight' && answer.ok) {
      return { ok: true, status: 200, json: async () => ({ ok: true, calculation: { failed: true } }) } as Response;
    }
    return answer;
  }) as unknown as typeof fetch;
  const { container } = await renderPage();
  fireEvent.change(weightBox(), { target: { value: '3' } });
  await press(container);

  const line = await screen.findByText(/The weight was not saved\./);
  expect(line.textContent).toContain('the results from them were not worked out this time.');
});
