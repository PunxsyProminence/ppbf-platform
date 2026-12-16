// What a workout card shows before anyone opens it (lane RH-1, WAVE7; OVERWATCH
// GO on #2798): for each step, the drill's own stop rules, its contact level,
// whether it needs coach authorization, and whether level 3 has anything; for
// the whole list, the gym's rules for every drill and the re-warm line, once.
//
// READ-ONLY and ONE STATEMENT for the whole list, never one per step.
//
// THE SAME DRILL VERSION THE INSTRUCTION OPENS (assignmentDrillInstruction.ts).
// The chain is the assignment's own drill_id -> that pilot.drills row by id,
// active or not -> its reference_drill_id -> that pilot.drill_library row. No
// lineage is followed. Only OPEN work (assigned, in progress) is read, so the
// one predicate is the open-work read's (OD-2026-09-19-002): the reference row
// must be active; the gym may have retired its drill. Work with nothing to
// open (no drill, a gym-written drill, a withdrawn reference) has no entry,
// and nothing says why.
//
// THE ATHLETE PROJECTION. Every text passes stripGroundingClaimTags, as
// toAthleteStopRule does, and nothing else leaves: no reference id, no scope,
// no kind, no provenance.
//
// WHICH LIST A RULE GOES TO IS DECIDED HERE (Overwatch Q1). A drill's own
// readiness rule stored with scope 'universal' -- the re-warm line, the same
// words on 63 seeded drills -- goes to the top once, under "Before contact or
// maximal effort". Every other rule of the drill stays on its own card, the
// drill_specific readiness rule ("Stop the set ...") included. The gym's
// stored-once rules are their own list, read whatever drills are on the list,
// so a list of typed steps still shows them. No step counting: what goes to
// the top does not depend on how many steps carry it.
//
// THE COACH'S WORKOUT PAGE (PR b) reads the same lines for a template's items:
// keyed by the item's own drill_id (the version it was written against), with
// NO active filter and NO claim tags stripped, as the coach's drill read
// (getDrillWithDetail) gives them (Overwatch answer 1 on #2807); plus whether
// the drill's own stop rules are still an AI draft (OD-2026-11-19-012).

import { levelThreeTextWritten } from '@/src/lib/drillLevels';

import { queryOne } from './db';
import { drillFieldDrafts, stripGroundingClaimTags } from './drillLibraryV3';

export interface ClosedCardScaleLevel {
  level: string;
  is_starting_point: boolean;
  contact_level: string;
}

export interface ClosedCardLines {
  /** The drill's own contact level. The card's own line is the step's, as the coach entered it. */
  contact_level: string;
  requires_coach_authorization: boolean;
  /** The drill's own stop rules for its card, in checklist order. */
  stop_rules: string[];
  /** The drill has a readiness line, said once at the top instead of on its card. */
  readiness_at_top: boolean;
  scale_levels: ClosedCardScaleLevel[];
  /** Whether common errors, corrections or what to avoid has anything written. */
  level_three_text: boolean;
  /**
   * Coach reads only: the stop rules' AI-draft state as DrillDetail marks it
   * (true a draft, false checked, null not checked); undefined when this
   * version has no label row, where no mark is drawn. Never sent to an athlete.
   */
  stop_rules_draft?: boolean | null;
}

export interface GymRuleLine {
  text: string;
  /** null: every drill. A list: only drills at those contact levels. */
  contact_levels: string[] | null;
}

export interface ReadinessLine extends GymRuleLine {
  /** The gym's own line, not a drill's. */
  from_gym: boolean;
}

export interface ClosedCards {
  /** Keyed by assignment_id. Work with nothing to open has no key. */
  cards: Record<string, ClosedCardLines>;
  top: {
    /** The gym's stored-once stop rules. */
    every_drill: GymRuleLine[];
    /**
     * Readiness lines: a drill's re-warm line (for every drill: Overwatch Q1),
     * and the gym's own of that kind with their contact levels kept. Each text
     * once: a drill's line comes first and, being for every drill, wins.
     */
    before_contact: ReadinessLine[];
  };
}

const READINESS = 'warmup_decay';

interface RuleRow { text: string; scope: string; kind: string }

interface CardRow {
  /** The assignment_id (athlete) or the item's drill_id (coach). */
  key: string;
  contact_level: string;
  requires_coach_authorization: boolean;
  common_errors: string | null;
  corrections: string | null;
  what_bad_looks_like: string | null;
  rules: RuleRow[];
  scale_levels: ClosedCardScaleLevel[];
  /** Coach read only: this version's label row ({field_labels}, which may itself be null); null with no row. */
  labels?: { field_labels: unknown } | null;
}

interface GymRow { text: string; kind: string; contact_levels: string[] | null }

/** The open work this read may answer for: the caller's own list, already read inside the organization. */
export interface ClosedCardWork { assignment_id: string; status: string }

/** One card's columns: the same for the athlete's assignments and the coach's template items. */
const CARD_COLUMNS = `'contact_level', dl.contact_level,
                  'requires_coach_authorization', dl.requires_coach_authorization,
                  'common_errors', dl.common_errors,
                  'corrections', dl.corrections,
                  'what_bad_looks_like', dl.what_bad_looks_like,
                  'rules', coalesce((
                     select json_agg(json_build_object('text', s.condition_text, 'scope', s.scope, 'kind', s.rule_kind)
                                     order by s.ordinal)
                     from pilot.drill_stop_rules s
                     where s.organization_id = dl.organization_id and s.drill_id = dl.drill_id), '[]'::json),
                  'scale_levels', coalesce((
                     select json_agg(json_build_object('level', l.scale_level, 'is_starting_point', l.is_starting_point,
                                                       'contact_level', coalesce(l.contact_level, ''))
                                     order by l.scale_level)
                     from pilot.drill_scale_levels l
                     where l.organization_id = dl.organization_id and l.drill_id = dl.drill_id), '[]'::json)`;

/** The gym's stored-once rules, in the same statement. */
const GYM_RULES = `coalesce((
         select json_agg(json_build_object('text', u.condition_text, 'kind', u.rule_kind,
                                           'contact_levels', u.applies_to_contact_levels)
                         order by u.ordinal)
         from pilot.universal_stop_rules u
         where u.organization_id = $1 and u.active and u.superseded_at is null
       ), '[]'::json) as gym`;

export async function readClosedCards(organizationId: string, work: readonly ClosedCardWork[]): Promise<ClosedCards> {
  const openIds = work
    .filter((item) => item.status === 'assigned' || item.status === 'in_progress')
    .map((item) => item.assignment_id);

  const row = await queryOne<{ cards: CardRow[]; gym: GymRow[] }>(
    `select
       coalesce((
         select json_agg(json_build_object('key', a.assignment_id, ${CARD_COLUMNS})
                order by array_position($2::text[], a.assignment_id))
         from pilot.drill_assignments a
         join pilot.drills od
           on od.organization_id = a.organization_id and od.drill_id = a.drill_id
         join pilot.drill_library dl
           on dl.organization_id = od.organization_id and dl.drill_id = od.reference_drill_id
         where a.organization_id = $1
           and a.assignment_id = any($2::text[])
           and a.status in ('assigned', 'in_progress')
           and dl.active
       ), '[]'::json) as cards,
       ${GYM_RULES}`,
    [organizationId, openIds],
  );
  return shapeClosedCards(row, stripGroundingClaimTags);
}

/**
 * The closed lines of a workout template's items, for the coach's page (PR b):
 * keyed by the item's drill_id, a pilot.drill_library id read by id with no
 * active filter, inside this organization only. One statement.
 */
export async function readTemplateClosedCards(organizationId: string, drillIds: readonly string[]): Promise<ClosedCards> {
  const ids = [...new Set(drillIds)];
  const row = await queryOne<{ cards: CardRow[]; gym: GymRow[] }>(
    `select
       coalesce((
         select json_agg(json_build_object('key', dl.drill_id, ${CARD_COLUMNS},
                  'labels', (
                     select json_build_object('field_labels', r.field_labels) from pilot.content_record_labels r
                     where r.organization_id = dl.organization_id and r.target_kind = 'drill'
                       and r.target_lineage_id = dl.lineage_id and r.target_version = dl.version))
                order by array_position($2::text[], dl.drill_id))
         from pilot.drill_library dl
         where dl.organization_id = $1
           and dl.drill_id = any($2::text[])
       ), '[]'::json) as cards,
       ${GYM_RULES}`,
    [organizationId, ids],
  );
  return shapeClosedCards(row, (text) => text);
}

function shapeClosedCards(row: { cards: CardRow[]; gym: GymRow[] } | null, said: (text: string) => string): ClosedCards {
  const cards: Record<string, ClosedCardLines> = {};
  const beforeContact: ReadinessLine[] = [];
  const addReadiness = (text: string, contactLevels: string[] | null, fromGym: boolean) => {
    if (!beforeContact.some((line) => line.text === text)) beforeContact.push({ text, contact_levels: contactLevels, from_gym: fromGym });
  };

  for (const card of row?.cards ?? []) {
    const stopRules: string[] = [];
    let readinessAtTop = false;
    for (const rule of card.rules) {
      const text = said(rule.text);
      if (rule.kind === READINESS && rule.scope === 'universal') {
        addReadiness(text, null, false);
        readinessAtTop = true;
      } else stopRules.push(text);
    }
    cards[card.key] = {
      contact_level: card.contact_level,
      requires_coach_authorization: Boolean(card.requires_coach_authorization),
      stop_rules: stopRules,
      readiness_at_top: readinessAtTop,
      scale_levels: card.scale_levels.map((level) => ({
        level: level.level,
        is_starting_point: Boolean(level.is_starting_point),
        contact_level: level.contact_level,
      })),
      level_three_text: levelThreeTextWritten({
        commonErrors: said(card.common_errors ?? ''),
        corrections: said(card.corrections ?? ''),
        bad: said(card.what_bad_looks_like ?? ''),
      }),
      // The coach read only, as getDrillWithDetail: a label row makes the version labelled (a row with no
      // field_labels reads every field as not checked); a version with no label row draws no mark.
      ...(card.labels ? { stop_rules_draft: drillFieldDrafts(card.labels.field_labels).stop_rules } : {}),
    };
  }

  const everyDrill: GymRuleLine[] = [];
  for (const rule of row?.gym ?? []) {
    const text = said(rule.text);
    if (rule.kind === READINESS) addReadiness(text, rule.contact_levels ?? null, true);
    else everyDrill.push({ text, contact_levels: rule.contact_levels ?? null });
  }

  return { cards, top: { every_drill: everyDrill, before_contact: beforeContact } };
}
