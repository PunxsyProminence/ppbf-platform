// LIVESESS-1 PR a: the End session notes kept after a refusal, against a stand-in save queue whose
// generation (moved by every drop) and account confirmation the test sets.

const mockQueue = { generation: 1, confirmed: true, listeners: new Set<() => void>() };

jest.mock('@/src/lib/saveQueue', () => ({
  saveQueueGeneration: () => mockQueue.generation,
  saveQueueAccountConfirmed: () => mockQueue.confirmed,
  subscribeSaveQueue: (listener: () => void) => {
    mockQueue.listeners.add(listener);
    return () => mockQueue.listeners.delete(listener);
  },
}));

import {
  finishNotesFor,
  forgetFinishNotes,
  keepFinishNotes,
  resetFinishNotesForTests,
  subscribeFinishNotes,
  updateFinishNotes,
} from './finishNotesKept';

const NOTES = { deviation_note: 'Cut the second round', what_worked: 'Slips', what_did_not: 'Pace' };
const EMPTY = { deviation_note: '', what_worked: '', what_did_not: '' };

function queueNotice(): void {
  for (const listener of [...mockQueue.listeners]) listener();
}

beforeEach(() => {
  resetFinishNotesForTests();
  mockQueue.generation = 1;
  mockQueue.confirmed = true;
  mockQueue.listeners.clear();
});

describe('refused finish keeps the notes: the kept-notes store', () => {
  it('keeps the notes for their run, and hands them to that run only', () => {
    expect(keepFinishNotes('run-1', NOTES, {}, mockQueue.generation)).toBe(true);
    expect(finishNotesFor('run-1')).toEqual({ notes: NOTES, older: {} });
    expect(finishNotesFor('run-2')).toBeNull();
  });

  it('keeps nothing when a drop came since the finish was sent', () => {
    expect(keepFinishNotes('run-1', NOTES, {}, 0)).toBe(false);
    expect(finishNotesFor('run-1')).toBeNull();
  });

  it('keeps them while the account is checked again (same generation: same account), and shows nothing until it is confirmed', () => {
    mockQueue.confirmed = false;
    expect(keepFinishNotes('run-1', NOTES, {}, mockQueue.generation)).toBe(true);
    expect(finishNotesFor('run-1')).toBeNull();
    mockQueue.confirmed = true;
    expect(finishNotesFor('run-1')).toEqual({ notes: NOTES, older: {} });
    keepFinishNotes('run-1', NOTES, {}, mockQueue.generation);
    mockQueue.confirmed = false;
    expect(finishNotesFor('run-1')).toBeNull();
    mockQueue.confirmed = true;
    expect(finishNotesFor('run-1')).toEqual({ notes: NOTES, older: {} });
  });

  it('a drop (another account, a sign-out) forgets them, told or not', () => {
    keepFinishNotes('run-1', NOTES, {}, mockQueue.generation);
    mockQueue.generation = 2;
    queueNotice();
    expect(finishNotesFor('run-1')).toBeNull();
    // Unheard drop: read lazily.
    mockQueue.generation = 3;
    keepFinishNotes('run-1', NOTES, {}, mockQueue.generation);
    resetListenersOnly();
    mockQueue.generation = 4;
    expect(finishNotesFor('run-1')).toBeNull();
    mockQueue.generation = 3;
    expect(finishNotesFor('run-1')).toBeNull();
  });

  it('an update from the form leaving replaces them under the same generation only; emptied, they go', () => {
    keepFinishNotes('run-1', NOTES, {}, mockQueue.generation);
    updateFinishNotes('run-1', { ...NOTES, what_worked: 'Slips and rolls' }, { what_worked: 'Slips' });
    expect(finishNotesFor('run-1')).toEqual({ notes: { ...NOTES, what_worked: 'Slips and rolls' }, older: { what_worked: 'Slips' } });
    updateFinishNotes('run-2', EMPTY, {});
    expect(finishNotesFor('run-1')).not.toBeNull();
    updateFinishNotes('run-1', EMPTY, {});
    expect(finishNotesFor('run-1')).toBeNull();
    // No entry: an update keeps nothing.
    updateFinishNotes('run-1', NOTES, {});
    expect(finishNotesFor('run-1')).toBeNull();
  });

  it('forget takes only its own run; empty notes are never kept', () => {
    keepFinishNotes('run-1', NOTES, {}, mockQueue.generation);
    forgetFinishNotes('run-2');
    expect(finishNotesFor('run-1')).not.toBeNull();
    forgetFinishNotes('run-1');
    expect(finishNotesFor('run-1')).toBeNull();
    expect(keepFinishNotes('run-1', EMPTY, {}, mockQueue.generation)).toBe(false);
    expect(finishNotesFor('run-1')).toBeNull();
  });

  it('tells its listeners when notes are kept and when the queue moves', () => {
    const listener = jest.fn();
    subscribeFinishNotes(listener);
    keepFinishNotes('run-1', NOTES, {}, mockQueue.generation);
    expect(listener).toHaveBeenCalledTimes(1);
    queueNotice();
    expect(listener).toHaveBeenCalledTimes(2);
  });
});

function resetListenersOnly(): void {
  mockQueue.listeners.clear();
}
