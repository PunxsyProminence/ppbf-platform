/**
 * @jest-environment jsdom
 */

// SYS-2: the raise and advance forms on the gym's /admin/system. What these pin: each form sends the
// existing admin/local-findings route exactly what was typed (POST to raise, PATCH to advance), shows the
// server's own refusal and keeps what was typed, refreshes only after a saved answer, and asks for the
// prediction fields only for the two weight-bearing tiers.

import { fireEvent, render, screen, waitFor } from '@testing-library/react';

import { AdvanceFindingForm, RaiseFindingForm } from './LocalFindingForms';

const router = { push: jest.fn(), replace: jest.fn(), refresh: jest.fn() };
jest.mock('next/navigation', () => ({ useRouter: () => router }));

const fetchMock = jest.fn();

function reply(status: number, body: unknown) {
  fetchMock.mockResolvedValueOnce({ ok: status < 400, status, json: async () => body });
}

function sent(): { url: string; init: RequestInit; body: Record<string, unknown> } {
  const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
  return { url, init, body: JSON.parse(String(init.body)) };
}

beforeEach(() => {
  fetchMock.mockReset();
  router.refresh.mockReset();
  global.fetch = fetchMock as unknown as typeof fetch;
});

const FINDINGS = [
  { id: 'lf_1', title: 'Late guard drop', tier: 'observation' },
  { id: 'lf_2', title: 'Slow first step', tier: 'local_pattern' },
];

describe('raise a finding', () => {
  function fill() {
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: ' Late guard drop ' } });
    fireEvent.change(screen.getByLabelText('What you found'), { target: { value: 'Hands drop in round three.' } });
    fireEvent.change(screen.getByLabelText('Domain'), { target: { value: 'safety' } });
  }

  test('POSTs what was typed to the existing route, trimmed, leaving empty fields out, then refreshes', async () => {
    reply(201, { finding: {} });
    render(<RaiseFindingForm />);
    fill();
    fireEvent.click(screen.getByRole('button', { name: 'Raise finding' }));

    await screen.findByText('Finding raised at observation.');
    const { url, init, body } = sent();
    expect(url).toMatch(/\/api\/pilot\/admin\/local-findings$/);
    expect(init.method).toBe('POST');
    expect(init.credentials).toBe('include');
    expect(body).toEqual({
      title: 'Late guard drop',
      statement: 'Hands drop in round three.',
      domain: 'safety',
      originating_source: 'coach_observation',
    });
    expect(router.refresh).toHaveBeenCalledTimes(1);
  });

  test('a refusal is shown as the server wrote it, keeps what was typed, and does not refresh', async () => {
    reply(403, { error: 'Insufficient role' });
    render(<RaiseFindingForm />);
    fill();
    fireEvent.click(screen.getByRole('button', { name: 'Raise finding' }));

    expect((await screen.findByRole('alert')).textContent).toBe('Not saved. Insufficient role');
    expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe(' Late guard drop ');
    expect(router.refresh).not.toHaveBeenCalled();
  });

  test('a server that cannot be reached says so and is never shown as saved', async () => {
    fetchMock.mockRejectedValueOnce(new Error('offline'));
    render(<RaiseFindingForm />);
    fill();
    fireEvent.click(screen.getByRole('button', { name: 'Raise finding' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Not saved. The server could not be reached.');
    expect(screen.queryByRole('status')).toBeNull();
  });
});

describe('advance a finding', () => {
  test('a lighter tier sends the finding, the tier and the reason, and no prediction fields', async () => {
    reply(200, { finding: {}, history_entry: {} });
    render(<AdvanceFindingForm findings={FINDINGS} />);
    expect(screen.queryByLabelText('Outcome')).toBeNull();
    fireEvent.change(screen.getByLabelText('Finding'), { target: { value: 'lf_2' } });
    fireEvent.change(screen.getByLabelText('Why (at least 15 characters)'), { target: { value: 'Seen again by two coaches.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Change tier' }));

    await screen.findByText('Tier changed.');
    const { init, body } = sent();
    expect(init.method).toBe('PATCH');
    expect(body).toEqual({ finding_id: 'lf_2', to_tier: 'repeated_observation', rationale: 'Seen again by two coaches.' });
    expect(router.refresh).toHaveBeenCalledTimes(1);
  });

  test('a weight-bearing tier asks for the prediction and sends it as instants', async () => {
    reply(200, { finding: {}, history_entry: {} });
    render(<AdvanceFindingForm findings={FINDINGS} />);
    fireEvent.change(screen.getByLabelText('Move to tier'), { target: { value: 'local_tested' } });
    fireEvent.change(screen.getByLabelText('Why (at least 15 characters)'), { target: { value: 'The prediction held twice.' } });
    fireEvent.change(screen.getByLabelText('The prediction, as stated before it was checked'), { target: { value: 'A drill holds the hands up.' } });
    fireEvent.change(screen.getByLabelText('Prediction stated on'), { target: { value: '2026-10-01T09:00' } });
    fireEvent.change(screen.getByLabelText('Prediction checked on'), { target: { value: '2026-11-01T09:00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Change tier' }));

    await screen.findByText('Tier changed.');
    const { body } = sent();
    expect(body).toMatchObject({
      finding_id: 'lf_1',
      to_tier: 'local_tested',
      prediction_statement: 'A drill holds the hands up.',
      prediction_outcome: 'held',
    });
    expect(body.prediction_made_at).toBe(new Date('2026-10-01T09:00').toISOString());
    expect(body.prediction_checked_at).toBe(new Date('2026-11-01T09:00').toISOString());
  });

  test('the server\'s refusal of a weight-bearing tier is printed and nothing refreshes', async () => {
    reply(403, { error: 'Role not permitted for this tier' });
    render(<AdvanceFindingForm findings={FINDINGS} />);
    fireEvent.change(screen.getByLabelText('Move to tier'), { target: { value: 'local_established' } });
    fireEvent.change(screen.getByLabelText('Why (at least 15 characters)'), { target: { value: 'Reviewed by the admin.' } });
    fireEvent.change(screen.getByLabelText('The prediction, as stated before it was checked'), { target: { value: 'It holds.' } });
    fireEvent.change(screen.getByLabelText('Prediction stated on'), { target: { value: '2026-10-01T09:00' } });
    fireEvent.change(screen.getByLabelText('Prediction checked on'), { target: { value: '2026-11-01T09:00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Change tier' }));

    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('Not saved. Role not permitted for this tier'));
    expect(router.refresh).not.toHaveBeenCalled();
  });

  test('with no finding it says so and offers no form', () => {
    render(<AdvanceFindingForm findings={[]} />);
    expect(screen.getByText('There is no finding to advance yet.')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });
});
