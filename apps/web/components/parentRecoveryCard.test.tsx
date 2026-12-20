/**
 * @jest-environment jsdom
 */

// NUTRI-1 PR 11b (docs/current/NUTRI1_PR11_PLAN.md point 7): the parent's read-only recovery card. It shows what the
// child saved as stored, with the athlete's own words for the numbers; "Not reported" for a blank; no card at all for
// nothing to show or a read that is not this parent's; a plain line when the read failed; no control that writes; and
// a late answer for another child is never drawn.

import '@testing-library/jest-dom';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';

import { RECOVERY_PARENT_CARD_LINE } from '@/src/shared/recoverySeenByLines';
import ParentRecoveryCard, { NO_DATE_OF_BIRTH_LINE } from './ParentRecoveryCard';

const fetchMock = jest.fn();

beforeEach(() => {
  fetchMock.mockReset();
  (global as unknown as { fetch: typeof fetchMock }).fetch = fetchMock;
});
afterEach(cleanup);

function answerWith(status: number, body: unknown) {
  return Promise.resolve({ ok: status >= 200 && status < 300, status, json: async () => body } as Response);
}

const RECOVERY = {
  recovery: {
    check_ins: [
      { day: '2026-12-20', sleep_opportunity_hours: 8.5, fatigue: 3 },
      { day: '2026-12-19', sleep_opportunity_hours: null, fatigue: null },
    ],
    session_logs: [
      { session_date: '2026-12-20', session_quality: 4, first_technical_failure: 'my jab dropped', next_training_adjustment: null },
    ],
  },
};

describe('ParentRecoveryCard', () => {
  it('shows what was stored, in the athlete\'s own words, with "Not reported" for a blank and the read-only line', async () => {
    fetchMock.mockReturnValue(answerWith(200, RECOVERY));
    render(<ParentRecoveryCard athleteId="child-1" />);
    await screen.findByTestId('parent-recovery');
    expect(fetchMock.mock.calls[0][0]).toContain('/api/pilot/parent/athlete-recovery?athlete_id=child-1');
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: 'GET', credentials: 'include' });
    const card = screen.getByTestId('parent-recovery');
    expect(card).toHaveTextContent(RECOVERY_PARENT_CARD_LINE);
    expect(card).toHaveTextContent('8.5 hours set aside; tiredness 3 of 5, Tired');
    expect(card).toHaveTextContent('Not reported; tiredness Not reported');
    expect(card).toHaveTextContent('technique 4 of 5, Solid');
    expect(card).toHaveTextContent('my jab dropped');
    // The blank after-training answer reads "Not reported", never an empty gap.
    expect(card.querySelector('[data-parent-recovery-logs]')).toHaveTextContent('Not reported');
  });

  it('a child with no date of birth on file: the card says so and to ask the gym, shows no answers, and is not an empty card', async () => {
    fetchMock.mockReturnValue(answerWith(200, { recovery: null, withheld: 'no_date_of_birth' }));
    render(<ParentRecoveryCard athleteId="child-1" />);
    const card = await screen.findByTestId('parent-recovery');
    expect(card).toHaveTextContent(NO_DATE_OF_BIRTH_LINE);
    expect(card).toHaveTextContent(/no date of birth on file/);
    expect(card).toHaveTextContent(/ask the gym to add it/);
    expect(card.querySelector('[data-parent-recovery-check-ins], [data-parent-recovery-logs]')).toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent(NO_DATE_OF_BIRTH_LINE);
  });

  it('an unknown withheld reason is not "no date of birth": it draws nothing, as for no data', async () => {
    fetchMock.mockReturnValue(answerWith(200, { recovery: null, withheld: 'something_else' }));
    const { container } = render(<ParentRecoveryCard athleteId="child-1" />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await act(async () => { await Promise.resolve(); });
    expect(container.querySelector('[data-testid="parent-recovery"]')).toBeNull();
  });

  it('draws nothing for no data, an adult child (null) and a read that is not this parent\'s (403)', async () => {
    for (const reply of [answerWith(200, { recovery: null }), answerWith(200, { recovery: { check_ins: [], session_logs: [] } }), answerWith(403, {})]) {
      fetchMock.mockReset();
      fetchMock.mockReturnValue(reply);
      const view = render(<ParentRecoveryCard athleteId="child-1" />);
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
      await act(async () => { await Promise.resolve(); });
      expect(screen.queryByTestId('parent-recovery')).toBeNull();
      view.unmount();
    }
  });

  it('says plainly that it could not be read, for a server error, a network error and a body that is not the route\'s', async () => {
    for (const reply of [answerWith(500, {}), Promise.reject(new Error('offline')), answerWith(200, { unexpected: true })]) {
      fetchMock.mockReset();
      fetchMock.mockReturnValue(reply);
      const view = render(<ParentRecoveryCard athleteId="child-1" />);
      await screen.findByText(/could not be read just now/);
      expect(screen.getByTestId('parent-recovery')).toBeInTheDocument();
      view.unmount();
    }
  });

  it('draws two sessions logged on the same date as two rows, without a duplicate-key warning', async () => {
    const errors = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    fetchMock.mockReturnValue(answerWith(200, {
      recovery: {
        check_ins: [],
        session_logs: [
          { session_date: '2026-12-20', session_quality: 5, first_technical_failure: 'first session', next_training_adjustment: null },
          { session_date: '2026-12-20', session_quality: 2, first_technical_failure: 'second session', next_training_adjustment: null },
        ],
      },
    }));
    render(<ParentRecoveryCard athleteId="child-1" />);
    const card = await screen.findByTestId('parent-recovery');
    expect(card.querySelectorAll('[data-parent-recovery-logs] li')).toHaveLength(2);
    expect(card).toHaveTextContent('first session');
    expect(card).toHaveTextContent('second session');
    expect(errors.mock.calls.filter((call) => String(call[0]).includes('same key'))).toEqual([]);
    errors.mockRestore();
  });

  it('has no control that writes: no button, link, input or form', async () => {
    fetchMock.mockReturnValue(answerWith(200, RECOVERY));
    render(<ParentRecoveryCard athleteId="child-1" />);
    const card = await screen.findByTestId('parent-recovery');
    expect(card.querySelectorAll('button, a, input, textarea, select, form')).toHaveLength(0);
  });

  it('never draws a late answer for another child', async () => {
    let resolveFirst: (value: Response) => void = () => undefined;
    fetchMock
      .mockReturnValueOnce(new Promise<Response>((resolve) => { resolveFirst = resolve; }))
      .mockReturnValueOnce(answerWith(200, { recovery: null }));
    const view = render(<ParentRecoveryCard athleteId="child-1" />);
    view.rerender(<ParentRecoveryCard athleteId="child-2" />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    await act(async () => {
      resolveFirst({ ok: true, status: 200, json: async () => RECOVERY } as Response);
      await Promise.resolve();
    });
    expect(screen.queryByTestId('parent-recovery')).toBeNull();
  });

  it('shows nothing it should not: no colour, score, total or heading that judges', async () => {
    fetchMock.mockReturnValue(answerWith(200, RECOVERY));
    render(<ParentRecoveryCard athleteId="child-1" />);
    const card = await screen.findByTestId('parent-recovery');
    expect(card.innerHTML).not.toMatch(/style=|text-(red|green|amber)|badge|average|total|score|trend/i);
  });
});
