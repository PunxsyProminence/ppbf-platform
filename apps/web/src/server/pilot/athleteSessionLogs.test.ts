// Pure tests of athleteSessionLogs.ts's body check (NUTRI-1 PR 4). The database paths -- the
// pairing check, the moved session, the role matrix -- are in athleteSessionLogRoutes.pg.test.ts.

import { parseSessionLogBody, SESSION_LOG_TEXT_MAX } from './athleteSessionLogs';

describe('parseSessionLogBody', () => {
  it('absent stays absent: a field left out, or null, is not reported', () => {
    expect(parseSessionLogBody({ session_id: 's-1' })).toEqual({
      ok: true,
      sessionId: 's-1',
      values: { session_quality: null, first_technical_failure: null, next_training_adjustment: null },
    });
    expect(parseSessionLogBody({
      session_id: 's-1', session_quality: null, first_technical_failure: null, next_training_adjustment: null,
    })).toEqual({
      ok: true,
      sessionId: 's-1',
      values: { session_quality: null, first_technical_failure: null, next_training_adjustment: null },
    });
  });

  it('blank text is allowed and stored as not reported; text is trimmed', () => {
    expect(parseSessionLogBody({ session_id: 's-1', first_technical_failure: '   ', next_training_adjustment: '' }))
      .toEqual({
        ok: true,
        sessionId: 's-1',
        values: { session_quality: null, first_technical_failure: null, next_training_adjustment: null },
      });
    expect(parseSessionLogBody({ session_id: ' s-1 ', first_technical_failure: '  feet crossed  ' }))
      .toEqual({
        ok: true,
        sessionId: 's-1',
        values: { session_quality: null, first_technical_failure: 'feet crossed', next_training_adjustment: null },
      });
  });

  it('takes quality 1 to 5 as given and refuses anything else', () => {
    for (const quality of [1, 2, 3, 4, 5]) {
      const parsed = parseSessionLogBody({ session_id: 's', session_quality: quality });
      expect(parsed).toEqual({ ok: true, sessionId: 's', values: expect.objectContaining({ session_quality: quality }) });
    }
    for (const quality of [0, 6, -1, 2.5, '3', true, Number.NaN, Number.POSITIVE_INFINITY, {}]) {
      expect(parseSessionLogBody({ session_id: 's', session_quality: quality }))
        .toEqual({ ok: false, error: 'session_quality must be a whole number from 1 to 5, or left out.' });
    }
  });

  it('caps each text at 300 characters as Postgres counts them', () => {
    const at = 'a'.repeat(SESSION_LOG_TEXT_MAX);
    expect(SESSION_LOG_TEXT_MAX).toBe(300);
    expect(parseSessionLogBody({ session_id: 's', next_training_adjustment: at }).ok).toBe(true);
    expect(parseSessionLogBody({ session_id: 's', next_training_adjustment: `${at}a` }))
      .toEqual({ ok: false, error: 'next_training_adjustment must be 300 characters or fewer.' });
    // 300 characters outside the basic plane are 600 UTF-16 units: still 300 characters.
    const astral = '\u{1F94A}'.repeat(SESSION_LOG_TEXT_MAX);
    expect(astral.length).toBe(600);
    expect(parseSessionLogBody({ session_id: 's', first_technical_failure: astral }).ok).toBe(true);
    expect(parseSessionLogBody({ session_id: 's', first_technical_failure: `${astral}x` }).ok).toBe(false);
    expect(parseSessionLogBody({ session_id: 's', first_technical_failure: 7 }))
      .toEqual({ ok: false, error: 'first_technical_failure must be text, or left out.' });
  });

  it('refuses a null character, which Postgres text cannot hold', () => {
    expect(parseSessionLogBody({ session_id: 's', first_technical_failure: 'a\u0000b' }))
      .toEqual({ ok: false, error: 'first_technical_failure must not contain a null character.' });
    expect(parseSessionLogBody({ session_id: 's\u0000' })).toEqual({ ok: false, error: 'session_id is not a session id.' });
  });

  it('needs a session id and an object body', () => {
    for (const body of [null, undefined, 'x', 3, [], ['s']]) {
      expect(parseSessionLogBody(body)).toEqual({ ok: false, error: 'Send the log as a JSON object.' });
    }
    for (const sessionId of [undefined, '', '   ', 5, null]) {
      expect(parseSessionLogBody({ session_id: sessionId })).toEqual({ ok: false, error: 'session_id is required.' });
    }
  });

  it('never takes an athlete or a gym from the body, and adds no other key', () => {
    const parsed = parseSessionLogBody({
      session_id: 's', athlete_id: 'someone-else', organization_id: 'other-gym', band: 'green', session_quality: 4,
    });
    expect(parsed).toEqual({
      ok: true,
      sessionId: 's',
      values: { session_quality: 4, first_technical_failure: null, next_training_adjustment: null },
    });
  });
});
