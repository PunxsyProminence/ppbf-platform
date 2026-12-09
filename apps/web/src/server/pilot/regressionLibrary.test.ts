// The Regression Library's two pure rules (lane REGLAD-1): which same-skill
// drills sit at an earlier band, and what the registry says comes before a
// skill's family. No order is invented: bands follow the schema's check order,
// families the registry's prerequisite table.

import { DIFFICULTY_BANDS, earlierBandDrills, familyOfSkill, familyPrerequisites } from './regressionLibrary';
import { FAMILY_MEMBER_CODES, SKILL_FAMILY_NAMES } from './skillFamilies';

const row = (drill_id: string, difficulty: string, name = drill_id, lineage_id = drill_id) => ({ drill_id, lineage_id, name, difficulty });

describe('earlierBandDrills', () => {
  test('the bands are the schema check order', () => {
    expect(DIFFICULTY_BANDS).toEqual(['beginner', 'intermediate', 'advanced', 'elite']);
  });

  test('groups strictly earlier bands, nearest first, alphabetical inside a band, without the drill lineage', () => {
    const groups = earlierBandDrills({ lineage_id: 'me', difficulty: 'elite' }, [
      row('b2', 'beginner', 'zig'),
      row('b1', 'beginner', 'Alpha'),
      row('i1', 'intermediate'),
      row('a1', 'advanced'),
      row('e1', 'elite'),
      row('me-v1', 'beginner', 'Me, older', 'me'),
    ]);
    expect(groups?.map((group) => [group.band, group.drills.map((drill) => drill.drill_id)])).toEqual([
      ['advanced', ['a1']],
      ['intermediate', ['i1']],
      ['beginner', ['b1', 'b2']],
    ]);
  });

  test('a beginner drill has no earlier band; a band outside the four is not ordered', () => {
    expect(earlierBandDrills({ lineage_id: 'me', difficulty: 'beginner' }, [row('b1', 'beginner')])).toEqual([]);
    expect(earlierBandDrills({ lineage_id: 'me', difficulty: 'not set' }, [row('b1', 'beginner')])).toBeNull();
  });
});

describe('familyPrerequisites', () => {
  test('a skill code is read through the approved crosswalk', () => {
    const [code] = FAMILY_MEMBER_CODES['SKILL-02'] ?? [];
    expect(familyOfSkill(code)).toBe('SKILL-02');
    expect(familyPrerequisites(code)).toEqual({
      status: 'families',
      family_id: 'SKILL-02',
      family_name: SKILL_FAMILY_NAMES['SKILL-02'],
      prerequisites: [{ family_id: 'SKILL-01', name: SKILL_FAMILY_NAMES['SKILL-01'] }],
    });
  });

  test('the first family has none; across-all families keep the registry text; unknown and blank say so', () => {
    const [stance] = FAMILY_MEMBER_CODES['SKILL-01'] ?? [];
    expect(familyPrerequisites(stance)).toMatchObject({ status: 'families', prerequisites: [] });
    const [film] = FAMILY_MEMBER_CODES['SKILL-12'] ?? [];
    expect(film).toBeDefined();
    expect(familyPrerequisites(film)).toMatchObject({ status: 'across_all', family_id: 'SKILL-12', registry_text: 'registry + film inputs' });
    expect(familyPrerequisites('SK-NOT-A-CODE')).toEqual({ status: 'no_family' });
    expect(familyPrerequisites(null)).toEqual({ status: 'no_skill' });
  });
});
