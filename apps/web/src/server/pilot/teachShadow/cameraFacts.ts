/*
 * How a teaching file was filmed (lane PUNCH-1, PR 1b; R1, comments 7398079840
 * and 7398294454): the fixed lists and the checks on each value, matching the
 * checks PR 1a puts on pilot.video_sessions. Pure, and names no table, so the
 * upload route (1c) can check what a phone sent without importing takeMarks.ts.
 */

export const CAMERA_ANGLES = ['front', 'front_45', 'side', 'rear_45', 'rear', 'overhead'] as const;
export type CameraAngle = (typeof CAMERA_ANGLES)[number];

/** The angle in words, as seen from Fighter 1 (Q1 A), for every screen that shows it. */
export const CAMERA_ANGLE_WORDS: Record<CameraAngle, string> = {
  front: 'Front',
  front_45: 'Front 45°',
  side: 'Side',
  rear_45: 'Rear 45°',
  rear: 'Rear',
  overhead: 'Overhead',
};

/** Read against the boxer's body, so no tape measure is needed (PR 1a's list). */
export const CAMERA_HEIGHTS = ['floor', 'waist', 'chest', 'head', 'above_head'] as const;
export type CameraHeight = (typeof CAMERA_HEIGHTS)[number];

/** The bound the database holds on each side of a frame (video_sessions_frame_size_check). */
export const MAX_FRAME_PX = 16384;

/** The largest value PostgreSQL's integer holds: the sync cue's own bound. */
const MAX_INTEGER = 2_147_483_647;

export function isCameraAngle(value: unknown): value is CameraAngle {
  return typeof value === 'string' && (CAMERA_ANGLES as readonly string[]).includes(value);
}

/*
 * What a list shows for how a file was filmed (2a-Q1 A, OVERWATCH comment
 * 7405183769): the picked angle's word, else the view an older file was typed
 * with, else null (the screen says "View not described"). One stored answer
 * per fact: the angle is never copied into camera_view.
 */
export function cameraViewWords(cameraAngle: unknown, cameraView: string | null | undefined): string | null {
  if (isCameraAngle(cameraAngle)) return CAMERA_ANGLE_WORDS[cameraAngle];
  return cameraView ? cameraView : null;
}

export function isCameraHeight(value: unknown): value is CameraHeight {
  return typeof value === 'string' && (CAMERA_HEIGHTS as readonly string[]).includes(value);
}

/** One side of a frame: a whole number of pixels from 1 to 16384. */
export function isFrameSide(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= MAX_FRAME_PX;
}

/** Where the sync cue is: whole milliseconds from the start of the file, above 0 (0 never means "not marked"). */
export function isSyncCueMs(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= MAX_INTEGER;
}
