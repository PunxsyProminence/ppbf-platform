import { guardianLinkEnded } from '@/src/server/pilot/guardianAccess';
import { isMinor } from '@/src/lib/minorAge';
import {
  RECOVERY_SEEN_BY_CARD_LINE,
  RECOVERY_SEEN_BY_CHECKOUT_LINE,
  RECOVERY_SEEN_BY_FIELD_LINE,
  RECOVERY_SEEN_BY_FOOD_LINE,
  RECOVERY_SEEN_BY_RULED_LINE,
  recoverySeenByLineShows,
} from './recoverySeenByLines';

// NUTRI-1 PR 11a: the lines are PROPOSED copy in one file, and they show exactly where a parent can read.

describe('the words', () => {
  it('are the truthful ones App Overwatch ruled, with the first-ruled words kept as the fallback constant', () => {
    expect(RECOVERY_SEEN_BY_CARD_LINE).toBe('Your coaches and gym staff, and a parent linked to your account, can see what you save here.');
    expect(RECOVERY_SEEN_BY_FIELD_LINE).toBe('Your coaches and gym staff, and a parent linked to your account, can see this answer.');
    expect(RECOVERY_SEEN_BY_CHECKOUT_LINE).toBe('Your coaches and gym staff, and a parent linked to your account, can see your answers to the next three questions.');
    expect(RECOVERY_SEEN_BY_RULED_LINE).toBe('Your coach and your parent can see what you save here.');
    expect(RECOVERY_SEEN_BY_FOOD_LINE).toBe('Your coaches and the gym office can read what you save here. A parent cannot see it in the app yet.');
  });

  it('are plain statements: no warning, score, band or instruction', () => {
    for (const line of [RECOVERY_SEEN_BY_CARD_LINE, RECOVERY_SEEN_BY_FIELD_LINE, RECOVERY_SEEN_BY_CHECKOUT_LINE, RECOVERY_SEEN_BY_FOOD_LINE]) {
      expect(line).not.toMatch(/warning|careful|must|should|score|target|risk|!/i);
    }
  });
});

describe('the rule pairs with the one the server uses for a parent\'s read', () => {
  const NOW = new Date('2026-12-18T17:00:00Z');
  // `athleteIsYouth` is `isMinor(dob)` and the athlete's `is_adult` is `guardianLinkEnded(dob)`: the line shows when
  // the athlete is not an adult, so it must show exactly when the server would let a linked parent read.
  it.each([
    ['a 16-year-old', '2010-03-01'],
    ['one day before the 18th birthday', '2008-12-19'],
    ['on the 18th birthday', '2008-12-18'],
    ['an adult', '1990-05-05'],
    ['no date of birth on file', null],
    ['an unreadable date of birth', 'not-a-date'],
  ])('%s: the line shows exactly when the server treats the athlete as a youth', (_label, dob) => {
    const serverSaysYouth = isMinor(dob, NOW);
    const isAdult = guardianLinkEnded(dob, NOW);
    expect(recoverySeenByLineShows(isAdult)).toBe(serverSaysYouth);
  });

  it('shows for an unread or failed read (the workspace counts that as a minor)', () => {
    expect(recoverySeenByLineShows(false)).toBe(true);
    expect(recoverySeenByLineShows(true)).toBe(false);
  });
});
