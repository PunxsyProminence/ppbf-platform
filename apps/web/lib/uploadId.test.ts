import { chosenFileIds, makeUploadId, UPLOAD_ID_PATTERN } from './uploadId';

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
