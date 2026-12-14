import { chosenFileIds, isUploadNotKnown, makeUploadId, postUpload, settlesNotKnown, UploadRefusedError, UPLOAD_DEADLINE_MS, UPLOAD_ID_PATTERN } from './uploadId';

describe('FILMCAP-1 PR b: one id per recording', () => {
  const realCrypto = globalThis.crypto;
  afterEach(() => {
    Object.defineProperty(globalThis, 'crypto', { configurable: true, value: realCrypto });
  });
  const withCrypto = (value: unknown) => Object.defineProperty(globalThis, 'crypto', { configurable: true, value });

  test('FILMCAP-1 uses randomUUID, in lower case', () => {
    withCrypto({ randomUUID: () => 'ABCDEF01-2345-4678-89AB-CDEF01234567' });
    expect(makeUploadId()).toBe('abcdef01-2345-4678-89ab-cdef01234567');
  });

  test('FILMCAP-1 without randomUUID it builds a version-4 id from getRandomValues', () => {
    withCrypto({ getRandomValues: (bytes: Uint8Array) => bytes.fill(0xff) });
    const id = makeUploadId();
    expect(id).toMatch(UPLOAD_ID_PATTERN);
    expect(id).toBe('ffffffff-ffff-4fff-bfff-ffffffffffff');
  });

  test('FILMCAP-1 with both missing, or either throwing, there is no id and nothing throws', () => {
    withCrypto(undefined);
    expect(makeUploadId()).toBeNull();
    withCrypto({});
    expect(makeUploadId()).toBeNull();
    withCrypto({ randomUUID: () => { throw new Error('insecure context'); } });
    expect(makeUploadId()).toBeNull();
  });

  test('FILMCAP-1 a real id has the shape the server accepts', () => {
    expect(makeUploadId()).toMatch(UPLOAD_ID_PATTERN);
  });

  test('FILMCAP-1 a chosen file keeps its id for the same athlete or take, and gets a new one for another', () => {
    const idFor = chosenFileIds();
    const file = new File(['x'], 'clip.mp4', { type: 'video/mp4', lastModified: 1 });
    const first = idFor(file, 'ath-1');
    expect(first).toMatch(UPLOAD_ID_PATTERN);
    expect(idFor(new File(['x'], 'clip.mp4', { type: 'video/mp4', lastModified: 1 }), 'ath-1')).toBe(first);
    expect(idFor(file, 'ath-2')).not.toBe(first);
    expect(idFor(new File(['xy'], 'clip.mp4', { type: 'video/mp4', lastModified: 1 }), 'ath-1')).not.toBe(first);
  });
});

describe('FILMCAP-1 postUpload: what an answer means', () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });
  const answer = (status: number, body: unknown) => {
    globalThis.fetch = jest.fn().mockResolvedValue({ ok: status >= 200 && status < 300, status, json: async () => body }) as unknown as typeof fetch;
  };
  const refusal = async () => postUpload('/u', new FormData(), 'refused').then(() => null, (error: unknown) => error);

  test('FILMCAP-1 a 401 or 429 is a refusal with its status, and settles nothing', async () => {
    for (const status of [401, 429]) {
      answer(status, { error: 'no' });
      const error = await refusal();
      expect(error).toBeInstanceOf(UploadRefusedError);
      expect((error as UploadRefusedError).status).toBe(status);
      expect(settlesNotKnown(error)).toBe(false);
    }
  });

  test('FILMCAP-1 the take-closed 409 settles a lost answer; the not-matched 409 does not', async () => {
    answer(409, { error: 'That attempt is already closed.' });
    expect(settlesNotKnown(await refusal())).toBe(true);
    answer(409, { error: 'That recording could not be matched.', reason: 'not_matched' });
    const error = await refusal();
    expect((error as UploadRefusedError).reason).toBe('not_matched');
    expect(settlesNotKnown(error)).toBe(false);
  });

  test('FILMCAP-1 a 5xx or a thrown fetch is not known; a 2xx with no body is done', async () => {
    answer(503, {});
    expect(isUploadNotKnown(await refusal())).toBe(true);
    globalThis.fetch = jest.fn().mockRejectedValue(new TypeError('Failed to fetch')) as unknown as typeof fetch;
    const lost = await refusal();
    expect(isUploadNotKnown(lost)).toBe(true);
    expect((lost as Error).message).not.toMatch(/Failed to fetch/);
    globalThis.fetch = jest.fn().mockResolvedValue({ ok: true, status: 202, json: async () => { throw new SyntaxError('no body'); } }) as unknown as typeof fetch;
    await expect(postUpload('/u', new FormData(), 'refused')).resolves.toEqual({});
  });

  test('FILMCAP-1 a send with no answer after ten minutes is ended and is not known', async () => {
    jest.useFakeTimers();
    try {
      globalThis.fetch = jest.fn((_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
        init.signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      })) as unknown as typeof fetch;
      const pending = refusal();
      jest.advanceTimersByTime(UPLOAD_DEADLINE_MS - 1);
      await Promise.resolve();
      const signal = ((globalThis.fetch as jest.Mock).mock.calls[0]![1] as RequestInit).signal!;
      expect(signal.aborted).toBe(false);
      jest.advanceTimersByTime(1);
      const error = await pending;
      expect(isUploadNotKnown(error)).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });

  test('FILMCAP-1 an answer clears the deadline: no timer is left behind', async () => {
    jest.useFakeTimers();
    try {
      answer(202, { ok: true });
      await postUpload('/u', new FormData(), 'refused');
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });
});
