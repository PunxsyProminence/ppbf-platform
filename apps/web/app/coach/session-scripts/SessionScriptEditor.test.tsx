/**
 * @jest-environment jsdom
 */

// Editing a plan's name, block titles and minutes (lane L1). What these pin:
// the form opens on what is stored; a save sends one PATCH carrying the script
// id, the state of the plan the form was opened on, and ONLY what was changed;
// what the server answered is handed up as it came; a bad row is named before
// anything is sent; and the form says "nothing was saved" only when the server
// said so -- saved (any 2xx), refused (a status the route refuses with), or
// not known (anything else).

import '@testing-library/jest-dom';
import { act, fireEvent, render, screen, within } from '@testing-library/react';

import SessionScriptEditor, { runOn } from './SessionScriptEditor';
import type { SessionScriptWithDetail } from '@/src/server/pilot/sessionScripts';

jest.mock('@/lib/apiBase', () => ({ apiBase: () => '' }));

function answer(status: number, body: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => {
      if (body === undefined) throw new Error('unreadable');
      return body;
    },
  } as Response;
}

function mockFetch(handler: () => Response | Promise<Response>) {
  const fetchMock = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>(async () => handler());
  global.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

const READ_AT = '2026-10-13T15:00:00.000Z';

const SCRIPT = {
  script_id: 'scr-1',
  lineage_id: 'scr-1',
  version: 1,
  name: 'Tuesday juniors',
  updated_at: READ_AT,
  blocks: [
    { block_id: 'blk-1', block_order: 1, block_label: 'Jab Drill', start_offset_min: 0, end_offset_min: 6 },
    { block_id: 'blk-2', block_order: 2, block_label: 'Partner mirror', start_offset_min: 6, end_offset_min: 11 },
  ],
  renderings: [],
} as unknown as SessionScriptWithDetail;

function setup(
  handler: () => Response | Promise<Response> = () => answer(200, { outcome: 'updated', script: SCRIPT }),
  script: SessionScriptWithDetail = SCRIPT,
) {
  const fetchMock = mockFetch(handler);
  const onSaved = jest.fn();
  const onCancel = jest.fn();
  const onBusyChange = jest.fn();
  const { unmount } = render(
    <SessionScriptEditor script={script} onSaved={onSaved} onCancel={onCancel} onBusyChange={onBusyChange} />,
  );
  const sent = () => JSON.parse(String(fetchMock.mock.calls.find((call) => call[1]?.method === 'PATCH')?.[1]?.body)) as Record<string, unknown>;
  return { fetchMock, onSaved, onCancel, onBusyChange, sent, unmount };
}

function block(number: number) {
  return within(screen.getByRole('group', { name: `Block ${number}` }));
}

const type = (input: HTMLElement, value: string) => fireEvent.change(input, { target: { value } });
const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save plan' }));

describe('the plan editor', () => {
  it('opens on the stored name, titles and minutes, in running order', () => {
    setup();

    expect(screen.getByLabelText('Plan name')).toHaveValue('Tuesday juniors');
    expect(block(1).getByLabelText('Title')).toHaveValue('Jab Drill');
    expect(block(1).getByLabelText('Starts at minute')).toHaveValue('0');
    expect(block(1).getByLabelText('Ends at minute')).toHaveValue('6');
    expect(block(2).getByLabelText('Title')).toHaveValue('Partner mirror');
    expect(block(2).getByLabelText('Ends at minute')).toHaveValue('11');
  });

  it('a save sends one PATCH: the script, the state it was opened on, and only what was changed', async () => {
    const saved = { ...SCRIPT, script_id: 'scr-2', version: 2 };
    const { fetchMock, onSaved, onBusyChange, sent } = setup(() => answer(200, { outcome: 'new_version', script: saved }));

    type(screen.getByLabelText('Plan name'), 'Tuesday juniors, longer');
    type(block(1).getByLabelText('Title'), 'Long jab round');
    type(block(1).getByLabelText('Ends at minute'), ' 12 ');
    await act(async () => save());

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/pilot/session-scripts');
    expect(init?.method).toBe('PATCH');
    expect(sent()).toEqual({
      script_id: 'scr-1',
      expected_updated_at: READ_AT,
      name: 'Tuesday juniors, longer',
      // Block 2 was not touched, so it is not sent: the server keeps it.
      blocks: [{ block_id: 'blk-1', block_label: 'Long jab round', start_offset_min: 0, end_offset_min: 12 }],
    });
    // The server's answer, as it came: which of the two things happened is its to say.
    expect(onSaved).toHaveBeenCalledWith('new_version', saved);
    expect(onBusyChange.mock.calls).toEqual([[true], [false]]);
  });

  it('a save with nothing changed sends neither a name nor a block, so a delivered plan gets no new version', async () => {
    const { onSaved, sent } = setup(() => answer(200, { outcome: 'unchanged', script: SCRIPT }));

    await act(async () => save());

    expect(sent()).toEqual({ script_id: 'scr-1', expected_updated_at: READ_AT });
    expect(onSaved).toHaveBeenCalledWith('unchanged', SCRIPT);
  });

  it('a block nobody touched is not judged, whatever is stored in it', async () => {
    // An imported plan may hold a block the form itself would refuse.
    const imported = {
      ...SCRIPT,
      blocks: [SCRIPT.blocks[0], { ...SCRIPT.blocks[1], block_label: '  ', end_offset_min: 2000 }],
    } as unknown as SessionScriptWithDetail;
    const { sent } = setup(undefined, imported);

    type(screen.getByLabelText('Plan name'), 'Renamed');
    await act(async () => save());

    expect(screen.queryByRole('alert')).toBeNull();
    expect(sent()).toEqual({ script_id: 'scr-1', expected_updated_at: READ_AT, name: 'Renamed' });
  });

  it('the Enter key in a field saves, as the button does', async () => {
    const { fetchMock } = setup();

    type(block(2).getByLabelText('Title'), 'Mirror work');
    await act(async () => {
      fireEvent.submit(screen.getByRole('form', { name: 'Edit plan' }));
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a blank title', 2, 'Title', '  ', 'Block 2 needs a title.'],
    ['an end not after its start', 1, 'Ends at minute', '0', 'Block 1 needs whole minutes, with its end after its start.'],
    ['minutes that are not a whole number', 2, 'Starts at minute', '6.5', 'Block 2 needs whole minutes, with its end after its start.'],
    ['minutes left empty', 1, 'Ends at minute', '', 'Block 1 needs whole minutes, with its end after its start.'],
    ['an end past the last minute a plan can hold', 2, 'Ends at minute', '1441', 'Block 2 ends after minute 1440, the longest a plan can run.'],
  ])('%s is named by block and nothing is sent', async (_case, number, field, value, sentence) => {
    const { fetchMock, onSaved } = setup();

    type(block(number).getByLabelText(field), value);
    await act(async () => save());

    expect(screen.getByRole('alert')).toHaveTextContent(sentence);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();
  });

  it('minute 1440 itself is accepted', async () => {
    const { sent } = setup();

    type(block(2).getByLabelText('Ends at minute'), '1440');
    await act(async () => save());

    expect(sent().blocks).toEqual([{ block_id: 'blk-2', block_label: 'Partner mirror', start_offset_min: 6, end_offset_min: 1440 }]);
  });

  it('a blank plan name is refused here and nothing is sent', async () => {
    const { fetchMock } = setup();

    type(screen.getByLabelText('Plan name'), ' ');
    await act(async () => save());

    expect(screen.getByRole('alert')).toHaveTextContent('The plan needs a name.');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    // True whoever saved it: the same coach on another screen, another coach (F-078), or this
    // coach's own earlier try whose answer was lost (SP-2b reviewer G) -- never "nothing of yours".
    ['SESSION_SCRIPT_CHANGED', /This plan was saved after you opened it: on another screen, by another coach, or by an earlier try of yours whose answer was lost\. This try was not saved/],
    ['SESSION_SCRIPT_SUPERSEDED', /replaced by a newer version, which may hold an earlier try of yours whose answer was lost\. This try was not saved/],
    ['SESSION_SCRIPT_BLOCK_MINUTES_INVALID', /Nothing was saved\. Each block needs whole minutes.*no later than minute 1440/],
    ['A_CODE_ADDED_LATER', /The server refused, so nothing was saved/],
  ])('a refusal (%s) says nothing was saved and why, and the form stays as typed', async (code, sentence) => {
    const { onSaved, onBusyChange } = setup(() => answer(409, { error: code }));

    type(block(1).getByLabelText('Title'), 'Typed before the refusal');
    await act(async () => save());

    expect(screen.getByRole('alert')).toHaveTextContent(sentence);
    // An ordinary message: --locked is the medical stop and nothing else.
    expect(screen.getByRole('alert').className).not.toMatch(/locked/);
    expect(onSaved).not.toHaveBeenCalled();
    expect(block(1).getByLabelText('Title')).toHaveValue('Typed before the refusal');
    expect(screen.getByRole('button', { name: 'Save plan' })).not.toBeDisabled();
    expect(onBusyChange).toHaveBeenLastCalledWith(false);
  });

  it('no answer, a server fault, or a 4xx that is not the app\'s is "not known": never "nothing was saved"', async () => {
    const handlers = [
      () => { throw new Error('offline'); },
      () => answer(500, { error: 'boom' }),
      // The route saves and then re-reads; a fault after the save still answers 500.
      () => answer(500, undefined),
      () => answer(429, undefined),
      // Not this route's refusal, whatever its body says (Codex on #1565).
      () => answer(429, { error: 'Too many requests' }),
      () => answer(408, { error: 'SESSION_SCRIPT_CHANGED' }),
    ];
    for (const handler of handlers) {
      const { onSaved, unmount } = setup(handler);
      type(screen.getByLabelText('Plan name'), 'Changed');

      await act(async () => save());

      const alert = screen.getByRole('alert');
      expect(alert).toHaveTextContent(/it is not known whether the plan was saved/);
      expect(alert).not.toHaveTextContent(/nothing was saved/i);
      expect(onSaved).not.toHaveBeenCalled();
      unmount();
    }
  });

  it.each([
    [401, 'Unauthorized', /You are signed out, so nothing was saved/],
    [403, 'Forbidden: role not allowed', /Your account may not edit session plans, so nothing was saved/],
    [400, 'expected_updated_at', /The server refused, so nothing was saved/],
  ])('a %i from the route is a refusal with a plain sentence', async (status, error, sentence) => {
    const { onSaved } = setup(() => answer(status, { error }));
    type(screen.getByLabelText('Plan name'), 'Changed');

    await act(async () => save());

    expect(screen.getByRole('alert')).toHaveTextContent(sentence);
    expect(onSaved).not.toHaveBeenCalled();
  });

  it('a 200 whose body cannot be read is still a save: handed up as saved with nothing to show', async () => {
    for (const body of [undefined, {}, { outcome: 'updated' }]) {
      const { onSaved, unmount } = setup(() => answer(200, body));
      type(screen.getByLabelText('Plan name'), 'Changed');

      await act(async () => save());

      expect(onSaved).toHaveBeenCalledWith(null, null);
      expect(screen.queryByRole('alert')).toBeNull();
      unmount();
    }
  });

  it('a double tap on Save sends one request', async () => {
    let finish: ((value: Response) => void) | null = null;
    const { fetchMock, onSaved } = setup(() => new Promise<Response>((resolve) => { finish = resolve; }));

    await act(async () => {
      save();
      save();
    });
    expect(screen.getByRole('button', { name: 'Saving…' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    await act(async () => {
      finish?.(answer(200, { outcome: 'updated', script: SCRIPT }));
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(onSaved).toHaveBeenCalledTimes(1);
  });

  it('Cancel hands back without sending anything', () => {
    const { fetchMock, onCancel } = setup();

    type(block(1).getByLabelText('Title'), 'Abandoned');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('runOn: the blocks from the change point on run on', () => {
  const rows = [
    { start: '0', end: '6' },
    { start: '6', end: '11' },
    { start: '11', end: '20' },
  ];

  it('each block from the change point keeps its length and starts where the one before ends', () => {
    // The middle block was removed: the last one (9 minutes) now follows the first.
    expect(runOn([rows[0], rows[2]], 1)).toEqual([
      { start: '0', end: '6' },
      { start: '6', end: '15' },
    ]);
  });

  it('blocks before the change point keep their minutes, even when they leave gaps', () => {
    expect(runOn([{ start: '3', end: '8' }, { start: '20', end: '25' }, { start: '25', end: '30' }], 2)).toEqual([
      { start: '3', end: '8' },
      { start: '20', end: '25' },
      { start: '25', end: '30' },
    ]);
  });

  it('a change at the top starts the first block at the given first start', () => {
    expect(runOn([rows[1], rows[0]], 0, 0)).toEqual([
      { start: '0', end: '5' },
      { start: '5', end: '11' },
    ]);
  });

  it('a block whose minutes cannot be read is left as typed, and the run goes on from its end if known', () => {
    expect(runOn([rows[0], { start: 'x', end: '9' }, { start: '9', end: '12' }], 1)).toEqual([
      { start: '0', end: '6' },
      { start: 'x', end: '9' },
      { start: '9', end: '12' },
    ]);
    expect(runOn([rows[0], { start: 'x', end: 'y' }, rows[2]], 1)[2]).toEqual(rows[2]);
  });
});

describe('runOn with a first block that is not a whole number', () => {
  it('leaves the minutes from the change on as typed', () => {
    const rows = [{ start: '1.5', end: '6' }, { start: '6', end: '11' }];
    expect(runOn(rows, 0, null)).toEqual(rows);
  });
});

describe('adding, removing and moving blocks', () => {
  const drillList = () => answer(200, { drills: [{ drill_id: 'drl-1', name: 'Slip and counter' }, { drill_id: 'drl-2', name: 'Footwork ladder' }] });

  function setupRouted(patch: Response = answer(200, { outcome: 'updated', script: SCRIPT })) {
    const fetchMock = jest.fn(async (url: RequestInfo | URL, init?: RequestInit) =>
      init?.method === 'PATCH' ? patch : String(url).includes('/api/pilot/drill-library') ? drillList() : answer(404, {}));
    global.fetch = fetchMock as unknown as typeof fetch;
    const onSaved = jest.fn();
    render(<SessionScriptEditor script={SCRIPT} onSaved={onSaved} onCancel={jest.fn()} />);
    const sent = () => JSON.parse(String(fetchMock.mock.calls.find((call) => call[1]?.method === 'PATCH')?.[1]?.body)) as Record<string, unknown>;
    return { fetchMock, onSaved, sent };
  }

  const addDrill = async (name: string) => {
    fireEvent.click(screen.getByRole('button', { name: 'Add a drill from the library' }));
    fireEvent.click(await screen.findByRole('button', { name }));
  };

  it('a drill from the library is added last, marked New, 5 minutes from where the last block ends, and sent in add_blocks', async () => {
    const { sent } = setupRouted();

    await addDrill('Slip and counter');

    expect(block(3).getByLabelText('Title')).toHaveValue('Slip and counter');
    expect(block(3).getByLabelText('Starts at minute')).toHaveValue('11');
    expect(block(3).getByLabelText('Ends at minute')).toHaveValue('16');
    expect(block(3).getByText(/New, not saved yet/)).toBeInTheDocument();
    await act(async () => save());

    // Last, and not retitled: no order, no block_label, and nothing else is sent.
    expect(sent()).toEqual({
      script_id: 'scr-1',
      expected_updated_at: READ_AT,
      add_blocks: [{ ref: expect.any(String), kind: 'drill', drill_id: 'drl-1', start_offset_min: 11, end_offset_min: 16 }],
    });
  });

  // Codex on #2203: a drill name over 200 UTF-16 units, or one that would be cut through an emoji, is
  // shown as the server stores it and sent as block_label, so saving cannot change or corrupt it.
  it('a long drill name is shown and sent as it will be stored: cut at 200, never through an emoji', async () => {
    const long = `${'D'.repeat(199)}\u{1F94A}${'x'.repeat(60)}`;
    const fetchMock = jest.fn(async (url: RequestInfo | URL, init?: RequestInit) =>
      init?.method === 'PATCH'
        ? answer(200, { outcome: 'updated', script: SCRIPT })
        : String(url).includes('/api/pilot/drill-library') ? answer(200, { drills: [{ drill_id: 'drl-9', name: long }] }) : answer(404, {}));
    global.fetch = fetchMock as unknown as typeof fetch;
    render(<SessionScriptEditor script={SCRIPT} onSaved={jest.fn()} onCancel={jest.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: 'Add a drill from the library' }));
    fireEvent.click(await screen.findByRole('button', { name: long }));
    expect(block(3).getByLabelText('Title')).toHaveValue('D'.repeat(199));
    await act(async () => save());

    const body = JSON.parse(String(fetchMock.mock.calls.find((call) => call[1]?.method === 'PATCH')?.[1]?.body)) as { add_blocks: Record<string, unknown>[] };
    expect(body.add_blocks[0]).toMatchObject({ kind: 'drill', drill_id: 'drl-9', block_label: 'D'.repeat(199) });
  });

  it('the picker searches the drill names', async () => {
    setupRouted();
    fireEvent.click(screen.getByRole('button', { name: 'Add a drill from the library' }));
    await screen.findByRole('button', { name: 'Footwork ladder' });

    type(screen.getByLabelText('Search drills by name'), 'slip');

    expect(screen.queryByRole('button', { name: 'Footwork ladder' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Slip and counter' })).toBeInTheDocument();
  });

  it('removing a block sends remove_block_ids, re-times the rest, and sends the edited block only', async () => {
    const { sent } = setupRouted();

    fireEvent.click(screen.getByRole('button', { name: 'Remove, block 1' }));

    expect(block(1).getByLabelText('Title')).toHaveValue('Partner mirror');
    expect(block(1).getByLabelText('Starts at minute')).toHaveValue('0');
    expect(block(1).getByLabelText('Ends at minute')).toHaveValue('5');
    await act(async () => save());

    expect(sent()).toEqual({
      script_id: 'scr-1',
      expected_updated_at: READ_AT,
      blocks: [{ block_id: 'blk-2', block_label: 'Partner mirror', start_offset_min: 0, end_offset_min: 5 }],
      remove_block_ids: ['blk-1'],
    });
  });

  it('moving a block down sends the running order and the re-timed minutes', async () => {
    const { sent } = setupRouted();

    fireEvent.click(screen.getByRole('button', { name: 'Move down, block 1' }));

    expect(block(1).getByLabelText('Title')).toHaveValue('Partner mirror');
    expect(block(2).getByLabelText('Starts at minute')).toHaveValue('5');
    await act(async () => save());

    expect(sent()).toEqual({
      script_id: 'scr-1',
      expected_updated_at: READ_AT,
      blocks: [
        { block_id: 'blk-2', block_label: 'Partner mirror', start_offset_min: 0, end_offset_min: 5 },
        { block_id: 'blk-1', block_label: 'Jab Drill', start_offset_min: 5, end_offset_min: 11 },
      ],
      order: ['blk-2', 'blk-1'],
    });
  });

  it('moving a block and moving it back sends no order and nothing else; the ends of the list cannot move off it', async () => {
    const { sent } = setupRouted();

    expect(screen.getByRole('button', { name: 'Move up, block 1' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Move down, block 2' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Move up, block 2' }));
    fireEvent.click(screen.getByRole('button', { name: 'Move up, block 2' }));
    await act(async () => save());

    expect(sent()).toEqual({ script_id: 'scr-1', expected_updated_at: READ_AT });
  });

  it('an added block moved above a kept one sends order naming its ref', async () => {
    const { sent } = setupRouted();

    await addDrill('Slip and counter');
    fireEvent.click(screen.getByRole('button', { name: 'Move up, block 3' }));
    await act(async () => save());

    const body = sent() as { add_blocks: Array<{ ref: string }>; order: string[] };
    expect(body.order).toEqual(['blk-1', body.add_blocks[0].ref, 'blk-2']);
  });

  // Codex on #2199: the body is read when Save is pressed, so a drill picked while the save is in flight would be lost.
  it('while the plan saves, the open picker lets no drill be picked', async () => {
    let finish: ((value: Response) => void) | null = null;
    const fetchMock = jest.fn((url: RequestInfo | URL, init?: RequestInit) =>
      init?.method === 'PATCH'
        ? new Promise<Response>((resolve) => { finish = resolve; })
        : Promise.resolve(String(url).includes('/api/pilot/drill-library') ? drillList() : answer(404, {})));
    global.fetch = fetchMock as unknown as typeof fetch;
    const onSaved = jest.fn();
    render(<SessionScriptEditor script={SCRIPT} onSaved={onSaved} onCancel={jest.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Add a drill from the library' }));
    const drill = await screen.findByRole('button', { name: 'Footwork ladder' });
    type(block(1).getByLabelText('Title'), 'Jab Drill, longer');
    expect(drill).toBeEnabled();

    await act(async () => save());
    expect(drill).toBeDisabled();
    fireEvent.click(drill);
    expect(screen.queryByRole('group', { name: 'Block 3' })).not.toBeInTheDocument();

    await act(async () => {
      finish?.(answer(200, { outcome: 'updated', script: SCRIPT }));
    });
    expect(onSaved).toHaveBeenCalledTimes(1);
  });

  // Codex on #2199: the body is sent when Save is pressed, so a late edit would be shown and then lost.
  it('while the plan saves, the name and every block\'s title and minutes are read-only and take no change', async () => {
    let finish: ((value: Response) => void) | null = null;
    const fetchMock = jest.fn((url: RequestInfo | URL, init?: RequestInit) =>
      init?.method === 'PATCH'
        ? new Promise<Response>((resolve) => { finish = resolve; })
        : Promise.resolve(String(url).includes('/api/pilot/drill-library') ? drillList() : answer(404, {})));
    global.fetch = fetchMock as unknown as typeof fetch;
    render(<SessionScriptEditor script={SCRIPT} onSaved={jest.fn()} onCancel={jest.fn()} />);
    await addDrill('Slip and counter');
    const fields = () => [
      screen.getByLabelText('Plan name'),
      ...[1, 3].flatMap((number) => ['Title', 'Starts at minute', 'Ends at minute'].map((label) => block(number).getByLabelText(label))),
    ];
    fields().forEach((field) => expect(field).not.toHaveAttribute('readonly'));

    await act(async () => save());
    fields().forEach((field) => expect(field).toHaveAttribute('readonly'));
    type(screen.getByLabelText('Plan name'), 'Late name');
    type(block(3).getByLabelText('Title'), 'Late title');
    type(block(1).getByLabelText('Ends at minute'), '9');
    expect(screen.getByLabelText('Plan name')).toHaveValue('Tuesday juniors');
    expect(block(3).getByLabelText('Title')).toHaveValue('Slip and counter');
    expect(block(1).getByLabelText('Ends at minute')).toHaveValue('6');

    await act(async () => {
      finish?.(answer(409, { code: 'SESSION_SCRIPT_CHANGED' }));
    });
    // A refused save hands the form back for editing.
    fields().forEach((field) => expect(field).not.toHaveAttribute('readonly'));
  });

  it('a drill library that cannot be loaded is said in words, not shown as an empty list', async () => {
    global.fetch = jest.fn(async () => answer(500, { error: 'boom' })) as unknown as typeof fetch;
    render(<SessionScriptEditor script={SCRIPT} onSaved={jest.fn()} onCancel={jest.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: 'Add a drill from the library' }));

    expect(await screen.findByText(/could not be loaded, so no drills are shown/)).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Drills in the library' })).toBeNull();
  });

  it('each row button\'s accessible name starts with its visible text', () => {
    setupRouted();

    for (const [visible, name] of [['Move up', 'Move up, block 2'], ['Move down', 'Move down, block 1'], ['Remove', 'Remove, block 2']]) {
      const button = screen.getByRole('button', { name });
      expect(button).toHaveTextContent(visible);
      expect(name.startsWith(visible)).toBe(true);
    }
  });

  it('says it is loading while the library is read', () => {
    global.fetch = jest.fn(() => new Promise(() => {})) as unknown as typeof fetch;
    render(<SessionScriptEditor script={SCRIPT} onSaved={jest.fn()} onCancel={jest.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: 'Add a drill from the library' }));

    expect(screen.getByText('Loading the drill library…')).toBeInTheDocument();
  });

  it.each([
    ['SESSION_SCRIPT_ORDER_INVALID', 422, /Nothing was saved\. The running order/],
    ['SESSION_SCRIPT_BLOCK_REPEATED', 422, /Nothing was saved\. A block was named twice/],
    ['SESSION_SCRIPT_BLOCK_REF_INVALID', 422, /Nothing was saved\. A block you added was not accepted/],
    ['SESSION_SCRIPT_BLOCK_NOT_IN_SCRIPT', 422, /Nothing was saved\. A block you changed or removed is not in this plan/],
    ['SESSION_SCRIPT_DRILL_NOT_FOUND', 422, /Nothing was saved\. A drill you added is not one of this gym's drills/],
    // True for an added drill and for a copied block whose drill was withdrawn (SP-2b).
    ['SESSION_SCRIPT_DRILL_NOT_CURRENT', 409, /Nothing was saved\. A drill you added, or the drill of a block you copied, has been replaced or withdrawn\. Remove that block, then choose a drill from the drill library, which lists only current drills\./],
  ])('%s is put in plain words and nothing is saved', async (code, status, sentence) => {
    const { onSaved } = setupRouted(answer(status, { error: code }));

    fireEvent.click(screen.getByRole('button', { name: 'Remove, block 2' }));
    await act(async () => save());

    expect(screen.getByRole('alert')).toHaveTextContent(sentence);
    expect(onSaved).not.toHaveBeenCalled();
  });

  it('hands up why a new version was made', async () => {
    const { onSaved } = setupRouted(answer(200, { outcome: 'new_version', because: 'removal', script: SCRIPT }));

    fireEvent.click(screen.getByRole('button', { name: 'Remove, block 2' }));
    await act(async () => save());

    expect(onSaved).toHaveBeenCalledWith('new_version', SCRIPT, 'removal');
  });

  const LATE = {
    ...SCRIPT,
    blocks: [
      { block_id: 'blk-1', block_order: 1, block_label: 'Jab Drill', start_offset_min: 3, end_offset_min: 9 },
      { block_id: 'blk-2', block_order: 2, block_label: 'Partner mirror', start_offset_min: 9, end_offset_min: 14 },
      { block_id: 'blk-3', block_order: 3, block_label: 'Cool down', start_offset_min: 14, end_offset_min: 20 },
    ],
  } as unknown as SessionScriptWithDetail;

  function setupWith(script: SessionScriptWithDetail) {
    const fetchMock = jest.fn(async (url: RequestInfo | URL, init?: RequestInit) =>
      init?.method === 'PATCH' ? answer(200, { outcome: 'updated', script }) : String(url).includes('/api/pilot/drill-library') ? drillList() : answer(404, {}));
    global.fetch = fetchMock as unknown as typeof fetch;
    render(<SessionScriptEditor script={script} onSaved={jest.fn()} onCancel={jest.fn()} />);
    return { sent: () => JSON.parse(String(fetchMock.mock.calls.find((call) => call[1]?.method === 'PATCH')?.[1]?.body)) as Record<string, unknown> };
  }

  const starts = () => Array.from(document.querySelectorAll('ol[aria-label^="Blocks"] li')).map((li) => (within(li as HTMLElement).getByLabelText('Starts at minute') as HTMLInputElement).value);

  it('removing the first block keeps the start the first block had (minute 3)', async () => {
    const { sent } = setupWith(LATE);

    fireEvent.click(screen.getByRole('button', { name: 'Remove, block 1' }));

    expect(starts()).toEqual(['3', '8']);
    await act(async () => save());
    expect(sent()).toEqual({
      script_id: 'scr-1',
      expected_updated_at: READ_AT,
      blocks: [
        { block_id: 'blk-2', block_label: 'Partner mirror', start_offset_min: 3, end_offset_min: 8 },
        { block_id: 'blk-3', block_label: 'Cool down', start_offset_min: 8, end_offset_min: 14 },
      ],
      remove_block_ids: ['blk-1'],
    });
  });

  it('moving a block to the top keeps the start the first block had (minute 3)', () => {
    setupWith(LATE);

    fireEvent.click(screen.getByRole('button', { name: 'Move up, block 2' }));

    expect(block(1).getByLabelText('Title')).toHaveValue('Partner mirror');
    expect(starts()).toEqual(['3', '8', '14']);
  });

  it('removing two blocks sends both ids', async () => {
    const { sent } = setupWith(LATE);

    fireEvent.click(screen.getByRole('button', { name: 'Remove, block 3' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove, block 1' }));
    await act(async () => save());

    expect((sent().remove_block_ids as string[]).sort()).toEqual(['blk-1', 'blk-3']);
  });

  it('retitling an added block sends its block_label', async () => {
    const { sent } = setupRouted();

    await addDrill('Slip and counter');
    type(block(3).getByLabelText('Title'), 'Slip, my way');
    await act(async () => save());

    expect((sent() as { add_blocks: unknown[] }).add_blocks).toEqual([
      { ref: expect.any(String), kind: 'drill', drill_id: 'drl-1', block_label: 'Slip, my way', start_offset_min: 11, end_offset_min: 16 },
    ]);
  });

  it.each([
    ['whole minutes', 'Starts at minute', '2.5', /Block 3 needs whole minutes/],
    ['an end not after the start', 'Ends at minute', '11', /Block 3 needs whole minutes, with its end after its start/],
    ['an end past the last minute', 'Ends at minute', '1441', /Block 3 ends after minute 1440/],
  ])('invalid minutes typed into an added block (%s) are named and nothing is sent', async (_case, field, value, sentence) => {
    const { fetchMock } = setupRouted();

    await addDrill('Slip and counter');
    type(block(3).getByLabelText(field), value);
    await act(async () => save());

    expect(screen.getByRole('alert')).toHaveTextContent(sentence);
    expect(fetchMock.mock.calls.some((call) => call[1]?.method === 'PATCH')).toBe(false);
  });

  it('an empty plan takes a drill as its first block, from minute 0 for 5 minutes', async () => {
    const { sent } = setupWith({ ...SCRIPT, blocks: [] } as unknown as SessionScriptWithDetail);

    expect(screen.getByText(/This plan has no blocks/)).toBeInTheDocument();
    await addDrill('Footwork ladder');
    expect(block(1).getByLabelText('Starts at minute')).toHaveValue('0');
    expect(block(1).getByLabelText('Ends at minute')).toHaveValue('5');
    expect(screen.queryByText(/This plan has no blocks/)).toBeNull();
    await act(async () => save());

    expect(sent()).toEqual({
      script_id: 'scr-1',
      expected_updated_at: READ_AT,
      add_blocks: [{ ref: expect.any(String), kind: 'drill', drill_id: 'drl-2', start_offset_min: 0, end_offset_min: 5 }],
    });
  });

  it('removing every block sends every id and says the plan has no blocks', async () => {
    const { sent } = setupRouted();

    fireEvent.click(screen.getByRole('button', { name: 'Remove, block 1' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove, block 1' }));

    expect(screen.getByText(/This plan has no blocks/)).toBeInTheDocument();
    await act(async () => save());
    expect(sent()).toEqual({ script_id: 'scr-1', expected_updated_at: READ_AT, remove_block_ids: ['blk-1', 'blk-2'] });
  });

  it('a first block whose start is not a whole number is not re-timed from 0', () => {
    setupWith({
      ...SCRIPT,
      blocks: [
        { block_id: 'blk-1', block_order: 1, block_label: 'A', start_offset_min: 0, end_offset_min: 6 },
        { block_id: 'blk-2', block_order: 2, block_label: 'B', start_offset_min: 6, end_offset_min: 11 },
      ],
    } as unknown as SessionScriptWithDetail);

    type(block(1).getByLabelText('Starts at minute'), '2.5');
    fireEvent.click(screen.getByRole('button', { name: 'Move down, block 1' }));

    expect(block(1).getByLabelText('Title')).toHaveValue('B');
    expect(starts()).toEqual(['6', '2.5']);
  });

  describe('keyboard focus stays on a control that exists', () => {
    it('after Move up or Move down, on the same button of the moved block', () => {
      setupWith(LATE);

      fireEvent.click(screen.getByRole('button', { name: 'Move down, block 1' }));
      expect(screen.getByRole('button', { name: 'Move down, block 2' })).toHaveFocus();

      fireEvent.click(screen.getByRole('button', { name: 'Move up, block 2' }));
      expect(screen.getByRole('button', { name: 'Move up, block 1' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Move down, block 1' })).toHaveFocus();
    });

    it('after a move to the top or the bottom, on the block\'s other move button', () => {
      setupWith(LATE);

      fireEvent.click(screen.getByRole('button', { name: 'Move up, block 2' }));
      expect(screen.getByRole('button', { name: 'Move down, block 1' })).toHaveFocus();

      fireEvent.click(screen.getByRole('button', { name: 'Move down, block 2' }));
      expect(screen.getByRole('button', { name: 'Move down, block 3' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Move up, block 3' })).toHaveFocus();
    });

    it('after Remove, on the next row\'s Remove, else the previous row\'s, else Add a drill', () => {
      setupWith(LATE);

      fireEvent.click(screen.getByRole('button', { name: 'Remove, block 2' }));
      expect(screen.getByRole('button', { name: 'Remove, block 2' })).toHaveFocus();
      expect(block(2).getByLabelText('Title')).toHaveValue('Cool down');

      fireEvent.click(screen.getByRole('button', { name: 'Remove, block 2' }));
      expect(screen.getByRole('button', { name: 'Remove, block 1' })).toHaveFocus();

      fireEvent.click(screen.getByRole('button', { name: 'Remove, block 1' }));
      expect(screen.getByRole('button', { name: 'Add a drill from the library' })).toHaveFocus();
    });

    it('when its target is not on screen, on the plan name: the last block removed while the picker is open', async () => {
      setupRouted();
      fireEvent.click(screen.getByRole('button', { name: 'Add a drill from the library' }));
      await screen.findByRole('button', { name: 'Footwork ladder' });

      fireEvent.click(screen.getByRole('button', { name: 'Remove, block 2' }));
      fireEvent.click(screen.getByRole('button', { name: 'Remove, block 1' }));

      expect(screen.getByLabelText('Plan name')).toHaveFocus();
    });

    it('after a drill is picked, in the new block\'s title; after the picker is closed, on Add a drill', async () => {
      setupRouted();

      await addDrill('Slip and counter');
      expect(block(3).getByLabelText('Title')).toHaveFocus();

      fireEvent.click(screen.getByRole('button', { name: 'Add a drill from the library' }));
      await screen.findByRole('button', { name: 'Footwork ladder' });
      fireEvent.click(screen.getByRole('button', { name: 'Close the drill library' }));
      expect(screen.getByRole('button', { name: 'Add a drill from the library' })).toHaveFocus();
    });

    it('when the picker opens, on its heading (Codex on #2199)', async () => {
      setupRouted();

      fireEvent.click(screen.getByRole('button', { name: 'Add a drill from the library' }));

      expect(screen.getByRole('heading', { name: 'Add a drill from the library' })).toHaveFocus();
      await screen.findByRole('button', { name: 'Footwork ladder' });
    });
  });
});

describe('writing a text block and copying a block (SP-2b)', () => {
  const PLANS = { scripts: [{ script_id: 'scr-1', name: 'Tuesday juniors' }, { script_id: 'scr-9', name: 'Saturday seniors' }] };
  const DETAILS: Record<string, unknown> = {
    'scr-1': { script: { ...SCRIPT, blocks: SCRIPT.blocks.map((stored) => ({ ...stored, block_kind: 'drill_round', contact_level: 'none' })) } },
    'scr-9': {
      script: {
        script_id: 'scr-9',
        name: 'Saturday seniors',
        blocks: [
          { block_id: 'blk-90', block_label: 'Body shots', block_kind: 'drill_round', contact_level: 'controlled_sparring' },
          { block_id: 'blk-92', block_label: `  ${'L'.repeat(250)}`, block_kind: 'reflection', contact_level: 'none' },
          { block_id: 'blk-93', block_label: '   ', block_kind: 'transition', contact_level: 'none' },
          { block_id: 'blk-94', block_label: `${'E'.repeat(199)}\u{1F94A}tail`, block_kind: 'reflection', contact_level: 'none' },
          { block_id: 'blk-95', block_label: `${'S'.repeat(199)} T`, block_kind: 'reflection', contact_level: 'none' },
        ],
      },
    },
  };

  function setupAll(patch: Response | Promise<Response> = answer(200, { outcome: 'updated', script: SCRIPT })) {
    const fetchMock = jest.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'PATCH') return patch;
      const address = String(url);
      const id = new URLSearchParams(address.split('?')[1] ?? '').get('script_id');
      if (id) return answer(200, DETAILS[id]);
      return address === '/api/pilot/session-scripts' ? answer(200, PLANS) : answer(404, {});
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    const onSaved = jest.fn();
    render(<SessionScriptEditor script={SCRIPT} onSaved={onSaved} onCancel={jest.fn()} />);
    const patched = () => fetchMock.mock.calls.some((call) => call[1]?.method === 'PATCH');
    const sent = () => JSON.parse(String(fetchMock.mock.calls.find((call) => call[1]?.method === 'PATCH')?.[1]?.body)) as Record<string, unknown>;
    return { onSaved, patched, sent };
  }

  const textForm = () => within(screen.getByRole('region', { name: 'Write a text block' }));
  const write = (fields: { kind: string; title: string; words?: string; contact?: string }) => {
    fireEvent.click(screen.getByRole('button', { name: 'Write a text block' }));
    type(textForm().getByLabelText('Kind of block'), fields.kind);
    type(textForm().getByLabelText('Title'), fields.title);
    if (fields.words !== undefined) type(textForm().getByLabelText('What to say'), fields.words);
    if (fields.contact !== undefined) type(textForm().getByLabelText('Contact level'), fields.contact);
    fireEvent.click(textForm().getByRole('button', { name: 'Add this block' }));
  };
  const copy = async (plan: string, choice: string) => {
    fireEvent.click(screen.getByRole('button', { name: 'Copy a block from a plan' }));
    fireEvent.click(await screen.findByRole('button', { name: plan }));
    fireEvent.click(await screen.findByRole('button', { name: choice }));
  };

  it('a text block goes last, marked New with its kind and the contact level chosen, and is sent as exactly the text shape', async () => {
    const { sent } = setupAll();

    write({ kind: 'instruction', title: 'Guard talk', words: 'Hands up, chin down.', contact: 'light_technical' });

    expect(screen.queryByRole('region', { name: 'Write a text block' })).toBeNull();
    expect(block(3).getByText('New, not saved yet: Instruction block you wrote (Light technical contact)')).toBeInTheDocument();
    expect(block(3).getByText('What to say: Hands up, chin down.')).toBeInTheDocument();
    expect(block(3).getByLabelText('Title')).toHaveValue('Guard talk');
    expect(block(3).getByLabelText('Starts at minute')).toHaveValue('11');
    expect(block(3).getByLabelText('Ends at minute')).toHaveValue('16');
    // Keyboard focus: in the new block's title.
    expect(block(3).getByLabelText('Title')).toHaveFocus();
    await act(async () => save());

    expect(sent()).toEqual({
      script_id: 'scr-1',
      expected_updated_at: READ_AT,
      add_blocks: [{
        ref: expect.any(String),
        kind: 'text',
        block_kind: 'instruction',
        block_label: 'Guard talk',
        text: 'Hands up, chin down.',
        contact_level: 'light_technical',
        start_offset_min: 11,
        end_offset_min: 16,
      }],
    });
  });

  it('a text block is not added without a contact level, and nothing is sent', async () => {
    const { patched } = setupAll();

    write({ kind: 'instruction', title: 'Guard talk', words: 'Hands up.' });

    expect(textForm().getByRole('alert')).toHaveTextContent('Choose the contact level. A text block has none until you choose one.');
    expect(screen.queryByRole('group', { name: 'Block 3' })).toBeNull();
    // Save is refused while the form holds a block not added: it would be lost.
    await act(async () => save());
    expect(screen.getByText('Add the text block you are writing, or close its form, before you save.')).toBeInTheDocument();
    expect(patched()).toBe(false);
  });

  it('a text block of a kind that needs words is not added without them', () => {
    setupAll();

    write({ kind: 'teaching_minute', title: 'Why we slip', contact: 'none' });

    expect(textForm().getByRole('alert')).toHaveTextContent('Write what to say in this block.');
    expect(screen.queryByRole('group', { name: 'Block 3' })).toBeNull();
  });

  it('a transition with no words is added and sent with empty text', async () => {
    const { sent } = setupAll();

    write({ kind: 'transition', title: 'Water', contact: 'none' });
    expect(block(3).getByText('New, not saved yet: Transition block you wrote (No contact)')).toBeInTheDocument();
    expect(block(3).getByText('What to say: Not written yet')).toBeInTheDocument();
    await act(async () => save());

    expect((sent() as { add_blocks: unknown[] }).add_blocks).toEqual([{
      ref: expect.any(String), kind: 'text', block_kind: 'transition', block_label: 'Water', text: '', contact_level: 'none', start_offset_min: 11, end_offset_min: 16,
    }]);
  });

  it('a copy goes last, marked New with its plan, kind and contact level, and is sent as exactly the copy shape', async () => {
    const { sent } = setupAll();

    await copy('Saturday seniors', 'Body shots (Drill, Controlled sparring)');

    expect(screen.queryByRole('region', { name: 'Copy a block from a plan' })).toBeNull();
    expect(block(3).getByText('New, not saved yet: copy of Body shots from Saturday seniors (Drill, Controlled sparring)')).toBeInTheDocument();
    expect(block(3).getByLabelText('Title')).toHaveValue('Body shots');
    expect(block(3).getByLabelText('Title')).toHaveFocus();
    await act(async () => save());

    // The title shown is the title sent, so a later rename of the source cannot replace it (reviewer G).
    expect(sent()).toEqual({
      script_id: 'scr-1',
      expected_updated_at: READ_AT,
      add_blocks: [{ ref: expect.any(String), kind: 'copy', block_id: 'blk-90', block_label: 'Body shots', start_offset_min: 11, end_offset_min: 16 }],
    });
  });

  // Reviewer G: the title sent is the title the coach saw -- the source's as read, trimmed and cut to the
  // server's 200; a source with no title must be titled before Save.
  it('a copy sends the title shown: a long one cut to 200, and one with no title must be titled first', async () => {
    const { sent, patched } = setupAll();

    fireEvent.click(screen.getByRole('button', { name: 'Copy a block from a plan' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Saturday seniors' }));
    fireEvent.click(await screen.findByRole('button', { name: /^L{250} \(Reflection/ }));
    expect(block(3).getByLabelText('Title')).toHaveValue('L'.repeat(200));
    await copy('Saturday seniors', 'No title (Transition, No contact)');
    expect(block(4).getByText('New, not saved yet: copy of a block with no title from Saturday seniors (Transition, No contact)')).toBeInTheDocument();
    expect(block(4).getByLabelText('Title')).toHaveValue('');

    await act(async () => save());
    expect(screen.getByRole('alert')).toHaveTextContent('Block 4 needs a title.');
    expect(patched()).toBe(false);

    type(block(4).getByLabelText('Title'), 'Water');
    await act(async () => save());
    expect((sent() as { add_blocks: { block_label: string }[] }).add_blocks.map((added) => added.block_label)).toEqual(['L'.repeat(200), 'Water']);
  });

  // Reviewers F and G: the server counts UTF-16 units and trims, so the cut keeps no half emoji and no
  // end space -- what is sent is what the server stores.
  it('the 200 cut never keeps half an emoji or an end space', async () => {
    const { sent } = setupAll();

    fireEvent.click(screen.getByRole('button', { name: 'Copy a block from a plan' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Saturday seniors' }));
    fireEvent.click(await screen.findByRole('button', { name: /^E{199}/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Copy a block from a plan' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Saturday seniors' }));
    fireEvent.click(await screen.findByRole('button', { name: /^S{199} T/ }));
    await act(async () => save());

    expect((sent() as { add_blocks: { block_label: string }[] }).add_blocks.map((added) => added.block_label)).toEqual(['E'.repeat(199), 'S'.repeat(199)]);
  });

  it('closing the copy picker while the plan saves puts focus on the plan name, not on nothing (reviewer F)', async () => {
    let finish: ((value: Response) => void) | null = null;
    setupAll(new Promise<Response>((resolve) => { finish = resolve; }));
    fireEvent.click(screen.getByRole('button', { name: 'Copy a block from a plan' }));
    await screen.findByRole('button', { name: 'Saturday seniors' });

    await act(async () => save());
    expect(screen.getByRole('button', { name: 'Saving…' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Close without copying' }));

    expect(screen.getByLabelText('Plan name')).toHaveFocus();
    await act(async () => {
      finish?.(answer(409, { error: 'SESSION_SCRIPT_CHANGED' }));
    });
  });

  it('the "add or close the text block" message also goes when the block is added (reviewer F)', async () => {
    setupAll();
    fireEvent.click(screen.getByRole('button', { name: 'Write a text block' }));
    await act(async () => save());
    expect(screen.getByRole('alert')).toHaveTextContent('Add the text block you are writing');

    type(textForm().getByLabelText('Kind of block'), 'close');
    type(textForm().getByLabelText('Title'), 'Line up');
    type(textForm().getByLabelText('Contact level'), 'none');
    fireEvent.click(textForm().getByRole('button', { name: 'Add this block' }));

    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('words the eye cannot see show as not written, as the server stores them', () => {
    setupAll();

    write({ kind: 'transition', title: 'Water', words: '\u2800\uFE0F', contact: 'none' });

    expect(block(3).getByText('What to say: Not written yet')).toBeInTheDocument();
  });

  it('the "add or close the text block" message goes when the form is closed', async () => {
    setupAll();
    fireEvent.click(screen.getByRole('button', { name: 'Write a text block' }));

    await act(async () => save());
    expect(screen.getByRole('alert')).toHaveTextContent('Add the text block you are writing, or close its form, before you save.');
    fireEvent.click(textForm().getByRole('button', { name: 'Close without adding' }));

    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('a retitled copy sends its block_label', async () => {
    const { sent } = setupAll();

    await copy('Saturday seniors', 'Body shots (Drill, Controlled sparring)');
    type(block(3).getByLabelText('Title'), 'Body shots, light');
    await act(async () => save());

    expect((sent() as { add_blocks: unknown[] }).add_blocks).toEqual([
      { ref: expect.any(String), kind: 'copy', block_id: 'blk-90', block_label: 'Body shots, light', start_offset_min: 11, end_offset_min: 16 },
    ]);
  });

  it('a block of this plan itself may be copied', async () => {
    const { sent } = setupAll();

    await copy('Tuesday juniors (this plan)', 'Jab Drill (Drill, No contact)');
    await act(async () => save());

    expect((sent() as { add_blocks: unknown[] }).add_blocks).toEqual([
      { ref: expect.any(String), kind: 'copy', block_id: 'blk-1', block_label: 'Jab Drill', start_offset_min: 11, end_offset_min: 16 },
    ]);
  });

  it('new blocks of each kind move and are removed like any block, and go in add_blocks in running order', async () => {
    const { sent } = setupAll();

    write({ kind: 'close', title: 'Line up', contact: 'none' });
    await copy('Saturday seniors', 'Body shots (Drill, Controlled sparring)');
    write({ kind: 'reflection', title: 'One word', words: 'What did you learn?', contact: 'none' });
    // The copy (added second) above the close block (added first), re-timed; the reflection removed.
    fireEvent.click(screen.getByRole('button', { name: 'Move up, block 4' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove, block 5' }));
    await act(async () => save());

    const body = sent() as { add_blocks: Array<{ ref: string; kind: string; start_offset_min: number }>; order?: string[] };
    expect(body.add_blocks.map((add) => [add.kind, add.start_offset_min])).toEqual([['copy', 11], ['text', 16]]);
    expect(new Set(body.add_blocks.map((add) => add.ref)).size).toBe(2);
    // New blocks last, in add_blocks order, is the server's own default: no order is sent.
    expect(body.order).toBeUndefined();
  });

  it('a text block moved above a kept block sends order naming its ref', async () => {
    const { sent } = setupAll();

    write({ kind: 'arrival', title: 'Wraps on', contact: 'none' });
    fireEvent.click(screen.getByRole('button', { name: 'Move up, block 3' }));
    fireEvent.click(screen.getByRole('button', { name: 'Move up, block 2' }));
    await act(async () => save());

    const body = sent() as { add_blocks: Array<{ ref: string; start_offset_min: number }>; order: string[] };
    expect(body.order).toEqual([body.add_blocks[0].ref, 'blk-1', 'blk-2']);
    expect(body.add_blocks[0].start_offset_min).toBe(0);
  });

  it('keyboard focus goes into the text form or the copy picker when it opens, and back to its button when it closes', async () => {
    setupAll();

    fireEvent.click(screen.getByRole('button', { name: 'Write a text block' }));
    expect(textForm().getByLabelText('Kind of block')).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: 'Close without adding' }));
    expect(screen.getByRole('button', { name: 'Write a text block' })).toHaveFocus();

    fireEvent.click(screen.getByRole('button', { name: 'Copy a block from a plan' }));
    expect(screen.getByRole('region', { name: 'Copy a block from a plan' })).toHaveFocus();
    await screen.findByRole('button', { name: 'Saturday seniors' });
    fireEvent.click(screen.getByRole('button', { name: 'Close without copying' }));
    expect(screen.getByRole('button', { name: 'Copy a block from a plan' })).toHaveFocus();
  });

  it('while a save is in flight, no block can be copied in: it would miss the save', async () => {
    setupAll(new Promise<Response>(() => {}));

    fireEvent.click(screen.getByRole('button', { name: 'Copy a block from a plan' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Saturday seniors' }));
    const choice = await screen.findByRole('button', { name: /^Body shots/ });
    await act(async () => save());

    expect(screen.getByRole('button', { name: 'Saving…' })).toBeDisabled();
    expect(choice).toBeDisabled();
  });

  it.each([
    ['SESSION_SCRIPT_BLOCK_KIND_INVALID', 422, /^Nothing was saved\. A text block you wrote has a kind of block that was not accepted\. Remove it and write it again\.$/],
    ['SESSION_SCRIPT_BLOCK_CONTACT_INVALID', 422, /^Nothing was saved\. A block you wrote or copied does not have a contact level from the contact ladder\. Remove that block, then write a text block and choose its contact level, or add a drill from the library\.$/],
    ['SESSION_SCRIPT_BLOCK_TEXT_INVALID', 422, /^Nothing was saved\. The words of a text block you wrote were not accepted: every kind but Arrival, Transition and Close needs words, and they can be 1000 characters at most\. Remove it and write it again\.$/],
    ['SESSION_SCRIPT_COPY_SOURCE_NOT_FOUND', 422, /^Nothing was saved\. A block you copied could not be found in this gym's plans\. Remove that block and copy one from the plans again\.$/],
    ['SESSION_SCRIPT_COPY_CONTACT_ABOVE_DRILL', 422, /^Nothing was saved\. A block you copied runs at more contact than its drill now allows: the gym has lowered that drill's contact level\. Remove that block, or add the drill from the library, which carries its new level\.$/],
    ['SESSION_SCRIPT_DRILL_NOT_CURRENT', 409, /^Nothing was saved\. A drill you added, or the drill of a block you copied, has been replaced or withdrawn\./],
  ])('%s is put in plain words, nothing is saved, and the new block stays as it was', async (code, status, sentence) => {
    const { onSaved } = setupAll(answer(status, { error: code }));

    await copy('Saturday seniors', 'Body shots (Drill, Controlled sparring)');
    await act(async () => save());

    expect(screen.getByRole('alert')).toHaveTextContent(sentence);
    expect(screen.getByRole('alert').className).not.toMatch(/locked/);
    expect(onSaved).not.toHaveBeenCalled();
    expect(block(3).getByText(/New, not saved yet: copy of Body shots/)).toBeInTheDocument();
  });
});

// LIVEMIN-1 PR b (App Overwatch on #2751, 07:51Z and 07:56Z): a step with no set minutes. One plan, the
// one on screen. While the coach types its end only that box changes; leaving the box reads it once and
// re-times the later steps. Save, a Move, a Remove and an Add finish an open box first.
type Row = readonly [label: string, start: number, end: number, set: boolean, contact?: string];
const planOf = (rows: readonly Row[]) => ({
  ...SCRIPT,
  blocks: rows.map(([label, start, end, set, contact], at) => ({
    block_id: `blk-${label.toLowerCase().replace(/\s+/g, '-')}`, block_order: at + 1, block_label: label,
    start_offset_min: start, end_offset_min: end, minutes_set: set,
    contact_level: contact ?? (set ? 'none' : 'controlled_sparring'),
  })),
} as unknown as SessionScriptWithDetail);

describe('a step with no set minutes (LIVEMIN-1)', () => {
  const minutes = (number: number) => [
    block(number).getByLabelText('Starts at minute'),
    block(number).getByLabelText('Ends at minute'),
  ].map((field) => (field as HTMLInputElement).value);
  const endBox = (number: number) => block(number).getByLabelText('Ends at minute');
  /** One visit to a box: type, then leave it. */
  const enter = (number: number, value: string, field = 'Ends at minute') => {
    const box = block(number).getByLabelText(field);
    type(box, value);
    fireEvent.blur(box);
  };
  const patched = (fetchMock: jest.Mock) => fetchMock.mock.calls.some((call) => call[1]?.method === 'PATCH');
  const refuses = async (fetchMock: jest.Mock, number: number) => {
    await act(async () => save());
    expect(screen.getByRole('alert')).toHaveTextContent(`Block ${number}: finish typing the minute it ends, or clear it, before you save.`);
    expect(patched(fetchMock)).toBe(false);
  };

  const SEQ = planOf([['Warm-up', 0, 20, true], ['Sparring', 20, 25, false], ['Bag work', 25, 33, true]]);

  it('shows its start, read-only, an empty end and the plan\'s words, never the placeholder end; a set step shows both', () => {
    setup(undefined, planOf([
      ['Warm-up', 0, 20, true], ['Sparring', 20, 25, false], ['Footwork', 20, 25, false, 'none'], ['Bag work', 25, 33, true],
    ]));

    expect(minutes(1)).toEqual(['0', '20']);
    expect(minutes(2)).toEqual(['20', '']);
    expect(block(2).getByLabelText('Starts at minute')).toHaveAttribute('readonly');
    expect(block(1).getByLabelText('Starts at minute')).not.toHaveAttribute('readonly');
    expect(block(2).getByText('You set the time. Type the minute it ends to set its time.')).toBeInTheDocument();
    expect(block(3).getByText('No set time. Type the minute it ends to set its time.')).toBeInTheDocument();
    expect(endBox(2)).toHaveAccessibleDescription('You set the time. Type the minute it ends to set its time.');
    type(block(2).getByLabelText('Starts at minute'), '3');
    expect(minutes(2)).toEqual(['20', '']);
  });

  it('while the coach types only that box changes; leaving it re-times the plan once, and a step inside it never moves', () => {
    setup(undefined, planOf([
      ['Warm-up', 0, 20, true], ['Sparring', 20, 30, false], ['Partner drill', 22, 26, true], ['Bag work', 30, 38, true],
    ]));

    type(endBox(2), '4');
    expect(minutes(2)).toEqual(['20', '4']);
    expect(minutes(4)).toEqual(['30', '38']);
    type(endBox(2), '45');
    expect(minutes(4)).toEqual(['30', '38']);
    fireEvent.blur(endBox(2));
    expect(minutes(2)).toEqual(['20', '45']);
    expect(minutes(3)).toEqual(['22', '26']);
    expect(minutes(4)).toEqual(['45', '53']);
    // The words keep their place, unseen, so nothing below moves as the box is left (reviewer K).
    expect(block(2).getByText(/Type the minute it ends/).closest('p')).toHaveClass('invisible');
    expect(block(2).getByText(/Type the minute it ends/).closest('p')).toHaveAttribute('aria-hidden', 'true');
    expect(endBox(2)).not.toHaveAttribute('aria-describedby');
  });

  it('two steps side by side: 22 for the first leaves Bag work at 25, where the other ends; 45 gives 45-53', () => {
    setup(undefined, planOf([['Warm-up', 0, 20, true], ['Sparring', 20, 25, false], ['Inside work', 20, 25, false], ['Bag work', 25, 33, true]]));

    enter(2, '22');
    expect(minutes(2)).toEqual(['20', '22']);
    expect(minutes(4)).toEqual(['25', '33']);
    enter(2, '45');
    expect(minutes(4)).toEqual(['45', '53']);
  });

  it('clearing an end puts the step back at its placeholder length, not set, and the steps after it with it', async () => {
    const { sent } = setup(undefined, SEQ);

    enter(2, '40');
    expect(minutes(3)).toEqual(['40', '48']);
    enter(2, '');
    expect(minutes(2)).toEqual(['20', '']);
    expect(minutes(3)).toEqual(['25', '33']);
    expect(block(2).getByText('You set the time. Type the minute it ends to set its time.')).toBeInTheDocument();
    await act(async () => save());
    expect(sent()).toEqual({ script_id: 'scr-1', expected_updated_at: READ_AT });
  });

  it('Save sends set_minutes for the typed step only, with the steps it moved', async () => {
    const { sent } = setup(undefined, SEQ);

    enter(2, '40');
    await act(async () => save());
    expect(sent()).toEqual({
      script_id: 'scr-1',
      expected_updated_at: READ_AT,
      blocks: [
        { block_id: 'blk-sparring', block_label: 'Sparring', start_offset_min: 20, end_offset_min: 40, set_minutes: true },
        { block_id: 'blk-bag-work', block_label: 'Bag work', start_offset_min: 40, end_offset_min: 48 },
      ],
    });
  });

  it('typing the placeholder\'s own end still sets the step', async () => {
    const { sent } = setup(undefined, SEQ);

    enter(2, '25');
    await act(async () => save());
    expect(sent().blocks).toEqual([
      { block_id: 'blk-sparring', block_label: 'Sparring', start_offset_min: 20, end_offset_min: 25, set_minutes: true },
    ]);
  });

  it('a step not set that is only moved is sent with its new minutes and no set_minutes, and its end stays empty', async () => {
    const { sent } = setup(undefined, planOf([['Warm-up', 0, 20, true], ['Bag work', 20, 28, true], ['Sparring', 28, 33, false]]));

    fireEvent.click(screen.getByRole('button', { name: 'Move up, block 3' }));
    expect(minutes(2)).toEqual(['20', '']);
    expect(minutes(3)).toEqual(['25', '33']);
    await act(async () => save());
    expect(sent().blocks).toEqual([
      { block_id: 'blk-sparring', block_label: 'Sparring', start_offset_min: 20, end_offset_min: 25 },
      { block_id: 'blk-bag-work', block_label: 'Bag work', start_offset_min: 25, end_offset_min: 33 },
    ]);
  });

  it('a set step whose minutes the coach typed stays where the coach put it', () => {
    setup(undefined, planOf([['Warm-up', 0, 10, true], ['Sparring', 10, 15, false], ['Bag work', 15, 23, true], ['Cool down', 23, 28, true]]));

    enter(3, '18', 'Starts at minute');
    enter(2, '20');
    expect(minutes(3)).toEqual(['18', '23']);
  });

  it('a correction after leaving the box re-times from the plan on screen (accepted by App Overwatch): B 6, then 7, leaves C at 8-9', () => {
    setup(undefined, planOf([['A', 0, 4, true], ['B', 4, 9, false], ['C', 7, 8, true]]));
    enter(2, '6');
    expect(minutes(3)).toEqual(['7', '8']);
    enter(2, '7');
    expect(minutes(3)).toEqual(['8', '9']);
  });

  it('typing in a second end box while one is open finishes the first, with no blur between (reviewer K)', () => {
    setup(undefined, planOf([['A', 0, 5, false], ['B', 5, 10, false], ['C', 10, 15, true]]));
    type(endBox(1), '8');
    type(endBox(2), '20');
    fireEvent.blur(endBox(2));
    expect(minutes(1)).toEqual(['0', '8']);
    expect(minutes(2)).toEqual(['8', '20']);
    expect(minutes(3)).toEqual(['20', '25']);
  });

  it('typing a title or a set step\'s minutes while an end box is open finishes that box first (reviewer K)', () => {
    setup(undefined, SEQ);
    type(endBox(2), '40');
    type(block(1).getByLabelText('Title'), 'Warm up well');
    expect(minutes(2)).toEqual(['20', '40']);
    expect(minutes(3)).toEqual(['40', '48']);
    type(endBox(2), '30');
    enter(3, '50');
    expect(minutes(2)).toEqual(['20', '30']);
    expect(minutes(3)).toEqual(['30', '50']);
  });

  it('Enter finishes the box and re-times the plan, and does not save', () => {
    const { fetchMock } = setup(undefined, SEQ);

    type(endBox(2), '40');
    // false: Enter's default, submitting the form, is stopped.
    expect(fireEvent.keyDown(endBox(2), { key: 'Enter' })).toBe(false);
    expect(minutes(3)).toEqual(['40', '48']);
    expect(patched(fetchMock)).toBe(false);
  });

  // App Overwatch's seven cases (ns = not set).
  describe('the seven cases', () => {
    it('A 0-5 ns, B 5-8, C 8-13 ns, D 13-16: C "6", A 1 gives A 0-1, B 1-4, C 4 and "6", D 9-12; Save refuses block 3', async () => {
      const { fetchMock } = setup(undefined, planOf([['A', 0, 5, false], ['B', 5, 8, true], ['C', 8, 13, false], ['D', 13, 16, true]]));
      enter(3, '6');
      enter(1, '1');
      expect(minutes(1)).toEqual(['0', '1']);
      expect(minutes(2)).toEqual(['1', '4']);
      expect(minutes(3)).toEqual(['4', '6']);
      expect(minutes(4)).toEqual(['9', '12']);
      await refuses(fetchMock, 3);
    });

    it('A 0-5, B 5-10 ns, C 10-17, D 17-22 ns: B "3", D "13", remove A gives B 0 and "3", C 5-12, D 12 and "13"; Save refuses block 1', async () => {
      const { fetchMock } = setup(undefined, planOf([['A', 0, 5, true], ['B', 5, 10, false], ['C', 10, 17, true], ['D', 17, 22, false]]));
      enter(2, '3');
      enter(4, '13');
      fireEvent.click(screen.getByRole('button', { name: 'Remove, block 1' }));
      expect(minutes(1)).toEqual(['0', '3']);
      expect(minutes(2)).toEqual(['5', '12']);
      expect(minutes(3)).toEqual(['12', '13']);
      await refuses(fetchMock, 1);
    });

    it('A 0-5 ns, B 5-10 ns, C 10-15, D 15-20: A 8, B 10 gives B 8-10, C 10-15, D 15-20; Save sends it', async () => {
      const { sent } = setup(undefined, planOf([['A', 0, 5, false], ['B', 5, 10, false], ['C', 10, 15, true], ['D', 15, 20, true]]));
      enter(1, '8');
      enter(2, '10');
      expect(minutes(2)).toEqual(['8', '10']);
      expect(minutes(3)).toEqual(['10', '15']);
      expect(minutes(4)).toEqual(['15', '20']);
      await act(async () => save());
      expect(sent().blocks).toEqual([
        { block_id: 'blk-a', block_label: 'A', start_offset_min: 0, end_offset_min: 8, set_minutes: true },
        { block_id: 'blk-b', block_label: 'B', start_offset_min: 8, end_offset_min: 10, set_minutes: true },
      ]);
    });

    it('A 0-9 ns, B 9-19, C 19-24, D 24-32, E 32-36 ns: E "27", remove D, A 2 gives B 2-12, C 12-17, E 17 and "27"; Save refuses block 4', async () => {
      const { fetchMock } = setup(undefined, planOf([['A', 0, 9, false], ['B', 9, 19, true], ['C', 19, 24, true], ['D', 24, 32, true], ['E', 32, 36, false]]));
      enter(5, '27');
      fireEvent.click(screen.getByRole('button', { name: 'Remove, block 4' }));
      enter(1, '2');
      expect(minutes(2)).toEqual(['2', '12']);
      expect(minutes(3)).toEqual(['12', '17']);
      expect(minutes(4)).toEqual(['17', '27']);
      await refuses(fetchMock, 4);
    });

    it('A 0-11, B 11-19 ns, C 11-13 ns, D 19-25: B 22, C 18 gives D 22-28; Save sends it', async () => {
      const { sent } = setup(undefined, planOf([['A', 0, 11, true], ['B', 11, 19, false], ['C', 11, 13, false], ['D', 19, 25, true]]));
      enter(2, '22');
      enter(3, '18');
      expect(minutes(4)).toEqual(['22', '28']);
      await act(async () => save());
      expect(sent().blocks).toEqual([
        { block_id: 'blk-b', block_label: 'B', start_offset_min: 11, end_offset_min: 22, set_minutes: true },
        { block_id: 'blk-c', block_label: 'C', start_offset_min: 11, end_offset_min: 18, set_minutes: true },
        { block_id: 'blk-d', block_label: 'D', start_offset_min: 22, end_offset_min: 28 },
      ]);
    });

    it('A 0-3, B 3-14 ns, C 10-14 ns, D 14-24, E 24-31: B 11, remove D, C 14 gives C 10-14, E 14-21; Save sends it', async () => {
      const { sent } = setup(undefined, planOf([['A', 0, 3, true], ['B', 3, 14, false], ['C', 10, 14, false], ['D', 14, 24, true], ['E', 24, 31, true]]));
      enter(2, '11');
      fireEvent.click(screen.getByRole('button', { name: 'Remove, block 4' }));
      enter(3, '14');
      expect(minutes(3)).toEqual(['10', '14']);
      expect(minutes(4)).toEqual(['14', '21']);
      await act(async () => save());
      expect(sent()).toEqual({
        script_id: 'scr-1',
        expected_updated_at: READ_AT,
        blocks: [
          { block_id: 'blk-b', block_label: 'B', start_offset_min: 3, end_offset_min: 11, set_minutes: true },
          { block_id: 'blk-c', block_label: 'C', start_offset_min: 10, end_offset_min: 14, set_minutes: true },
          { block_id: 'blk-e', block_label: 'E', start_offset_min: 14, end_offset_min: 21 },
        ],
        remove_block_ids: ['blk-d'],
      });
    });

    it('A 0-5 ns, B 5-10 ns, C 10-15: B 12, then A 8 gives A 0-8, B 8-15, C 15-20; Save sends it', async () => {
      const { sent } = setup(undefined, planOf([['A', 0, 5, false], ['B', 5, 10, false], ['C', 10, 15, true]]));
      enter(2, '12');
      enter(1, '8');
      expect(minutes(1)).toEqual(['0', '8']);
      expect(minutes(2)).toEqual(['8', '15']);
      expect(minutes(3)).toEqual(['15', '20']);
      await act(async () => save());
      expect(sent().blocks).toEqual([
        { block_id: 'blk-a', block_label: 'A', start_offset_min: 0, end_offset_min: 8, set_minutes: true },
        { block_id: 'blk-b', block_label: 'B', start_offset_min: 8, end_offset_min: 15, set_minutes: true },
        { block_id: 'blk-c', block_label: 'C', start_offset_min: 15, end_offset_min: 20 },
      ]);
    });
  });

  // A tap that does not take the focus away (a tablet): each button acts on the plan after the open box.
  describe('Save, Move, Remove and Add finish an open, changed box first', () => {
    it('Save', async () => {
      const { sent } = setup(undefined, SEQ);
      type(endBox(2), '40');
      await act(async () => save());
      expect(sent().blocks).toEqual([
        { block_id: 'blk-sparring', block_label: 'Sparring', start_offset_min: 20, end_offset_min: 40, set_minutes: true },
        { block_id: 'blk-bag-work', block_label: 'Bag work', start_offset_min: 40, end_offset_min: 48 },
      ]);
    });

    it('Move', () => {
      setup(undefined, SEQ);
      type(endBox(2), '40');
      fireEvent.click(screen.getByRole('button', { name: 'Move down, block 1' }));
      expect(minutes(1)).toEqual(['0', '20']);
      expect(minutes(2)).toEqual(['20', '40']);
      expect(minutes(3)).toEqual(['40', '48']);
    });

    it('Remove', () => {
      setup(undefined, SEQ);
      type(endBox(2), '40');
      fireEvent.click(screen.getByRole('button', { name: 'Remove, block 1' }));
      expect(minutes(1)).toEqual(['0', '20']);
      expect(minutes(2)).toEqual(['20', '28']);
    });

    it('Add', () => {
      setup(undefined, SEQ);
      fireEvent.click(screen.getByRole('button', { name: 'Write a text block' }));
      type(endBox(2), '40');
      const form = within(screen.getByRole('region', { name: 'Write a text block' }));
      type(form.getByLabelText('Kind of block'), 'instruction');
      type(form.getByLabelText('Title'), 'Guard talk');
      type(form.getByLabelText('What to say'), 'Hands up.');
      type(form.getByLabelText('Contact level'), 'none');
      fireEvent.click(form.getByRole('button', { name: 'Add this block' }));
      expect(minutes(3)).toEqual(['40', '48']);
      expect(minutes(4)).toEqual(['48', '53']);
    });

    it('the button that opens a way of adding finishes the box too', () => {
      setup(undefined, SEQ);
      type(endBox(2), '40');
      fireEvent.click(screen.getByRole('button', { name: 'Write a text block' }));
      expect(minutes(3)).toEqual(['40', '48']);
    });
  });

  it('a block added after a step not set starts at its placeholder end, and moves with the rest when that end is typed', async () => {
    const fetchMock = jest.fn(async (url: RequestInfo | URL, init?: RequestInit) =>
      init?.method === 'PATCH'
        ? answer(200, { outcome: 'updated', script: SCRIPT })
        : String(url).includes('/api/pilot/drill-library')
          ? answer(200, { drills: [{ drill_id: 'drl-1', name: 'Slip and counter' }] })
          : answer(404, {}));
    global.fetch = fetchMock as unknown as typeof fetch;
    render(<SessionScriptEditor script={planOf([['Jab Drill', 0, 6, true], ['Sparring', 6, 11, false]])} onSaved={jest.fn()} onCancel={jest.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: 'Add a drill from the library' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Slip and counter' }));
    expect(minutes(3)).toEqual(['11', '16']);
    enter(2, '20');
    expect(minutes(3)).toEqual(['20', '25']);
  });

  it('a copy of a step not set shows an empty end; typing it sends set_minutes on the copy add', async () => {
    const fetchMock = jest.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'PATCH') return answer(200, { outcome: 'updated', script: SCRIPT });
      const address = String(url);
      if (address.includes('script_id=')) {
        return answer(200, { script: { script_id: 'scr-9', name: 'Saturday seniors', blocks: [
          { block_id: 'blk-90', block_label: 'Body shots', block_kind: 'drill_round', contact_level: 'controlled_sparring', minutes_set: false },
        ] } });
      }
      return answer(200, { scripts: [{ script_id: 'scr-9', name: 'Saturday seniors' }] });
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    render(<SessionScriptEditor script={SCRIPT} onSaved={jest.fn()} onCancel={jest.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: 'Copy a block from a plan' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Saturday seniors' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Body shots (Drill, Controlled sparring)' }));
    expect(minutes(3)).toEqual(['11', '']);
    expect(block(3).getByText('You set the time. Type the minute it ends to set its time.')).toBeInTheDocument();

    enter(3, '20');
    await act(async () => save());
    const body = JSON.parse(String(fetchMock.mock.calls.find((call) => call[1]?.method === 'PATCH')?.[1]?.body)) as Record<string, unknown>;
    expect(body.add_blocks).toEqual([
      { ref: expect.any(String), kind: 'copy', block_id: 'blk-90', block_label: 'Body shots', start_offset_min: 11, end_offset_min: 20, set_minutes: true },
    ]);
  });
});

// App Overwatch's test (#2751, 07:51Z, sentence 3 as at 07:56Z), after every random edit:
//   1. A half-typed end keeps its text exactly until that box is typed again, and counts as the placeholder end until then.
//   2. One visit to a box gives the same plan as typing the final value once, whatever was typed on the way.
//   3. Steps that followed one another still do: no new hole and no new overlap, except beside a step with set
//      minutes that the coach typed by hand. And (#2779) no new hole or overlap at a step not set, except beside a
//      step typed by hand that is not the one just left. After a move, a remove or an add, 5 is the rule.
//   4. No step changes its length except the one being typed.
//   5. A move, a remove or an add gives exactly what runOn gives on the plan shown.
// Two forms run the same edits: the first gets the keystrokes on the way, the second only the final value (2).
// Every sixth seed is a plan with every step set: no step moves when another is typed, as before #2779.
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

describe('random edits keep the five sentences (LIVEMIN-1, seeded)', () => {
  /** `length`: a set step with `half` keeps the last end that could be read, its start plus this. */
  interface Mark { set: boolean; placeholder: number; owned: boolean; typed: boolean; half?: string; length?: number }
  interface Shown { label: string; start: number; end: number; text: string }

  it.each(Array.from({ length: 30 }, (_, at) => at + 1))('seed %i: 30 random edits', (seed) => {
    const random = mulberry32(seed);
    const int = (n: number) => Math.floor(random() * n);

    // Steps in a row, side by side (same start) and inside the one before.
    const rows: Row[] = [];
    let cursor = 0;
    const count = 4 + int(4);
    for (let at = 0; at < count; at += 1) {
      const before = rows[rows.length - 1];
      const shape = before ? int(4) : 0;
      let start = cursor;
      let end = start + 1 + int(8);
      if (shape === 1) {
        start = before[1];
        end = start + 1 + int(8);
      } else if (shape === 2) {
        start = before[1] + int(before[2] - before[1]);
        end = start + 1 + int(before[2] - start);
      }
      cursor = Math.max(cursor, end);
      rows.push([`S${at + 1}`, start, end, seed % 6 === 0 || random() < 0.5]);
    }
    const marks = new Map<string, Mark>(rows.map(([label, start, end, set]) => [label, { set, placeholder: end - start, owned: false, typed: false }]));

    mockFetch(() => answer(200, { outcome: 'updated', script: SCRIPT }));
    const script = planOf(rows);
    const forms = [
      render(<SessionScriptEditor script={script} onSaved={jest.fn()} onCancel={jest.fn()} />).container,
      render(<SessionScriptEditor script={script} onSaved={jest.fn()} onCancel={jest.fn()} />).container,
    ];
    const groups = (form: HTMLElement) => within(form).queryAllByRole('group', { name: /^Block \d+$/ });
    const read = (form: HTMLElement): Shown[] => groups(form).map((group) => {
      const scope = within(group);
      const label = (scope.getByLabelText('Title') as HTMLInputElement).value;
      const start = Number((scope.getByLabelText('Starts at minute') as HTMLInputElement).value);
      const text = (scope.getByLabelText('Ends at minute') as HTMLInputElement).value;
      const mark = marks.get(label)!;
      const end = mark.half !== undefined && mark.set ? start + mark.length! : mark.set || mark.typed ? Number(text) : start + mark.placeholder;
      return { label, start, text, end };
    });
    const box = (form: HTMLElement, index: number, field: string) => within(groups(form)[index]).getByLabelText(field);
    const click = (name: string) => forms.forEach((form) => fireEvent.click(within(form).getByRole('button', { name })));
    let added = 0;

    for (let edit = 0; edit < 30; edit += 1) {
      const before = read(forms[0]);
      const notSet = before.map((row, index) => ({ row, index })).filter(({ row }) => !marks.get(row.label)!.set);
      const isSet = before.map((row, index) => ({ row, index })).filter(({ row }) => marks.get(row.label)!.set);
      const kind = int(10);
      let expected: Shown[] | null = null;
      let typedAt = -1;
      let byHand = false;
      // A set step's end: only steps not set move, and a set step below one of them that moved (#2779).
      let notSetOnly = false;
      let setEnd = false;

      if (kind <= 4 && notSet.length > 0) {
        const { row, index } = notSet[int(notSet.length)];
        const pick = random();
        const final = pick < 0.55 ? String(row.start + 1 + int(12))
          : pick < 0.8 ? (int(2) === 0 ? String(Math.max(0, row.start - int(3))) : `${row.start + int(5)}x`)
            : '';
        // On the way: a detour through another number and an empty box, then the final value key by key.
        const path = [...(int(2) === 0 ? [String(int(40)), ''] : []), ...Array.from(final, (_, at) => final.slice(0, at + 1))];
        if (final === '') path.push('');
        for (const value of path) type(box(forms[0], index, 'Ends at minute'), value);
        type(box(forms[1], index, 'Ends at minute'), final);
        forms.forEach((form) => fireEvent.blur(box(form, index, 'Ends at minute')));
        const mark = marks.get(row.label)!;
        const end = /^\d+$/.test(final) && Number(final) > row.start ? Number(final) : null;
        mark.typed = end !== null;
        mark.half = final === '' || end !== null ? undefined : final;
        typedAt = index;
      } else if (kind <= 6 && isSet.length > 0) {
        const { row, index } = isSet[int(isSet.length)];
        const mark = marks.get(row.label)!;
        const field = int(2) === 0 ? 'Starts at minute' : 'Ends at minute';
        const pick = random();
        // Now and then the box is left as it was, after keys on the way (2: no event, no change).
        const final = field === 'Starts at minute' ? (pick < 0.2 ? String(row.start) : String(int(row.end)))
          : pick < 0.1 ? row.text
            : pick < 0.6 ? String(row.start + 1 + int(10))
            : pick < 0.8 ? (int(2) === 0 ? String(Math.max(0, row.start - int(3))) : `${row.start + int(5)}x`)
              : '';
        const path = [...(int(2) === 0 ? [String(int(40)), ''] : []), ...Array.from(final, (_, at) => final.slice(0, at + 1))];
        if (final === '') path.push('');
        for (const value of path) type(box(forms[0], index, field), value);
        type(box(forms[1], index, field), final);
        forms.forEach((form) => fireEvent.blur(box(form, index, field)));
        typedAt = index;
        if (field === 'Starts at minute') {
          if (final !== String(row.start)) mark.owned = true;
          const end = mark.half !== undefined && /^\d+$/.test(mark.half) && Number(mark.half) > Number(final) ? Number(mark.half) : null;
          if (mark.half !== undefined && end === null) mark.length = row.end - Number(final);
          if (end === null) byHand = true;
          else mark.half = undefined;
        } else {
          // Typed by hand when left with something other than the box showed.
          if (final !== row.text) mark.owned = true;
          const end = /^\d+$/.test(final) && Number(final) > row.start ? Number(final) : null;
          if (end === null) {
            mark.half = final;
            mark.length = row.end - row.start;
          } else {
            mark.half = undefined;
          }
          setEnd = end !== null;
        }
        notSetOnly = true;
      } else if (kind === 7 && before.length > 1) {
        const index = int(before.length);
        const by = index === 0 ? 1 : index === before.length - 1 ? -1 : int(2) === 0 ? -1 : 1;
        const order = before.slice();
        [order[index], order[index + by]] = [order[index + by], order[index]];
        expected = runOn(order.map((one) => ({ ...one, start: String(one.start), end: String(one.end) })), Math.min(index, index + by), before[0].start)
          .map((one) => ({ ...one, start: Number(one.start), end: Number(one.end) }));
        click(`${by === -1 ? 'Move up' : 'Move down'}, block ${index + 1}`);
      } else if (kind === 8 && before.length > 2) {
        const index = int(before.length);
        const rest = before.filter((_, at) => at !== index);
        expected = runOn(rest.map((one) => ({ ...one, start: String(one.start), end: String(one.end) })), index, before[0].start)
          .map((one) => ({ ...one, start: Number(one.start), end: Number(one.end) }));
        click(`Remove, block ${index + 1}`);
      } else {
        added += 1;
        const label = `N${added}`;
        marks.set(label, { set: true, placeholder: 5, owned: false, typed: false });
        const last = before[before.length - 1];
        expected = [...before, { label, start: last.end, end: last.end + 5, text: String(last.end + 5) }];
        forms.forEach((form) => {
          fireEvent.click(within(form).getByRole('button', { name: 'Write a text block' }));
          const panel = within(within(form).getByRole('region', { name: 'Write a text block' }));
          type(panel.getByLabelText('Kind of block'), 'instruction');
          type(panel.getByLabelText('Title'), label);
          type(panel.getByLabelText('What to say'), 'Hands up.');
          type(panel.getByLabelText('Contact level'), 'none');
          fireEvent.click(panel.getByRole('button', { name: 'Add this block' }));
        });
      }

      const after = read(forms[0]);
      const plain = (plan: Shown[]) => plan.map(({ label, start, text }) => [label, start, text]);
      // 2: the keystrokes on the way change nothing.
      expect(plain(read(forms[1]))).toEqual(plain(after));
      for (const row of after) {
        expect(row.start).toBeGreaterThanOrEqual(0);
        expect(row.end).toBeGreaterThan(row.start);
        // 1: a half-typed end keeps its text exactly.
        const { half } = marks.get(row.label)!;
        if (half !== undefined) expect(row.text).toBe(half);
      }
      const where = (plan: Shown[]) => plan.map(({ label, start, end }) => [label, start, end]);
      if (expected) {
        // 5: a move, a remove or an add is runOn on the plan shown.
        expect(where(after)).toEqual(where(expected));
        continue;
      }
      if (typedAt < 0) continue;
      expect(after.map((row) => row.label)).toEqual(before.map((row) => row.label));
      let notSetMoved = false;
      for (const [at, row] of after.entries()) {
        const was = before[at];
        const mark = marks.get(row.label)!;
        if (at === typedAt) {
          if (!byHand && !notSetOnly) expect(row.start).toBe(was.start);
          continue;
        }
        // 4: no other step changes its length.
        expect(row.end - row.start).toBe(was.end - was.start);
        // Every step set: nothing else moves when a step is typed, as before.
        if (seed % 6 === 0 && mark.set) expect([row.start, row.end]).toEqual([was.start, was.end]);
        if (at < typedAt || (byHand && !setEnd) || mark.owned || (notSetOnly && mark.set && !notSetMoved)) {
          expect([row.start, row.end]).toEqual([was.start, was.end]);
          continue;
        }
        // 3: it keeps its distance from the latest end before it, among the steps that ended at or before its start.
        const above = before.slice(0, at).map((one, index) => ({ one, index })).filter(({ one }) => one.end <= was.start);
        if (above.length === 0) {
          expect(row.start).toBe(was.start);
          continue;
        }
        const then = Math.max(...above.map(({ one }) => one.end));
        const now = Math.max(...above.map(({ index }) => after[index].end));
        expect(row.start - now).toBe(was.start - then);
        if (!mark.set && row.start !== was.start) notSetMoved = true;
      }
      // 3 (#2779): a step not set that began where the steps above it ended still does, unless a step above it,
      // other than the one just left, was typed by hand.
      for (let at = 1; at < after.length; at += 1) {
        if (marks.get(after[at].label)!.set) continue;
        const reach = (plan: Shown[]) => Math.max(...plan.slice(0, at).map((one) => one.end));
        if (before[at].start !== reach(before)) continue;
        if (after.slice(0, at).some((one, index) => index !== typedAt && marks.get(one.label)!.owned)) continue;
        expect(after[at].start).toBe(reach(after));
      }
    }
  });
});

// LIVEMIN-1 PR c (Overwatch on #2779, 09:47Z and GO at 09:56Z): the end of a set step is read once on leaving its
// box, and carries the steps not set below it (and a set step below one of them that moved); an end that cannot
// be read is kept as typed, in `half`, and can be seen. Each case through what the screen shows and what Save sends.
describe('a set step\'s end, and an end that cannot be read (LIVEMIN-1 PR c)', () => {
  const minutes = (number: number) => [
    block(number).getByLabelText('Starts at minute'),
    block(number).getByLabelText('Ends at minute'),
  ].map((field) => (field as HTMLInputElement).value);
  const enter = (number: number, value: string, field = 'Ends at minute') => {
    const box = block(number).getByLabelText(field);
    type(box, value);
    fireEvent.blur(box);
  };
  const edit = (label: string, start: number, end: number, setMinutes = false) => ({
    block_id: `blk-${label.toLowerCase()}`, block_label: label, start_offset_min: start, end_offset_min: end,
    ...(setMinutes ? { set_minutes: true } : {}),
  });
  const saveRefused = async (fetchMock: jest.Mock, words: string) => {
    await act(async () => save());
    expect(fetchMock.mock.calls.filter((call) => call[1]?.method === 'PATCH')).toHaveLength(0);
    expect(screen.getByRole('alert')).toHaveTextContent(words);
  };

  it('a half-typed end that a move put at minute 0 is marked, and the line says how to finish it (Overwatch case 1)', async () => {
    const { fetchMock } = setup(undefined, planOf([['A', 0, 5, true], ['B', 5, 10, false]]));
    enter(2, '3');
    fireEvent.click(screen.getByRole('button', { name: 'Move up, block 2' }));
    expect(minutes(1)).toEqual(['0', '3']);
    const endBox = block(1).getByLabelText('Ends at minute');
    expect(endBox).toHaveAttribute('aria-invalid', 'true');
    const unfinished = block(1).getByText('You set the time. Not finished: type a whole minute after 0, or clear the box.');
    const hint = block(1).getByText('You set the time. Type the minute it ends to set its time.');
    expect(unfinished).not.toHaveClass('invisible');
    expect(unfinished).toHaveClass('font-bold');
    expect([hint.className.includes('invisible'), hint.getAttribute('aria-hidden')]).toEqual([true, 'true']);
    // One grid cell for both, so the line is as tall whichever shows.
    expect(unfinished.parentElement).toBe(hint.parentElement);
    expect(unfinished.parentElement).toHaveClass('grid');
    expect([unfinished.className, hint.className].every((name) => name.includes('[grid-area:1/1]'))).toBe(true);
    await saveRefused(fetchMock, 'Block 1: finish typing the minute it ends, or clear it, before you save.');

    enter(1, '');
    expect(endBox).not.toHaveAttribute('aria-invalid');
    expect(hint).not.toHaveClass('invisible');
    expect(unfinished).toHaveClass('invisible');
  });

  it('Warm-up 0-10, Sparring 10-20 not set: warm-up 20 moves sparring to 20-30, then 30 sets it; Save sends both (case 2)', async () => {
    const { sent } = setup(undefined, planOf([['Warm-up', 0, 10, true], ['Sparring', 10, 20, false]]));
    enter(1, '20');
    expect(minutes(2)).toEqual(['20', '']);
    enter(2, '30');
    expect(minutes(2)).toEqual(['20', '30']);
    await act(async () => save());
    expect(sent().blocks).toEqual([edit('Warm-up', 0, 20), edit('Sparring', 20, 30, true)]);
  });

  it('with Bags 20-25 set below: 20 gives sparring 20-30 and Bags 30-35, and 30 for sparring keeps them (case 3)', async () => {
    const { sent } = setup(undefined, planOf([['Warm-up', 0, 10, true], ['Sparring', 10, 20, false], ['Bags', 20, 25, true]]));
    enter(1, '20');
    expect([minutes(2), minutes(3)]).toEqual([['20', ''], ['30', '35']]);
    enter(2, '30');
    expect([minutes(2), minutes(3)]).toEqual([['20', '30'], ['30', '35']]);
    await act(async () => save());
    expect(sent().blocks).toEqual([edit('Warm-up', 0, 20), edit('Sparring', 20, 30, true), edit('Bags', 30, 35)]);
  });

  it('a smaller end, warm-up 10 to 5, gives sparring 5-15 and Bags 15-20 (case 4)', async () => {
    const { sent } = setup(undefined, planOf([['Warm-up', 0, 10, true], ['Sparring', 10, 20, false], ['Bags', 20, 25, true]]));
    enter(1, '5');
    expect([minutes(2), minutes(3)]).toEqual([['5', ''], ['15', '20']]);
    await act(async () => save());
    expect(sent().blocks).toEqual([edit('Warm-up', 0, 5), edit('Sparring', 5, 15), edit('Bags', 15, 20)]);
  });

  it('an end cleared and left moves nothing and is marked; Save refuses; then 20 moves sparring from 10 (case 5)', async () => {
    const { fetchMock, sent } = setup(undefined, planOf([['Warm-up', 5, 10, true], ['Sparring', 10, 20, false]]));
    enter(1, '');
    expect([minutes(1), minutes(2)]).toEqual([['5', ''], ['10', '']]);
    expect(block(1).getByLabelText('Ends at minute')).toHaveAttribute('aria-invalid', 'true');
    expect(block(1).queryByText(/Not finished/)).toBeNull();
    await saveRefused(fetchMock, 'Block 1 needs whole minutes, with its end after its start.');
    enter(1, '20');
    expect(block(1).getByLabelText('Ends at minute')).not.toHaveAttribute('aria-invalid');
    expect(minutes(2)).toEqual(['20', '']);
    await act(async () => save());
    expect(sent().blocks).toEqual([edit('Warm-up', 5, 20), edit('Sparring', 20, 30)]);
  });

  it('an end not after its start ("3" on 5-10) moves nothing and Save refuses; then 20 moves sparring from 10 (case 6)', async () => {
    const { fetchMock, sent } = setup(undefined, planOf([['Warm-up', 5, 10, true], ['Sparring', 10, 20, false]]));
    enter(1, '3');
    expect([minutes(1), minutes(2)]).toEqual([['5', '3'], ['10', '']]);
    await saveRefused(fetchMock, 'Block 1 needs whole minutes, with its end after its start.');
    enter(1, '20');
    await act(async () => save());
    expect(sent().blocks).toEqual([edit('Warm-up', 5, 20), edit('Sparring', 20, 30)]);
  });

  it('a set step\'s start moves nothing below it (case 7)', async () => {
    const { sent } = setup(undefined, planOf([['Warm-up', 0, 10, true], ['Sparring', 10, 20, false]]));
    enter(1, '2', 'Starts at minute');
    expect(minutes(2)).toEqual(['10', '']);
    await act(async () => save());
    expect(sent().blocks).toEqual([edit('Warm-up', 2, 10)]);
  });

  it('a set step typed by hand stays where it was put; sparring above it moves (case 8)', async () => {
    const { sent } = setup(undefined, planOf([['Warm-up', 0, 10, true], ['Sparring', 10, 20, false], ['Bags', 20, 25, true]]));
    enter(3, '26');
    enter(1, '20');
    expect([minutes(2), minutes(3)]).toEqual([['20', ''], ['20', '26']]);
    await act(async () => save());
    expect(sent().blocks).toEqual([edit('Warm-up', 0, 20), edit('Sparring', 20, 30), edit('Bags', 20, 26)]);
  });

  describe('a set step\'s end box is read once, on leaving it (case 9)', () => {
    const plan = () => planOf([['Warm-up', 0, 10, true], ['Sparring', 10, 20, false], ['Bags', 20, 25, true]]);

    it('while it is typed in, nothing below moves; Enter finishes it', () => {
      setup(undefined, plan());
      const box = block(1).getByLabelText('Ends at minute');
      type(box, '2');
      type(box, '20');
      expect([minutes(2), minutes(3)]).toEqual([['10', ''], ['20', '25']]);
      expect(fireEvent.keyDown(box, { key: 'Enter' })).toBe(false);
      expect([minutes(2), minutes(3)]).toEqual([['20', ''], ['30', '35']]);
    });

    it('Save finishes it', async () => {
      const { sent } = setup(undefined, plan());
      type(block(1).getByLabelText('Ends at minute'), '20');
      await act(async () => save());
      expect(sent().blocks).toEqual([edit('Warm-up', 0, 20), edit('Sparring', 20, 30), edit('Bags', 30, 35)]);
    });

    it('a Move finishes it first, and runOn runs on the plan after it', () => {
      setup(undefined, planOf([['Warm-up', 0, 10, true], ['Sparring', 10, 20, false], ['Bags', 20, 25, true], ['Pads', 25, 28, true]]));
      type(block(1).getByLabelText('Ends at minute'), '20');
      // Below sparring, so the run starts from sparring's end: 30 once the box is finished, not 20.
      fireEvent.click(screen.getByRole('button', { name: 'Move down, block 3' }));
      expect([minutes(2), minutes(3), minutes(4)]).toEqual([['20', ''], ['30', '33'], ['33', '38']]);
    });

    it('typing in another box finishes it first', async () => {
      const { sent } = setup(undefined, plan());
      type(block(1).getByLabelText('Ends at minute'), '20');
      type(block(2).getByLabelText('Ends at minute'), '35');
      expect(minutes(2)).toEqual(['20', '35']);
      await act(async () => save());
      expect(sent().blocks).toEqual([edit('Warm-up', 0, 20), edit('Sparring', 20, 35, true), edit('Bags', 35, 40)]);
    });
  });

  it('an end left as "015" on a step showing 15 is not typed by hand: the end above it still moves it (reviewer nit 1)', async () => {
    const { sent } = setup(undefined, planOf([['A', 0, 10, false], ['B', 10, 15, true]]));
    enter(2, '015');
    expect(minutes(2)).toEqual(['10', '15']);
    enter(1, '20');
    expect(minutes(2)).toEqual(['20', '25']);
    await act(async () => save());
    expect(sent().blocks).toEqual([edit('A', 0, 20, true), edit('B', 20, 25)]);
  });

  it('a plan with every step set: an end typed moves nothing, and Save sends that step only (case 10)', async () => {
    const { sent } = setup(undefined, planOf([['Warm-up', 0, 10, true], ['Bags', 10, 15, true]]));
    enter(1, '20');
    expect(minutes(2)).toEqual(['10', '15']);
    await act(async () => save());
    expect(sent().blocks).toEqual([edit('Warm-up', 0, 20)]);
  });

  it('A 0-3, B 3-5, C* 5-14: A cleared, remove B gives C 3-12, then A 24 gives C 24-33 (Overwatch, GO)', async () => {
    const { sent } = setup(undefined, planOf([['A', 0, 3, true], ['B', 3, 5, true], ['C', 5, 14, false]]));
    enter(1, '');
    fireEvent.click(screen.getByRole('button', { name: 'Remove, block 2' }));
    expect(minutes(2)).toEqual(['3', '']);
    enter(1, '24');
    expect(minutes(2)).toEqual(['24', '']);
    await act(async () => save());
    expect(sent().blocks).toEqual([edit('A', 0, 24), edit('C', 24, 33)]);
  });

  it('A 0-6, B 6-12, C* 12-20: B\'s end 3, then its start 2, gives B 2-3 and C 6-14 (Overwatch, GO)', async () => {
    const { sent } = setup(undefined, planOf([['A', 0, 6, true], ['B', 6, 12, true], ['C', 12, 20, false]]));
    enter(2, '3');
    expect([minutes(2), minutes(3)]).toEqual([['6', '3'], ['12', '']]);
    enter(2, '2', 'Starts at minute');
    expect([minutes(2), minutes(3)]).toEqual([['2', '3'], ['6', '']]);
    await act(async () => save());
    expect(sent().blocks).toEqual([edit('B', 2, 3), edit('C', 6, 14)]);
  });

  it('Warm-up 10-15, Sparring* 15-25, Bags 25-30: end 8, then start 2, gives 2-8, 8-18, 18-23 (Overwatch, GO)', async () => {
    const { sent } = setup(undefined, planOf([['Warm-up', 10, 15, true], ['Sparring', 15, 25, false], ['Bags', 25, 30, true]]));
    enter(1, '8');
    expect(block(1).getByLabelText('Ends at minute')).toHaveAttribute('aria-invalid', 'true');
    enter(1, '2', 'Starts at minute');
    expect([minutes(1), minutes(2), minutes(3)]).toEqual([['2', '8'], ['8', ''], ['18', '23']]);
    expect(block(1).getByLabelText('Ends at minute')).not.toHaveAttribute('aria-invalid');
    await act(async () => save());
    expect(sent().blocks).toEqual([edit('Warm-up', 2, 8), edit('Sparring', 8, 18), edit('Bags', 18, 23)]);
  });

  it('a block added while an end cannot be read starts at the last end that could be (no empty start)', async () => {
    const { sent } = setup(undefined, planOf([['Warm-up', 0, 10, true]]));
    enter(1, '10x');
    fireEvent.click(screen.getByRole('button', { name: 'Write a text block' }));
    const form = within(screen.getByRole('region', { name: 'Write a text block' }));
    type(form.getByLabelText('Kind of block'), 'instruction');
    type(form.getByLabelText('Title'), 'Guard talk');
    type(form.getByLabelText('What to say'), 'Hands up.');
    type(form.getByLabelText('Contact level'), 'none');
    fireEvent.click(form.getByRole('button', { name: 'Add this block' }));
    expect(minutes(2)).toEqual(['10', '15']);
    enter(1, '12');
    await act(async () => save());
    expect(sent().blocks).toEqual([edit('Warm-up', 0, 12)]);
    expect(sent().add_blocks).toEqual([expect.objectContaining({ block_label: 'Guard talk', start_offset_min: 10, end_offset_min: 15 })]);
  });
});
