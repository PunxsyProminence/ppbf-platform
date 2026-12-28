/**
 * @jest-environment jsdom
 */

// NUTRI-1 PR 11a (docs/current/NUTRI1_PR11_PLAN.md point 8; lane B 5, lane A condition 2): the "who can see this" line
// beside the two check-in answers a parent can read (sleep opportunity, fatigue) and nowhere else on the panel; and
// on the after-training card. Never beside energy, sleep hours, body mass, mood, soreness, stress or the note.

import '@testing-library/jest-dom';
import { cleanup, render, screen } from '@testing-library/react';

import { openMoreDetail, showSleep, skipToAnswers } from '@/src/testing/checkInSteps';
import AfterTrainingLog from './AfterTrainingLog';
import AthleteCheckInPanel from './AthleteCheckInPanel';
import { RECOVERY_SEEN_BY_CARD_LINE, RECOVERY_SEEN_BY_FIELD_LINE } from '@/src/shared/recoverySeenByLines';

afterEach(cleanup);

function panel(showSeenByLine?: boolean) {
  return render(
    <AthleteCheckInPanel today={null} recent={[]} loading={false} loadError={null} onSaved={() => undefined} showSeenByLine={showSeenByLine} />,
  );
}
const openMore = () => { skipToAnswers(); openMoreDetail(); };
const lines = () => Array.from(document.querySelectorAll('[data-seen-by-line]'));

describe('the check-in panel', () => {
  it('shows no line unless asked', () => {
    panel();
    openMore();
    expect(lines()).toHaveLength(0);
    expect(document.body.textContent).not.toContain('a parent linked to your account');
  });

  it('shows exactly two lines when asked: one with the sleep-opportunity answer, one with the fatigue answer', () => {
    panel(true);
    openMore();
    expect(lines().map((el) => el.getAttribute('data-seen-by-line'))).toEqual(['sleep_opportunity', 'fatigue']);
    for (const el of lines()) expect(el.textContent).toBe(RECOVERY_SEEN_BY_FIELD_LINE);
  });

  it('puts each line directly after its own question and never inside another question\'s block', () => {
    panel(true);
    openMore();
    const sleepOpp = lines()[0];
    expect(sleepOpp.previousElementSibling?.querySelector?.('#check-in-sleep-opportunity') ?? sleepOpp.parentElement?.querySelector('#check-in-sleep-opportunity')).not.toBeNull();
    // the sleep-opportunity block holds that one input only
    expect(sleepOpp.parentElement?.querySelector('#check-in-sleep')).toBeNull();
    expect(sleepOpp.parentElement?.querySelector('#check-in-body-mass')).toBeNull();
    const fatigue = lines()[1];
    // the fatigue line follows the fatigue question: the question just before it is "How tired do you feel?"
    expect(fatigue.previousElementSibling?.textContent).toContain('How tired do you feel?');
    // and nothing else on the panel carries a line: not energy, hours slept, body mass, mood, soreness, stress, the note
    for (const id of ['#check-in-body-mass', '#check-in-note']) {
      const field = document.querySelector(id) as HTMLElement;
      const own = field.closest('div:has(> label)') as HTMLElement;
      expect(own.querySelector('[data-seen-by-line]')).toBeNull();
    }
    for (const question of ['How much energy do you have?', 'How sore are you?', 'How stressed do you feel?', 'How is your mood?']) {
      const text = screen.queryByText(question);
      if (text) expect(text.parentElement?.querySelector('[data-seen-by-line]')).toBeNull();
    }
    // Hours slept last: in the new look it is a question of its own, away from the rest.
    const slept = showSleep();
    const block = (slept.closest('[data-check-in-step]') ?? slept.parentElement) as HTMLElement;
    expect(block.querySelector('[data-seen-by-line]')).toBeNull();
  });
});

describe('each line is tied to its own answer by a wrapper that excludes the next question', () => {
  it('the fatigue line and the fatigue question share one wrapper, and the next question is outside it', () => {
    panel(true);
    openMore();
    const line = document.querySelector('[data-seen-by-line="fatigue"]') as HTMLElement;
    const wrapper = line.parentElement as HTMLElement;
    expect(wrapper.getAttribute('data-seen-by-group')).toBe('fatigue');
    expect(wrapper.textContent).toContain('How tired do you feel?');
    // the wrapper holds exactly the fatigue question and its line: no other scale question is inside it
    for (const other of ['How much energy do you have?', 'How sore are you?', 'How stressed do you feel?', 'How is your mood?', 'Anything else you want your coach to know?']) {
      expect(wrapper.textContent).not.toContain(other);
    }
    // the wrapper's next sibling (what follows) is not inside it
    expect(wrapper.nextElementSibling === null || !wrapper.contains(wrapper.nextElementSibling)).toBe(true);
  });

  it('the sleep-opportunity line sits inside that question\'s own block, away from hours slept and body mass', () => {
    panel(true);
    openMore();
    const line = document.querySelector('[data-seen-by-line="sleep_opportunity"]') as HTMLElement;
    const block = line.parentElement as HTMLElement;
    expect(block.querySelector('#check-in-sleep-opportunity')).not.toBeNull();
    expect(block.querySelector('#check-in-sleep')).toBeNull();
    expect(block.querySelector('#check-in-body-mass')).toBeNull();
  });
});

describe('the after-training card', () => {
  const entry = {
    sessionId: 's1', quality: null, firstSlip: '', nextTime: '', status: 'unknown' as const, line: 'It is not known whether these notes saved.', retryable: true,
  };
  it('shows the card line only when asked', () => {
    const { rerender } = render(<AfterTrainingLog entry={entry} onEdit={() => undefined} onSend={() => undefined} onClose={() => undefined} />);
    expect(lines()).toHaveLength(0);
    rerender(<AfterTrainingLog entry={entry} onEdit={() => undefined} onSend={() => undefined} onClose={() => undefined} showSeenByLine />);
    expect(lines()).toHaveLength(1);
    expect(lines()[0].textContent).toBe(RECOVERY_SEEN_BY_CARD_LINE);
  });
});
