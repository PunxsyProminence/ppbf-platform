import { expect, test, type Page, type Route } from '@playwright/test';
import { installPilotApi } from './support/signIn';

/* THE FRAME SIZE, READ FROM THE FILE IN A REAL BROWSER (lane PUNCH-1, PR 2a;
   R1 technical half, comment 7398079840: "only where a test shows the read
   working").

   The capture screen runs as it ships, in Chromium, with the API held still
   at the network boundary like every spec here (support/signIn.ts). Chromium's
   fake camera stands in for a phone, so a real MediaRecorder file is made,
   read by src/lib/videoFrameSize.ts and uploaded; this spec reads the size
   the screen put on the upload and compares it with a source that is not the
   file: the camera track's own settings; a recording whose camera claims one
   size and sends frames of another (only the file can say which); and for a
   chosen file, the canvas size it was drawn at.

   What it cannot show: a real phone's file, a rotated MP4, or any browser but
   Chromium. Those are named in PR 2a's body. */

const localChromium = process.env.PPBF_CHROMIUM_PATH;
test.use({
  permissions: ['camera'],
  launchOptions: {
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
    ...(localChromium ? { executablePath: localChromium } : {}),
  },
});

const MARKS = { fighter1: null, fighter2: null, adultsOnlyConfirmedAt: null };

function session(marksAvailable: boolean) {
  return {
    recording_session_id: 'rs-e2e',
    join_code: 'E2EFRM',
    training_context: 'shadowboxing',
    state: 'open',
    created_at: '2026-12-04T10:00:00.000Z',
    ...(marksAvailable ? { marks_available: true } : {}),
    current_take: {
      capture_take_id: 'take-e2e',
      take_number: 1,
      state: 'open',
      files: [],
      ...(marksAvailable ? { marks: MARKS } : {}),
    },
  };
}

/* The text fields of one multipart body. The file part is binary and is
   skipped: only named text parts are read. */
function formFields(body: Buffer | null): Record<string, string> {
  const fields: Record<string, string> = {};
  if (!body) return fields;
  const text = body.toString('latin1');
  for (const match of text.matchAll(/name="([a-z_]+)"\r\n\r\n([^\r]*)\r\n/g)) fields[match[1]] = match[2];
  return fields;
}

async function openCapture(page: Page, marksAvailable: boolean): Promise<Array<Record<string, string>>> {
  const uploads: Array<Record<string, string>> = [];
  await installPilotApi(page, {
    session: { role: 'coach' },
    routes: {
      '/api/pilot/video/capture-session': () => ({ session: session(marksAvailable) }),
      '/api/pilot/teach-shadow/boxer-groups': { ok: true, available: true, boxers: [] },
      '/api/pilot/video/upload': (_url: URL, route: Route) => {
        uploads.push(formFields(route.request().postDataBuffer()));
        return { video_session_id: `vid-${uploads.length}`, status: 'quarantined', file_marks: {} };
      },
    },
  });
  await page.goto('/teach-shadow/capture');
  await expect(page.getByRole('button', { name: 'Record Example for Shadow' })).toBeEnabled();
  return uploads;
}

/* The size the fake camera gives the same request the screen makes
   (useCameraRecorder: facingMode environment, nothing else). */
async function cameraTrackSize(page: Page): Promise<{ width: number; height: number }> {
  return page.evaluate(async () => {
    const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
    const settings = stream.getVideoTracks()[0].getSettings();
    stream.getTracks().forEach((track) => track.stop());
    return { width: settings.width ?? 0, height: settings.height ?? 0 };
  });
}

test('a recording made on the screen is uploaded with the frame size of the camera that made it', async ({ page }) => {
  const uploads = await openCapture(page, true);
  const expected = await cameraTrackSize(page);
  expect(expected.width).toBeGreaterThan(0);

  await page.getByLabel('This phone’s angle, as seen from Fighter 1').selectOption('side');
  await page.getByRole('button', { name: 'Record Example for Shadow' }).click();
  await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible();
  await page.waitForTimeout(1500);
  await page.getByRole('button', { name: 'Stop' }).click();
  await expect.poll(() => uploads.length, { timeout: 15_000 }).toBe(1);

  expect(uploads[0]).toMatchObject({
    capture_take_id: 'take-e2e',
    capture_source: 'in_app_recording',
    camera_angle: 'side',
    frame_width_px: String(expected.width),
    frame_height_px: String(expected.height),
  });
  expect(uploads[0]).not.toHaveProperty('camera_view');
});

test('the recorded size is read from the file, not taken from what the camera says about itself', async ({ page }) => {
  /* A "camera" that sends 320 x 200 frames from a canvas while its track
     reports 640 x 480. The file the screen records is 320 x 200; a size taken
     from the track's settings, or from the request, would be 640 x 480. */
  await page.addInitScript(() => {
    const devices = navigator.mediaDevices;
    devices.getUserMedia = async () => {
      const canvas = document.createElement('canvas');
      canvas.width = 320;
      canvas.height = 200;
      const context = canvas.getContext('2d');
      let frame = 0;
      window.setInterval(() => {
        if (!context) return;
        context.fillStyle = frame % 2 ? '#334' : '#c96';
        context.fillRect(0, 0, 320, 200);
        frame += 1;
      }, 33);
      const stream = canvas.captureStream(30);
      const track = stream.getVideoTracks()[0];
      const reported = track.getSettings.bind(track);
      track.getSettings = () => ({ ...reported(), width: 640, height: 480 });
      return stream;
    };
  });
  const uploads = await openCapture(page, true);
  await page.getByRole('button', { name: 'Record Example for Shadow' }).click();
  await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible();
  await page.waitForTimeout(1500);
  await page.getByRole('button', { name: 'Stop' }).click();
  await expect.poll(() => uploads.length, { timeout: 15_000 }).toBe(1);
  expect(uploads[0]).toMatchObject({ capture_source: 'in_app_recording', frame_width_px: '320', frame_height_px: '200' });
});

test('a chosen portrait file is uploaded with the size it was drawn at, sides the right way round', async ({ page }) => {
  const uploads = await openCapture(page, true);
  // A 360 x 640 WebM, made in this page from a canvas of that size.
  const base64 = await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 360;
    canvas.height = 640;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('no 2d context');
    const stream = canvas.captureStream(30);
    const recorder = new MediaRecorder(stream, { mimeType: 'video/webm' });
    const chunks: Blob[] = [];
    recorder.ondataavailable = (event) => chunks.push(event.data);
    const stopped = new Promise((resolve) => { recorder.onstop = resolve; });
    recorder.start();
    for (let frame = 0; frame < 20; frame += 1) {
      context.fillStyle = frame % 2 ? '#334' : '#c96';
      context.fillRect(0, 0, 360, 640);
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
    recorder.stop();
    await stopped;
    const bytes = new Uint8Array(await new Blob(chunks, { type: 'video/webm' }).arrayBuffer());
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary);
  });

  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Add an angle from a file' }).click();
  await (await chooser).setFiles({
    name: 'portrait.webm',
    mimeType: 'video/webm',
    buffer: Buffer.from(base64, 'base64'),
  });
  await expect.poll(() => uploads.length, { timeout: 15_000 }).toBe(1);
  expect(uploads[0]).toMatchObject({ capture_source: 'file_upload', frame_width_px: '360', frame_height_px: '640' });
  expect(uploads[0]).not.toHaveProperty('camera_angle');
});

test('without marks the screen is today’s: the typed view is sent and no size is sent', async ({ page }) => {
  const uploads = await openCapture(page, false);
  await expect(page.getByTestId('take-marks')).toHaveCount(0);
  await page.getByLabel('This camera’s view (optional)').fill('by the ropes');
  await page.getByRole('button', { name: 'Record Example for Shadow' }).click();
  await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible();
  await page.waitForTimeout(800);
  await page.getByRole('button', { name: 'Stop' }).click();
  await expect.poll(() => uploads.length, { timeout: 15_000 }).toBe(1);
  expect(uploads[0]).toMatchObject({ camera_view: 'by the ropes', capture_source: 'in_app_recording' });
  expect(uploads[0]).not.toHaveProperty('frame_width_px');
  expect(uploads[0]).not.toHaveProperty('camera_angle');
});
