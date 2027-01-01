/**
 * The rules that turn a chance's points into a reading
 * (docs/current/SHADOW_POSE_LINK_DESIGN.md section 5.2). Reviewed app code with
 * a version; the model side's command runs this same code, never a copy.
 */
import { BOXING_ONTOLOGY_VERSION_0_4, BOXING_ONTOLOGY_VERSION_0_5 } from '../calibration/ontology';
import type { PoseChance } from './runFile';

export type PoseReading = 'shown' | 'not_shown' | 'cannot_tell';

export const REAR_GLOVE_CHIN_RULE = 'rear-glove-chin-1';

/** 0.4 and 0.5 hold the same 23 points; no comparison across point lists is made. */
const ACCEPTED_VERSIONS: readonly string[] = [BOXING_ONTOLOGY_VERSION_0_4, BOXING_ONTOLOGY_VERSION_0_5];

/**
 * `rear-glove-chin-1`: on a lead straight, at the middle moment, is the centre
 * of the rear glove no lower in the picture than the tip of the chin? y is 0 at
 * the top, so "no lower" is `glove.y <= chin.y`. No tolerance: it compares two
 * heights and invents no number. It says what was seen, not whether it was good.
 */
export function readRearGloveChin(ontologyVersion: string, chance: PoseChance): PoseReading {
  if (!ACCEPTED_VERSIONS.includes(ontologyVersion)) throw new Error('POSE_RULE_VERSION_NOT_ACCEPTED');
  if (chance.punchType !== 'lead_straight') return 'cannot_tell';

  let rearGlove: 'left_glove' | 'right_glove';
  if (chance.leadSide === 'orthodox') rearGlove = 'right_glove';
  else if (chance.leadSide === 'southpaw') rearGlove = 'left_glove';
  else return 'cannot_tell';

  const { points } = chance.moments.middle;
  const glove = points.find((p) => p.point === rearGlove);
  const chin = points.find((p) => p.point === 'chin');
  if (glove?.state !== 'placed' || chin?.state !== 'placed') return 'cannot_tell';
  return glove.y <= chin.y ? 'shown' : 'not_shown';
}
