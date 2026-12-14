/**
 * @jest-environment jsdom
 */

/**
 * MEM-1: "SHADOW's remembered facts about you", with Forget and Replace.
 *
 * The ways this section could lie, each pinned below: a list that could not
 * be read shown as empty; a row removed from the screen when the server
 * refused to forget it; a correction whose answer never came shown as done,
 * as refused, or as failed when the list read again says it landed; a replace
 * box that promises SHADOW will use what is typed (the server keeps it and
 * does not); a replace sent with nothing in it; one row's answer closing
 * another row's open box; a stale read landing over a newer one; or the
 * server's answer swapped for a friendlier sentence of the screen's own.
 */

import { StrictMode } from 'react';
import '@testing-library/jest-dom';
import { act, fireEvent, render, screen, within } from '@testing-library/react';

import ShadowRememberedFacts from './ShadowRememberedFacts';
import {
  correctRememberedFact,
  fetchOwnRememberedFacts,
  ShadowMemoryRequestError,
  type RememberedFactView,
} from '@/client/shadowMemory';
import { NOT_SURE } from '@/src/lib/serverRefusalWords';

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

const HEADING = 'SHADOW\'s remembered facts about you';
const EMPTY = 'This list is empty.';
const UNREADABLE = 'SHADOW\'s remembered facts could not be read.';
const REPLACE_LABEL = 'What is right instead?';
const REPLACE_HINT = 'Saved with your request. SHADOW does not use it in answers.';
const CHECKING = 'Checking SHADOW\'s remembered facts…';
const TOPIC_WORDS = 'Your feedback on answers filed under “recovery” was positive.';
const FOLLOW_UP_WORDS = 'You asked follow-up questions.';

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

/** The section's own announcement: always on screen, read out when it changes. */
function notice(): HTMLElement {
  const region = screen.getByTestId('shadow-memory-notice');
  expect(region).toHaveAttribute('aria-live', 'polite');
  return region;
}

function rowOf(words: string): HTMLElement {
  const row = screen.getByText(words).closest('li');
  if (!row) throw new Error(`no row for ${words}`);
  return row;
}

test('lists each fact in words, with how many times it was counted', async () => {
  mockFetch.mockResolvedValueOnce([topicFact, followUpFact]);
  await renderSection();

  expect(screen.getByRole('heading', { name: HEADING })).toBeInTheDocument();
  expect(within(rowOf(TOPIC_WORDS)).getByText('Counted 2 to 4 times')).toBeInTheDocument();
  expect(within(rowOf(FOLLOW_UP_WORDS)).getByText('Counted at least once')).toBeInTheDocument();
  // The raw stored key is not the words a person reads.
  expect(screen.queryByText(/engaged_topic_recovery/)).not.toBeInTheDocument();
});

test('an empty list says the list is empty, not that SHADOW keeps nothing', async () => {
  mockFetch.mockResolvedValueOnce([]);
  await renderSection();

  expect(screen.getByText(EMPTY)).toBeInTheDocument();
});

test('a failed read never says the list is empty, and can be tried again', async () => {
  mockFetch.mockRejectedValueOnce(new ShadowMemoryRequestError(500, 'SHADOW could not read what it remembers.'));
  await renderSection();

  expect(screen.getByText(UNREADABLE)).toBeInTheDocument();
  expect(screen.queryByText(EMPTY)).not.toBeInTheDocument();

  // A second failure must be a change in the live region, or a screen reader
  // hears nothing: Checking replaces the failed read's words while it runs.
  let failAgain: (error: Error) => void = () => {};
  mockFetch.mockReturnValueOnce(new Promise((_, reject) => { failAgain = reject; }));
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  const region = screen.getByText(CHECKING).closest('[aria-live="polite"]');
  expect(region).not.toBeNull();
  expect(region).not.toHaveTextContent(UNREADABLE);
  expect(screen.getByRole('heading', { name: HEADING })).toHaveFocus();

  await act(async () => {
    failAgain(new ShadowMemoryRequestError(500, 'SHADOW could not read what it remembers.'));
  });
  expect(region).toHaveTextContent(UNREADABLE);
  expect(region).not.toHaveTextContent(CHECKING);

  mockFetch.mockResolvedValueOnce([]);
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  });
  expect(screen.getByText(EMPTY).closest('[aria-live="polite"]')).not.toBeNull();
  expect(screen.getByRole('heading', { name: HEADING })).toHaveFocus();
});

test('a read still in flight when the section goes away is dropped, never shown over a newer one', async () => {
  // StrictMode mounts, unmounts and mounts again: the first read is aborted and
  // answers last, with a list the newer read has already replaced.
  let answerFirst: (facts: RememberedFactView[]) => void = () => {};
  mockFetch.mockReturnValueOnce(new Promise((resolve) => { answerFirst = resolve; }));
  mockFetch.mockResolvedValueOnce([followUpFact]);
  await act(async () => {
    render(<StrictMode><ShadowRememberedFacts /></StrictMode>);
  });
  expect(mockFetch).toHaveBeenCalledTimes(2);
  expect((mockFetch.mock.calls[0][1] as AbortSignal).aborted).toBe(true);

  await act(async () => {
    answerFirst([topicFact]);
  });
  expect(screen.getByText(FOLLOW_UP_WORDS)).toBeInTheDocument();
  expect(screen.queryByText(TOPIC_WORDS)).not.toBeInTheDocument();
});

test('a refused read says why in words, never the server\'s code', async () => {
  mockFetch.mockRejectedValueOnce(
    new ShadowMemoryRequestError(401, 'SHADOW could not read what it remembers.', 'Unauthorized'),
  );
  await renderSection();

  expect(screen.getByText(UNREADABLE)).toBeInTheDocument();
  expect(screen.getByText('Your sign-in has expired. Sign in again, then try again.')).toBeInTheDocument();
  expect(screen.queryByText(/Unauthorized/)).not.toBeInTheDocument();
});

test('Forget sends that fact\'s key, removes the row and shows the server\'s answer', async () => {
  mockFetch.mockResolvedValueOnce([topicFact, followUpFact]);
  mockCorrect.mockResolvedValueOnce({ factRemoved: true, message: 'SHADOW no longer remembers this.' });
  await renderSection();

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: `Forget: ${TOPIC_WORDS}` }));
  });

  expect(mockCorrect).toHaveBeenCalledWith(
    expect.any(String),
    { factKey: 'engaged_topic_recovery', action: 'forget' },
  );
  expect(screen.queryByText(TOPIC_WORDS)).not.toBeInTheDocument();
  expect(screen.getByText(FOLLOW_UP_WORDS)).toBeInTheDocument();
  expect(notice().textContent).toBe('SHADOW no longer remembers this.');
  expect(screen.getByRole('heading', { name: HEADING })).toHaveFocus();
});

test('a Forget the server found nothing for shows the server\'s answer and drops the row', async () => {
  mockFetch.mockResolvedValueOnce([topicFact]);
  const answer = 'SHADOW had nothing remembered under that name, so nothing was removed.';
  mockCorrect.mockResolvedValueOnce({ factRemoved: false, message: answer });
  await renderSection();

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: `Forget: ${TOPIC_WORDS}` }));
  });

  expect(notice().textContent).toBe(answer);
  expect(screen.queryByText(TOPIC_WORDS)).not.toBeInTheDocument();
});

test('a Forget in flight says so on its own row and holds every other correction', async () => {
  mockFetch.mockResolvedValueOnce([topicFact, followUpFact]);
  let finish: (value: { factRemoved: boolean; message: string }) => void = () => {};
  mockCorrect.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
  await renderSection();

  fireEvent.click(screen.getByRole('button', { name: `Forget: ${TOPIC_WORDS}` }));

  expect(within(rowOf(TOPIC_WORDS)).getByRole('button', { name: `Forget: ${TOPIC_WORDS}` }))
    .toHaveTextContent('Forgetting…');
  expect(screen.getByRole('button', { name: `Forget: ${FOLLOW_UP_WORDS}` })).toBeDisabled();
  expect(screen.getByRole('button', { name: `Replace: ${FOLLOW_UP_WORDS}` })).toBeDisabled();

  await act(async () => {
    finish({ factRemoved: true, message: 'SHADOW no longer remembers this.' });
  });
  expect(screen.getByRole('button', { name: `Forget: ${FOLLOW_UP_WORDS}` })).toBeEnabled();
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
    fireEvent.click(screen.getByRole('button', { name: `Forget: ${TOPIC_WORDS}` }));
  });

  // refusalWords keeps the server's reason once its code word is gone.
  const said = within(rowOf(TOPIC_WORDS))
    .getByText('Your account cannot do this here. Board role cannot access account-level SHADOW memory.');
  expect(said.closest('[aria-live="polite"]')).not.toBeNull();
  expect(screen.queryByText(/Forbidden/)).not.toBeInTheDocument();
  expect(mockFetch).toHaveBeenCalledTimes(1);
});

test('a Forget whose answer never came reads the list again and says what it found', async () => {
  mockFetch.mockResolvedValueOnce([topicFact, followUpFact]);
  mockCorrect.mockRejectedValueOnce(new TypeError('Failed to fetch'));
  // The second read shows what the server now holds: the forget had landed.
  mockFetch.mockResolvedValueOnce([followUpFact]);
  await renderSection();

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: `Forget: ${TOPIC_WORDS}` }));
  });

  expect(mockFetch).toHaveBeenCalledTimes(2);
  expect(notice().textContent).toBe(`Checked again. No longer in the list: ${TOPIC_WORDS}`);
  expect(screen.queryByText(TOPIC_WORDS)).not.toBeInTheDocument();
  expect(screen.getByText(FOLLOW_UP_WORDS)).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: HEADING })).toHaveFocus();
});

test('an unknown outcome whose second read also fails says the screen is not sure, and never shows the list as empty', async () => {
  mockFetch.mockResolvedValueOnce([topicFact]);
  mockCorrect.mockRejectedValueOnce(new TypeError('Failed to fetch'));
  mockFetch.mockRejectedValueOnce(new TypeError('Failed to fetch'));
  await renderSection();

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: `Forget: ${TOPIC_WORDS}` }));
  });

  expect(notice().textContent).toBe(NOT_SURE);
  expect(screen.getByText(UNREADABLE)).toBeInTheDocument();
  expect(screen.queryByText(EMPTY)).not.toBeInTheDocument();
  expect(screen.getByRole('heading', { name: HEADING })).toHaveFocus();
});

test('while the list is read again, it stays on screen and every correction is held', async () => {
  mockFetch.mockResolvedValueOnce([topicFact, followUpFact]);
  mockCorrect.mockRejectedValueOnce(new TypeError('Failed to fetch'));
  let answerSecond: (facts: RememberedFactView[]) => void = () => {};
  mockFetch.mockReturnValueOnce(new Promise((resolve) => { answerSecond = resolve; }));
  await renderSection();

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: `Forget: ${TOPIC_WORDS}` }));
  });

  expect(screen.getByText(FOLLOW_UP_WORDS)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: `Forget: ${FOLLOW_UP_WORDS}` })).toBeDisabled();
  expect(screen.getByRole('button', { name: `Replace: ${FOLLOW_UP_WORDS}` })).toBeDisabled();

  await act(async () => {
    answerSecond([followUpFact]);
  });
  expect(screen.getByRole('button', { name: `Forget: ${FOLLOW_UP_WORDS}` })).toBeEnabled();
});

test('a server failure on Forget reads the list again too, and never says "refused"', async () => {
  mockFetch.mockResolvedValueOnce([topicFact]);
  mockCorrect.mockRejectedValueOnce(
    new ShadowMemoryRequestError(500, 'SHADOW could not change what it remembers.', 'Internal server error'),
  );
  mockFetch.mockResolvedValueOnce([topicFact]);
  await renderSection();

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: `Forget: ${TOPIC_WORDS}` }));
  });

  expect(mockFetch).toHaveBeenCalledTimes(2);
  expect(notice().textContent).toBe(`Checked again. Still in the list: ${TOPIC_WORDS}`);
  expect(screen.getByText(TOPIC_WORDS)).toBeInTheDocument();
  expect(screen.queryByText('That did not go through. Nothing was changed. Try again.')).not.toBeInTheDocument();
});

test('Replace sends the trimmed value, refuses an empty one, and shows the server\'s answer', async () => {
  mockFetch.mockResolvedValueOnce([topicFact]);
  const answer = 'SHADOW no longer remembers the old value. Your correction is saved with your request; SHADOW does not use it in answers.';
  mockCorrect.mockResolvedValueOnce({ factRemoved: true, message: answer });
  await renderSection();

  fireEvent.click(screen.getByRole('button', { name: `Replace: ${TOPIC_WORDS}` }));
  const box = screen.getByLabelText(REPLACE_LABEL);
  const save = screen.getByRole('button', { name: 'Save' });

  expect(box).toHaveFocus();
  expect(box).toHaveClass('input--kiosk');
  // Said before Save, in the server's words: the typed value is kept, not used.
  expect(box).toHaveAccessibleDescription(REPLACE_HINT);
  expect(save).toBeDisabled();
  fireEvent.change(box, { target: { value: '   ' } });
  expect(save).toBeDisabled();

  fireEvent.change(box, { target: { value: '  only before fights  ' } });
  expect(save).toBeEnabled();
  await act(async () => {
    fireEvent.click(save);
  });

  expect(mockCorrect).toHaveBeenCalledWith(expect.any(String), {
    factKey: 'engaged_topic_recovery',
    action: 'replace',
    correctedValue: 'only before fights',
  });
  expect(screen.queryByText(TOPIC_WORDS)).not.toBeInTheDocument();
  expect(notice().textContent).toBe(answer);
});

test('another row\'s answer leaves an open replace box and its words alone, and holds its Save', async () => {
  mockFetch.mockResolvedValueOnce([topicFact, followUpFact]);
  let finish: (value: { factRemoved: boolean; message: string }) => void = () => {};
  mockCorrect.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
  await renderSection();

  fireEvent.click(screen.getByRole('button', { name: `Replace: ${TOPIC_WORDS}` }));
  fireEvent.change(screen.getByLabelText(REPLACE_LABEL), { target: { value: 'half typed' } });
  fireEvent.click(screen.getByRole('button', { name: `Forget: ${FOLLOW_UP_WORDS}` }));

  expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();

  await act(async () => {
    finish({ factRemoved: true, message: 'SHADOW no longer remembers this.' });
  });

  expect(screen.queryByText(FOLLOW_UP_WORDS)).not.toBeInTheDocument();
  expect(screen.getByLabelText(REPLACE_LABEL)).toHaveValue('half typed');
  expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
});

test('Cancel closes the replace box, sends nothing and returns to that row\'s Replace', async () => {
  mockFetch.mockResolvedValueOnce([topicFact]);
  await renderSection();

  fireEvent.click(screen.getByRole('button', { name: `Replace: ${TOPIC_WORDS}` }));
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

  expect(screen.queryByLabelText(REPLACE_LABEL)).not.toBeInTheDocument();
  expect(mockCorrect).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: `Replace: ${TOPIC_WORDS}` })).toHaveFocus();
});
