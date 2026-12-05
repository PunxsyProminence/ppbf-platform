import { CAMERA_ANGLES, CAMERA_ANGLE_WORDS, cameraViewWords } from './cameraFacts';

describe('what a list shows for how a file was filmed (PUNCH-1, PR 2b; 2a-Q1 A)', () => {
  test('every angle has its word', () => {
    expect(CAMERA_ANGLES.map((angle) => CAMERA_ANGLE_WORDS[angle])).toStrictEqual([
      'Front', 'Front 45°', 'Side', 'Rear 45°', 'Rear', 'Overhead',
    ]);
  });

  test('a picked angle shows its word, even beside an older typed view', () => {
    expect(cameraViewWords('rear_45', null)).toBe('Rear 45°');
    expect(cameraViewWords('side', 'by the ring door')).toBe('Side');
  });

  test('with no picked angle the typed view shows as it was typed', () => {
    expect(cameraViewWords(null, 'by the ring door')).toBe('by the ring door');
    expect(cameraViewWords(undefined, 'front')).toBe('front');
  });

  test('neither, an empty view, or a value outside the list is null (the screen says "View not described")', () => {
    expect(cameraViewWords(null, null)).toBeNull();
    expect(cameraViewWords(undefined, undefined)).toBeNull();
    expect(cameraViewWords(null, '')).toBeNull();
    expect(cameraViewWords('sideways', null)).toBeNull();
  });
});
