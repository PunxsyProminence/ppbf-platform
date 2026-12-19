import { HOLD_REREAD_CAP, HOLD_REREAD_FLOOR_MS, chooseRowsToReread, holdIsOldEnoughToMark, runLimited } from './holdReread';

// HOLDREAD-1: the pure pieces behind the hold board's re-read on return (page-level behaviour is pinned in
// app/coach/sports-medicine/holdReread.test.tsx).

const NOW = 10_000_000;
const row = (id: string, triedAgoMs?: number) => ({ athlete_id: id, ...(triedAgoMs === undefined ? {} : { hold_tried_at: NOW - triedAgoMs }) });

describe('chooseRowsToReread', () => {
  it('skips rows tried inside the floor and rows with a write in flight', () => {
    const chosen = chooseRowsToReread([row('a', 5_000), row('b', HOLD_REREAD_FLOOR_MS), row('c', 90_000), row('d', 90_000)], new Set(['d']), NOW);
    expect(chosen).toEqual(['c', 'b']);
  });

  it('takes the oldest LAST ATTEMPT first, and a never-tried row before any tried one', () => {
    expect(chooseRowsToReread([row('a', 70_000), row('b'), row('c', 300_000)], new Set(), NOW)).toEqual(['b', 'c', 'a']);
  });

  it('caps the count, so the cap rotates: the rows left out are the newest attempts', () => {
    const many = Array.from({ length: HOLD_REREAD_CAP + 4 }, (_, i) => row(`r${i}`, 1_000_000 - i * 1000));
    const chosen = chooseRowsToReread(many, new Set(), NOW);
    expect(chosen).toHaveLength(HOLD_REREAD_CAP);
    expect(chosen[0]).toBe('r0'); // the largest "tried ago" = the oldest attempt
    expect(chosen).not.toContain(`r${HOLD_REREAD_CAP + 3}`); // the newest attempt is the one left out
  });

  it('a row that fails every time takes its turn like any other (its attempt time moves)', () => {
    const rows = [row('failing', 61_000), row('fresh1', 200_000), row('fresh2', 190_000)];
    expect(chooseRowsToReread(rows, new Set(), NOW, 2)).toEqual(['fresh1', 'fresh2']);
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
