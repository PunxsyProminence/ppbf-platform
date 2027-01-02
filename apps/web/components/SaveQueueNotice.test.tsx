/**
 * @jest-environment jsdom
 */

import '@testing-library/jest-dom';
import { act, fireEvent, render, screen, within } from '@testing-library/react';

import SaveQueueNotice, { FAILED_WORDS, UNKNOWN_WORDS, WAITING_WORDS, checkingWords, maybeSavedWords, notSentWords } from './SaveQueueNotice';
import { clearRoleSession, createPersistentRoleSession } from '@/components/roleSession';
import { RESEND_MS, keepSave, prepareSaveQueue, resetSaveQueueForTests, saveQueueAccountConfirmed, saveQueueGeneration, sayOnPage, type FailedSave, type KeptSave } from '@/src/lib/saveQueue';

// What a page that keeps saves shows about them (W4 item 7). The queue's own rules are proven in
// src/lib/saveQueue.test.ts; this file proves the words reach the screen, in the roles a reader
// hears, and go when the queue drops them at sign-out.

function answer(status: number): Response {
  const response = { ok: status >= 200 && status < 300, status, json: async () => ({}), clone: () => response };
  return response as unknown as Response;
}

function save(label: string, answers: Array<Response | 'throw'>): KeptSave {
  return {
    label,
    send: jest.fn(async () => {
      const next = answers.shift() ?? 'throw';
      if (next === 'throw') throw new TypeError('Failed to fetch');
      return next;
    }),
    onRefused: () => 'This athlete is not marked present in this session.',
  };
}

beforeEach(() => {
  jest.useFakeTimers();
  resetSaveQueueForTests();
  global.fetch = jest.fn(async () => answer(200)) as unknown as typeof fetch;
  (global.fetch as jest.Mock).mockImplementation(async () => {
    const response = { ok: true, status: 200, json: async () => ({ authenticated: true, account_id: 'acct-a' }), clone: () => response };
    return response;
  });
  createPersistentRoleSession('coach');
  prepareSaveQueue();
});

afterEach(() => {
  resetSaveQueueForTests();
  jest.useRealTimers();
});

test('shows no words when no save is waiting or failed; the status region is there, empty, so the first line is announced', () => {
  const { container } = render(<SaveQueueNotice />);
  expect(container).toHaveTextContent(/^$/);
  expect(screen.getByRole('status')).toBeEmptyDOMElement();
  expect(screen.queryByRole('alert')).toBeNull();
});

test('a waiting save is named in a status line; a refused one in an alert with the reason, cleared by OK', async () => {
  render(<SaveQueueNotice />);
  await act(async () => {
    await keepSave(save('Ada Reyes: here', ['throw', answer(200)]));
    await keepSave(save('Staff note on Ben Ortiz', [answer(409)]));
    await jest.advanceTimersByTimeAsync(0);
  });

  const waiting = screen.getByRole('status');
  expect(waiting).toHaveTextContent(WAITING_WORDS);
  expect(waiting).toHaveTextContent('Ada Reyes: here');
  expect(waiting).toHaveTextContent('Staff note on Ben Ortiz');
  expect(screen.queryByRole('alert')).toBeNull();

  await act(async () => {
    await jest.advanceTimersByTimeAsync(RESEND_MS);
  });
  expect(screen.getByRole('status')).toBeEmptyDOMElement();
  const failed = screen.getByRole('alert');
  expect(failed).toHaveTextContent(FAILED_WORDS);
  expect(failed).toHaveTextContent('Staff note on Ben Ortiz: This athlete is not marked present in this session.');

  // Floor sizes on any surface: .btn--kiosk sets them in the sheet (Tailwind utilities on a .btn lose
  // to the unlayered sheet, so a class string of utilities would prove nothing).
  expect(screen.getByRole('button', { name: 'OK' })).toHaveClass('btn', 'btn--kiosk');
  fireEvent.click(screen.getByRole('button', { name: 'OK' }));
  expect(screen.queryByRole('alert')).toBeNull();
});

test('a refused RESEND that could not be checked is listed apart, under "not known", never under "Not saved" (condition 2)', async () => {
  render(<SaveQueueNotice />);
  const unchecked: KeptSave = {
    label: 'Pause session',
    send: jest.fn(async () => {
      throw new TypeError('Failed to fetch');
    }),
    checkLanded: async () => null,
    onRefused: (_response, landed) => (landed === null ? 'the check could not be made.' : 'refused.'),
  };
  let sends = 0;
  unchecked.send = jest.fn(async () => {
    sends += 1;
    if (sends === 1) throw new TypeError('Failed to fetch');
    return answer(409);
  });
  await act(async () => {
    await keepSave(unchecked);
    await keepSave(save('Ada Reyes: here', [answer(409)]));
    await jest.advanceTimersByTimeAsync(RESEND_MS);
  });
  const alert = screen.getByRole('alert');
  const [refusedList, unknownList] = Array.from(alert.querySelectorAll('ul'));
  expect(alert).toHaveTextContent(FAILED_WORDS);
  expect(alert).toHaveTextContent(UNKNOWN_WORDS);
  expect(refusedList).toHaveTextContent('Ada Reyes: here: This athlete is not marked present in this session.');
  expect(refusedList).not.toHaveTextContent('Pause session');
  expect(unknownList).toHaveTextContent('Pause session: the check could not be made.');
});

test('signing out takes every word of the last person\'s saves off the screen at once', async () => {
  const { container } = render(<SaveQueueNotice />);
  await act(async () => {
    await keepSave(save('Staff note on Ben Ortiz', [answer(422)]));
    await jest.advanceTimersByTimeAsync(0);
    await keepSave(save('Ada Reyes: here', ['throw']));
    await jest.advanceTimersByTimeAsync(0);
  });
  expect(screen.getByRole('status')).toHaveTextContent('Ada Reyes: here');
  expect(screen.getByRole('alert')).toHaveTextContent('Staff note on Ben Ortiz');

  act(() => {
    clearRoleSession();
  });
  expect(container).toHaveTextContent(/^$/);
  expect(container).not.toHaveTextContent('Ben Ortiz');
  expect(screen.queryByRole('alert')).toBeNull();
});

test('after saves were dropped unsent, the person who made them is told how many, with no names', async () => {
  render(<SaveQueueNotice />);
  await act(async () => {
    await keepSave(save('Ada Reyes: here', ['throw']));
    await jest.advanceTimersByTimeAsync(0);
  });
  await act(async () => {
    clearRoleSession();
    prepareSaveQueue();
    await jest.advanceTimersByTimeAsync(0);
  });
  const line = screen.getByRole('alert');
  expect(line).toHaveTextContent(maybeSavedWords(1));
  expect(line).not.toHaveTextContent(notSentWords(1));
  expect(line).not.toHaveTextContent('Ada Reyes');
});

test('a save sent with no answer and one never sent are told apart, and OK clears both', async () => {
  render(<SaveQueueNotice />);
  await act(async () => {
    await keepSave(save('Ada Reyes: here', ['throw']));
    await jest.advanceTimersByTimeAsync(0);
    await keepSave(save('Ben Ortiz: here', [answer(200)]));
    await jest.advanceTimersByTimeAsync(0);
  });
  await act(async () => {
    clearRoleSession();
    prepareSaveQueue();
    await jest.advanceTimersByTimeAsync(0);
  });
  const line = screen.getByRole('alert');
  expect(line).toHaveTextContent(maybeSavedWords(1));
  expect(line).toHaveTextContent(notSentWords(1));
  expect(maybeSavedWords(2)).not.toMatch(/not sent/);
  await act(async () => {
    screen.getByRole('button', { name: 'OK' }).click();
  });
  expect(screen.queryByRole('alert')).toBeNull();
});

test('while the page checks again who is signed in, only a count shows, with no names', async () => {
  const { container } = render(<SaveQueueNotice />);
  await act(async () => {
    await keepSave(save('Staff note on Ben Ortiz', [answer(422)]));
    await jest.advanceTimersByTimeAsync(0);
    await keepSave(save('Ada Reyes: here', ['throw']));
    await jest.advanceTimersByTimeAsync(0);
  });
  (global.fetch as jest.Mock).mockImplementation(async () => {
    throw new TypeError('Failed to fetch');
  });
  await act(async () => {
    createPersistentRoleSession('coach');
    await jest.advanceTimersByTimeAsync(0);
  });
  expect(screen.getByRole('status')).toHaveTextContent(checkingWords(2));
  expect(container).not.toHaveTextContent('Ada Reyes');
  expect(container).not.toHaveTextContent('Ben Ortiz');
  expect(screen.queryByRole('alert')).toBeNull();
  // The count may hold a save whose outcome is not known: never said as not saved (condition 2).
  expect(container).not.toHaveTextContent('Not saved');
  expect(checkingWords(1)).toBe('1 save on this page shows again once the page has checked who is signed in.');
  expect(checkingWords(2)).toBe('2 saves on this page show again once the page has checked who is signed in.');
});

// A "Drill and day" note whose console has gone (8287661779; 8287751562): only its own "I've checked it" takes it away.
const note = (label: string): FailedSave => ({ label, words: 'Not known whether this was saved. You sent: Drill: Jab ladder, version 3, level B. Check what the record holds before you add anything.', known: false, note: true });
async function confirmed() {
  await act(async () => { await jest.advanceTimersByTimeAsync(0); });
  expect(saveQueueAccountConfirmed()).toBe(true);
}

test('OK with a note and another line clears only the other; with only notes left, no OK is offered (8287751562, 1)', async () => {
  render(<SaveQueueNotice />);
  await confirmed();
  await act(async () => {
    await keepSave(save('Staff note on Ben Ortiz', [answer(422)]));
    await jest.advanceTimersByTimeAsync(0);
  });
  act(() => { sayOnPage(note('Drill and day: Hands home'), saveQueueGeneration()); });
  const list = screen.getByRole('alert');
  expect(list).toHaveTextContent(FAILED_WORDS);
  expect(list).toHaveTextContent(UNKNOWN_WORDS);
  expect(within(list).getByRole('button', { name: "I've checked it" })).toHaveClass('btn', 'btn--kiosk');
  fireEvent.click(screen.getByRole('button', { name: 'OK' }));
  expect(screen.getByRole('alert')).not.toHaveTextContent('Ben Ortiz');
  expect(screen.getByRole('alert')).toHaveTextContent('Drill and day: Hands home: Not known whether this was saved.');
  expect(screen.queryByRole('button', { name: 'OK' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: "I've checked it" }));
  expect(screen.queryByRole('alert')).toBeNull();
});

test('two notes, even for two pieces of work with the same name: checking one leaves the other (8287751562, 2)', async () => {
  render(<SaveQueueNotice />);
  await confirmed();
  act(() => {
    for (const label of ['Drill and day: Hands home', 'Drill and day: Hands home', 'Drill and day: Round-3 endurance block']) sayOnPage(note(label), saveQueueGeneration());
  });
  expect(screen.getAllByRole('button', { name: "I've checked it" })).toHaveLength(3);
  fireEvent.click(screen.getAllByRole('button', { name: "I've checked it" })[0]);
  expect(screen.getAllByRole('button', { name: "I've checked it" })).toHaveLength(2);
  expect(screen.getAllByText(/^Drill and day: Hands home:/)).toHaveLength(1);
  fireEvent.click(screen.getAllByRole('button', { name: "I've checked it" })[1]);
  expect(screen.getByRole('alert')).toHaveTextContent('Drill and day: Hands home');
  expect(screen.getByRole('alert')).not.toHaveTextContent('Round-3 endurance block');
});

test('a note goes at sign-out, and one sent before a drop is never listed after it', async () => {
  const { container } = render(<SaveQueueNotice />);
  await confirmed();
  const before = saveQueueGeneration();
  act(() => { sayOnPage(note('Drill and day: Hands home'), before); });
  expect(screen.getByRole('alert')).toHaveTextContent('Hands home');
  act(() => { clearRoleSession(); });
  expect(container).toHaveTextContent(/^$/);
  act(() => { createPersistentRoleSession('coach'); });
  await confirmed();
  act(() => { sayOnPage(note('Drill and day: Round-3 endurance block'), before); });
  expect(screen.queryByRole('alert')).toBeNull();
});

test('a line sent before anyone was confirmed is never listed, not even once someone is', async () => {
  resetSaveQueueForTests();
  render(<SaveQueueNotice />);
  expect(saveQueueAccountConfirmed()).toBe(false);
  act(() => { sayOnPage(note('Drill and day: Hands home'), saveQueueGeneration()); });
  act(() => { prepareSaveQueue(); });
  await confirmed();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByRole('status')).toBeEmptyDOMElement();
});
