/**
 * @jest-environment jsdom
 */

/**
 * MEM-1: "What SHADOW remembers about you", with Forget and Replace.
 *
 * The ways this section could lie, each pinned below: a list that could not
 * be read shown as "nothing remembered"; a row removed from the screen when
 * the server refused to forget it; a replace sent with nothing in it; or the
 * server's answer (which says a replaced value is kept but not used) swapped
 * for a friendlier sentence of the screen's own.
 */

import '@testing-library/jest-dom';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

import ShadowRememberedFacts from './ShadowRememberedFacts';
import {
  correctRememberedFact,
  fetchOwnRememberedFacts,
  ShadowMemoryRequestError,
  type RememberedFactView,
} from '@/client/shadowMemory';

jest.mock('@/client/shadowMemory', () => {
  const actual = jest.requireActual('@/client/shadowMemory');
  return {
    ...actual,
    fetchOwnRememberedFacts: jest.fn(),
    correctRememberedFact: jest.fn(),
  };
});

const mockFetch = fetchOwnRememberedFacts as jest.MockedFunction<typeof fetchOwnRememberedFacts>;
const mockCorrect = correctRememberedFact as jest.MockedFunction<typeof correctRememberedFact>;

const topicFact: RememberedFactView = {
  key: 'engaged_topic_recovery',
  value: 'true',
  support: 'repeated',
  firstObservedAt: '2026-11-01T10:00:00.000Z',
  updatedAt: '2026-11-20T10:00:00.000Z',
};
const followUpFact: RememberedFactView = {
  key: 'asks_follow_up_questions',
  value: 'true',
  support: 'single observation',
  firstObservedAt: null,
  updatedAt: '2026-11-21T10:00:00.000Z',
};

beforeEach(() => {
  jest.clearAllMocks();
});

async function renderSection(): Promise<void> {
  await act(async () => {
    render(<ShadowRememberedFacts />);
  });
}

test('lists each remembered fact in words, with how often it was seen', async () => {
  mockFetch.mockResolvedValueOnce([topicFact, followUpFact]);
  await renderSection();

  expect(screen.getByRole('heading', { name: 'What SHADOW remembers about you' })).toBeInTheDocument();
  expect(screen.getByText('You engaged with answers about recovery.')).toBeInTheDocument();
  expect(screen.getByText('You ask follow-up questions.')).toBeInTheDocument();
  expect(screen.getByText(/Seen a few times/)).toBeInTheDocument();
  expect(screen.getByText(/Seen once/)).toBeInTheDocument();
  // The raw stored key is not the words a person reads.
  expect(screen.queryByText(/engaged_topic_recovery/)).not.toBeInTheDocument();
});

test('an empty list says nothing is remembered', async () => {
  mockFetch.mockResolvedValueOnce([]);
  await renderSection();

  expect(screen.getByText('SHADOW has not remembered anything about you.')).toBeInTheDocument();
});

test('a failed read never says nothing is remembered, and can be tried again', async () => {
  mockFetch.mockRejectedValueOnce(new ShadowMemoryRequestError(500, 'SHADOW could not read what it remembers.'));
  await renderSection();

  expect(screen.getByText('What SHADOW remembers could not be read.')).toBeInTheDocument();
  expect(screen.queryByText('SHADOW has not remembered anything about you.')).not.toBeInTheDocument();

  mockFetch.mockResolvedValueOnce([topicFact]);
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  });
  expect(screen.getByText('You engaged with answers about recovery.')).toBeInTheDocument();
});

test('Forget sends that fact\'s key, removes the row and shows the server\'s answer', async () => {
  mockFetch.mockResolvedValueOnce([topicFact, followUpFact]);
  mockCorrect.mockResolvedValueOnce({ factRemoved: true, message: 'SHADOW no longer remembers this.' });
  await renderSection();

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Forget: You engaged with answers about recovery.' }));
  });

  expect(mockCorrect).toHaveBeenCalledWith(
    expect.any(String),
    { factKey: 'engaged_topic_recovery', action: 'forget' },
  );
  expect(screen.queryByText('You engaged with answers about recovery.')).not.toBeInTheDocument();
  expect(screen.getByText('You ask follow-up questions.')).toBeInTheDocument();
  expect(screen.getByRole('status')).toHaveTextContent('SHADOW no longer remembers this.');
});

test('a refused Forget keeps the row and says why in words', async () => {
  mockFetch.mockResolvedValueOnce([topicFact]);
  mockCorrect.mockRejectedValueOnce(new ShadowMemoryRequestError(
    403,
    'SHADOW could not change what it remembers.',
    'Forbidden: board role cannot access account-level SHADOW memory',
  ));
  await renderSection();

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Forget: You engaged with answers about recovery.' }));
  });

  expect(screen.getByText('You engaged with answers about recovery.')).toBeInTheDocument();
  expect(screen.getByText(/Your account cannot do this here\./)).toBeInTheDocument();
  expect(screen.queryByText(/Forbidden/)).not.toBeInTheDocument();
});

test('Replace sends the typed value, refuses an empty one, and shows the server\'s answer', async () => {
  mockFetch.mockResolvedValueOnce([topicFact]);
  const answer = 'SHADOW no longer remembers the old value. Your correction is saved with your request; SHADOW does not use it in answers.';
  mockCorrect.mockResolvedValueOnce({ factRemoved: true, message: answer });
  await renderSection();

  fireEvent.click(screen.getByRole('button', { name: 'Replace: You engaged with answers about recovery.' }));
  const box = screen.getByLabelText('What should SHADOW have instead?');
  const save = screen.getByRole('button', { name: 'Save' });

  expect(save).toBeDisabled();
  fireEvent.change(box, { target: { value: '   ' } });
  expect(save).toBeDisabled();

  fireEvent.change(box, { target: { value: 'I only like recovery answers before fights' } });
  expect(save).toBeEnabled();
  await act(async () => {
    fireEvent.click(save);
  });

  expect(mockCorrect).toHaveBeenCalledWith(expect.any(String), {
    factKey: 'engaged_topic_recovery',
    action: 'replace',
    correctedValue: 'I only like recovery answers before fights',
  });
  await waitFor(() => {
    expect(screen.queryByText('You engaged with answers about recovery.')).not.toBeInTheDocument();
  });
  expect(screen.getByRole('status')).toHaveTextContent(answer);
});

test('Cancel closes the replace box and sends nothing', async () => {
  mockFetch.mockResolvedValueOnce([topicFact]);
  await renderSection();

  fireEvent.click(screen.getByRole('button', { name: 'Replace: You engaged with answers about recovery.' }));
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

  expect(screen.queryByLabelText('What should SHADOW have instead?')).not.toBeInTheDocument();
  expect(mockCorrect).not.toHaveBeenCalled();
});
