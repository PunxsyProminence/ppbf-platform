import { HOLD_REREAD_BATCH, chooseRowsToReread, holdIsOldEnoughToMark, inBatches, runLimited } from './holdReread';

// HOLDREAD-1: the pure pieces behind the hold board's re-read on return (page-level behaviour is pinned in
// app/coach/sports-medicine/holdReread.test.tsx).

const NOW = 10_000_000;
const row = (id: string, triedAgoMs?: number) => ({ athlete_id: id, ...(triedAgoMs === undefined ? {} : { hold_tried_at: NOW - triedAgoMs }) });

describe('chooseRowsToReread', () => {
  it('takes EVERY row that is not busy, with no per-row floor: a row tried five seconds ago is read again on a return', () => {
    const chosen = chooseRowsToReread([row('a', 5_000), row('b', 59_000), row('c', 90_000), row('d', 90_000)], new Set(['d']));
    expect(chosen).toEqual(['c', 'b', 'a']);
  });

  it('takes the oldest LAST ATTEMPT first, and a never-tried row before any tried one', () => {
    expect(chooseRowsToReread([row('a', 70_000), row('b'), row('c', 300_000)], new Set())).toEqual(['b', 'c', 'a']);
  });

  it('has no cap: a roster much longer than a batch comes back whole', () => {
    const many = Array.from({ length: HOLD_REREAD_BATCH * 3 + 4 }, (_, i) => row(`r${i}`, 1_000_000 - i * 1000));
    const chosen = chooseRowsToReread(many, new Set());
    expect(chosen).toHaveLength(many.length);
    expect(chosen[0]).toBe('r0'); // the largest "tried ago" = the oldest attempt
  });

  it('a row that fails every time takes its turn like any other (its attempt time moves)', () => {
    const rows = [row('failing', 1_000), row('fresh1', 200_000), row('fresh2', 190_000)];
    expect(chooseRowsToReread(rows, new Set())).toEqual(['fresh1', 'fresh2', 'failing']);
  });
});

describe('inBatches', () => {
  it('splits in order into groups of at most the size', () => {
    expect(inBatches([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(inBatches([], 25)).toEqual([]);
    expect(inBatches(Array.from({ length: 30 }, (_, i) => i), HOLD_REREAD_BATCH).map((group) => group.length)).toEqual([25, 5]);
  });

  it('a size under 1 is 1, never an endless loop', () => {
    expect(inBatches(['a', 'b'], 0)).toEqual([['a'], ['b']]);
  });
});

describe('runLimited', () => {
  it('never runs more than the limit at once, and runs every id', async () => {
    let live = 0;
    let most = 0;
    const done: string[] = [];
    await runLimited(['1', '2', '3', '4', '5', '6', '7'], 3, new AbortController().signal, async (id) => {
      live += 1;
      most = Math.max(most, live);
      await new Promise((r) => setTimeout(r, 1));
      live -= 1;
      done.push(id);
    });
    expect(most).toBe(3);
    expect(done.sort()).toEqual(['1', '2', '3', '4', '5', '6', '7']);
  });

  it('starts no new row once aborted', async () => {
    const controller = new AbortController();
    const started: string[] = [];
    await runLimited(['1', '2', '3', '4', '5', '6'], 2, controller.signal, async (id) => {
      started.push(id);
      if (id === '2') controller.abort();
      await new Promise((r) => setTimeout(r, 1));
    });
    expect(started.length).toBeLessThan(6);
    expect(started).not.toContain('6');
  });

  it('starts no new row once shouldStop says so (a page that went hidden stops the queue between requests)', async () => {
    let hidden = false;
    const started: string[] = [];
    await runLimited(['1', '2', '3', '4', '5'], 1, new AbortController().signal, async (id) => {
      started.push(id);
      if (id === '2') hidden = true;
    }, () => hidden);
    expect(started).toEqual(['1', '2']);
  });

  it('one worker throwing does not stop the others', async () => {
    const done: string[] = [];
    await runLimited(['1', '2', '3'], 1, new AbortController().signal, async (id) => {
      if (id === '1') throw new Error('x');
      done.push(id);
    });
    expect(done).toEqual(['2', '3']);
  });
});

describe('holdIsOldEnoughToMark', () => {
  it('marks at two minutes and never-read rows always', () => {
    expect(holdIsOldEnoughToMark(NOW - 119_999, NOW)).toBe(false);
    expect(holdIsOldEnoughToMark(NOW - 120_000, NOW)).toBe(true);
    expect(holdIsOldEnoughToMark(undefined, NOW)).toBe(true);
  });
});
