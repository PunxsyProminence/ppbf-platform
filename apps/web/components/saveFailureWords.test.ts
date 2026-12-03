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

import { connectionDroppedLine, isConnectionDrop } from './saveFailureWords';

describe('connection dropped line', () => {
  it('names what is unknown, the re-check and the next step, never browser text', () => {
    const line = connectionDroppedLine('the hold was placed', 'Look at the row before placing it again.', true);
    expect(line).toBe('The connection dropped. It is not known whether the hold was placed. The screen checked again. Look at the row before placing it again.');
    expect(line).not.toMatch(/Failed to fetch/);
  });
  it('treats only a fetch rejection as a dropped connection', () => {
    expect(isConnectionDrop(new TypeError('Failed to fetch'))).toBe(true);
    expect(isConnectionDrop(new Error('Hold already exists'))).toBe(false);
  });
});
