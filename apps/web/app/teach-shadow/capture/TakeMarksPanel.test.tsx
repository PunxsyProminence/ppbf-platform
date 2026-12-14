/**
 * @jest-environment jsdom
 */

import '@testing-library/jest-dom';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import TakeMarksPanel, { BOXER_LIST_READ_MS, type TakeMarksWire } from './TakeMarksPanel';

/*
 * WHO IS IN THIS TAKE (lane PUNCH-1, PR 2a). What the panel shows for each
 * state, word and glyph, and exactly what it sends: every save carries what
 * the screen showed, so another phone's newer marks are never overwritten.
 */

const BOXERS = [
  { boxer_group_id: '00000000-0000-4000-8000-00000000000a', label: 'Boxer A', last_filmed_at: '2026-12-03T15:00:00.000Z' },
  { boxer_group_id: '00000000-0000-4000-8000-00000000000b', label: 'Boxer B', last_filmed_at: null },
];
const A = { boxerGroupId: BOXERS[0].boxer_group_id, label: 'Boxer A' };
const B = { boxerGroupId: BOXERS[1].boxer_group_id, label: 'Boxer B' };
const NOTHING: TakeMarksWire = { fighter1: null, fighter2: null, adultsOnlyConfirmedAt: null };

const posts: Array<{ url: string; body: unknown }> = [];
let takeAnswer: { status: number; body: Record<string, unknown> } | null = null;
/* How the next boxer-list reads answer, front first; empty means the list. */
let listAnswers: Array<'refused' | 'never'> = [];
let listReads = 0;
/* When set, the next take save waits here for its release. */
let heldSave: (() => void) | null = null;
let holdNextSave = false;

beforeEach(() => {
  posts.length = 0;
  takeAnswer = null;
  listAnswers = [];
  listReads = 0;
  heldSave = null;
  holdNextSave = false;
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/api/pilot/teach-shadow/boxer-groups')) {
      if (init?.method !== 'POST') {
        listReads += 1;
        const answer = listAnswers.shift();
        if (answer === 'refused') return { ok: false, status: 500, json: async () => ({ error: 'no' }) } as Response;
        if (answer === 'never') {
          // Answers only by being aborted, as a fetch on dead wifi does.
          return new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
          });
        }
      }
      if (init?.method === 'POST') {
        posts.push({ url, body: init.body ?? null });
        return {
          ok: true,
          status: 201,
          json: async () => ({ ok: true, boxer: { boxer_group_id: '00000000-0000-4000-8000-00000000000c', label: 'Boxer C', last_filmed_at: null } }),
        } as Response;
      }
      return { ok: true, status: 200, json: async () => ({ ok: true, available: true, boxers: BOXERS }) } as Response;
    }
    if (url.includes('/api/pilot/video/capture-session') && init?.method === 'POST') {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      posts.push({ url, body });
      if (holdNextSave) {
        holdNextSave = false;
        await new Promise<void>((release) => {
          heldSave = release;
        });
      }
      const answer = takeAnswer ?? {
        status: 200,
        body: {
          ok: true,
          marks: {
            fighter1: body.fighter_1 ? { boxerGroupId: body.fighter_1, label: 'Boxer ?' } : null,
            fighter2: body.fighter_2 ? { boxerGroupId: body.fighter_2, label: 'Boxer ?' } : null,
            adultsOnlyConfirmedAt: body.adults_only ? '2026-12-04T10:00:00.000Z' : null,
          },
        },
      };
      return { ok: answer.status < 300, status: answer.status, json: async () => answer.body } as Response;
    }
    throw new Error(`Unexpected fetch in this test: ${url}`);
  }) as unknown as typeof fetch;
});

async function renderPanel(props: Partial<Parameters<typeof TakeMarksPanel>[0]> = {}) {
  const onSaved = jest.fn();
  const onStale = jest.fn();
  await act(async () => {
    render(
      <TakeMarksPanel
        captureTakeId="take-1"
        trainingContext="shadowboxing"
        marks={NOTHING}
        lastTakeMarks={null}
        disabled={false}
        onSaved={onSaved}
        onStale={onStale}
        {...props}
      />,
    );
  });
  return { onSaved, onStale };
}

const takePosts = () => posts.filter((post) => post.url.includes('capture-session')).map((post) => post.body as Record<string, unknown>);

test('an unmarked take reads "Not marked" for both fighters, and Fighter 2 waits for Fighter 1', async () => {
  await renderPanel();
  const fighter1 = screen.getByLabelText(/Fighter 1/) as HTMLSelectElement;
  const fighter2 = screen.getByLabelText(/Fighter 2/) as HTMLSelectElement;
  expect(fighter1.selectedOptions[0].textContent).toBe('Not marked');
  expect(fighter2.selectedOptions[0].textContent).toBe('Not marked');
  expect(fighter2).toBeDisabled();
  expect(screen.getByText('Pick Fighter 1 first.')).toBeInTheDocument();
});

test('each boxer is a letter and the date it was last filmed: no names, no counts, nowhere to type one (Q7 A)', async () => {
  await renderPanel();
  const options = within(screen.getByLabelText(/Fighter 1/)).getAllByRole('option').map((option) => option.textContent);
  expect(options).toEqual(['Not marked', 'Boxer A · last filmed Dec 3, 2026', 'Boxer B · not filmed yet']);
  expect(screen.getByTestId('take-marks').querySelector('input, textarea')).toBeNull();
});

test('picking Fighter 1 saves it, sending what the screen showed', async () => {
  const { onSaved } = await renderPanel();
  await act(async () => {
    fireEvent.change(screen.getByLabelText(/Fighter 1/), { target: { value: A.boxerGroupId } });
  });
  expect(takePosts()).toEqual([
    {
      action: 'set_take_marks',
      capture_take_id: 'take-1',
      fighter_1: A.boxerGroupId,
      fighter_2: null,
      adults_only: false,
      shown: { fighter_1: null, fighter_2: null, adults_only_confirmed: false },
    },
  ]);
  expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ fighter1: expect.objectContaining({ boxerGroupId: A.boxerGroupId }) }));
});

test('on a solo take with Fighter 1 set, an empty Fighter 2 reads "No one else", and Fighter 1 is not offered there', async () => {
  await renderPanel({ marks: { ...NOTHING, fighter1: A } });
  const fighter2 = screen.getByLabelText(/Fighter 2/) as HTMLSelectElement;
  expect(fighter2).toBeEnabled();
  expect(fighter2.selectedOptions[0].textContent).toBe('No one else');
  const offered = within(fighter2).getAllByRole('option').map((option) => option.textContent);
  expect(offered).toEqual(['No one else', 'Boxer B · not filmed yet']);
});

test.each(['mitts', 'sparring'])('on a %s take an empty Fighter 2 reads "Not marked": the database cannot tell it from "no one else"', async (context) => {
  await renderPanel({ trainingContext: context, marks: { ...NOTHING, fighter1: A } });
  const fighter2 = screen.getByLabelText(/Fighter 2/) as HTMLSelectElement;
  expect(fighter2.selectedOptions[0].textContent).toBe('Not marked');
  expect(within(fighter2).queryByText('No one else')).toBeNull();
});

test('Fighter 1 set to the boxer who was Fighter 2 leaves Fighter 2 empty: one boxer is not both', async () => {
  await renderPanel({ marks: { fighter1: A, fighter2: B, adultsOnlyConfirmedAt: null } });
  await act(async () => {
    fireEvent.change(screen.getByLabelText(/Fighter 1/), { target: { value: B.boxerGroupId } });
  });
  expect(takePosts()[0]).toMatchObject({ fighter_1: B.boxerGroupId, fighter_2: null });
});

test('clearing Fighter 1 clears Fighter 2 in the same save', async () => {
  await renderPanel({ marks: { fighter1: A, fighter2: B, adultsOnlyConfirmedAt: null } });
  await act(async () => {
    fireEvent.change(screen.getByLabelText(/Fighter 1/), { target: { value: '' } });
  });
  expect(takePosts()[0]).toMatchObject({
    fighter_1: null,
    fighter_2: null,
    shown: { fighter_1: A.boxerGroupId, fighter_2: B.boxerGroupId, adults_only_confirmed: false },
  });
});

test('the adults-only choice is Yes or Not confirmed, a word and a glyph each, and blocks nothing', async () => {
  await renderPanel({ marks: { ...NOTHING, fighter1: A } });
  const yes = screen.getByRole('button', { name: /Yes/ });
  const notConfirmed = screen.getByRole('button', { name: /Not confirmed/ });
  expect(yes).toHaveAttribute('aria-pressed', 'false');
  expect(notConfirmed).toHaveAttribute('aria-pressed', 'true');
  expect(notConfirmed).toHaveTextContent('● Not confirmed');
  expect(yes).toHaveTextContent('○ Yes');
  await act(async () => {
    fireEvent.click(yes);
  });
  expect(takePosts()[0]).toMatchObject({ fighter_1: A.boxerGroupId, adults_only: true, shown: { adults_only_confirmed: false } });
  // L1: no warning text about who is in frame.
  expect(screen.getByTestId('take-marks')).not.toHaveTextContent(/minor|child|under 18|warning/i);
});

describe('a confirmation goes with the people it was made about (plan item 1b)', () => {
  const CONFIRMED: TakeMarksWire = { fighter1: A, fighter2: null, adultsOnlyConfirmedAt: '2026-12-04T09:00:00.000Z' };

  test('another Fighter 1 is sent as not confirmed', async () => {
    await renderPanel({ marks: CONFIRMED });
    await act(async () => {
      fireEvent.change(screen.getByLabelText(/Fighter 1/), { target: { value: B.boxerGroupId } });
    });
    expect(takePosts()[0]).toMatchObject({ fighter_1: B.boxerGroupId, fighter_2: null, adults_only: false });
  });

  test('a Fighter 2 added is sent as not confirmed', async () => {
    await renderPanel({ marks: CONFIRMED });
    await act(async () => {
      fireEvent.change(screen.getByLabelText(/Fighter 2/), { target: { value: B.boxerGroupId } });
    });
    expect(takePosts()[0]).toMatchObject({ fighter_1: A.boxerGroupId, fighter_2: B.boxerGroupId, adults_only: false });
  });

  test('a new boxer as Fighter 2 is sent as not confirmed', async () => {
    await renderPanel({ marks: CONFIRMED });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /New boxer as Fighter 2/ }));
    });
    await waitFor(() => expect(takePosts()).toHaveLength(1));
    expect(takePosts()[0]).toMatchObject({ fighter_2: '00000000-0000-4000-8000-00000000000c', adults_only: false });
  });

  test('taking the confirmation back sends not confirmed, from a screen that showed it confirmed', async () => {
    await renderPanel({ marks: CONFIRMED });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Not confirmed/ }));
    });
    expect(takePosts()).toEqual([
      {
        action: 'set_take_marks',
        capture_take_id: 'take-1',
        fighter_1: A.boxerGroupId,
        fighter_2: null,
        adults_only: false,
        shown: { fighter_1: A.boxerGroupId, fighter_2: null, adults_only_confirmed: true },
      },
    ]);
  });

  test('Fighter 2 taken out is sent as not confirmed', async () => {
    await renderPanel({ marks: { ...CONFIRMED, fighter2: B } });
    await act(async () => {
      fireEvent.change(screen.getByLabelText(/Fighter 2/), { target: { value: '' } });
    });
    expect(takePosts()[0]).toMatchObject({ fighter_1: A.boxerGroupId, fighter_2: null, adults_only: false });
  });
});

test('a save over marks another phone changed is not applied: it says so in the panel\'s words and re-reads the take', async () => {
  takeAnswer = { status: 409, body: { error: 'These marks were changed on another screen. Reload them and try again.' } };
  const { onSaved, onStale } = await renderPanel();
  await act(async () => {
    fireEvent.change(screen.getByLabelText(/Fighter 1/), { target: { value: B.boxerGroupId } });
  });
  expect(onSaved).not.toHaveBeenCalled();
  expect(onStale).toHaveBeenCalledTimes(1);
  // Never "reload": a recording held after a failed upload lives in page memory.
  expect(screen.getByTestId('take-marks-status')).toHaveTextContent(
    'These marks were changed on another screen. They have been read again.',
  );
  expect(screen.getByTestId('take-marks')).not.toHaveTextContent(/reload/i);
});

test('"New boxer" asks the server for the next letter (an empty body) and puts it on the take', async () => {
  await renderPanel();
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: /New boxer as Fighter 1/ }));
  });
  const created = posts.find((post) => post.url.includes('boxer-groups'));
  expect(created?.body).toBeNull();
  await waitFor(() => expect(takePosts()).toHaveLength(1));
  expect(takePosts()[0]).toMatchObject({ fighter_1: '00000000-0000-4000-8000-00000000000c', fighter_2: null });
});

test('"Same as last take" copies the last take\'s three marks in one save, and only when they differ', async () => {
  const last: TakeMarksWire = { fighter1: A, fighter2: B, adultsOnlyConfirmedAt: '2026-12-04T09:00:00.000Z' };
  await renderPanel({ lastTakeMarks: last });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: /Same as last take/ }));
  });
  expect(takePosts()).toEqual([
    {
      action: 'set_take_marks',
      capture_take_id: 'take-1',
      fighter_1: A.boxerGroupId,
      fighter_2: B.boxerGroupId,
      adults_only: true,
      shown: { fighter_1: null, fighter_2: null, adults_only_confirmed: false },
    },
  ]);
});

test.each([
  ['there is no last take', null, NOTHING],
  ['the last take had no boxer, even confirmed', { ...NOTHING, adultsOnlyConfirmedAt: '2026-12-04T09:00:00.000Z' }, NOTHING],
  ['it matches this take', { fighter1: A, fighter2: B, adultsOnlyConfirmedAt: '2026-12-04T09:00:00.000Z' }, { fighter1: A, fighter2: B, adultsOnlyConfirmedAt: '2026-12-04T10:00:00.000Z' }],
])('"Same as last take" is not offered when %s', async (_case, lastTakeMarks, marks) => {
  await renderPanel({ lastTakeMarks, marks });
  expect(screen.queryByRole('button', { name: /Same as last take/ })).toBeNull();
});

test('"Same as last take" is offered when only the confirmation differs, and its glyph goes with its word', async () => {
  await renderPanel({ lastTakeMarks: { fighter1: A, fighter2: null, adultsOnlyConfirmedAt: '2026-12-04T09:00:00.000Z' }, marks: { ...NOTHING, fighter1: A } });
  expect(screen.getByRole('button', { name: /Same as last take/ })).toHaveTextContent('↺ Same as last take');
});

test('a boxer on the take that the list does not have yet reads by its letter alone', async () => {
  await renderPanel({ marks: { ...NOTHING, fighter1: { boxerGroupId: '00000000-0000-4000-8000-00000000000d', label: 'Boxer D' } } });
  expect((screen.getByLabelText(/Fighter 1/) as HTMLSelectElement).selectedOptions[0].textContent).toBe('Boxer D');
});

test('the pressed choice stays reachable, and pressing it again sends nothing', async () => {
  await renderPanel({ marks: { ...NOTHING, fighter1: A } });
  const notConfirmed = screen.getByRole('button', { name: /Not confirmed/ });
  expect(notConfirmed).toBeEnabled();
  await act(async () => {
    fireEvent.click(notConfirmed);
  });
  expect(takePosts()).toEqual([]);
});

describe('a boxer list that cannot be read', () => {
  test('says so without "reload", offers to read the list again, and the confirmation still works meanwhile', async () => {
    listAnswers = ['refused'];
    await renderPanel({ marks: { ...NOTHING, fighter1: A } });
    expect(screen.getByText('The list of boxers could not be read.')).toBeInTheDocument();
    expect(screen.getByTestId('take-marks')).not.toHaveTextContent(/reload/i);
    const options = () => within(screen.getByLabelText(/Fighter 1/)).getAllByRole('option').map((option) => option.textContent);
    expect(options()).toEqual(['Not marked', 'Boxer A']);
    expect(screen.getByRole('button', { name: /Yes/ })).toBeEnabled();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Read the list again/ }));
    });
    expect(listReads).toBe(2);
    expect(screen.queryByText('The list of boxers could not be read.')).toBeNull();
    expect(options()).toEqual(['Not marked', 'Boxer A · last filmed Dec 3, 2026', 'Boxer B · not filmed yet']);
  });

  test('a read that never answers stops waiting after the time limit; until then boxers cannot be picked', async () => {
    jest.useFakeTimers();
    try {
      listAnswers = ['never'];
      await renderPanel({ marks: { ...NOTHING, fighter1: A } });
      expect(screen.queryByText('The list of boxers could not be read.')).toBeNull();
      expect(screen.getByLabelText(/Fighter 1/)).toBeDisabled();
      expect(screen.getByRole('button', { name: /New boxer as Fighter 1/ })).toBeDisabled();
      expect(screen.getByRole('button', { name: /Yes/ })).toBeEnabled();
      await act(async () => {
        jest.advanceTimersByTime(BOXER_LIST_READ_MS);
      });
      expect(screen.getByText('The list of boxers could not be read.')).toBeInTheDocument();
    } finally {
      jest.useRealTimers();
    }
  });
});

test('while the page is busy, nothing in the panel can be changed', async () => {
  await renderPanel({ disabled: true, marks: { ...NOTHING, fighter1: A }, lastTakeMarks: { ...NOTHING, fighter1: B } });
  for (const control of [
    screen.getByLabelText(/Fighter 1/),
    screen.getByLabelText(/Fighter 2/),
    screen.getByRole('button', { name: /New boxer as Fighter 1/ }),
    screen.getByRole('button', { name: /New boxer as Fighter 2/ }),
    screen.getByRole('button', { name: /Yes/ }),
    screen.getByRole('button', { name: /Not confirmed/ }),
    screen.getByRole('button', { name: /Same as last take/ }),
  ]) {
    expect(control).toBeDisabled();
  }
});

test('the "New boxer" buttons carry a glyph with their words', async () => {
  await renderPanel({ marks: { ...NOTHING, fighter1: A } });
  expect(screen.getByRole('button', { name: /New boxer as Fighter 1/ })).toHaveTextContent('＋ New boxer as Fighter 1');
  expect(screen.getByRole('button', { name: /New boxer as Fighter 2/ })).toHaveTextContent('＋ New boxer as Fighter 2');
});

test('a save that fails for another reason says why, and the marks on screen stay as they were', async () => {
  takeAnswer = { status: 400, body: { error: 'A boxer is chosen from the gym list' } };
  const { onSaved, onStale } = await renderPanel();
  await act(async () => {
    fireEvent.change(screen.getByLabelText(/Fighter 1/), { target: { value: A.boxerGroupId } });
  });
  expect(screen.getByTestId('take-marks-status')).toHaveTextContent('A boxer is chosen from the gym list');
  expect(onSaved).not.toHaveBeenCalled();
  expect(onStale).not.toHaveBeenCalled();
});

test('while a save is out the panel says "Saving…" and takes no second change', async () => {
  holdNextSave = true;
  await renderPanel({ marks: { ...NOTHING, fighter1: A } });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: /Yes/ }));
  });
  expect(screen.getByTestId('take-marks-status')).toHaveTextContent('Saving…');
  expect(screen.getByLabelText(/Fighter 1/)).toBeDisabled();
  expect(screen.getByRole('button', { name: /Not confirmed/ })).toBeDisabled();
  await act(async () => {
    heldSave?.();
  });
  expect(screen.getByTestId('take-marks-status')).not.toHaveTextContent('Saving…');
});

test('the panel is a gym-floor surface (55 px targets, 19.1 px text)', async () => {
  await renderPanel();
  expect(screen.getByTestId('take-marks')).toHaveAttribute('data-surface', 'kiosk');
});

describe('WRONGREC-1 PR c: the capture screen marks only an open take (OVERWATCH Q1 A)', () => {
  const CLOSED_WORDS = 'That take has closed, so these marks were not saved. The screen now shows the current take.';

  test('WRONGREC-1 PR c with openTakeOnly the save asks for an open take', async () => {
    await renderPanel({ openTakeOnly: true });
    await act(async () => {
      fireEvent.change(screen.getByLabelText(/Fighter 1/), { target: { value: A.boxerGroupId } });
    });
    expect(takePosts()).toEqual([
      {
        action: 'set_take_marks',
        capture_take_id: 'take-1',
        fighter_1: A.boxerGroupId,
        fighter_2: null,
        adults_only: false,
        shown: { fighter_1: null, fighter_2: null, adults_only_confirmed: false },
        open_take_only: true,
      },
    ]);
  });

  test('WRONGREC-1 PR c without it (the cut screen) the save is as before, with no open_take_only', async () => {
    await renderPanel();
    await act(async () => {
      fireEvent.change(screen.getByLabelText(/Fighter 1/), { target: { value: A.boxerGroupId } });
    });
    expect(takePosts()[0]).not.toHaveProperty('open_take_only');
  });

  test('WRONGREC-1 PR c a take that has closed says so in the server\'s words and hands them to the page', async () => {
    takeAnswer = { status: 409, body: { error: CLOSED_WORDS, code: 'TAKE_CLOSED' } };
    const { onSaved, onStale } = await renderPanel({ openTakeOnly: true });
    await act(async () => {
      fireEvent.change(screen.getByLabelText(/Fighter 1/), { target: { value: B.boxerGroupId } });
    });
    expect(onSaved).not.toHaveBeenCalled();
    expect(onStale).toHaveBeenCalledWith(CLOSED_WORDS);
    expect(screen.getByTestId('take-marks-status')).toHaveTextContent(CLOSED_WORDS);
  });

  test('WRONGREC-1 PR c a 409 for marks changed elsewhere keeps its own words and hands the page none', async () => {
    takeAnswer = { status: 409, body: { error: 'These marks were changed on another screen. Reload them and try again.' } };
    const { onStale } = await renderPanel({ openTakeOnly: true });
    await act(async () => {
      fireEvent.change(screen.getByLabelText(/Fighter 1/), { target: { value: B.boxerGroupId } });
    });
    expect(onStale).toHaveBeenCalledWith(undefined);
    expect(screen.getByTestId('take-marks-status')).toHaveTextContent(
      'These marks were changed on another screen. They have been read again.',
    );
  });
});
