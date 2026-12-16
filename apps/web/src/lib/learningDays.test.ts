// READY-1 (CAP-J-013): the grouping and words in learningDays.ts. Each item
// stays its own line on its own scale; nothing is computed from a check-in
// value; an attempt lands on the gym's day, not the server's.

import { WELLNESS_SCALES } from '../shared/wellnessScales';
import {
  attemptDay,
  attemptWords,
  buildLearningDays,
  checkInWords,
  type LearningAttempt,
  type LearningCheckIn,
  type LearningDaysPayload,
  markWords,
  windowStart,
} from './learningDays';

function checkIn(overrides: Partial<LearningCheckIn> = {}): LearningCheckIn {
  return {
    checked_in_on: '2026-09-22', sleep_hours: null, energy: null, soreness: null, focus: null, motivation: null,
    mood: null, hydration: null, mental_clarity: null, stress: null, nutrition_compliance: null, fatigue: null, ...overrides,
  };
}

function attempt(overrides: Partial<LearningAttempt> = {}): LearningAttempt {
  return {
    attempted_at: '2026-09-22T22:42:00.000Z', metric_kind: 'reps', direction: 'at_least', context_type: 'open_floor',
    target_value: '10', achieved_value: '8', made: false, review_state: null, corrected_target_value: null,
    corrected_achieved_value: null, corrected_made: null, partly_done: false, ...overrides,
  };
}

function payload(overrides: Partial<LearningDaysPayload> = {}): LearningDaysPayload {
  return { from: '2026-09-09', to: '2026-09-22', check_ins: [], attempts: [], attempts_truncated: false, independent: [], ...overrides };
}

describe('the window', () => {
  test('is 14 gym days, today included, across a month end', () => {
    expect(windowStart('2026-09-22')).toBe('2026-09-09');
    expect(windowStart('2026-03-05')).toBe('2026-02-20');
  });

  test('an attempt after midnight UTC but before midnight at the gym is the gym day before', () => {
    expect(attemptDay({ attempted_at: '2026-09-22T03:30:00.000Z' })).toBe('2026-09-21');
  });
});

describe('buildLearningDays', () => {
  test('groups by day, newest day first, attempts oldest first, out-of-window dropped, empty days left out', () => {
    const days = buildLearningDays(payload({
      check_ins: [checkIn({ checked_in_on: '2026-09-22', focus: 4 }), checkIn({ checked_in_on: '2026-09-01', focus: 1 })],
      attempts: [
        attempt({ attempted_at: '2026-09-22T23:00:00.000Z', achieved_value: '9' }),
        attempt({ attempted_at: '2026-09-22T03:30:00.000Z', achieved_value: '7' }),
        attempt({ attempted_at: '2026-09-21T22:00:00.000Z', achieved_value: '6' }),
      ],
      independent: [{ performed_on: '2026-09-15', drill_name: 'Slip line', marked_by_name: 'Coach Sam' }],
    }));
    expect(days.map((d) => d.day)).toEqual(['2026-09-22', '2026-09-21', '2026-09-15']);
    expect(days[0].checkIn?.focus).toBe(4);
    expect(days[0].attempts.map((a) => a.achieved_value)).toEqual(['9']);
    expect(days[1].checkIn).toBeNull();
    expect(days[1].attempts.map((a) => a.achieved_value)).toEqual(['6', '7']);
    expect(days[2].marks).toHaveLength(1);
  });

  test('nothing in the window is no days', () => {
    expect(buildLearningDays(payload())).toEqual([]);
  });
});

describe('checkInWords', () => {
  test('each answered item is its own line, in the scales order, with its own anchor; never a number made from them', () => {
    const words = checkInWords(checkIn({ focus: 4, stress: 4, mood: 2, sleep_hours: 7.5 }));
    expect(words.sleep).toBe('Sleep: 7.5 hours');
    expect(words.answered).toEqual([
      'How focused do you feel? 4 of 5 — Sharp',
      'How is your mood? 2 of 5 — Low',
      'How stressed do you feel? 4 of 5 — Stressed',
    ]);
    // Order follows WELLNESS_SCALES, not the values.
    const order = WELLNESS_SCALES.map((s) => s.question);
    const positions = words.answered.map((line) => order.findIndex((q) => line.startsWith(q)));
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
    // 4 + 2 + 4 = 10; 10 / 3 = 3.33: neither a sum nor an average appears.
    expect(JSON.stringify(words)).not.toMatch(/\b10\b|3\.3|average|total|score|ready/i);
  });

  test('a skipped item is "Not reported", never a middle value', () => {
    const words = checkInWords(checkIn({ focus: 4 }));
    expect(words.notReported).toEqual(['Sleep', 'Energy', 'Soreness', 'Motivation', 'Mood', 'Hydration', 'Mental clarity', 'Stress', 'Nutrition compliance', 'Fatigue']);
  });

  test('a check-in with no answers names every item as not reported, never what the athlete did', () => {
    const words = checkInWords(checkIn());
    expect(words.answered).toEqual([]);
    expect(words.sleep).toBeNull();
    expect(words.notReported).toHaveLength(11);
  });

  test('an out-of-scale value is the number alone, never another number\'s words', () => {
    expect(checkInWords(checkIn({ focus: 9 })).answered).toEqual(['How focused do you feel? 9']);
  });
});

describe('attemptWords', () => {
  test('a miss, in the attempt log\'s words', () => {
    expect(attemptWords(attempt()).line).toMatch(/^8 reps \/ target 10 reps — missed · open floor · \d{1,2}:42 PM$/);
  });

  test('a measurement, a symbol unit with its kind, and partly done', () => {
    expect(attemptWords(attempt({ target_value: null, made: null })).line).toMatch(/^8 reps — measured · open floor/);
    expect(attemptWords(attempt({ metric_kind: 'time_seconds', achieved_value: '92', target_value: '90', direction: 'at_most' })).line)
      .toMatch(/^92s \/ target 90s — missed · time seconds · open floor/);
    expect(attemptWords(attempt({ partly_done: true })).line).toMatch(/— partly done ·/);
  });

  test('a coach review sits beside the source numbers, never over them', () => {
    const corrected = attemptWords(attempt({ review_state: 'corrected', corrected_achieved_value: '10', corrected_target_value: '10', corrected_made: true }));
    expect(corrected.line).toMatch(/^8 reps \/ target 10 reps — missed/);
    expect(corrected.review).toBe('Coach correction: 10 reps / target 10 reps — made');
    // A correction with no target says 'measurement', as the attempt log's correction line does.
    expect(attemptWords(attempt({ review_state: 'corrected', corrected_achieved_value: '8', corrected_target_value: null, corrected_made: null })).review)
      .toBe('Coach correction: 8 reps — measurement');
    expect(attemptWords(attempt({ review_state: 'disputed' })).review).toBe('Coach disputed this attempt.');
    expect(attemptWords(attempt({ review_state: 'confirmed' })).review).toBe('Coach confirmed this attempt.');
    expect(attemptWords(attempt()).review).toBeNull();
  });
});

test('markWords names the drill and who marked it', () => {
  expect(markWords({ performed_on: '2026-09-15', drill_name: 'Slip line', marked_by_name: 'Coach Sam' }))
    .toBe('Did Slip line on their own for the first time · marked by Coach Sam');
  expect(markWords({ performed_on: '2026-09-15', drill_name: 'Slip line', marked_by_name: null }))
    .toBe('Did Slip line on their own for the first time');
});
