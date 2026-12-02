import { PAIN_REPORT_DID_NOT_SAVE_LINE, PAIN_REPORT_MAY_NOT_HAVE_SAVED_LINE } from './saveFailureWords';

describe('save failure lines', () => {
  test('known failure says did not save; unknown says may not have saved', () => {
    expect(PAIN_REPORT_DID_NOT_SAVE_LINE).toMatch(/did not save/);
    expect(PAIN_REPORT_DID_NOT_SAVE_LINE).not.toMatch(/may not/);
    expect(PAIN_REPORT_MAY_NOT_HAVE_SAVED_LINE).toMatch(/may not have saved/);
    expect(PAIN_REPORT_MAY_NOT_HAVE_SAVED_LINE).not.toMatch(/did not save/);
  });
  test('both point the athlete to a coach in person', () => {
    for (const line of [PAIN_REPORT_DID_NOT_SAVE_LINE, PAIN_REPORT_MAY_NOT_HAVE_SAVED_LINE]) {
      expect(line).toMatch(/tell a coach in person/);
    }
  });
});
