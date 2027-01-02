import { ACCEPT_REASONS, CLOSE_REASONS, reasonOf } from './improvementReasons';

// The words are ruled (App Overwatch 8299224777 on #3005, answer 3 for slice 15), and a stored code is kept for good: a
// change here is a change of what a coach is shown, or of what an old row means.
it('the six reasons, each under its code, in two lists that share none', () => {
  expect(ACCEPT_REASONS).toEqual({ done_it_before: 'Done it before', fits_what_we_work_on: 'Fits what we are working on', right_level_now: 'Right level now' });
  expect(CLOSE_REASONS).toEqual({ not_right_now: 'Not right now', already_has_a_plan: 'Already has a plan for this', nothing_here_fits: 'Nothing here fits' });
  expect(Object.keys(ACCEPT_REASONS).filter((code) => code in CLOSE_REASONS)).toEqual([]);
});

it('each code is one the table takes', () => {
  // pilot_slice_postgres_improvement_drafts_migration.sql, the check on reason.
  for (const code of [...Object.keys(ACCEPT_REASONS), ...Object.keys(CLOSE_REASONS)]) expect(code).toMatch(/^[a-z][a-z0-9_]{0,63}$/);
});

it('a reason of the list is itself, none is null, and anything else is not one', () => {
  for (const code of Object.keys(CLOSE_REASONS)) expect([reasonOf(CLOSE_REASONS, code), reasonOf(ACCEPT_REASONS, code)]).toEqual([code, undefined]);
  expect([reasonOf(ACCEPT_REASONS, null), reasonOf(ACCEPT_REASONS, undefined)]).toEqual([null, null]);
  for (const sent of ['', ' ', 'Done it before', 'DONE_IT_BEFORE', 'toString', '__proto__', 0, false, ['done_it_before'], { done_it_before: 1 }]) {
    expect([sent, reasonOf(ACCEPT_REASONS, sent)]).toEqual([sent, undefined]);
  }
});
