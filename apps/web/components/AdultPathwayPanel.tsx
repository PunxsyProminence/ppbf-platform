'use client';

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useRoomLook } from '@/components/look/roomLook';
import { apiBase } from '@/lib/apiBase';
import { formatGymDateNumeric } from '@/src/lib/gymTime';
import {
  type AdultPathwayStage,
  type PathwayAgeBasis,
  ADULT_PATHWAY_STAGES,
  PLACEMENT_LANES,
  PLACEMENT_LANE_LABELS,
  SPINE_STAGE_FOR_GOAL_SET,
  isPlacementLane,
  placementReasonNeeded,
} from '@/src/shared/adultPathwayStages';

// One athlete's place on the pathway (map item 17, B2b; Backbone P3 and P10),
// rendered closed inside each roster row of /coach/adult-pathway; it reads
// nothing until a coach opens it.
//
// COACH-SET, NEVER APP-MADE (OD-2026-10-04-002). The stage and lane are what
// a coach picks from this gym's stage list; ticking every goal of a stage
// moves nobody. The four adult goal sets show under T1, T2, AM1 and AM2 (D2);
// other stages have no goal section (Overwatch's answer Q4 on PR #2308).
// Placing an under-18 (or no date of birth) outside Y1-Y5, FT1 and RC1 asks
// for a short reason, then saves (D3). Every rule is enforced by the server
// -- this panel sends what the coach chose and shows what the server
// answers, including its refusals.
//
// Goal wording approved by Jason 2026-10-04 ("Approve (Recommended)").

export interface PathwayStageOption {
  stage_key: string;
  segment: string;
  ordinal: number;
  name: string;
  ppbf_name: string | null;
}

interface Placement {
  placement_id: string;
  stage_key: string;
  lane: string;
  coach_note: string;
  set_by_name: string | null;
  set_at: string;
}
interface Checkpoint {
  stage_key: string;
  goal_key: string;
  confirmed_by_name: string | null;
  confirmed_at: string;
}
interface GateCriterion {
  criterion_id: string;
  ordinal: number;
  kind: string;
  criterion_text: string | null;
  polarity: string | null;
  scorecard_item_names: string[];
  scorecard_items_unnamed?: number;
  min_score: number | null;
  contexts: string[] | null;
  combine: string | null;
  ref_stage_key: string | null;
  ref_gate_kind: string | null;
  bout_min: number | null;
  bout_max: number | null;
  bout_scope: string | null;
}
interface Gate {
  gate_id: string;
  gate_kind: string;
  criteria: GateCriterion[];
}
interface PathwayReading {
  age_basis: PathwayAgeBasis;
  stages: PathwayStageOption[];
  current: Placement | null;
  checkpoints: Checkpoint[];
  /** The current stage's gates, read only. Absent from an older server answer: then no section shows. */
  gates?: Gate[];
}

type Reading =
  | { state: 'closed' }
  | { state: 'loading' }
  | { state: 'unavailable' }
  | { state: 'loaded'; data: PathwayReading };

/** "PPBF name — English name" (stage names ruling); the English name alone when a stage has no PPBF name. */
export function pathwayStageLabel(stage: Pick<PathwayStageOption, 'name' | 'ppbf_name'>): string {
  return stage.ppbf_name ? `${stage.ppbf_name} — ${stage.name}` : stage.name;
}

/** The catalog's own segment word, capitalised. */
export function pathwaySegmentLabel(segment: string): string {
  return segment.charAt(0).toUpperCase() + segment.slice(1);
}

/** Stages in their given (spine) order, grouped by segment as they come. */
export function groupStagesBySegment(
  stages: readonly PathwayStageOption[],
): { segment: string; stages: PathwayStageOption[] }[] {
  const groups: { segment: string; stages: PathwayStageOption[] }[] = [];
  for (const stage of stages) {
    const last = groups[groups.length - 1];
    if (last && last.segment === stage.segment) last.stages.push(stage);
    else groups.push({ segment: stage.segment, stages: [stage] });
  }
  return groups;
}

/**
 * A gate is named for what the catalog file says and nothing more:
 * contact_readiness shows under its own kind name, never as the athlete being
 * cleared (Overwatch, PR #2683). Gates inform; they move and restrict no one.
 */
export const GATE_KIND_LABELS: Readonly<Record<string, string>> = {
  entry: 'Entry gate',
  exit: 'Exit gate',
  contact_readiness: 'Contact readiness gate',
  checkpoint_90_days: '90-day checkpoint gate',
};
export const NO_GATES_LINE = 'No gates are loaded for this stage.';
export const GATE_UNREADABLE_LINE = 'Criterion could not be shown.';

const words = (value: string) => value.replace(/_/g, ' ');

/** One criterion as a plain line from its stored fields; a shape it cannot read says so, never skipped. */
export function gateCriterionLine(c: GateCriterion, stageLabel: (key: string) => string = (k) => k): string {
  switch (c.kind) {
    case 'text': {
      if (!c.criterion_text) return GATE_UNREADABLE_LINE;
      const lead = c.polarity === 'should_not_have' ? 'Should not have: ' : c.polarity === 'should_have' ? 'Should have: ' : '';
      return `${lead}${c.criterion_text}`;
    }
    case 'scorecard_min': {
      if (c.min_score === null || c.scorecard_item_names.length === 0 || !c.contexts?.length) return GATE_UNREADABLE_LINE;
      const unnamed = c.scorecard_items_unnamed ?? 0;
      const how = c.scorecard_item_names.length + unnamed > 1 && c.combine ? ` (${c.combine === 'any' ? 'any one' : 'every one'})` : '';
      // An item with no name is said to be missing, so a partly shown bar never reads as complete.
      const more = unnamed > 0 ? `, plus ${unnamed} ${unnamed === 1 ? 'item' : 'items'} not shown` : '';
      return `Scorecard: ${c.scorecard_item_names.join(', ')}${more}${how}, at least ${c.min_score} in ${c.contexts.map(words).join(', ')}`;
    }
    case 'stage_completed':
      return c.ref_stage_key ? `Stage completed: ${stageLabel(c.ref_stage_key)}` : GATE_UNREADABLE_LINE;
    case 'gate_met': {
      const kind = c.ref_gate_kind ? GATE_KIND_LABELS[c.ref_gate_kind] : undefined;
      return c.ref_stage_key && kind ? `${kind} of ${stageLabel(c.ref_stage_key)}` : GATE_UNREADABLE_LINE;
    }
    case 'bout_count': {
      const scope = c.bout_scope ? ` (${words(c.bout_scope)})` : '';
      if (c.bout_min !== null && c.bout_max !== null) return `${c.bout_min} to ${c.bout_max} bouts${scope}`;
      if (c.bout_min !== null) return `At least ${c.bout_min} bouts${scope}`;
      if (c.bout_max !== null) return `At most ${c.bout_max} bouts${scope}`;
      return GATE_UNREADABLE_LINE;
    }
    default:
      return GATE_UNREADABLE_LINE;
  }
}

export const NO_STAGES_LINE = "This gym's stage list is not loaded yet, so no stage can be set.";
// PROPOSED copy (Jason may change it): covers under 18 and an unknown date of
// birth, which is treated as a minor (OD-2026-10-04-010).
export const REASON_LABEL = 'Reason (needed for under 18, or no date of birth on file, on this stage)';

const ENDPOINT = '/api/pilot/coach/adult-pathway';
/** The words on the button, and its place where a refusal is put; every other place is a goal's key. */
const SET_STAGE = 'Set stage';

export default function AdultPathwayPanel({ athleteId, athleteName }: { athleteId: string; athleteName: string }) {
  const [reading, setReading] = useState<Reading>({ state: 'closed' });
  const [stage, setStage] = useState('');
  const [lane, setLane] = useState('standard');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // What the last press was on: a goal's key, or SET_STAGE. The old look says a refusal at the foot of the panel, which can
  // be a screen below; the new one says it under what was pressed, and brings it into sight once the panel has been read
  // again. When that read failed the goals are gone from the page: it is then at the foot, and names what was pressed.
  const [pressedOn, setPressedOn] = useState('');
  const newLook = useRoomLook('adultPath') === 'new';
  const errorRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (newLook && error && !busy) errorRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [newLook, error, busy]);

  // `quiet` re-reads after a save without dropping back to "Reading…", so the
  // panel (and the control the coach just pressed) stays on screen.
  // Each read takes a ticket; closing the panel or starting another read
  // voids older tickets, so a slow answer can never reopen a closed panel
  // or overwrite a newer reading.
  const ticket = useRef(0);

  // `keepChoice` re-reads after a refused save without resetting the stage
  // and lane the coach picked, so the refusal still refers to their choice.
  const read = useCallback(async (quiet = false, keepChoice = false): Promise<boolean> => {
    const mine = ++ticket.current;
    if (!quiet) setReading({ state: 'loading' });
    try {
      const res = await fetch(`${apiBase()}${ENDPOINT}?athlete_id=${encodeURIComponent(athleteId)}`, {
        method: 'GET',
        credentials: 'include',
      });
      if (!res.ok) throw new Error('read');
      const data = (await res.json()) as PathwayReading;
      if (mine !== ticket.current) return false;
      setReading({ state: 'loaded', data });
      if (!keepChoice) {
        setStage(data.current?.stage_key ?? '');
        setLane(data.current?.lane ?? 'standard');
      }
      return true;
    } catch {
      // Quiet or not: never leave controls on screen that no longer match
      // the server (after a save, a stale "Tick" would invite a repeat).
      if (mine === ticket.current) setReading({ state: 'unavailable' });
      return false;
    }
  }, [athleteId]);

  const send = useCallback(
    async (body: Record<string, unknown>) => {
      setBusy(true);
      setError('');
      setPressedOn(typeof body.goal_key === 'string' ? body.goal_key : SET_STAGE);
      try {
        const res = await fetch(`${apiBase()}${ENDPOINT}`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ athlete_id: athleteId, ...body }),
        });
        const refused = !res.ok;
        if (refused) {
          const payload = (await res.json().catch(() => null)) as { error?: string } | null;
          setError(payload?.error ?? 'That was not saved. Try again.');
        } else {
          setReason('');
        }
        // Re-read either way: a refusal often means someone else changed
        // this athlete since the last read.
        await read(true, refused);
      } catch {
        // The reply was lost; the save may still have landed. Read what is
        // saved and say so. The server refuses a repeated place or tick, so a
        // retry cannot duplicate, and the controls follow the read.
        setError('The reply was lost, so this may or may not have saved.');
        if (await read(true, true)) {
          setError('The reply was lost, so this may or may not have saved. This is what is saved now.');
        }
      } finally {
        setBusy(false);
      }
    },
    [athleteId, read],
  );

  const goalPressed = ADULT_PATHWAY_STAGES.flatMap((s) => s.goals).find((g) => g.key === pressedOn)?.text;
  const underThePress = newLook && reading.state === 'loaded' && (goalPressed !== undefined || reading.data.stages.length > 0);
  const refusal = !error ? null : newLook ? (
    <p ref={errorRef} className="alert alert--warning" role="alert">
      {underThePress ? null : <strong>{goalPressed ?? pressedOn}</strong>}
      <span>{error}</span>
    </p>
  ) : (
    <p ref={errorRef} className="t-body mt-[var(--s3)] text-[var(--restricted-ink)]" role="alert">{error}</p>
  );

  const open = reading.state !== 'closed';
  const panelId = `adult-pathway-${athleteId}`;

  return (
    <div className="mt-[var(--s3)]">
      <button
        type="button"
        className="btn btn--ghost"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => {
          if (open) {
            ticket.current += 1;
            setReading({ state: 'closed' });
            setError('');
            setReason('');
          } else {
            void read();
          }
        }}
      >
        {open ? 'Hide pathway' : 'Pathway'}
      </button>

      {open ? (
        <div id={panelId} className="mat-paper mt-[var(--s3)] rounded-[var(--r-md)] p-[var(--s3)]">
          <p className="t-eyebrow">Pathway — {athleteName}</p>

          {reading.state === 'loading' ? <p className="t-body mt-[var(--s2)]" role="status">Reading…</p> : null}

          {reading.state === 'unavailable' ? (
            <div className="mt-[var(--s2)]" role="alert">
              <p className="t-body">This athlete’s pathway could not be read just now.</p>
              <button type="button" className="btn btn--ghost mt-[var(--s2)]" onClick={() => { setError(''); void read(); }}>
                Check again
              </button>
            </div>
          ) : null}

          {reading.state === 'loaded' ? (
            <PathwayBody
              data={reading.data}
              panelId={panelId}
              stage={stage}
              setStage={setStage}
              lane={lane}
              setLane={setLane}
              reason={reason}
              setReason={setReason}
              busy={busy}
              newLook={newLook}
              refusalAt={(place) => (underThePress && place === pressedOn ? refusal : null)}
              send={send}
            />
          ) : null}

          {underThePress ? null : refusal}
        </div>
      ) : null}
    </div>
  );
}

function PathwayBody(props: {
  data: PathwayReading;
  panelId: string;
  stage: string;
  setStage: (value: string) => void;
  lane: string;
  setLane: (value: string) => void;
  reason: string;
  setReason: (value: string) => void;
  busy: boolean;
  newLook: boolean;
  /** What a refused press came to, for the place that was pressed; nothing in the old look, which says it at the foot. */
  refusalAt: (place: string) => ReactNode;
  send: (body: Record<string, unknown>) => Promise<void>;
}) {
  const { data, panelId, busy, send } = props;
  const ticks = new Map(data.checkpoints.map((c) => [c.goal_key, c]));
  const byKey = new Map(data.stages.map((s) => [s.stage_key, s]));
  const current = data.current;
  const currentStage = current ? byKey.get(current.stage_key) : undefined;
  const unchanged = current !== null && props.stage === current.stage_key && props.lane === current.lane;
  const currentNote = current?.coach_note?.trim() ?? '';
  // A lane change on the same stage keeps the reason already on file (the
  // server carries it to the new placement), so the box asks only for a new
  // stage, or when no reason is on file.
  const reasonOnFile = current !== null && props.stage === current.stage_key && currentNote !== '';
  const reasonNeeded = props.stage !== '' && !unchanged && !reasonOnFile
    && placementReasonNeeded(data.age_basis, props.stage);
  // Each goal set is headed by the spine stage it sits under (D2): its label
  // from this gym's list, or its key while that stage is not in the list.
  const stageName = (key: string) => {
    const found = byKey.get(key);
    return found ? pathwayStageLabel(found) : key;
  };
  const goalHeading = (s: AdultPathwayStage) => {
    const spine = byKey.get(SPINE_STAGE_FOR_GOAL_SET[s.key]);
    return spine ? pathwayStageLabel(spine) : SPINE_STAGE_FOR_GOAL_SET[s.key];
  };

  return (
    <>
      <p className="t-body mt-[var(--s2)]" data-pathway-current="">
        {current
          ? `Now: ${currentStage ? pathwayStageLabel(currentStage) : current.stage_key}, `
            + `${isPlacementLane(current.lane) ? PLACEMENT_LANE_LABELS[current.lane] : current.lane} lane`
          : 'Not placed on a stage yet.'}
      </p>
      {currentNote ? <p className="t-body mt-[var(--s1)]" data-pathway-reason="">Reason: {currentNote}</p> : null}

      {current && data.gates ? (
        <section className="mt-[var(--s3)]" aria-label="Gates for this stage" data-pathway-gates="">
          <h3 className="t-label">Gates for this stage</h3>
          {data.gates.length === 0 ? (
            <p className="t-body mt-[var(--s1)]">{NO_GATES_LINE}</p>
          ) : (
            data.gates.map((gate) => (
              <div key={gate.gate_id} className="mt-[var(--s2)]">
                <h4 className="t-body font-semibold">{GATE_KIND_LABELS[gate.gate_kind] ?? gate.gate_kind}</h4>
                {gate.criteria.length === 0 ? (
                  <p className="t-body mt-[var(--s1)]">No criteria are loaded for this gate.</p>
                ) : (
                  <ul className="mt-[var(--s1)] list-disc space-y-[var(--s1)] pl-[var(--s5)]">
                    {gate.criteria.map((c) => (
                      <li key={c.criterion_id} className="t-body">{gateCriterionLine(c, stageName)}</li>
                    ))}
                  </ul>
                )}
              </div>
            ))
          )}
        </section>
      ) : null}

      {data.stages.length === 0 ? (
        <p className="t-body mt-[var(--s3)]" data-pathway-flag="no-stages">{NO_STAGES_LINE}</p>
      ) : (
        <div className="field mt-[var(--s3)]">
          <label className="t-label" htmlFor={`${panelId}-stage`}>Set stage</label>
          <select id={`${panelId}-stage`} className="select" value={props.stage} disabled={busy}
            onChange={(event) => props.setStage(event.target.value)}>
            <option value="">—</option>
            {current && !currentStage ? <option value={current.stage_key}>{current.stage_key}</option> : null}
            {groupStagesBySegment(data.stages).map((group) => (
              <optgroup key={group.stages[0].stage_key} label={pathwaySegmentLabel(group.segment)}>
                {group.stages.map((s) => <option key={s.stage_key} value={s.stage_key}>{pathwayStageLabel(s)}</option>)}
              </optgroup>
            ))}
          </select>
          <label className="t-label mt-[var(--s2)]" htmlFor={`${panelId}-lane`}>Lane</label>
          <select id={`${panelId}-lane`} className="select" value={props.lane} disabled={busy}
            onChange={(event) => props.setLane(event.target.value)}>
            {PLACEMENT_LANES.map((l) => <option key={l} value={l}>{PLACEMENT_LANE_LABELS[l]}</option>)}
          </select>
          {reasonNeeded ? (
            <>
              <label className="t-label mt-[var(--s2)]" htmlFor={`${panelId}-reason`}>{REASON_LABEL}</label>
              <textarea id={`${panelId}-reason`} className="textarea" value={props.reason}
                onFocus={props.newLook ? (event) => event.currentTarget.scrollIntoView?.({ block: 'nearest' }) : undefined}
                onChange={(event) => props.setReason(event.target.value)} />
            </>
          ) : null}
          <button type="button" className="btn mt-[var(--s2)]"
            disabled={busy || !props.stage || unchanged || (reasonNeeded && !props.reason.trim())}
            onClick={() => void send({
              action: 'place',
              stage_key: props.stage,
              lane: props.lane,
              ...(reasonNeeded ? { note: props.reason } : {}),
            })}>
            Set stage
          </button>
          {props.refusalAt(SET_STAGE)}
        </div>
      )}

      {ADULT_PATHWAY_STAGES.map((s) => (
        <section key={s.key} className="mt-[var(--s3)]" aria-label={goalHeading(s)}>
          <h3 className="t-label">{goalHeading(s)}</h3>
          <ul className="mt-[var(--s1)] space-y-[var(--s1)]">
            {s.goals.map((g) => {
              const tick = ticks.get(g.key);
              return (
                <li key={g.key} className="flex flex-wrap items-center gap-[var(--s2)]">
                  <span className="t-body">{g.text}</span>
                  {tick ? (
                    <>
                      <span className="t-data" style={{ fontSize: 'var(--t-xs)' }}>
                        Confirmed by {tick.confirmed_by_name ?? 'a coach'} on {formatGymDateNumeric(tick.confirmed_at)}
                      </span>
                      <button type="button" className="btn btn--ghost" disabled={busy}
                        onClick={() => void send({ action: 'withdraw_checkpoint', goal_key: g.key })}>
                        Untick
                      </button>
                    </>
                  ) : (
                    <button type="button" className="btn btn--ghost" disabled={busy}
                      aria-label={`Tick: ${g.text}`}
                      onClick={() => void send({ action: 'confirm', stage_key: SPINE_STAGE_FOR_GOAL_SET[s.key], goal_key: g.key })}>
                      Tick
                    </button>
                  )}
                  {props.refusalAt(g.key)}
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </>
  );
}
