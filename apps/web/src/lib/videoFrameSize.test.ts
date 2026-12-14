/**
 * @jest-environment jsdom
 */

import { FRAME_SIZE_READ_MS, readVideoFrameSize } from './videoFrameSize';

/*
 * The logic around the read: what counts as a size, and that the object URL
 * is always given back. jsdom decodes no video, so the element's answer is
 * stood in for here; the read itself runs in Chromium in
 * e2e/coach-capture-frame-size.spec.ts.
 */

const realCreateElement = document.createElement.bind(document);
let video: HTMLVideoElement | null = null;
let revoked: string[] = [];

function standIn(width: number, height: number) {
  jest.spyOn(document, 'createElement').mockImplementation(((tag: string) => {
    const element = realCreateElement(tag);
    if (tag === 'video') {
      Object.defineProperty(element, 'videoWidth', { value: width });
      Object.defineProperty(element, 'videoHeight', { value: height });
      video = element as HTMLVideoElement;
    }
    return element;
  }) as typeof document.createElement);
}

beforeEach(() => {
  video = null;
  revoked = [];
  Object.assign(URL, {
    createObjectURL: jest.fn(() => 'blob:frame-size-test'),
    revokeObjectURL: jest.fn((url: string) => revoked.push(url)),
  });
});

afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

const file = () => new Blob([new Uint8Array([1, 2, 3])], { type: 'video/webm' });

test('the size the element reports once the header is read, and the URL is given back', async () => {
  standIn(1280, 720);
  const reading = readVideoFrameSize(file());
  expect(video?.getAttribute('src')).toBe('blob:frame-size-test');
  video?.onloadedmetadata?.(new Event('loadedmetadata'));
  await expect(reading).resolves.toEqual({ widthPx: 1280, heightPx: 720 });
  expect(revoked).toEqual(['blob:frame-size-test']);
  expect(video?.hasAttribute('src')).toBe(false);
});

test('a portrait file keeps its sides the way round the browser shows them', async () => {
  standIn(720, 1280);
  const reading = readVideoFrameSize(file());
  video?.onloadedmetadata?.(new Event('loadedmetadata'));
  await expect(reading).resolves.toEqual({ widthPx: 720, heightPx: 1280 });
});

test.each([
  ['a width of 0', 0, 720],
  ['a height of 0', 1280, 0],
  ['a side over 16384', 16385, 720],
])('%s is no size: null, never 0', async (_label, width, height) => {
  standIn(width, height);
  const reading = readVideoFrameSize(file());
  video?.onloadedmetadata?.(new Event('loadedmetadata'));
  await expect(reading).resolves.toBeNull();
  expect(revoked).toEqual(['blob:frame-size-test']);
});

test('a file the browser cannot open is null at once, not after the time limit', async () => {
  jest.useFakeTimers();
  standIn(1280, 720);
  const reading = readVideoFrameSize(file());
  let answer: unknown = 'not yet';
  void reading.then((size) => {
    answer = size;
  });
  video?.onerror?.(new Event('error'));
  await Promise.resolve();
  expect(answer).toBeNull();
  expect(revoked).toEqual(['blob:frame-size-test']);
});

test('the time limit gives a phone seconds, not an instant, to read the header', async () => {
  jest.useFakeTimers();
  standIn(1280, 720);
  const reading = readVideoFrameSize(file());
  jest.advanceTimersByTime(3000);
  video?.onloadedmetadata?.(new Event('loadedmetadata'));
  await expect(reading).resolves.toEqual({ widthPx: 1280, heightPx: 720 });
});

test('no answer within the time limit is null, and a late answer changes nothing', async () => {
  jest.useFakeTimers();
  standIn(1280, 720);
  const reading = readVideoFrameSize(file());
  jest.advanceTimersByTime(FRAME_SIZE_READ_MS);
  await expect(reading).resolves.toBeNull();
  video?.onloadedmetadata?.(new Event('loadedmetadata'));
  expect(revoked).toEqual(['blob:frame-size-test']);
});

test('a browser that cannot make an object URL is null, and makes no element', async () => {
  standIn(1280, 720);
  Object.assign(URL, {
    createObjectURL: jest.fn(() => {
      throw new Error('not supported');
    }),
  });
  await expect(readVideoFrameSize(file())).resolves.toBeNull();
  expect(video).toBeNull();
});
