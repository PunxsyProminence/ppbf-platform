/**
 * @jest-environment jsdom
 */

/*
 * The Locker's choices on the card (lane FLOORCARD, FC-2c; plan
 * docs/current/FLOORCARD_PLAN.md section 7, "FC-2c changes"; App Overwatch
 * comments 7896013464 and 7896095822 on PR 2408). What is worth a test:
 *   1. every reader sees each item out or in the bag, the finish and the pin,
 *      the same way; an item with no stored choice is out (call (b));
 *   2. only the athlete's page draws controls, and they are native and
 *      labelled: a switch per item, a radiogroup of the unlocked finishes, the
 *      pin with unpin;
 *   3. finishes look equal: names in text, no prestige order, no locked
 *      finish, no "next" or "upgrade"; a waiting finish says only that it
 *      comes back with its award;
 *   4. the words say the choices change only how the Locker looks (call (a));
 *   5. empty states, 55px taps, and no text under the floor.
 */

import fs from 'node:fs';
import path from 'node:path';

import { act, fireEvent, render, screen, within } from '@testing-library/react';

import EarnedItemsCard, { withItemOut, type EarnedItemsPayload, type LockerChoiceControls } from './EarnedItemsCard';

const LOCKER: EarnedItemsPayload = {
  athlete_id: 'ath-1',
  session_seals: [
    { sessions: 13, earned_on: '2026-11-20', out: true },
    { sessions: 5, earned_on: '2026-10-02', out: false },
  ],
  milestones: [
    {
      milestone_key: 'conditioning.mile_unbroken', awarded_by_role: 'coach', coach_display_name: 'Coach J.',
      note: '', awarded_at: '2026-11-21T18:00:00.000Z', out: true,
    },
  ],
  recognitions: [
    {
      recognition_id: 'rec-1', coach_display_name: 'Coach J.', kind: 'left_it_better',
      note: '', created_at: '2026-11-22T18:00:00.000Z', out: false,
    },
  ],
  recognitions_capped: false,
  goals_reached: [{ goal_id: 'g-1', title: 'Skip rope for five minutes', reached_at: '2026-11-25T18:00:00.000Z', out: false }],
  // No stored choice sent (a reply from before FC-2b): out.
  one_percent_club: [{ nomination_id: 'nom-1', source: 'coach_nomination', milestone_key: null, decided_at: '2026-11-23T18:00:00.000Z' }],
  finish: 'hide',
  finishes_unlocked: ['plank', 'canvas', 'hide'],
  finish_waiting: false,
  pinned_goal: { goal_id: 'g-2', title: 'Run a mile without stopping', reached: false },
};

const PINNABLE = [
  { goal_id: 'g-2', title: 'Run a mile without stopping', reached: false },
  { goal_id: 'g-1', title: 'Skip rope for five minutes', reached: true },
];

function controls(overrides: Partial<LockerChoiceControls> = {}): LockerChoiceControls {
  return { pinnable: PINNABLE, onItem: jest.fn(), onFinish: jest.fn(), onPin: jest.fn(), ...overrides };
}

const PIN_SEEN = 'Your coaches and a linked parent can see a pinned goal.';

const CALL_A = 'These change only how your Locker looks. Everything you earned stays here, and anyone who can open your Locker sees it the same way.';

describe('every reader sees the same Locker', () => {
  test.each(['athlete', 'family'] as const)('%s: each item out or in the bag, the finish and the pin, and no control', (audience) => {
    render(<EarnedItemsCard earned={LOCKER} audience={audience} />);
    const items = screen.getAllByRole('listitem');
    expect(items).toHaveLength(6);
    expect(items.filter((item) => within(item).queryByText('In the bag'))).toHaveLength(3);
    expect(items.filter((item) => within(item).queryByText('Out'))).toHaveLength(3);
    expect(screen.getByText('Locker finish: Hide')).toBeTruthy();
    expect(screen.getByText('Working toward: Run a mile without stopping')).toBeTruthy();
    expect(screen.queryAllByRole('switch')).toEqual([]);
    expect(screen.queryAllByRole('radio')).toEqual([]);
    expect(screen.queryAllByRole('combobox')).toEqual([]);
    expect(document.body.textContent).not.toContain(CALL_A);
    expect(document.body.textContent).not.toContain(PIN_SEEN);
  });

  test('an item with no stored choice is out (call (b)); a reached pin is not "working toward"', () => {
    render(<EarnedItemsCard earned={{ ...LOCKER, pinned_goal: { goal_id: 'g-1', title: 'Skip rope for five minutes', reached: true } }} audience="family" />);
    const membership = screen.getAllByRole('listitem').find((item) => item.textContent?.includes('Nominated by a coach'));
    expect(within(membership as HTMLElement).getByText('Out')).toBeTruthy();
    expect(screen.getByText('Pinned goal: Skip rope for five minutes')).toBeTruthy();
    expect(document.body.textContent).not.toContain('Working toward');
  });

  test('a reply from before FC-2b reads as plank, everything out, no pin', () => {
    const fc2b = ['finish', 'finishes_unlocked', 'finish_waiting', 'pinned_goal'];
    const older = Object.fromEntries(Object.entries(LOCKER).filter(([key]) => !fc2b.includes(key))) as EarnedItemsPayload;
    render(<EarnedItemsCard earned={older} audience="athlete" />);
    expect(screen.getByText('Locker finish: Plank')).toBeTruthy();
    expect(document.body.textContent).not.toContain('Working toward');
  });

  test('the coach\'s and guardian\'s pages pass no controls to the card', () => {
    const shared = fs.readFileSync(path.join(__dirname, 'earnedRead.tsx'), 'utf8');
    expect(shared).toContain('<EarnedItemsCard');
    expect(shared).not.toMatch(/choices=/);
  });
});

describe('the athlete\'s controls', () => {
  test('a labelled switch per item, on while it is out; flipping one asks for the other state of that item only', () => {
    const choice = controls();
    render(<EarnedItemsCard earned={LOCKER} audience="athlete" choices={choice} />);
    const switches = screen.getAllByRole('switch');
    expect(switches).toHaveLength(6);
    for (const control of switches) expect(control.closest('label')?.className).toContain('min-h-[var(--tap)]');

    const sealFive = screen.getByRole('switch', { name: /5 sessions logged.*Out on your Locker/ });
    expect((sealFive as HTMLInputElement).checked).toBe(false);
    fireEvent.click(sealFive);
    expect(choice.onItem).toHaveBeenLastCalledWith('session_seal', '5', true);

    fireEvent.click(screen.getByRole('switch', { name: /Ran a mile without stopping.*Out on your Locker/i }));
    expect(choice.onItem).toHaveBeenLastCalledWith('milestone', 'conditioning.mile_unbroken', false);
    fireEvent.click(screen.getByRole('switch', { name: /— Coach J\..*Out on your Locker/ }));
    expect(choice.onItem).toHaveBeenLastCalledWith('recognition', 'rec-1', true);
    fireEvent.click(screen.getByRole('switch', { name: /Skip rope for five minutes.*Out on your Locker/ }));
    expect(choice.onItem).toHaveBeenLastCalledWith('goal', 'g-1', true);
    fireEvent.click(screen.getByRole('switch', { name: /1% Club.*Out on your Locker/ }));
    expect(choice.onItem).toHaveBeenLastCalledWith('one_percent_club', 'nom-1', false);
    expect(choice.onItem).toHaveBeenCalledTimes(5);
  });

  test('the finish: a radiogroup of the unlocked finishes only, by name, in no ranked order', () => {
    const choice = controls();
    render(<EarnedItemsCard earned={LOCKER} audience="athlete" choices={choice} />);
    const group = screen.getByRole('radiogroup', { name: 'Locker finish' });
    const radios = within(group).getAllByRole('radio') as HTMLInputElement[];
    // Alphabetical: not the order they unlock in. Brass is not unlocked, so it is not there.
    expect(radios.map((radio) => radio.labels?.[0]?.textContent)).toEqual(['Canvas', 'Hide', 'Plank']);
    expect(radios.filter((radio) => radio.checked).map((radio) => radio.value)).toEqual(['hide']);
    for (const radio of radios) expect(radio.closest('label')?.className).toContain('min-h-[var(--tap)]');
    fireEvent.click(within(group).getByRole('radio', { name: 'Canvas' }));
    expect(choice.onFinish).toHaveBeenCalledWith('canvas');
    expect(document.body.textContent).not.toContain('Comes back');
  });

  test('a finish waiting for its award says only that it comes back, and names no locked finish', () => {
    render(
      <EarnedItemsCard
        earned={{ ...LOCKER, finish: 'plank', finishes_unlocked: ['plank'], finish_waiting: true }}
        audience="athlete"
        choices={controls()}
      />,
    );
    expect(screen.getByText('Comes back if the award it needs is restored.')).toBeTruthy();
    expect(screen.getAllByRole('radio').map((radio) => (radio as HTMLInputElement).value)).toEqual(['plank']);
    expect(document.body.textContent).not.toMatch(/canvas|hide\b|brass|lost|gone/i);
  });

  test('no rank, rarity, upgrade, "next" or time limit anywhere in the controls', () => {
    render(<EarnedItemsCard earned={LOCKER} audience="athlete" choices={controls()} />);
    expect(document.body.textContent).not.toMatch(/upgrade|unlock|rare|rarity|tier|level|next|locked|streak|expire|left to|points/i);
  });

  test('the pin: the athlete\'s own-words goals, reached or not, with unpin', () => {
    const choice = controls();
    render(<EarnedItemsCard earned={LOCKER} audience="athlete" choices={choice} />);
    const pin = screen.getByRole('combobox', { name: 'Pinned goal' }) as HTMLSelectElement;
    expect(pin.className).toContain('min-h-[var(--tap)]');
    expect(Array.from(pin.options).map((option) => option.textContent)).toEqual([
      'No pinned goal', 'Run a mile without stopping', 'Skip rope for five minutes',
    ]);
    expect(pin.value).toBe('g-2');
    // Who can see the pinned words, next to the control and as its description (App Overwatch, PR 2943 comment 7897710523).
    expect(document.getElementById(String(pin.getAttribute('aria-describedby')))?.textContent).toBe(PIN_SEEN);
    expect(pin.parentElement?.textContent).toContain(PIN_SEEN);
    fireEvent.change(pin, { target: { value: 'g-1' } });
    expect(choice.onPin).toHaveBeenLastCalledWith('g-1');
    fireEvent.change(pin, { target: { value: '' } });
    expect(choice.onPin).toHaveBeenLastCalledWith(null);
  });

  test('says plainly that the choices change only how the Locker looks (call (a))', () => {
    render(<EarnedItemsCard earned={LOCKER} audience="athlete" choices={controls()} />);
    expect(screen.getByText(CALL_A)).toBeTruthy();
  });

  test('empty states: no own-words goal to pin; nothing earned yet, with the pin still there', () => {
    const { unmount } = render(<EarnedItemsCard earned={{ ...LOCKER, pinned_goal: null }} audience="athlete" choices={controls({ pinnable: [] })} />);
    expect(screen.getByText('No goal in your own words to pin yet.')).toBeTruthy();
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(document.body.textContent).not.toContain(PIN_SEEN);
    unmount();

    render(
      <EarnedItemsCard
        earned={{
          athlete_id: 'ath-1', session_seals: [], milestones: [], recognitions: [], recognitions_capped: false,
          goals_reached: [], one_percent_club: [], finish: 'plank', finishes_unlocked: ['plank'], finish_waiting: false, pinned_goal: null,
        }}
        audience="athlete"
        choices={controls()}
      />,
    );
    expect(screen.getByText('Nothing here yet. What you earn in this gym shows up here.')).toBeTruthy();
    expect(screen.getByRole('combobox', { name: 'Pinned goal' })).toBeTruthy();
    expect(screen.queryAllByRole('switch')).toEqual([]);
  });

  test('no text under the 19.1px floor with the controls drawn', () => {
    const { container } = render(<EarnedItemsCard earned={{ ...LOCKER, finish_waiting: true }} audience="athlete" choices={controls()} />);
    expect(container.innerHTML).not.toMatch(/--t-(xs|sm)\b/);
    expect(container.innerHTML).not.toMatch(/\bt-label\b|\btcard-sub\b|\bt-muted\b/);
  });
});

describe('an older recognition read by "Show older"', () => {
  test('takes no choice: it says neither out nor in the bag, and has no switch (the read gives choices to the newest page only)', async () => {
    global.fetch = jest.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        items: [{ recognition_id: 'rec-old', coach_display_name: 'Coach K.', kind: 'good_partner', note: '', created_at: '2026-01-02T18:00:00.000Z' }],
        next: null,
      }),
    })) as unknown as typeof fetch;
    render(
      <EarnedItemsCard
        earned={{ ...LOCKER, recognitions_capped: true, recognitions_next: { created_at: '2026-11-22 18:00:00+00', recognition_id: 'rec-1' } }}
        audience="athlete"
        choices={controls()}
      />,
    );
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Show older' }));
    });
    const older = document.querySelector('[data-recognition-id="rec-old"]') as HTMLElement;
    expect(older).toBeTruthy();
    expect(within(older).queryByRole('switch')).toBeNull();
    expect(within(older).queryByText('Out')).toBeNull();
    expect(within(older).queryByText('In the bag')).toBeNull();
    const newest = document.querySelector('[data-recognition-id="rec-1"]') as HTMLElement;
    expect(within(newest).getByRole('switch')).toBeTruthy();
  });
});

describe('withItemOut: one item\'s choice, by its kind and key', () => {
  test('changes that item only, in a new payload', () => {
    const next = withItemOut(LOCKER, 'session_seal', '5', true);
    expect(next.session_seals.map((seal) => seal.out)).toEqual([true, true]);
    expect(LOCKER.session_seals[1].out).toBe(false);
    expect(withItemOut(LOCKER, 'goal', 'g-1', true).goals_reached[0].out).toBe(true);
    expect(withItemOut(LOCKER, 'recognition', 'rec-1', true).recognitions[0].out).toBe(true);
    expect(withItemOut(LOCKER, 'milestone', 'conditioning.mile_unbroken', false).milestones[0].out).toBe(false);
    expect(withItemOut(LOCKER, 'one_percent_club', 'nom-1', false).one_percent_club[0].out).toBe(false);
    // The same key under another kind is another item.
    expect(withItemOut(LOCKER, 'goal', 'rec-1', true).recognitions[0].out).toBe(false);
  });
});

describe('what the two reviews of FC-2c found', () => {
  const BARE: EarnedItemsPayload = {
    athlete_id: 'ath-1',
    session_seals: [{ sessions: 5, earned_on: '2026-10-02' }],
    milestones: [{ milestone_key: 'conditioning.mile_unbroken', awarded_by_role: 'coach', coach_display_name: 'Coach J.', note: '', awarded_at: '2026-11-21T18:00:00.000Z' }],
    recognitions: [{ recognition_id: 'rec-1', coach_display_name: 'Coach J.', kind: 'left_it_better', note: '', created_at: '2026-11-22T18:00:00.000Z' }],
    recognitions_capped: false,
    goals_reached: [{ goal_id: 'g-1', title: 'Skip rope for five minutes', reached_at: '2026-11-25T18:00:00.000Z' }],
    one_percent_club: [{ nomination_id: 'nom-1', source: 'coach_nomination', milestone_key: null, decided_at: '2026-11-23T18:00:00.000Z' }],
  };
  const NEXT = { created_at: '2026-11-22 18:00:00+00', recognition_id: 'rec-1' };
  const NOTHING: EarnedItemsPayload = {
    athlete_id: 'ath-1', session_seals: [], milestones: [], recognitions: [], recognitions_capped: false,
    goals_reached: [], one_percent_club: [], finish: 'canvas', finishes_unlocked: ['canvas', 'plank'], finish_waiting: false,
    pinned_goal: { goal_id: 'g-2', title: 'Run a mile without stopping', reached: false },
  };

  function olderAnswer(out?: boolean) {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => { release = resolve; });
    global.fetch = jest.fn(async () => {
      await held;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          items: [{ recognition_id: 'rec-old', coach_display_name: 'Coach K.', kind: 'good_partner', note: '', created_at: '2026-01-02T18:00:00.000Z', out }],
          next: null,
        }),
      };
    }) as unknown as typeof fetch;
    return () => release();
  }
  const row = (id: string) => document.querySelector(`[data-recognition-id="${id}"]`) as HTMLElement;

  test('no stored choice is out, for every kind, on every reader\'s card', () => {
    for (const audience of ['athlete', 'family'] as const) {
      const { unmount } = render(<EarnedItemsCard earned={BARE} audience={audience} choices={audience === 'athlete' ? controls() : undefined} />);
      const items = screen.getAllByRole('listitem');
      expect(items).toHaveLength(5);
      for (const item of items) expect(within(item).getByText('Out')).toBeTruthy();
      if (audience === 'athlete') expect(screen.getAllByRole('switch').map((each) => (each as HTMLInputElement).checked)).toEqual([true, true, true, true, true]);
      unmount();
    }
  });

  test('the coach\'s and guardian\'s card heads it "Their Locker"; the athlete\'s, "Your Locker"', () => {
    const { unmount } = render(<EarnedItemsCard earned={LOCKER} audience="family" />);
    expect(screen.getByRole('heading', { name: 'Their Locker' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Your Locker' })).toBeNull();
    unmount();
    render(<EarnedItemsCard earned={LOCKER} audience="athlete" />);
    expect(screen.getByRole('heading', { name: 'Your Locker' })).toBeTruthy();
  });

  test('nothing earned yet: every reader still sees the finish and the pin', () => {
    for (const audience of ['athlete', 'family'] as const) {
      const { unmount } = render(<EarnedItemsCard earned={NOTHING} audience={audience} />);
      expect(screen.getByText('Locker finish: Canvas')).toBeTruthy();
      expect(screen.getByText('Working toward: Run a mile without stopping')).toBeTruthy();
      expect(screen.queryAllByRole('listitem')).toEqual([]);
      unmount();
    }
  });

  test('a pinned goal no longer in the list to pin is still an option, and chosen', () => {
    render(<EarnedItemsCard earned={LOCKER} audience="athlete" choices={controls({ pinnable: [PINNABLE[1]] })} />);
    const pin = screen.getByRole('combobox', { name: 'Pinned goal' }) as HTMLSelectElement;
    expect(Array.from(pin.options).map((option) => option.value)).toEqual(['', 'g-1', 'g-2']);
    expect(pin.value).toBe('g-2');
  });

  test('a reply with no unlocked list offers Plank alone, chosen', () => {
    const older = Object.fromEntries(Object.entries(LOCKER).filter(([key]) => key !== 'finishes_unlocked' && key !== 'finish')) as EarnedItemsPayload;
    render(<EarnedItemsCard earned={older} audience="athlete" choices={controls()} />);
    const radios = screen.getAllByRole('radio') as HTMLInputElement[];
    expect(radios.map((radio) => [radio.value, radio.checked])).toEqual([['plank', true]]);
  });

  test('while a finish waits, the line is the radiogroup\'s description, and the finish shown can be chosen to end the wait', () => {
    const choice = controls();
    const { rerender } = render(
      <EarnedItemsCard earned={{ ...LOCKER, finish: 'plank', finish_waiting: true }} audience="athlete" choices={choice} />,
    );
    const group = screen.getByRole('radiogroup', { name: 'Locker finish' });
    const described = document.getElementById(String(group.getAttribute('aria-describedby')));
    expect(described?.textContent).toBe('Comes back if the award it needs is restored.');
    fireEvent.click(screen.getByRole('radio', { name: 'Plank' }));
    expect(choice.onFinish).toHaveBeenCalledTimes(1);
    expect(choice.onFinish).toHaveBeenLastCalledWith('plank');
    fireEvent.click(screen.getByRole('radio', { name: 'Canvas' }));
    expect(choice.onFinish).toHaveBeenCalledTimes(2);
    expect(choice.onFinish).toHaveBeenLastCalledWith('canvas');

    // Not waiting: the finish already chosen sends nothing again.
    rerender(<EarnedItemsCard earned={{ ...LOCKER, finish: 'plank', finish_waiting: false }} audience="athlete" choices={choice} />);
    expect(screen.getByRole('radiogroup', { name: 'Locker finish' }).getAttribute('aria-describedby')).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: 'Plank' }));
    expect(choice.onFinish).toHaveBeenCalledTimes(2);
  });

  test('an older row that carries a choice still takes none', async () => {
    const release = olderAnswer(false);
    render(<EarnedItemsCard earned={{ ...LOCKER, recognitions_capped: true, recognitions_next: NEXT }} audience="athlete" choices={controls()} />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Show older' }));
      release();
    });
    expect(row('rec-old')).toBeTruthy();
    expect(within(row('rec-old')).queryByRole('switch')).toBeNull();
    expect(within(row('rec-old')).queryByText('In the bag')).toBeNull();
  });

  test('after "Show older", the newest rows follow the page: a change shows, and can be changed back', async () => {
    const release = olderAnswer();
    const earned: EarnedItemsPayload = { ...LOCKER, recognitions_capped: true, recognitions_next: NEXT };
    const { rerender } = render(<EarnedItemsCard earned={earned} audience="athlete" choices={controls()} />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Show older' }));
      release();
    });
    expect(row('rec-old')).toBeTruthy();
    const choice = controls();
    rerender(<EarnedItemsCard earned={withItemOut(earned, 'recognition', 'rec-1', true)} audience="athlete" choices={choice} />);
    const newest = within(row('rec-1')).getByRole('switch') as HTMLInputElement;
    expect(newest.checked).toBe(true);
    expect(within(row('rec-1')).getByText('Out')).toBeTruthy();
    fireEvent.click(newest);
    expect(choice.onItem).toHaveBeenLastCalledWith('recognition', 'rec-1', false);
    expect(row('rec-old')).toBeTruthy();
  });

  test('a choice made while "Show older" is reading keeps the older rows', async () => {
    const release = olderAnswer();
    const earned: EarnedItemsPayload = { ...LOCKER, recognitions_capped: true, recognitions_next: NEXT };
    const { rerender } = render(<EarnedItemsCard earned={earned} audience="athlete" choices={controls()} />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Show older' }));
    });
    rerender(<EarnedItemsCard earned={withItemOut(earned, 'recognition', 'rec-1', true)} audience="athlete" choices={controls()} />);
    await act(async () => {
      release();
    });
    expect(row('rec-old')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe('Older ones are shown.');
  });
});
