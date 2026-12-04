import { isFrameSide } from '@/src/server/pilot/teachShadow/cameraFacts';

/*
 * THE FRAME SIZE OF A VIDEO FILE, READ FROM THE FILE (lane PUNCH-1, PR 2a; R1
 * technical half, comment 7398079840: read from the file, nullable, and only
 * where a test shows the read working).
 *
 * The browser decodes the file's header into a video element and reports the
 * size it will show: videoWidth and videoHeight. That is the read
 * e2e/coach-capture-frame-size.spec.ts runs in Chromium, through the capture screen,
 * on a real recording and on a chosen file. Nothing here guesses: a file the
 * browser cannot open, a size of 0, or no answer within the time limit is
 * null, and the upload then sends no size ("Not recorded"), never 0.
 *
 * There is no frame rate here. A video element has no property for it, and a
 * rate worked out from frames played is an estimate, not a read (PR 1a).
 */

export interface FrameSize {
  widthPx: number;
  heightPx: number;
}

/** How long the read may take before the upload goes ahead without a size. */
export const FRAME_SIZE_READ_MS = 4000;

export function readVideoFrameSize(file: Blob, timeoutMs: number = FRAME_SIZE_READ_MS): Promise<FrameSize | null> {
  return new Promise((resolve) => {
    let url: string;
    try {
      url = URL.createObjectURL(file);
    } catch {
      resolve(null);
      return;
    }
    const video = document.createElement('video');
    let settled = false;
    const finish = (size: FrameSize | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      video.onloadedmetadata = null;
      video.onerror = null;
      video.removeAttribute('src');
      URL.revokeObjectURL(url);
      resolve(size);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    video.onloadedmetadata = () => {
      const widthPx = video.videoWidth;
      const heightPx = video.videoHeight;
      finish(isFrameSide(widthPx) && isFrameSide(heightPx) ? { widthPx, heightPx } : null);
    };
    video.onerror = () => finish(null);
    video.preload = 'metadata';
    video.muted = true;
    video.src = url;
  });
}
