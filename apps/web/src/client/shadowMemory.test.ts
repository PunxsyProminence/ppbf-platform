/**
 * MEM-1: the client side of "what SHADOW learned about you from your feedback".
 *
 * Pinned here: the read and the correction go to the one memory route and
 * carry no account of anybody's (the server reads the session); a failed read
 * is an error, never an empty list; a refused correction carries the server's
 * own words and status so the screen can put them into words for a person;
 * and each stored key is said in words that describe what the person did,
 * never what they have.
 */

import {
  correctRememberedFact,
  fetchOwnRememberedFacts,
  rememberedFactSupportWords,
  rememberedFactWords,
  ShadowMemoryRequestError,
  type RememberedFactView,
} from './shadowMemory';

function jsonResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

const fact: RememberedFactView = {
  key: 'engaged_topic_recovery',
  value: 'true',
  support: 'repeated',
  firstObservedAt: '2026-11-01T10:00:00.000Z',
  updatedAt: '2026-11-20T10:00:00.000Z',
};

describe('fetchOwnRememberedFacts', () => {
  test('GETs the memory route with the session cookie and nothing else', async () => {
    const fetchImpl = jest.fn(async () => jsonResponse(200, { success: true, facts: [fact] }));

    const facts = await fetchOwnRememberedFacts('https://app.example/', undefined, fetchImpl);

    expect(facts).toEqual([fact]);
    expect(fetchImpl).toHaveBeenCalledWith(
      'https://app.example/api/pilot/shadow/memory',
      expect.objectContaining({ method: 'GET', credentials: 'include' }),
    );
  });

  test('a refused read is an error, not an empty list, and carries the server\'s words and status', async () => {
    const fetchImpl = jest.fn(async () => jsonResponse(401, { error: 'Unauthorized' }));

    const failure = await fetchOwnRememberedFacts('', undefined, fetchImpl).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ShadowMemoryRequestError);
    expect(failure).toEqual(expect.objectContaining({ status: 401, serverError: 'Unauthorized' }));
  });

  test('a failed read is an error, not an empty list', async () => {
    const fetchImpl = jest.fn(async () => jsonResponse(500, { error: 'Internal server error' }));

    await expect(fetchOwnRememberedFacts('', undefined, fetchImpl)).rejects.toBeInstanceOf(ShadowMemoryRequestError);
  });

  test('an answer without a list is an error, not an empty list', async () => {
    const fetchImpl = jest.fn(async () => jsonResponse(200, { success: true }));

    await expect(fetchOwnRememberedFacts('', undefined, fetchImpl)).rejects.toBeInstanceOf(ShadowMemoryRequestError);
  });

  test('drops an entry with no key, keeps an unknown support word as the weakest', async () => {
    const fetchImpl = jest.fn(async () => jsonResponse(200, {
      success: true,
      facts: [{ value: 'true' }, { ...fact, support: 'certain', value: 7 }],
    }));

    await expect(fetchOwnRememberedFacts('', undefined, fetchImpl)).resolves.toEqual([
      { ...fact, support: 'single observation', value: null },
    ]);
  });
});

describe('correctRememberedFact', () => {
  test('forget posts the key and the action only', async () => {
    const fetchImpl = jest.fn(async () => jsonResponse(200, {
      success: true, factRemoved: true, message: 'SHADOW no longer remembers this.',
    }));

    const result = await correctRememberedFact('', { factKey: 'stance', action: 'forget' }, fetchImpl);

    expect(result).toEqual({ factRemoved: true, message: 'SHADOW no longer remembers this.' });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/pilot/shadow/memory');
    expect(init).toEqual(expect.objectContaining({ method: 'POST', credentials: 'include' }));
    expect(JSON.parse(String(init.body))).toEqual({ factKey: 'stance', action: 'forget' });
  });

  test('replace posts the typed value', async () => {
    const fetchImpl = jest.fn(async () => jsonResponse(200, { success: true, factRemoved: true, message: 'ok' }));

    await correctRememberedFact('', { factKey: 'stance', action: 'replace', correctedValue: 'southpaw' }, fetchImpl);

    const [, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({ factKey: 'stance', action: 'replace', correctedValue: 'southpaw' });
  });

  test('a refusal carries the server\'s words and status', async () => {
    const fetchImpl = jest.fn(async () => jsonResponse(403, {
      error: 'Forbidden: board role cannot access account-level SHADOW memory',
    }));

    const failure = await correctRememberedFact('', { factKey: 'stance', action: 'forget' }, fetchImpl)
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ShadowMemoryRequestError);
    expect(failure).toEqual(expect.objectContaining({
      status: 403,
      serverError: 'Forbidden: board role cannot access account-level SHADOW memory',
    }));
  });
});

describe('rememberedFactWords', () => {
  test('a topic fact says what the feedback was, with the topic quoted as a label', () => {
    expect(rememberedFactWords({ ...fact, key: 'engaged_topic_head_trauma' }))
      .toBe('Your feedback on answers filed under \u201chead trauma\u201d was positive.');
  });

  test('the two other keys the learning loop writes', () => {
    expect(rememberedFactWords({ ...fact, key: 'prefers_deep_analysis' }))
      .toBe('You gave Heavy Bag answers a thumbs-up.');
    expect(rememberedFactWords({ ...fact, key: 'asks_follow_up_questions' }))
      .toBe('You asked follow-up questions.');
  });

  test('any other key is said as its own words, with its value when it has one', () => {
    expect(rememberedFactWords({ ...fact, key: 'preferred_stance', value: 'southpaw' }))
      .toBe('Preferred stance: southpaw.');
    expect(rememberedFactWords({ ...fact, key: 'likes_drills', value: 'true' }))
      .toBe('Likes drills.');
    expect(rememberedFactWords({ ...fact, key: 'likes_drills', value: null }))
      .toBe('Likes drills.');
  });

  test('support is said as how many times the feedback was counted, never more than is known', () => {
    expect(rememberedFactSupportWords('single observation')).toBe('Counted at least once');
    expect(rememberedFactSupportWords('repeated')).toBe('Counted 2 to 4 times');
    expect(rememberedFactSupportWords('consistent')).toBe('Counted 5 or more times');
  });
});
