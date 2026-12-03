// Guards on the controlled vocabulary itself.
//
// A vocabulary is only a measurement instrument while it stays closed and
// stays the same in every place it is enforced. These tests hold three lines:
//
//   1. the TypeScript arrays and the database CHECK constraints agree, so a
//      label cannot be valid in one and rejected by the other
//   2. the concepts the owner's order forbids stay out
//   3. validation rejects rather than coerces
//
// This file is deliberately paranoid about (2). Every forbidden concept is a
// judgement requiring a definition nobody has ratified, and the realistic way
// one arrives is not a deliberate decision -- it is somebody needing a field
// to make a screen work.

import fs from 'node:fs';
import path from 'node:path';

import {
  ANNOTATABLE_ONTOLOGY_VERSIONS,
  ANNOTATION_CERTAINTIES,
  ANNOTATION_SET_STATUSES,
  BODY_POINT_ONTOLOGY_VERSIONS,
  BODY_POINT_PLACEMENT_NOTES,
  BODY_POINT_STATES,
  BODY_POINTS,
  BODY_POINTS_0_2,
  BODY_POINTS_0_3,
  BODY_POINTS_0_4,
  BODY_POINT_EDGES_0_4,
  BODY_POINTS_BY_VERSION,
  BOXING_ONTOLOGY_VERSION_0_1,
  BOXING_ONTOLOGY_VERSION_0_2,
  BOXING_ONTOLOGY_VERSION_0_3,
  BOXING_ONTOLOGY_VERSION_0_4,
  BOXING_ONTOLOGY_VERSION_0_5,
  FIGHTER_TRACKS,
  fighterLabel,
  CALIBRATION_PROJECT_STATUSES,
  CLIP_SAMPLING_REASONS,
  CONTACT_RESULTS,
  CONTACT_RESULTS_WITH_CONTACT,
  CONTACT_ZONES,
  DEFENSE_TYPES,
  EVENT_CLASSES,
  EVENT_CLASSES_0_5,
  GUARD_TYPE_SOURCES,
  GUARD_TYPES,
  HAND_ROLES,
  LEAD_SIDES,
  MOMENT_KINDS,
  MOMENT_SLOTS,
  PHYSICAL_HANDS,
  PROJECT_CREATION_ONTOLOGY_VERSION,
  PUNCH_TYPES,
  RECEIVED_CONTACT_RESULTS,
  RECEIVED_CONTACT_ZONES,
  RECEIVED_PUNCH_EVENT_CLASS,
  SANCTIONING_BODIES,
  SOURCE_MANUALS,
  STANCE_TYPE_SOURCES,
  STANCE_TYPES,
  STANCES,
  SUPPORTED_BOXING_ONTOLOGY_VERSIONS,
  TARGET_ZONES,
  VISIBILITIES,
  isInVocabulary,
  vocabularyCheckSql,
} from './ontology';

const MIGRATION_PATH = path.resolve(
  __dirname,
  '../../../../../../infra/azure/pilot_slice_postgres_calibration_projects_migration.sql',
);

const ALL_VOCABULARIES: Array<[string, readonly string[]]> = [
  ['EVENT_CLASSES', EVENT_CLASSES],
  ['PUNCH_TYPES', PUNCH_TYPES],
  ['PHYSICAL_HANDS', PHYSICAL_HANDS],
  ['HAND_ROLES', HAND_ROLES],
  ['STANCES', STANCES],
  ['TARGET_ZONES', TARGET_ZONES],
  ['CONTACT_RESULTS', CONTACT_RESULTS],
  ['CONTACT_ZONES', CONTACT_ZONES],
  ['DEFENSE_TYPES', DEFENSE_TYPES],
  ['VISIBILITIES', VISIBILITIES],
  ['ANNOTATION_CERTAINTIES', ANNOTATION_CERTAINTIES],
  ['CALIBRATION_PROJECT_STATUSES', CALIBRATION_PROJECT_STATUSES],
  ['CLIP_SAMPLING_REASONS', CLIP_SAMPLING_REASONS],
  ['BODY_POINTS', BODY_POINTS],
  ['BODY_POINTS_0_2', BODY_POINTS_0_2],
  ['BODY_POINTS_0_3', BODY_POINTS_0_3],
  ['BODY_POINTS_0_4', BODY_POINTS_0_4],
  ['BODY_POINT_STATES', BODY_POINT_STATES],
  ['MOMENT_SLOTS', MOMENT_SLOTS],
  ['MOMENT_KINDS', MOMENT_KINDS],
  ['LEAD_SIDES', LEAD_SIDES],
  ['SANCTIONING_BODIES', SANCTIONING_BODIES],
  ['GUARD_TYPES', GUARD_TYPES],
  ['STANCE_TYPES', STANCE_TYPES],
  ['EVENT_CLASSES_0_5', EVENT_CLASSES_0_5],
  ['RECEIVED_CONTACT_RESULTS', RECEIVED_CONTACT_RESULTS],
  ['RECEIVED_CONTACT_ZONES', RECEIVED_CONTACT_ZONES],
];

describe('boxing-ontology-0.1 is closed and well formed', () => {
  test('the version strings are exact', () => {
    // Stamped onto every row. A drift here silently re-labels collected data.
    expect(BOXING_ONTOLOGY_VERSION_0_1).toBe('boxing-ontology-0.1');
    expect(BOXING_ONTOLOGY_VERSION_0_2).toBe('boxing-ontology-0.2');
    expect(BOXING_ONTOLOGY_VERSION_0_3).toBe('boxing-ontology-0.3');
    expect(BOXING_ONTOLOGY_VERSION_0_4).toBe('boxing-ontology-0.4');
    expect(BOXING_ONTOLOGY_VERSION_0_5).toBe('boxing-ontology-0.5');
  });

  test.each(ALL_VOCABULARIES)('%s has no duplicate members', (_name, vocabulary) => {
    expect([...new Set(vocabulary)]).toHaveLength(vocabulary.length);
  });

  test.each(ALL_VOCABULARIES)('%s uses lower_snake_case throughout', (_name, vocabulary) => {
    // Not cosmetic. Two spellings of one label are two labels, and a
    // case-insensitive comparison somewhere downstream would merge them
    // without anyone deciding to.
    for (const value of vocabulary) {
      expect(value).toMatch(/^[a-z][a-z_]*$/);
    }
  });

  test('visibility and certainty overlap on "clear" and nothing else', () => {
    // The one deliberate token collision in the ontology, documented on both
    // enums. 'clear' means "the camera showed it plainly" in one and "I am
    // sure of my label" in the other. If the two sets ever share a SECOND
    // member, a generic validator across them stops being obviously wrong and
    // starts being plausibly right, which is when this becomes a real defect.
    const shared = VISIBILITIES.filter((value) =>
      (ANNOTATION_CERTAINTIES as readonly string[]).includes(value),
    );
    expect(shared).toEqual(['clear']);
  });

  test('target zones are a subset of contact zones, and contact zones say more', () => {
    // Where a punch was AIMED can always be described by what it could have
    // REACHED, but not the reverse: 'glove' and 'forearm' are things a punch
    // lands on, never things it is aimed at.
    for (const target of TARGET_ZONES) {
      expect(CONTACT_ZONES as readonly string[]).toContain(target);
    }
    expect(CONTACT_ZONES.length).toBeGreaterThan(TARGET_ZONES.length);
  });

  test('contact zones distinguish "reached nothing" from "could not tell"', () => {
    // Two different observations. Collapsing them would manufacture misses
    // out of bad camera angles.
    expect(CONTACT_ZONES).toContain('none');
    expect(CONTACT_ZONES).toContain('unknown');
  });

  test('punch types decompose hand role rather than bundling it into a ring name', () => {
    // The shipping athlete-facing vocabulary in app/athlete/dashboard/sparring
    // uses Jab/Cross/Hook/Uppercut/Body, where 'Jab' asserts lead hand AND
    // straight trajectory in one token and 'Body' is a TARGET wearing a punch
    // type's clothes. That vocabulary cannot express a disagreement about
    // hand separately from one about trajectory, which is the whole thing a
    // calibration study measures. These assertions stop the ontology being
    // "simplified" back toward it.
    for (const forbidden of ['jab', 'cross', 'body', 'straight', 'hook', 'uppercut']) {
      expect(PUNCH_TYPES as readonly string[]).not.toContain(forbidden);
    }
    for (const punchType of PUNCH_TYPES) {
      if (punchType === 'other_punch' || punchType === 'unclassifiable_punch') continue;
      expect(punchType).toMatch(/^(lead|rear)_/);
    }
  });

  test('an unclassifiable event is distinguishable from an out-of-taxonomy one', () => {
    // 'other_*' says the taxonomy is incomplete; 'unclassifiable_*' says the
    // footage was. Only one of those is a reason to revise the ontology.
    expect(PUNCH_TYPES).toContain('other_punch');
    expect(PUNCH_TYPES).toContain('unclassifiable_punch');
    expect(DEFENSE_TYPES).toContain('other_defense');
    expect(DEFENSE_TYPES).toContain('unclassifiable_defense');
  });
});

describe('the forbidden concepts stay out', () => {
  // Each of these requires a definition the owner has not ratified. The order
  // is explicit: if code appears to need one, the dependency stops rather
  // than the definition being invented.
  const FORBIDDEN = [
    'fatigue',
    'power',
    'quality',
    'score',
    'technique',
    'ring_control',
    'fight_iq',
    'counter_opportunity',
    'scoring',
    'good_',
    'bad_',
    'priority',
    'effective',
    'success',
    'clean_technique',
  ];

  test.each(ALL_VOCABULARIES)('%s names no unratified judgement', (_name, vocabulary) => {
    for (const value of vocabulary) {
      for (const forbidden of FORBIDDEN) {
        expect(value).not.toContain(forbidden);
      }
    }
  });

  test('defense types describe movement, never whether it worked', () => {
    // There is no successful_block and no failed_slip. Whether the incoming
    // punch landed is recorded on that punch's own CONTACT_RESULT, which is
    // the honest place for it.
    for (const value of DEFENSE_TYPES) {
      expect(value).not.toMatch(/success|fail|good|bad|clean|poor/);
    }
  });
});

describe('validation rejects and never coerces', () => {
  test('a value outside the vocabulary is refused', () => {
    expect(isInVocabulary(PUNCH_TYPES, 'lead_straight')).toBe(true);
    expect(isInVocabulary(PUNCH_TYPES, 'jab')).toBe(false);
    expect(isInVocabulary(DEFENSE_TYPES, 'slip')).toBe(true);
    expect(isInVocabulary(DEFENSE_TYPES, 'dodge')).toBe(false);
  });

  test('near misses are refused rather than normalised', () => {
    // Trimming or lower-casing here would be a silent rewrite of an
    // annotator's recorded observation. The caller fixes its input.
    expect(isInVocabulary(STANCES, ' orthodox')).toBe(false);
    expect(isInVocabulary(STANCES, 'orthodox ')).toBe(false);
    expect(isInVocabulary(STANCES, 'Orthodox')).toBe(false);
    expect(isInVocabulary(STANCES, 'ORTHODOX')).toBe(false);
  });

  test('non-strings are refused without throwing', () => {
    for (const value of [null, undefined, 0, 1, true, false, {}, [], ['slip']]) {
      expect(isInVocabulary(DEFENSE_TYPES, value)).toBe(false);
    }
  });

  test('a value valid in one vocabulary is not accepted for another', () => {
    // 'head' is a legitimate TARGET_ZONE and a legitimate CONTACT_ZONE, and
    // that overlap is why each field names its own vocabulary at the call
    // site instead of sharing one validator.
    expect(isInVocabulary(TARGET_ZONES, 'head')).toBe(true);
    expect(isInVocabulary(TARGET_ZONES, 'glove')).toBe(false);
    expect(isInVocabulary(CONTACT_ZONES, 'glove')).toBe(true);
  });
});

describe('the SQL constraints and the TypeScript arrays cannot drift apart', () => {
  const migration = fs.readFileSync(MIGRATION_PATH, 'utf8');

  test('every clip sampling reason in the module is admitted by the migration', () => {
    // The failure this catches: a reason added to the array and not to the
    // CHECK. TypeScript would accept it, the route would accept it, and the
    // insert would die on a constraint violation in production.
    for (const reason of CLIP_SAMPLING_REASONS) {
      expect(migration).toContain(`'${reason}'`);
    }
  });

  test('the migration admits no sampling reason the module does not know', () => {
    // The opposite failure, and the more dangerous one: a value the database
    // stores and no TypeScript reader can interpret.
    const checkBlock = migration.match(
      /check \(primary_sampling_reason in \(([\s\S]*?)\)\)/,
    );
    expect(checkBlock).not.toBeNull();
    const declared = [...(checkBlock as RegExpMatchArray)[1].matchAll(/'([a-z_]+)'/g)].map(
      (match) => match[1],
    );
    expect(declared.sort()).toEqual([...CLIP_SAMPLING_REASONS].sort());
  });

  test('the migration admits exactly the project statuses the module knows', () => {
    const checkBlock = migration.match(/check \(status in \(([\s\S]*?)\)\)/);
    expect(checkBlock).not.toBeNull();
    const declared = [...(checkBlock as RegExpMatchArray)[1].matchAll(/'([a-z_]+)'/g)].map(
      (match) => match[1],
    );
    expect(declared.sort()).toEqual([...CALIBRATION_PROJECT_STATUSES].sort());
  });
});

describe('vocabularyCheckSql', () => {
  test('renders a constraint fragment in the same form the migration uses', () => {
    expect(vocabularyCheckSql('hand_role', HAND_ROLES)).toBe(
      "check (hand_role in ('lead', 'rear', 'unknown'))",
    );
  });

  test('escapes a single quote rather than closing the literal', () => {
    // No current member needs this -- every one is [a-z_]+. It is here so
    // that a vocabulary built from anything but a literal cannot make this
    // function an injection seam.
    expect(vocabularyCheckSql('col', ["it's"])).toBe("check (col in ('it''s'))");
  });
});

describe('boxing-ontology-0.1 is unchanged by 0.2', () => {
  // Every 0.1 vocabulary, written out as it stood before 0.2 existed. Rows
  // stamped 0.1 mean what these arrays said when they were written; editing
  // one would silently re-label collected data. 0.2 is additive and must
  // leave every one of these exactly as it is, members and order.
  const PINNED_0_1: Array<[string, readonly string[], readonly string[]]> = [
    ['EVENT_CLASSES', EVENT_CLASSES, ['punch', 'defense']],
    ['PUNCH_TYPES', PUNCH_TYPES, [
      'lead_straight', 'rear_straight', 'lead_hook', 'rear_hook', 'lead_uppercut',
      'rear_uppercut', 'other_punch', 'unclassifiable_punch',
    ]],
    ['PHYSICAL_HANDS', PHYSICAL_HANDS, ['left', 'right', 'unknown']],
    ['HAND_ROLES', HAND_ROLES, ['lead', 'rear', 'unknown']],
    ['STANCES', STANCES, ['orthodox', 'southpaw', 'transition', 'unknown']],
    ['TARGET_ZONES', TARGET_ZONES, ['head', 'torso', 'unknown']],
    ['CONTACT_RESULTS', CONTACT_RESULTS, [
      'clean_target_contact', 'glancing_target_contact', 'guard_contact',
      'non_target_contact', 'no_contact', 'uncertain_contact',
    ]],
    ['CONTACT_ZONES', CONTACT_ZONES, [
      'head', 'torso', 'glove', 'forearm', 'arm', 'non_target', 'none', 'unknown',
    ]],
    ['DEFENSE_TYPES', DEFENSE_TYPES, [
      'block', 'parry', 'slip', 'roll_weave', 'duck', 'pull_back', 'step_back',
      'lateral_step', 'pivot', 'smother', 'clinch_defense', 'other_defense',
      'unclassifiable_defense',
    ]],
    ['VISIBILITIES', VISIBILITIES, [
      'clear', 'partially_occluded', 'fully_occluded', 'outside_frame', 'camera_cut',
    ]],
    ['ANNOTATION_CERTAINTIES', ANNOTATION_CERTAINTIES, ['clear', 'probable', 'uncertain']],
    ['CALIBRATION_PROJECT_STATUSES', CALIBRATION_PROJECT_STATUSES, [
      'draft', 'annotating', 'adjudicating', 'completed', 'archived',
    ]],
    ['CLIP_SAMPLING_REASONS', CLIP_SAMPLING_REASONS, [
      'isolated_punch', 'combination', 'defense', 'counter', 'head_body_mix',
      'opposite_stance', 'stance_switch', 'guard_contact', 'occlusion',
      'simultaneous_exchange', 'other',
    ]],
    ['ANNOTATION_SET_STATUSES', ANNOTATION_SET_STATUSES, ['in_progress', 'submitted']],
  ];

  test.each(PINNED_0_1)('%s is exactly as 0.1 wrote it', (_name, vocabulary, pinned) => {
    expect([...vocabulary]).toEqual([...pinned]);
  });
});

describe('which version answers which question', () => {
  // "The version" stopped being one thing when 0.2 arrived. These hold the
  // relationships the call sites rely on, so a later edit to one constant
  // cannot quietly strand a study.

  test('the build knows 0.1, 0.2, 0.3, 0.4 and 0.5, in that order', () => {
    expect([...SUPPORTED_BOXING_ONTOLOGY_VERSIONS]).toEqual([
      'boxing-ontology-0.1',
      'boxing-ontology-0.2',
      'boxing-ontology-0.3',
      'boxing-ontology-0.4',
      'boxing-ontology-0.5',
    ]);
  });

  test('a new study is always created under a version the page can label', () => {
    // Otherwise a coach could start a study and find nobody can open it.
    expect(ANNOTATABLE_ONTOLOGY_VERSIONS).toContain(PROJECT_CREATION_ONTOLOGY_VERSION);
  });

  test('every labellable or body-point version is one the build knows', () => {
    for (const version of [...ANNOTATABLE_ONTOLOGY_VERSIONS, ...BODY_POINT_ONTOLOGY_VERSIONS]) {
      expect(SUPPORTED_BOXING_ONTOLOGY_VERSIONS as readonly string[]).toContain(version);
    }
  });

  test('0.1 never carries body points', () => {
    // OD-2026-10-02-008 4A: old studies finish on old labels; never mixed.
    expect(BODY_POINT_ONTOLOGY_VERSIONS).not.toContain(BOXING_ONTOLOGY_VERSION_0_1);
    expect([...BODY_POINT_ONTOLOGY_VERSIONS]).toEqual([
      BOXING_ONTOLOGY_VERSION_0_2,
      BOXING_ONTOLOGY_VERSION_0_3,
      BOXING_ONTOLOGY_VERSION_0_4,
      BOXING_ONTOLOGY_VERSION_0_5,
    ]);
  });

  test('0.5 is known and carries body points, but is not labelled or stamped yet (plan #2350, RP-1a)', () => {
    // The received-punch class and its rules arrive in a later migration
    // (plan PR #2350, RP-1b); the page opens 0.5 in RP-4.
    expect(ANNOTATABLE_ONTOLOGY_VERSIONS).not.toContain(BOXING_ONTOLOGY_VERSION_0_5);
    expect(PROJECT_CREATION_ONTOLOGY_VERSION).not.toBe(BOXING_ONTOLOGY_VERSION_0_5);
  });

  test('0.5 adds the received punch after 0.1\'s two classes, which stay as they are (plan #2350, RP-1b)', () => {
    expect(RECEIVED_PUNCH_EVENT_CLASS).toBe('received_punch');
    expect(EVENT_CLASSES_0_5).toEqual(['punch', 'defense', 'received_punch']);
    expect(EVENT_CLASSES).toEqual(['punch', 'defense']);
  });

  test('a received punch made contact: the four contact results, and every zone but none', () => {
    expect(RECEIVED_CONTACT_RESULTS).toEqual(CONTACT_RESULTS_WITH_CONTACT);
    expect(RECEIVED_CONTACT_RESULTS).not.toContain('no_contact');
    expect(RECEIVED_CONTACT_RESULTS).not.toContain('uncertain_contact');
    expect(RECEIVED_CONTACT_ZONES).toEqual(['head', 'torso', 'glove', 'forearm', 'arm', 'non_target', 'unknown']);
    expect([...RECEIVED_CONTACT_ZONES, 'none'].sort()).toEqual([...CONTACT_ZONES].sort());
  });

  test('0.4 is labelled and every new study is created on it (OD-2026-10-04-024; TEACH-T T-1)', () => {
    // -024 kept 0.4 closed "until the body-point marking screen exists". The
    // labelling page now marks 0.4's points and the server enforces 0.4's
    // event rules, so new studies are body-point studies.
    expect(PROJECT_CREATION_ONTOLOGY_VERSION).toBe(BOXING_ONTOLOGY_VERSION_0_4);
    expect(ANNOTATABLE_ONTOLOGY_VERSIONS).toContain(BOXING_ONTOLOGY_VERSION_0_4);
  });

  test('0.1 studies stay labellable so they finish on their own labels (OD-2026-10-02-008 4A)', () => {
    expect(ANNOTATABLE_ONTOLOGY_VERSIONS).toContain(BOXING_ONTOLOGY_VERSION_0_1);
  });

  test('0.2 and 0.3 are never opened; their marks stay as made (OD-2026-10-04-024 2A)', () => {
    expect(ANNOTATABLE_ONTOLOGY_VERSIONS).not.toContain(BOXING_ONTOLOGY_VERSION_0_2);
    expect(ANNOTATABLE_ONTOLOGY_VERSIONS).not.toContain(BOXING_ONTOLOGY_VERSION_0_3);
    expect([...ANNOTATABLE_ONTOLOGY_VERSIONS]).toEqual([BOXING_ONTOLOGY_VERSION_0_1, BOXING_ONTOLOGY_VERSION_0_4]);
  });
});

describe('boxing-ontology-0.2 body points', () => {
  test("0.2's 24 points are exactly the ratified list, in marking order", () => {
    // OD-2026-10-02-008 section 2: head (nose, chin); trunk (neck, mid-hip);
    // each arm (shoulder, elbow, wrist, glove); each leg (hip, knee, ankle);
    // each foot (heel, big toe, small toe). Named left/right (-011 3b).
    const limb = [
      'shoulder', 'elbow', 'wrist', 'glove', 'hip', 'knee', 'ankle', 'heel',
      'big_toe', 'small_toe',
    ];
    expect([...BODY_POINTS_0_2]).toEqual([
      'nose', 'chin', 'neck', 'mid_hip',
      ...limb.map((part) => `left_${part}`),
      ...limb.map((part) => `right_${part}`),
    ]);
    expect(BODY_POINTS_0_2).toHaveLength(24);
  });

  test("0.3 is 0.2's 24 unchanged and in place, then solar_plexus: 25", () => {
    // Jason 2026-10-03: centre of hips is the existing mid_hip; the one new
    // point is the bottom tip of the breastbone, a midline point with no side.
    expect([...BODY_POINTS_0_3]).toEqual([...BODY_POINTS_0_2, 'solar_plexus']);
    expect(BODY_POINTS_0_3).toHaveLength(25);
    expect(BODY_POINTS_0_2 as readonly string[]).not.toContain('solar_plexus');
  });

  test("0.4 is 0.3's 25 in the same order less both ankles: 23, solar_plexus last", () => {
    // OD-2026-10-04-021, Jason 2026-10-04: "Drop ankles in app".
    expect([...BODY_POINTS_0_4]).toEqual(
      BODY_POINTS_0_3.filter((point) => point !== 'left_ankle' && point !== 'right_ankle'),
    );
    expect(BODY_POINTS_0_4).toHaveLength(23);
    expect(BODY_POINTS_0_4[BODY_POINTS_0_4.length - 1]).toBe('solar_plexus');
    expect(BODY_POINTS_0_4 as readonly string[]).not.toContain('left_ankle');
    expect(BODY_POINTS_0_4 as readonly string[]).not.toContain('right_ankle');
  });

  test('0.2 and 0.3 still hold both ankles: earlier versions are not edited', () => {
    for (const list of [BODY_POINTS_0_2, BODY_POINTS_0_3] as const) {
      expect(list[10]).toBe('left_ankle');
      expect(list[20]).toBe('right_ankle');
    }
    expect(BODY_POINTS as readonly string[]).toContain('left_ankle');
    expect(BODY_POINTS as readonly string[]).toContain('right_ankle');
  });

  test('every body-point version has its own list, and the vocabulary is every point any version knows', () => {
    expect(Object.keys(BODY_POINTS_BY_VERSION)).toEqual([...BODY_POINT_ONTOLOGY_VERSIONS]);
    expect(BODY_POINTS_BY_VERSION[BOXING_ONTOLOGY_VERSION_0_2]).toBe(BODY_POINTS_0_2);
    expect(BODY_POINTS_BY_VERSION[BOXING_ONTOLOGY_VERSION_0_3]).toBe(BODY_POINTS_0_3);
    expect(BODY_POINTS_BY_VERSION[BOXING_ONTOLOGY_VERSION_0_4]).toBe(BODY_POINTS_0_4);
    // 0.5 changes the event classes, not the body: exactly 0.4's 23.
    expect(BODY_POINTS_BY_VERSION[BOXING_ONTOLOGY_VERSION_0_5]).toBe(BODY_POINTS_0_4);
    const known = new Set(Object.values(BODY_POINTS_BY_VERSION).flat());
    expect([...BODY_POINTS].sort()).toEqual([...known].sort());
  });

  test("0.4's skeleton: the leg runs knee to heel and the foot is a triangle", () => {
    // Overwatch ruling 2026-10-04 on OD-2026-10-04-021, option (a).
    const key = ([a, b]: readonly [string, string]) => [a, b].sort().join('|');
    const perSide = (side: string) => [
      [`${side}_shoulder`, `${side}_elbow`],
      [`${side}_elbow`, `${side}_wrist`],
      [`${side}_wrist`, `${side}_glove`],
      [`${side}_hip`, `${side}_knee`],
      [`${side}_knee`, `${side}_heel`],
      [`${side}_heel`, `${side}_big_toe`],
      [`${side}_heel`, `${side}_small_toe`],
      [`${side}_big_toe`, `${side}_small_toe`],
    ] as const;
    const expected = [
      ['nose', 'chin'],
      ['chin', 'neck'],
      ['neck', 'solar_plexus'],
      ['solar_plexus', 'mid_hip'],
      ['neck', 'left_shoulder'],
      ['neck', 'right_shoulder'],
      ['mid_hip', 'left_hip'],
      ['mid_hip', 'right_hip'],
      ...perSide('left'),
      ...perSide('right'),
    ] as const;
    expect(BODY_POINT_EDGES_0_4.map(key).sort()).toEqual(expected.map(key).sort());
    expect(new Set(BODY_POINT_EDGES_0_4.map(key)).size).toBe(BODY_POINT_EDGES_0_4.length);
  });

  test("0.4's skeleton joins only 0.4's points, never an ankle, and reaches every one", () => {
    const points = new Set<string>(BODY_POINTS_0_4);
    const neighbours = new Map<string, string[]>([...points].map((point) => [point, []]));
    for (const [a, b] of BODY_POINT_EDGES_0_4) {
      expect(points.has(a) && points.has(b)).toBe(true);
      expect(a).not.toBe(b);
      neighbours.get(a)!.push(b);
      neighbours.get(b)!.push(a);
    }
    const reached = new Set<string>(['neck']);
    const queue = ['neck'];
    while (queue.length) {
      for (const next of neighbours.get(queue.shift()!)!) {
        if (!reached.has(next)) {
          reached.add(next);
          queue.push(next);
        }
      }
    }
    expect([...reached].sort()).toEqual([...points].sort());
  });

  test('no hand points beyond the glove, and nothing named lead or rear', () => {
    // Hand points are not in the ratified list; lead and rear are worked out
    // from the lead side, never clicked (OD-2026-10-02-011 3b).
    for (const point of BODY_POINTS) {
      expect(point).not.toMatch(/index|pinky|thumb|^lead_|^rear_/);
    }
  });

  test('placement rules exist only where Jason gave one', () => {
    // Glove: centre of the padded knuckle area. Chin: tip of the chin. Solar plexus:
    // bottom tip of the breastbone (2026-10-03). Any other rule would be
    // invented here.
    expect(BODY_POINT_PLACEMENT_NOTES).toEqual({
      chin: 'the tip of the chin',
      solar_plexus: 'the bottom tip of the breastbone',
      left_glove: 'the centre of the padded knuckle area',
      right_glove: 'the centre of the padded knuckle area',
    });
  });

  test('a point is placed or not visible, with no machine-proposal state', () => {
    // No pose tool is used (OD-2026-10-02-011 section 2), so there is nothing
    // to accept or correct, and no per-point certainty.
    expect([...BODY_POINT_STATES]).toEqual(['placed', 'not_visible']);
  });

  test('three moments, and no peak', () => {
    expect([...MOMENT_SLOTS]).toEqual(['start', 'middle', 'end']);
    expect([...MOMENT_KINDS]).toEqual(['start', 'contact', 'full_extension', 'furthest_point', 'end']);
    expect(MOMENT_KINDS as readonly string[]).not.toContain('peak');
  });

  test('points are only on the person whose action the event is: no subject list', async () => {
    // Jason 2026-10-03 ("1 and 3"): the other boxer is marked on their own event.
    const exported = Object.keys(await import('./ontology'));
    expect(exported.filter((name) => /SUBJECT|OPPONENT/i.test(name))).toEqual([]);
  });

  test('in 0.2, only a punch that made contact carries a contact time', () => {
    // OD-2026-10-02-011 3a (contact, else full extension); -016 D2 A (can't
    // tell -> full extension). Every other result is a miss or can't-tell.
    expect([...CONTACT_RESULTS_WITH_CONTACT]).toEqual([
      'clean_target_contact', 'glancing_target_contact', 'guard_contact', 'non_target_contact',
    ]);
    expect(CONTACT_RESULTS.filter((result) => !CONTACT_RESULTS_WITH_CONTACT.includes(result))).toEqual([
      'no_contact', 'uncertain_contact',
    ]);
  });

  test('lead side is 0.1 stance plus neutral, one token per concept', () => {
    // OD-2026-10-02-011 3b adds neutral; -016 D3 A keeps unknown. Mid-switch
    // is the same observation as 0.1's 'transition' and uses the same token.
    expect([...LEAD_SIDES]).toEqual(['orthodox', 'southpaw', 'neutral', 'transition', 'unknown']);
    for (const stance of STANCES) {
      expect(LEAD_SIDES as readonly string[]).toContain(stance);
    }
  });
});

describe('named guards and stance types, by sanctioning body', () => {
  const NAMED_GUARDS = Object.entries(GUARD_TYPE_SOURCES);
  const NAMED_STANCES = Object.entries(STANCE_TYPE_SOURCES);
  const ALL_NAMED = [...NAMED_GUARDS, ...NAMED_STANCES];

  test('every named token has a source entry and every entry is a token', () => {
    const namedGuardTokens = GUARD_TYPES.filter((token) => token !== 'other' && token !== 'unknown');
    const namedStanceTokens = STANCE_TYPES.filter((token) => token !== 'other' && token !== 'unknown');
    expect(Object.keys(GUARD_TYPE_SOURCES).sort()).toEqual([...namedGuardTokens].sort());
    expect(Object.keys(STANCE_TYPE_SOURCES).sort()).toEqual([...namedStanceTokens].sort());
  });

  test('the guard and stance lists are exactly the agreed inventory', () => {
    // Pinned in full, so dropping a stance OD-2026-10-02-014 names, or adding
    // an entry nobody looked up, fails here rather than passing every
    // structural check.
    expect([...GUARD_TYPES]).toEqual([
      'usa_boxing__high_double_guard',
      'usa_boxing__half_guard',
      'aiba__high_shoulder_and_high_lead_arm',
      'aiba__low_arms',
      'aiba__lead_hand_high',
      'aiba__lead_hand_low',
      'aiba__closed_arms_with_bodyweight_to_front',
      'aiba__lower_arms_with_bodyweight_to_front',
      'aiba__lead_hand_high_with_balanced_bodyweight_distribution',
      'aiba__high_guard',
      'aiba__double_guard',
      'aiba__stances_with_closed_guard',
      'aiba__stances_with_arms_down',
      'boxing_australia__closed_guard',
      'boxing_australia__open_guard',
      'boxing_australia__double_guard_to_the_straight',
      'other',
      'unknown',
    ]);
    expect([...STANCE_TYPES]).toEqual([
      'usa_boxing__classic',
      'aiba__weight_to_lead_leg',
      'aiba__weight_to_rear_leg',
      'aiba__up_right_stance',
      'aiba__crouching_stance',
      'aiba__frontal_stance',
      'aiba__frontal_stance_with_closed_arms',
      'aiba__classic',
      'aiba__stance_for_long_distance',
      'aiba__stance_for_medium_distance',
      'aiba__stance_for_short_distance',
      'aiba__stances_with_weight_shift_to_rear_leg',
      'usiba__on_guard',
      'other',
      'unknown',
    ]);
  });

  test('both lists end with other and unknown, which are observations', () => {
    expect(GUARD_TYPES.slice(-2)).toEqual(['other', 'unknown']);
    expect(STANCE_TYPES.slice(-2)).toEqual(['other', 'unknown']);
  });

  test('a guard is never also a stance type', () => {
    // OD-2026-10-02-014 moved AIBA's stance entries out of the guard list.
    const guards = new Set<string>(GUARD_TYPES);
    expect(STANCE_TYPES.filter((token) => guards.has(token))).toEqual(['other', 'unknown']);
  });

  test.each(ALL_NAMED)('%s is prefixed with its own body and points at a known manual', (token, source) => {
    // Kept separate by body, never equated across bodies (-011 3b, -014).
    expect(token.startsWith(`${source.body}__`)).toBe(true);
    expect(SOURCE_MANUALS[source.body]).toBeDefined();
    expect(source.nameAsPrinted.trim()).not.toBe('');
  });

  test.each(ALL_NAMED)('%s has both pages, or says why not', (_token, source) => {
    const missing = source.printedPage === null || source.pdfPage === null;
    if (missing) {
      expect(source.unconfirmed?.trim()).toBeTruthy();
    } else {
      expect(source.unconfirmed).toBeUndefined();
      expect(Number.isInteger(source.printedPage)).toBe(true);
      expect(Number.isInteger(source.pdfPage)).toBe(true);
    }
  });

  test('the unconfirmed entries are exactly the known ones', () => {
    // An exact list, not a printout: a new entry added without both pages
    // fails here until somebody looks it up or adds it on purpose.
    const unconfirmed = ALL_NAMED
      .filter(([, source]) => source.printedPage === null || source.pdfPage === null)
      .map(([token]) => token);
    expect(unconfirmed).toEqual([]);
  });

  test('every manual names the PDF its pages were read in', () => {
    for (const manual of Object.values(SOURCE_MANUALS)) {
      expect(manual.url).toMatch(/^https:\/\/\S+\.pdf$/);
      expect(manual.pdfSha256).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  test('the source entries carry no definition or purpose text', () => {
    // The manuals' own words are licensed excerpts, kept privately and never
    // in the public repository (OD-2026-10-02-013 section 2). Only the name,
    // body and pages live here.
    const allowed = ['body', 'nameAsPrinted', 'printedPage', 'pdfPage', 'unconfirmed'];
    for (const [, source] of ALL_NAMED) {
      for (const key of Object.keys(source)) {
        expect(allowed).toContain(key);
      }
    }
  });
});

describe('who an event is about on a body-point set (OD-2026-10-08-005 A-Q10a)', () => {
  test('exactly Fighter 1 and Fighter 2, in that order', () => {
    // Ruling 1: "Teach labels the two fighters "Fighter 1" and "Fighter 2"".
    expect([...FIGHTER_TRACKS]).toEqual(['fighter_1', 'fighter_2']);
  });

  test('a coach reads "Fighter 1" and "Fighter 2"; a typed 0.1 actor reads as typed', () => {
    expect(fighterLabel('fighter_1')).toBe('Fighter 1');
    expect(fighterLabel('fighter_2')).toBe('Fighter 2');
    expect(fighterLabel('red corner')).toBe('red corner');
  });
});
