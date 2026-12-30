import { type HouseRoom, roomOf } from '../roomOf';

/**
 * THE WEAR OF A PROGRAM, mark by mark, in the order they land: at what share of
 * the way, on what, and what it is. The owner approved the order and the times of these in
 * the mockup of the new look. They come often and small at first, and heavy at the end.
 *
 * NO MARK SAYS ANYTHING: no tally, no tick, no number, no writing. Somebody who
 * adds one keeps it so.
 */
export type Mark = readonly [at: number, on: 'wall' | 'post' | 'paper' | 'button', what: string, size: number];

export const MOCKUP: readonly Mark[] = [
  [0.012, 'paper', 'thumb', 1], // a thumb on a card
  [0.016, 'post', 'chip', 1], // a nick in the post
  [0.018, 'button', 'chip', 1], // paint worn off a button
  [0.02, 'paper', 'tape', 1], // grubby tape
  [0.022, 'wall', 'chip', 1], // a chip in the wall
  [0.026, 'wall', 'scuff', 1], // boot marks
  [0.036, 'wall', 'scrape', 1], // a scrape
  [0.052, 'paper', 'thumb', 2], // another thumb
  [0.055, 'wall', 'nail', 1], // rust under a screw
  [0.066, 'paper', 'grime', 1], // dirt on the bottom edges
  [0.082, 'wall', 'chip', 2], // another chip
  [0.09, 'post', 'tape', 1], // tape on the rope
  [0.105, 'paper', 'crease', 1], // the first fold
  [0.11, 'wall', 'blood', 1], // the first blood
  [0.115, 'wall', 'low', 1], // paint coming off low down
  [0.12, 'button', 'chip', 2], // button paint going
  [0.155, 'paper', 'corner', 1], // a torn corner
  [0.165, 'paper', 'ring', 1], // a coffee ring
  [0.18, 'post', 'bare', 1], // the post down to wood
  [0.19, 'wall', 'scrape', 2], // gear scraped along the wall
  [0.225, 'paper', 'thumb', 3], // more thumbs
  [0.235, 'post', 'tape', 2], // more tape on the rope
  [0.24, 'wall', 'patch', 1], // a patch of bare plaster
  [0.25, 'paper', 'ear', 1], // a corner folded over
  [0.262, 'paper', 'soak', 1], // sweat
  [0.285, 'wall', 'crack', 1], // a crack from the ceiling
  [0.292, 'paper', 'blood', 1], // a few drops of blood
  [0.3, 'button', 'chip', 3], // buttons worn to steel
  [0.32, 'wall', 'leak', 1], // a leak in the corner
  [0.33, 'wall', 'nail', 2], // more rust
  [0.335, 'paper', 'soak', 2], // a bigger stain
  [0.355, 'wall', 'blood', 2], // blood
  [0.362, 'wall', 'boot', 1], // a boot, slid down it
  [0.385, 'wall', 'nail', 1], // a nail hole
  [0.395, 'wall', 'patch', 2], // paint down to the block
  [0.41, 'paper', 'ear', 2], // a corner coming up
  [0.425, 'paper', 'rip', 1], // a rip on the edge
  [0.44, 'wall', 'duct', 1], // a patch
  [0.455, 'paper', 'mend', 1], // tape over the rip
  [0.46, 'wall', 'crack', 2], // a crack up from the floor
  [0.48, 'post', 'bare', 2], // half the paint off the posts
  [0.49, 'paper', 'soak', 3], // a soaked corner
  [0.515, 'wall', 'blood', 2], // more blood
  [0.52, 'wall', 'patch', 3], // a whole corner bare
  [0.535, 'paper', 'crease', 2], // creased all over
  [0.57, 'wall', 'crack', 1], // a hairline
  [0.58, 'paper', 'corner', 2], // another corner gone
  [0.61, 'wall', 'low', 2], // the bottom of the wall going
  [0.62, 'paper', 'rip', 2], // a rip from the top
  [0.625, 'wall', 'duct', 2], // duct tape
  [0.635, 'wall', 'boot', 2], // another boot
  [0.655, 'wall', 'high', 1], // plaster off up top
  [0.665, 'paper', 'tape', 2], // tape on the corner
  [0.7, 'wall', 'high', 2], // bare block by the ceiling
  [0.71, 'paper', 'rip', 3], // a long rip
  [0.71, 'button', 'rust', 1], // rust on the buttons
  [0.73, 'wall', 'crack', 3], // the crack spreading
  [0.735, 'paper', 'duct', 1], // duct tape on it
  [0.74, 'wall', 'blood', 3], // a bad night
  [0.745, 'wall', 'hole', 1], // a hole in the wall
  [0.755, 'paper', 'crease', 3], // crumpled and flattened
  [0.76, 'paper', 'ear', 3], // hanging on
  [0.79, 'wall', 'patch', 4], // half a wall bare
  [0.795, 'paper', 'blood', 2], // a bloody nose
  [0.82, 'post', 'tape', 3], // half the rope is tape
  [0.835, 'wall', 'side', 1], // one side gone to block
  [0.86, 'paper', 'rip', 3], // another long rip
  [0.86, 'wall', 'crack', 3], // cracked right across
  [0.87, 'post', 'bare', 3], // posts mostly bare
  [0.885, 'paper', 'bite', 1], // a chunk missing
  [0.905, 'wall', 'duct', 3], // more duct tape
  [0.915, 'wall', 'hole', 2], // a second hole
  [0.94, 'wall', 'low', 3], // the floor line gone
  [0.945, 'wall', 'duct', 3], // tape over the tape
  [0.95, 'paper', 'rip', 2], // one more rip
  [0.96, 'button', 'chip', 4], // hardly any paint left at the edges
  [0.97, 'paper', 'duct', 2], // duct tape along the top
  [0.98, 'wall', 'crack', 4], // cracks wall to wall
];

/**
 * MORE OF IT AT THE END: "even more gradual, more often, and more wear and tear at the end"
 * (the owner). From six tenths of the way these land between the others, each larger than the last:
 * a few big ones, because a browser draws one large mark for the price of a small one.
 */
const LATER: readonly Mark[] = [
  [0.605, 'wall', 'soot', 1], // dirt creeping in from the corners of the room
  [0.615, 'post', 'tape', 2],
  [0.63, 'paper', 'grime', 2], // edges gone brown with handling
  [0.645, 'wall', 'leak', 2], // the leak is worse
  [0.66, 'wall', 'patch', 4],
  [0.675, 'post', 'bare', 3],
  [0.68, 'paper', 'corner', 2],
  [0.69, 'wall', 'scuff', 3], // scuffed all along at the floor
  [0.705, 'paper', 'rip', 3],
  [0.72, 'wall', 'patch', 5], // a board gone; plaster off down to what is behind it
  [0.75, 'wall', 'soot', 2],
  [0.765, 'wall', 'side', 2], // the other side going as well
  [0.775, 'paper', 'grime', 3],
  [0.785, 'post', 'tape', 3],
  [0.8, 'wall', 'leak', 3],
  [0.81, 'paper', 'rip', 3],
  [0.815, 'wall', 'low', 4], // all along the floor
  [0.83, 'wall', 'patch', 6],
  [0.845, 'wall', 'high', 3],
  [0.85, 'paper', 'corner', 2],
  [0.88, 'wall', 'patch', 5],
  [0.89, 'wall', 'soot', 3],
  [0.9, 'post', 'tape', 4],
  [0.91, 'paper', 'rip', 3],
  [0.92, 'wall', 'patch', 6],
  [0.93, 'post', 'bare', 3],
  [0.955, 'wall', 'low', 5], // and higher up it
  [0.965, 'wall', 'patch', 5],
  [0.975, 'wall', 'soot', 4],
  [0.985, 'paper', 'rip', 3],
  [0.99, 'wall', 'patch', 6], // hardly any of the old wall left
];
export const MARKS: readonly Mark[] = [...MOCKUP, ...LATER].sort(([one], [other]) => one - other);

/** How many marks have landed by now. */
export const landed = (share: number): number => MARKS.filter(([at]) => share > 0 && at <= share).length;

/**
 * ROOMS AND PAGES THAT STAY CLEAN. The clinic and the safety desk, and every page
 * about somebody's health, consent, waiver or papers, are kept up: nothing there may
 * look neglected. The TV and the print sheets ('plain', and /print) draw themselves,
 * and a sign-in page is the first thing a family sees. By the words of the
 * address, so that a new page about one of these is clean without a line here. A card
 * about one of them on another page is kept clean by rules.ts, by the same words.
 */
const CLEAN_ROOMS: ReadonlySet<HouseRoom> = new Set<HouseRoom>(['clinic', 'safety', 'plain']);
export const ABOUT_SAFETY = ['safety', 'consent', 'waiver', 'medical', 'medicine', 'injur', 'physical', 'clearance', 'sparring', 'contact', 'escalation', 'compliance', 'credential', 'limits'] as const;
const CLEAN_WORDS = new RegExp(`${ABOUT_SAFETY.join('|')}|privacy|policy|deletion|sign-in|^/(?:login|auth|activate|change-pin|print)(?:/|$)`);

export const staysClean = (pathname: string | null): boolean => CLEAN_ROOMS.has(roomOf(pathname)) || CLEAN_WORDS.test(pathname ?? '');
