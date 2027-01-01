'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

import RoleSessionGate from '@/components/RoleSessionGate';
import DrillDetail from '@/components/drills/DrillDetail';
import DrillEditForm, { type DrillEditOutcome } from '@/components/drills/DrillEditForm';
import DrillLineageReview from '@/components/drills/DrillLineageReview';
import { isOrganizationAdminSessionRole, usePilotSession } from '@/components/usePilotSession';
import { fromCoachDrillDetail, type DrillDetailView } from '@/components/drills/drillDetailView';
import { apiBase } from '@/lib/apiBase';
import { gymDayIso } from '@/src/lib/gymTime';
import { adoptionReadiness } from '@/src/lib/drillAdoptionReadiness';
import { requiresFloorValidation } from '@/src/lib/drillFloorValidation';
import type { DrillFloorValidation } from '@/src/server/pilot/drillFloorValidations';
import type { BehaviorKpiList } from '@/src/server/pilot/behaviorKpis';
import type { GroundingEvidence } from '@/src/server/pilot/drillGroundingEvidence';
import { equipmentLabel, humanizeContactLevel, LIFECYCLE_LABELS } from '@/src/lib/drillPresentation';
import type {
  DrillLibraryRow,
  DrillWithDetail,
  ReferenceLifecycle,
  ReferenceLifecycleState,
} from '@/src/server/pilot/drillLibraryV3';
import type { DrillLibraryResponse, PilotDrill } from '@/src/server/pilot/drills';
import type { DrillChangeProposalListResponse } from '@/app/api/pilot/drills/proposals/route';
import BackHome from '@/components/BackHome';
import { type RoomLook, useRoomLook } from '@/components/look/roomLook';

import DrillCabinet, { CardNews } from './DrillCabinet';

// The gym's drill library: the reference drills it can adopt, and the
// operational drills -- promoted from the reference library or written here --
// that assignments point at.
//
// An operational drill is the thing an assignment points at, so the same drill
// means the same thing across every athlete and every coach. Before this, an
// assignment carried only the name a coach typed, and two coaches assigning the
// same drill produced two unrelated strings.

// The server's own row type, not a restatement of it. The restatement had two
// drifts at once: it read the list under `drills` when the route sends `items`,
// and it declared `active_flag` where the route sends `active`. The first made
// the library render empty; the second was dead weight waiting to do the same.
// Type-only import, so nothing server-side is pulled into this client bundle.
type Drill = PilotDrill;
type ReferenceDrill = DrillLibraryRow;

const DIFFICULTIES = ['beginner', 'intermediate', 'advanced', 'elite'] as const;

const REFERENCE_NOT_FOUND = "This reference drill is not in this gym's library.";

// What Update to newer version does, before it is taken. The promote route
// updates the gym's drill in place (OD-2026-10-08-008 D1): a new version of the
// same drill, the earlier versions kept as its history.
const NEWER_VERSION_EXPLANATION =
  "This gym runs an earlier version of this drill. Updating moves the gym's drill to this version; its earlier versions are kept in its history.";

// What Restore does on the newer version's card, before it is taken. It brings
// back the gym's OWN drill at the version the gym adopted -- not this version --
// which is why the sentence says so.
const NEWER_VERSION_RESTORE_CONSEQUENCE =
  'This gym retired an earlier version of this drill. Restoring brings back that same drill, at the version this gym adopted: coaches can assign it again, and athletes can read it in Learn. Once it is back, it moves to this version when a workout template that uses this version is issued.';

// DISCOVERY (W-D4C): every filter reads a durable, structured column -- an
// enum the database CHECKs, the discipline registry, the stored category, the
// coach-authorization flag, or the server-derived lifecycle. None is inferred
// from prose, so there is no solo/partner, space or equipment filter: nothing
// records those as data. Search matches the drill's NAME only.
type FilterKey = 'discipline' | 'category' | 'difficulty' | 'contact' | 'authorization' | 'lifecycle';

interface FilterSpec {
  key: FilterKey;
  label: string;
  valueOf: (drill: ReferenceDrill, lifecycle: ReferenceLifecycle | undefined) => string;
  labelOf: (value: string) => string;
}

const FILTERS: FilterSpec[] = [
  { key: 'discipline', label: 'Discipline', valueOf: (drill) => drill.discipline, labelOf: (value) => value },
  { key: 'category', label: 'Category', valueOf: (drill) => drill.category, labelOf: (value) => value },
  { key: 'difficulty', label: 'Difficulty', valueOf: (drill) => drill.difficulty, labelOf: (value) => value },
  { key: 'contact', label: 'Contact', valueOf: (drill) => drill.contact_level, labelOf: humanizeContactLevel },
  {
    key: 'authorization',
    label: 'Coach authorization',
    valueOf: (drill) => (drill.requires_coach_authorization ? 'required' : 'not_required'),
    labelOf: (value) => (value === 'required' ? 'Required' : 'Not required'),
  },
  {
    key: 'lifecycle',
    label: 'In this gym',
    valueOf: (_drill, lifecycle) => lifecycle?.state ?? '',
    labelOf: (value) => LIFECYCLE_LABELS[value as ReferenceLifecycleState] ?? value,
  },
];

// What is known after a failed action, and after the re-read that follows it.
// A refusal changed nothing. A 409 changed nothing either, but it can mean
// this page's picture of the drill is out of date (another coach promoted,
// retired or restored it) -- or not (a name another drill already holds) --
// so the drill's status is read again without guessing which. A fault or a
// dropped connection may have landed after the write committed, so its
// outcome is unknown. Each sentence claims only what the page then knows,
// including whether the re-read itself worked.
type ActionOutcome = 'refused' | 'reread' | 'reread_failed' | 'unknown' | 'unknown_unread';

// A "Looks right" press (lane ED-UI PR4) uses the Edit form's words for a save (DrillEditForm.tsx).
const LOOKS_RIGHT_FAILED = 'The drill could not be saved.';
const LOOKS_RIGHT_UNKNOWN = 'It is not known whether this change was saved.';

const OUTCOME_EXPLANATIONS: Record<ActionOutcome, string> = {
  refused: 'Nothing was changed. This drill is as it was.',
  reread: 'Nothing was changed. This drill\'s status in this gym was read again.',
  reread_failed: 'Nothing was changed, but this drill\'s status in this gym could not be read again. Reload the page before trying again.',
  unknown: 'It is not known whether this change was saved. This drill\'s status in this gym was read again; check it before trying again.',
  unknown_unread: 'It is not known whether this change was saved, and this drill\'s status in this gym could not be read again. Reload the page before trying again.',
};

const NO_FILTERS: Record<FilterKey, string> = {
  discipline: '',
  category: '',
  difficulty: '',
  contact: '',
  authorization: '',
  lifecycle: '',
};

// The decision surface for one reference drill: what it is in this gym, and
// the one action that state allows. An unread state offers no action at all,
// rather than defaulting to Promote. A component rather than a helper called
// during render, so the page's ref-guarded handlers are only ever passed down
// as event handlers.
const LIFECYCLE_NOT_READ = 'This drill\'s status in this gym could not be read.';

function ReferenceActions({
  referenceDrillId,
  name,
  state,
  detail,
  gymRunsDrill,
  floorTested,
  promotingReferenceId,
  changingLifecycle,
  markingFloorTested,
  busy,
  onPromote,
  onChangeLifecycle,
  onMarkFloorTested,
  restoreCueNeeded,
  restoreCues,
  onRestoreCuesChange,
}: {
  referenceDrillId: string;
  /** The drill's name, so a control's accessible name says which drill it acts on. */
  name: string;
  state: ReferenceLifecycle | undefined;
  detail: DrillWithDetail | null;
  /** The gym runs this drill today: its operational version is in the library and active. */
  gymRunsDrill: boolean;
  /** This gym's current floor-tested mark for the drill, if a coach made one. */
  floorTested: DrillFloorValidation | undefined;
  promotingReferenceId: string;
  changingLifecycle: boolean;
  markingFloorTested: boolean;
  /**
   * An action is still running -- its request or any re-read after it. No
   * action may start then: its re-reads can change this drill's state and
   * so the button offered, and a second action would interleave its answer
   * with the first one's.
   */
  busy: boolean;
  onPromote: (referenceDrillId: string) => void;
  onChangeLifecycle: (referenceDrillId: string, operationalDrillId: string, restoring: boolean) => void;
  onMarkFloorTested: (referenceDrillId: string) => void;
  /** The server refused this drill's restore for want of a cue: ask for one here. */
  restoreCueNeeded: boolean;
  restoreCues: string;
  onRestoreCuesChange: (value: string) => void;
}) {
  // F-068: a retired drill with no cue has nowhere else to get one, so the
  // cue goes in with the restore. The server rule that a restored drill
  // needs a cue is unchanged; this only lets the coach satisfy it.
  const restoreCueField = restoreCueNeeded
    ? (
      <div className="field basis-full">
        <label htmlFor={`restore-cues-${referenceDrillId}`} className="t-label">
          Coaching cues to restore with, one per line
        </label>
        <textarea
          id={`restore-cues-${referenceDrillId}`}
          value={restoreCues}
          onChange={(event) => onRestoreCuesChange(event.target.value)}
          rows={3}
          className="input input--kiosk"
        />
        <p className="t-body">
          This drill has no coaching cue, and a technique drill needs at least one before it can be used. Add one, then press Restore.
        </p>
      </div>
    )
    : null;
  if (!state) {
    return <p className="t-label text-[color:var(--bone-300)]">{LIFECYCLE_NOT_READ}</p>;
  }
  const label = <p className="t-label text-[color:var(--bone-300)]">{LIFECYCLE_LABELS[state.state]}</p>;
  // The promote route checks adoption readiness before it adopts OR updates in
  // place, so both the available card and the newer-version card show what is
  // missing, and the floor-tested mark, instead of a button it would refuse.
  const readiness = detail ? adoptionReadiness({ ...detail, floor_tested_by_this_gym: Boolean(floorTested) }) : null;
  // The one control ruling 3 needs: a draft this gym has not floor-tested
  // offers the mark here, where the coach can read what they are vouching
  // for. It records who and when; it adopts nothing.
  const markControl = detail && requiresFloorValidation(detail.field_provenance) && !floorTested
    ? (
      <button
        type="button"
        id={`floor-tested-${referenceDrillId}`}
        onClick={() => onMarkFloorTested(referenceDrillId)}
        disabled={busy}
        className="btn"
      >
        {markingFloorTested ? 'Marking...' : 'Mark floor-tested'}
      </button>
    )
    : null;
  const notReady = readiness && !readiness.ready
    ? (
      <div className="basis-full space-y-[var(--s2)]">
        <p className="t-label text-[color:var(--restricted-ink)]">Not ready to adopt</p>
        <ul className="list-disc space-y-[var(--s1)] pl-[var(--s5)] text-[length:var(--t-md)] text-[color:var(--bone-300)]">
          {readiness.missing.map((item) => <li key={item}>{item}</li>)}
        </ul>
        {markControl}
      </div>
    )
    : null;
  if (state.state === 'available') {
    if (notReady) return notReady;
    return (
      <button
        type="button"
        id={`lifecycle-${referenceDrillId}`}
        onClick={() => onPromote(referenceDrillId)}
        disabled={busy}
        className="btn"
      >
        {promotingReferenceId === referenceDrillId ? 'Promoting...' : 'Promote'}
      </button>
    );
  }
  // A newer version of a drill this gym retired: Restore, on the gym's drill
  // (operational_drill_id), not Promote. Once a revision lands this card is the
  // only way back to that drill -- the browse hides the superseded version it
  // pins, and the operational list below leaves retired drills out -- so it
  // carries the same Restore the pinned version's own card used to.
  if (state.state === 'newer_version_retired' && state.operational_drill_id) {
    const operationalDrillId = state.operational_drill_id;
    return (
      <>
        {label}
        <button
          type="button"
          id={`lifecycle-${referenceDrillId}`}
          onClick={() => onChangeLifecycle(referenceDrillId, operationalDrillId, true)}
          disabled={busy}
          className="btn btn--ghost"
        >
          {changingLifecycle ? 'Saving…' : 'Restore'}
        </button>
        {restoreCueField}
        <p className="t-body basis-full">{NEWER_VERSION_RESTORE_CONSEQUENCE}</p>
      </>
    );
  }
  // The promote route, given this newer version, updates the gym's drill to it
  // in place (D1) rather than adopting a second drill -- so the same request,
  // named for what it does here.
  // Offered only while the gym runs the drill: a retired gym drill is refused
  // the update in place (D3, "Restore the drill first").
  if (state.state === 'newer_version_available') {
    if (!gymRunsDrill) return label;
    if (notReady) {
      return (
        <>
          {label}
          {notReady}
        </>
      );
    }
    return (
      <>
        {label}
        <button
          type="button"
          id={`lifecycle-${referenceDrillId}`}
          onClick={() => onPromote(referenceDrillId)}
          disabled={busy}
          className="btn"
          aria-label={`Update to newer version: ${name}`}
        >
          {promotingReferenceId === referenceDrillId ? 'Updating...' : 'Update to newer version'}
        </button>
        <p className="t-body basis-full">{NEWER_VERSION_EXPLANATION}</p>
      </>
    );
  }
  // A retired adoption whose reference was since withdrawn cannot come back:
  // the server refuses that restore, so no button offers it.
  if (state.state === 'retired' && detail && !detail.active) {
    return (
      <>
        {label}
        <p className="t-label text-[color:var(--bone-300)]">Its reference has been withdrawn, so it cannot be restored.</p>
      </>
    );
  }
  if ((state.state === 'operational' || state.state === 'retired') && state.operational_drill_id) {
    const restoring = state.state === 'retired';
    const operationalDrillId = state.operational_drill_id;
    // Athletes read nothing of a withdrawn reference -- not in Learn, not on
    // open work -- so the usual Retire consequence would promise what is
    // already gone, and Restore would be refused afterwards.
    const withdrawn = detail?.active === false;
    return (
      <>
        {label}
        <button
          type="button"
          id={`lifecycle-${referenceDrillId}`}
          onClick={() => onChangeLifecycle(referenceDrillId, operationalDrillId, restoring)}
          disabled={busy}
          className="btn btn--ghost"
        >
          {changingLifecycle ? 'Saving…' : restoring ? 'Restore' : 'Retire'}
        </button>
        {restoring && restoreCueField}
        {/* What the action does, before it is taken -- no confirmation step,
            which would be ceremony: both actions are undone by the other. */}
        <p className="t-body basis-full">
          {restoring
            ? 'Restoring brings back this same drill: coaches can assign it again, and athletes can read it in Learn.'
            : withdrawn
              ? 'Retiring stops new assignments. Its reference has been withdrawn, so athletes already cannot read it, and once retired it cannot be restored.'
              : 'Retiring stops new assignments and takes it out of Learn. Assigned work that is still open keeps its instructions.'}
        </p>
      </>
    );
  }
  return label;
}

// WHAT TO SCORE (OD-2026-11-16-003 ruling 1; lane CAT-d). The two KPI lists
// side by side, read only: DOC-041's drill KPIs for drill-level scorecards and
// DOC-027's core behavioural KPIs for room and session monitoring. Each list
// keeps its own order and its own scoring line; nothing pairs them. A drafted
// scoring kind or set of levels says it is a draft for a coach's review
// (ruling 3). A failure to load shows here only; the drill library is unaffected.
const SCORING_KIND_LABELS = { count: 'Count', yes_no: 'Yes / no', three_level: 'Three levels' } as const;

function WhatToScorePanel() {
  const [lists, setLists] = useState<BehaviorKpiList[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const response = await fetch(`${apiBase()}/api/pilot/coach/behavior-kpis`, { method: 'GET', credentials: 'include' });
        if (!response.ok) throw new Error('not ok');
        const body = (await response.json()) as { lists?: unknown };
        // A list without its KPIs would throw while rendering and take the whole page down with it.
        if (!Array.isArray(body.lists) || !body.lists.every((list) => Array.isArray((list as { kpis?: unknown })?.kpis))) throw new Error('malformed');
        if (live) setLists(body.lists as BehaviorKpiList[]);
      } catch {
        if (live) setFailed(true);
      }
    })();
    return () => {
      live = false;
    };
  }, []);

  if (failed) {
    return (
      <section aria-label="What to score" className="mt-[var(--s6)]">
        <h2 className="t-command text-[length:var(--t-lg)]">What to score</h2>
        <p className="t-body mt-[var(--s2)] text-[color:var(--bone-300)]">The KPI lists could not be loaded.</p>
      </section>
    );
  }
  if (lists === null) {
    return (
      <section aria-label="What to score" className="mt-[var(--s6)]">
        <h2 className="t-command text-[length:var(--t-lg)]">What to score</h2>
        <p className="t-body mt-[var(--s2)] text-[color:var(--bone-300)]" role="status">Loading what to score…</p>
      </section>
    );
  }
  if (lists.length === 0) return null;

  return (
    <section aria-label="What to score" className="mt-[var(--s6)]">
      <h2 className="t-command text-[length:var(--t-lg)]">What to score</h2>
      <p className="t-body mt-[var(--s2)] max-w-3xl text-[color:var(--bone-300)]">
        Two lists, side by side: the drill KPIs for drill scorecards, and the room KPIs for watching the room and the session.
        Each keeps its own order and its own scoring line.
      </p>
      <div className="mt-[var(--s4)] grid gap-[var(--s4)] md:grid-cols-2">
        {lists.map((list) => (
          <article key={list.listKey} aria-label={list.title} className="mat-leather rounded-[var(--r-lg)] p-[var(--s5)]">
            <p className="t-eyebrow">{list.listKey === 'drill' ? 'Drill scorecards' : 'Room and session'} · {list.sourceDoc}</p>
            <h3 className="t-command mt-[var(--s2)] text-[length:var(--t-md)]">{list.title}</h3>
            <ol className="mt-[var(--s3)] grid gap-[var(--s3)]">
              {list.kpis.map((kpi) => (
                <li key={kpi.ordinal} className="t-body">
                  <span className="font-semibold">{kpi.name}</span>
                  {kpi.scoringKind && (
                    <span className="text-[color:var(--bone-300)]"> · {SCORING_KIND_LABELS[kpi.scoringKind]}</span>
                  )}
                  {kpi.draft && (
                    <span className="badge badge--filed ml-[var(--s2)]"><i aria-hidden="true">◉</i>DRAFT, FOR COACH REVIEW</span>
                  )}
                  {kpi.levelAnchors && (
                    <ul className="mt-[var(--s2)] grid gap-[var(--s1)] text-[length:var(--t-md)] text-[color:var(--bone-300)]">
                      {Object.entries(kpi.levelAnchors)
                        .sort(([a], [b]) => Number(a) - Number(b))
                        .map(([level, wording]) => (
                          <li key={level}>{level}: {wording}</li>
                        ))}
                    </ul>
                  )}
                </li>
              ))}
            </ol>
            {list.scoringRuleText && (
              <p className="t-body mt-[var(--s4)] text-[length:var(--t-md)] text-[color:var(--bone-300)]">{list.scoringRuleText}</p>
            )}
          </article>
        ))}
      </div>
    </section>
  );
}

// EDIT, PROPOSE AND RETIRE ON A GYM-WRITTEN DRILL (DRILLSCREEN-1, 26A-F3). The
// controls the server already accepts for a drill with no reference: PATCH
// /api/pilot/drills (edit; active: false retires) and POST
// /api/pilot/drills/proposals. Both routes admit coach, organization_admin and
// admin, the roles `canEdit` names, so the page offers them to exactly those.
// Only changed fields are sent; a refusal is shown in the server's words.
type GymDrillMode = 'edit' | 'propose' | null;

function cueList(text: string): string[] {
  return text.split('\n').map((cue) => cue.trim()).filter(Boolean);
}

function GymDrillControls({ drill, disabled, onBusy, onChanged }: {
  readonly drill: Drill;
  readonly disabled: boolean;
  readonly onBusy: (busy: boolean) => void;
  readonly onChanged: () => Promise<void>;
}) {
  const [mode, setMode] = useState<GymDrillMode>(null);
  const [name, setName] = useState(drill.name);
  const [category, setCategory] = useState(drill.category);
  const [focus, setFocus] = useState(drill.focus);
  const [difficulty, setDifficulty] = useState<string>(drill.difficulty);
  const [cueText, setCueText] = useState(drill.cues.join('\n'));
  const [rationale, setRationale] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const inFlight = useRef(false);
  const id = drill.drill_id;
  const fieldId = (key: string) => `gym-drill-${key}-${id}`;
  // Opening a form unmounts the button that was focused: focus goes to the form's first field, and back to Edit or Propose on the way out.
  useEffect(() => {
    if (mode !== null) document.getElementById(fieldId('name'))?.focus();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode]);
  function returnFocus() {
    window.requestAnimationFrame(() => document.getElementById(fieldId(mode === 'propose' ? 'propose' : 'edit'))?.focus());
  }

  function open(next: GymDrillMode) {
    setName(drill.name);
    setCategory(drill.category);
    setFocus(drill.focus);
    setDifficulty(drill.difficulty);
    setCueText(drill.cues.join('\n'));
    setRationale('');
    setError('');
    setNotice('');
    setMode(next);
  }

  /** What changed, in the shape both routes take. */
  function changes(): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    if (name.trim() !== drill.name) out.name = name.trim();
    if (category.trim() !== drill.category) out.category = category.trim();
    if (focus.trim() !== drill.focus) out.focus = focus.trim();
    if (difficulty !== drill.difficulty) out.difficulty = difficulty;
    const cues = cueList(cueText);
    if (JSON.stringify(cues) !== JSON.stringify(drill.cues)) out.cues = cues;
    return out;
  }

  // `after` runs inside the lock, so the re-read the save needs is covered by it too.
  async function send(url: string, method: 'PATCH' | 'POST', body: unknown, failed: string, after?: () => Promise<void>): Promise<boolean> {
    if (inFlight.current) return false;
    inFlight.current = true;
    setBusy(true);
    onBusy(true);
    setError('');
    setNotice('');
    try {
      const response = await fetch(`${apiBase()}${url}`, {
        method,
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const payload = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) throw new Error(payload.error === 'DRILL_NOT_FOUND' ? 'This drill is no longer in the library. Reload the page.' : payload.error || failed);
      await after?.();
      return true;
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : failed);
      return false;
    } finally {
      inFlight.current = false;
      setBusy(false);
      onBusy(false);
    }
  }

  async function save() {
    const changed = changes();
    if (Object.keys(changed).length === 0) { setError('Nothing was changed.'); return; }
    if (mode === 'edit') {
      if (!await send('/api/pilot/drills', 'PATCH', { drill_id: id, ...changed }, 'The drill could not be saved.', async () => { setMode(null); await onChanged(); })) return;
      returnFocus();
    } else {
      if (!rationale.trim()) { setError('A proposal needs a reason.'); return; }
      if (!await send('/api/pilot/drills/proposals', 'POST',
        { based_on_drill_id: id, rationale: rationale.trim(), proposed_change: changed }, 'The proposal could not be sent.',
        async () => { setMode(null); setNotice('Proposed. It is waiting for review.'); await onChanged(); })) return;
      returnFocus();
    }
  }

  async function retire() {
    await send('/api/pilot/drills', 'PATCH', { drill_id: id, active: false }, 'The drill could not be retired.', onChanged);
  }

  return (
    <div className="mt-[var(--s3)]">
      {mode === null ? (
        <div className="flex flex-wrap gap-[var(--s3)]">
          <button type="button" id={fieldId('edit')} className="btn btn--ghost" disabled={disabled || busy} onClick={() => open('edit')} aria-label={`Edit: ${drill.name}`}>Edit</button>
          <button type="button" id={fieldId('propose')} className="btn btn--ghost" disabled={disabled || busy} onClick={() => open('propose')} aria-label={`Propose a change: ${drill.name}`}>Propose a change</button>
          <button type="button" className="btn btn--ghost" disabled={disabled || busy} onClick={() => void retire()} aria-label={`Retire: ${drill.name}`}>{busy ? 'Saving…' : 'Retire'}</button>
          <p className="t-body basis-full">Retiring stops new assignments. Assigned work that is still open keeps its instructions.</p>
        </div>
      ) : (
        <form className="space-y-[var(--s3)]" aria-label={`${mode === 'edit' ? 'Edit' : 'Propose a change'} form: ${drill.name}`} onSubmit={(event) => { event.preventDefault(); void save(); }}>
          <div className="field">
            <label htmlFor={fieldId('name')} className="t-label">Name</label>
            <input id={fieldId('name')} value={name} onChange={(e) => setName(e.target.value)} className="input input--kiosk" />
          </div>
          <div className="field">
            <label htmlFor={fieldId('category')} className="t-label">Category</label>
            <input id={fieldId('category')} value={category} onChange={(e) => setCategory(e.target.value)} className="input input--kiosk" />
          </div>
          <div className="field">
            <label htmlFor={fieldId('focus')} className="t-label">What it is for</label>
            <textarea id={fieldId('focus')} value={focus} onChange={(e) => setFocus(e.target.value)} rows={2} className="textarea input--kiosk" />
          </div>
          <div className="field">
            <label htmlFor={fieldId('cues')} className="t-label">Coaching cues, one per line</label>
            <textarea id={fieldId('cues')} value={cueText} onChange={(e) => setCueText(e.target.value)} rows={4} className="textarea input--kiosk font-mono" />
          </div>
          <div className="field">
            <label htmlFor={fieldId('difficulty')} className="t-label">Difficulty</label>
            <select id={fieldId('difficulty')} value={difficulty} onChange={(e) => setDifficulty(e.target.value)} className="select input--kiosk">
              {DIFFICULTIES.map((level) => <option key={level} value={level}>{level}</option>)}
            </select>
          </div>
          {mode === 'propose' && (
            <div className="field">
              <label htmlFor={fieldId('rationale')} className="t-label">Why this change</label>
              <textarea id={fieldId('rationale')} value={rationale} onChange={(e) => setRationale(e.target.value)} rows={2} className="textarea input--kiosk" />
            </div>
          )}
          <div className="flex flex-wrap gap-[var(--s3)]">
            <button type="submit" className="btn btn--secondary" disabled={busy}>{busy ? 'Saving…' : mode === 'edit' ? 'Save' : 'Send proposal'}</button>
            <button type="button" className="btn btn--ghost" disabled={busy} onClick={() => { returnFocus(); setMode(null); }}>Cancel</button>
          </div>
        </form>
      )}
      {error && <p role="alert" className="t-body mt-[var(--s3)] font-semibold text-[color:var(--bone-100)]"><span aria-hidden="true">▲</span> <span>{error}</span></p>}
      {notice && <p role="status" className="t-body mt-[var(--s3)]">{notice}</p>}
    </div>
  );
}

// `look` is how the page is drawn and nothing else (components/look/roomLook.ts):
// every read, action, refusal and focus move below is the same in both.
function CoachDrillLibrary({ look }: { look: RoomLook }) {
  const [drills, setDrills] = useState<Drill[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [referenceDrills, setReferenceDrills] = useState<ReferenceDrill[]>([]);
  const [referenceLoading, setReferenceLoading] = useState(true);
  const [referenceLoadError, setReferenceLoadError] = useState('');

  const [name, setName] = useState('');
  const [category, setCategory] = useState('');
  const [focus, setFocus] = useState('');
  const [cues, setCues] = useState('');
  // F-068: the reference drill whose restore was refused for want of a cue,
  // and the cue text the coach is typing for it.
  const [restoreCueNeededFor, setRestoreCueNeededFor] = useState('');
  const [restoreCues, setRestoreCues] = useState('');
  const [difficulty, setDifficulty] = useState<string>('beginner');

  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [formError, setFormError] = useState('');
  const [saved, setSaved] = useState('');

  // Promotion -- OD-2026-09-16-001. Held per reference drill so one card's
  // in-flight state cannot disable the others, and mirrored in a ref because a
  // second click lands before React has re-rendered the disabled button and a
  // duplicate promotion is the thing the unique index exists to refuse.
  const [promotingReferenceId, setPromotingReferenceId] = useState('');
  const promotingRef = useRef(false);
  const [promoteError, setPromoteError] = useState('');
  // Where each reference drill stands in this gym, keyed by reference drill id
  // (W-D4C). Derived by the SERVER from durable rows and sent with the list, so
  // it can never disagree with them -- it replaced a client census that, when
  // its read failed, silently showed every drill as never adopted and offered
  // Promote on references the server would refuse.
  const [lifecycle, setLifecycle] = useState<Record<string, ReferenceLifecycle>>({});
  // This gym's floor-tested marks, keyed by reference drill id (ruling 3).
  const [floorTested, setFloorTested] = useState<Record<string, DrillFloorValidation>>({});
  const [markingFloorTestedId, setMarkingFloorTestedId] = useState('');
  const markingFloorTestedRef = useRef(false);
  const [promoteNotice, setPromoteNotice] = useState('');

  // Retire and Restore (OD-2026-09-19-001 LIFECYCLE): one in-flight change at
  // a time, mirrored in a ref for the same double-click reason as Promote.
  const [changingLifecycle, setChangingLifecycle] = useState(false);
  const changingLifecycleRef = useRef(false);
  // Withdraw (lane DRILLOUT-1, D26): the organization admin takes a catalog drill
  // out of this gym's library. It has no undo on any screen, so it asks once:
  // the drill whose confirm is showing, and whether its request is running.
  const [withdrawConfirmFor, setWithdrawConfirmFor] = useState('');
  const [withdrawing, setWithdrawing] = useState(false);
  const withdrawingRef = useRef(false);
  // The Withdraw button is replaced by its confirm: focus moves to the confirm's
  // words (not to a button, so a stray Enter withdraws nothing).
  useEffect(() => {
    if (!withdrawConfirmFor) return;
    window.requestAnimationFrame(() => document.getElementById(`withdraw-what-${withdrawConfirmFor}`)?.focus());
  }, [withdrawConfirmFor]);
  // What the alert says a failed action did (ActionOutcome, above).
  const [actionOutcome, setActionOutcome] = useState<ActionOutcome>('refused');
  // Edit (OD-2026-11-19-005, OW25-51): the reference drill whose form is open,
  // and whether its save -- the request and the re-reads after it -- is running.
  const [editingId, setEditingId] = useState('');
  const [editBusy, setEditBusy] = useState(false);
  const [gymDrillBusy, setGymDrillBusy] = useState(false);
  // A "Looks right" press that did not land: the server's words, or that its outcome is not known.
  // Shown beside the opened drill, and focused, so a coach sees it where they pressed.
  const [looksRightError, setLooksRightError] = useState('');
  const looksRightAlertRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!looksRightError) return;
    looksRightAlertRef.current?.focus({ preventScroll: true });
    looksRightAlertRef.current?.scrollIntoView?.({ block: 'center' });
  }, [looksRightError]);
  const [focusRequest, setFocusRequest] = useState<{ referenceDrillId: string } | null>(null);

  // Versions and proposals (#1471): the drill whose history is open, and the
  // proposals waiting for review. Adopt and Decline are offered to the roles
  // the review route admits; everyone here reads the same history and queue.
  const pilotSession = usePilotSession();
  const canReview = isOrganizationAdminSessionRole(pilotSession.role);
  // Reinstate is a drill edit, and the drills route's PATCH admits coaches too.
  const canReinstate = canReview || pilotSession.role === 'coach';
  // Edit is offered to the roles PATCH /api/pilot/drill-library admits: coach
  // and organization admin ('admin' is its legacy name). The route decides; a
  // role still loading (null) is offered nothing.
  const canEdit = canReview || pilotSession.role === 'coach';
  const [lineageDrillId, setLineageDrillId] = useState('');
  const [waiting, setWaiting] = useState<DrillChangeProposalListResponse['items']>([]);
  const [waitingError, setWaitingError] = useState('');

  const [search, setSearch] = useState('');
  const [filters, setFilters] = useState<Record<FilterKey, string>>(NO_FILTERS);

  // The informed decision surface (OD-2026-09-19-001). A reference drill is
  // opened in full -- instruction, safety, scaling, source and version -- and
  // Promote lives there, not on the one-line card: adoption is consequential,
  // so it happens where the coach can see what they are adopting.
  const [openReferenceId, setOpenReferenceId] = useState('');
  const [openReference, setOpenReference] = useState<DrillDetailView | null>(null);
  // The open drill's form. The page holds it, so a re-read after Adopt, Edit or "Looks right" stays in review.
  // Leaving the drill ends the review: the next one opens as the short card.
  const [reviewing, setReviewing] = useState(false);
  // The raw detail as well as the view: adoption readiness is judged on the
  // server's own fields, by the same function the promote route enforces.
  const [openReferenceDetail, setOpenReferenceDetail] = useState<DrillWithDetail | null>(null);
  const [openReferenceLoading, setOpenReferenceLoading] = useState(false);
  const [openReferenceError, setOpenReferenceError] = useState('');
  const openRequestRef = useRef(0);
  // The reference open NOW, for callbacks that outlive the render that made them.
  const openReferenceIdRef = useRef('');
  useEffect(() => {
    openReferenceIdRef.current = openReferenceId;
  }, [openReferenceId]);
  const referenceSectionRef = useRef<HTMLElement | null>(null);
  // "Safe to do at home" for the open drill (lane HOME-1): null when the gym
  // has no drill for it, so there is nothing to mark.
  const [openReferenceHomeSafe, setOpenReferenceHomeSafe] = useState<boolean | null>(null);
  const [savingHomeSafe, setSavingHomeSafe] = useState(false);
  const savingHomeSafeRef = useRef(false);
  const [homeSafeError, setHomeSafeError] = useState('');
  const openerRef = useRef('');

  // No state is set before the first await: a synchronous setState inside an
  // effect cascades a render before the request has even left.
  const load = useCallback(async () => {
    try {
      const response = await fetch(`${apiBase()}/api/pilot/drills`, {
        method: 'GET',
        credentials: 'include',
      });
      if (!response.ok) throw new Error('The drill library could not be loaded.');
      // Typed from the route's own response contract rather than restated
      // here. It was restated here, as `drills`, and the route has always sent
      // `items` -- so the library rendered empty from the day it shipped. Route
      // tests and component tests both passed; nothing covered the seam, which
      // is the only place the defect lived.
      const payload = (await response.json()) as Partial<DrillLibraryResponse>;
      if (!Array.isArray(payload.items)) throw new Error('The drill library returned an invalid response.');
      setDrills(payload.items);
      setLoadError('');
    } catch (error) {
      setDrills([]);
      setLoadError(error instanceof Error ? error.message : 'The drill library could not be loaded.');
    } finally {
      setLoading(false);
    }
  }, []);

  const loadReferenceLibrary = useCallback(async () => {
    try {
      const response = await fetch(`${apiBase()}/api/pilot/drill-library`, {
        method: 'GET',
        credentials: 'include',
      });
      if (!response.ok) throw new Error('The reference drill library could not be loaded.');
      const payload = (await response.json()) as {
        drills?: ReferenceDrill[];
        lifecycle?: Record<string, ReferenceLifecycle>;
        floor_tested?: Record<string, DrillFloorValidation>;
      };
      if (!Array.isArray(payload.drills)) throw new Error('The reference drill library returned an invalid response.');
      setReferenceDrills(payload.drills);
      setLifecycle(payload.lifecycle ?? {});
      setFloorTested(payload.floor_tested ?? {});
      setReferenceLoadError('');
      return true;
    } catch (error) {
      setReferenceDrills([]);
      // A stale map would keep offering the action from before the change the
      // coach just made; with none, the open drill says its status could not be
      // read and offers nothing.
      setLifecycle({});
      setReferenceLoadError(error instanceof Error ? error.message : 'The reference drill library could not be loaded.');
      return false;
    } finally {
      setReferenceLoading(false);
    }
  }, []);

  // Proposed first, then under review: the order the queue is worked in.
  const loadWaiting = useCallback(async () => {
    try {
      const lists = await Promise.all(['proposed', 'under_review'].map(async (state) => {
        const response = await fetch(`${apiBase()}/api/pilot/drills/proposals?review_state=${state}`, { method: 'GET', credentials: 'include' });
        if (!response.ok) throw new Error('queue');
        const payload = (await response.json()) as Partial<DrillChangeProposalListResponse>;
        if (!Array.isArray(payload.items) || payload.items.some((item) => typeof item?.proposal_id !== 'string')) {
          throw new Error('queue');
        }
        return payload.items;
      }));
      setWaiting(lists.flat());
      setWaitingError('');
    } catch {
      setWaiting([]);
      setWaitingError('The proposals waiting for review could not be loaded. This is a failure to load, not an empty queue.');
    }
  }, []);

  useEffect(() => {
    // Deferred behind an await so no state is set while the effect body runs.
    void (async () => {
      await Promise.all([load(), loadReferenceLibrary(), loadWaiting()]);
    })();
  }, [load, loadReferenceLibrary, loadWaiting]);

  // While a Promote, Retire or Restore is running -- its request, and every
  // re-read after it -- the coach stays on the drill it is for and starts
  // nothing else: Back, every control that opens a drill and the drill's own
  // actions are disabled. Its notice, its alert, its re-read detail and its
  // focus move all describe THAT action on THAT drill, so none of them may
  // land on another drill or be mixed up with a second action.
  const actionInFlight = promotingReferenceId !== '' || changingLifecycle || markingFloorTestedId !== '' || editBusy || savingHomeSafe || gymDrillBusy || withdrawing;
  // While the Edit form is open, Cancel is its one way out: Back and every
  // control that opens a drill would close it and drop what the coach typed.
  const leavingLocked = actionInFlight || editingId !== '';

  // Name search and the durable filters, applied to the list the server sent.
  const searchTerm = search.trim().toLowerCase();
  const matchesSearch = (drill: ReferenceDrill, specs: FilterSpec[] = FILTERS) => {
    if (searchTerm && !drill.name.toLowerCase().includes(searchTerm)) return false;
    return specs.every((spec) => !filters[spec.key] || spec.valueOf(drill, lifecycle[drill.drill_id]) === filters[spec.key]);
  };
  const visibleReferenceDrills = referenceDrills.filter((drill) => matchesSearch(drill));
  const filtering = searchTerm !== '' || FILTERS.some((spec) => filters[spec.key] !== '');
  // Options are the values actually present, so a filter never offers a choice
  // that can only return nothing -- except the one already chosen. An action can
  // empty the chosen state (restoring the only retired drill); the select must
  // go on showing that choice, which is still what narrows the list, rather
  // than fall back to "Any" while the list stays narrowed.
  const filterOptions = (spec: FilterSpec) =>
    [...new Set([
      ...referenceDrills.map((drill) => spec.valueOf(drill, lifecycle[drill.drill_id])),
      filters[spec.key],
    ].filter(Boolean))].sort();

  // The new look keeps the search, the drawers and the filters in reach while a
  // drill is open (the old one hides them). Using one puts that drill back first,
  // or the cards it asks for would be laid out behind the drill.
  function usingCabinet() {
    if (openReferenceId) putDrillBack();
  }
  const filterFields = (specs: FilterSpec[]) => specs.map((spec) => (
    <div key={spec.key} className="field">
      <label htmlFor={`reference-filter-${spec.key}`} className="t-label">{spec.label}</label>
      <select
        id={`reference-filter-${spec.key}`}
        value={filters[spec.key]}
        onChange={(event) => {
          usingCabinet();
          setFilters((prev) => ({ ...prev, [spec.key]: event.target.value }));
        }}
        className="select input--kiosk"
      >
        <option value="">Any</option>
        {filterOptions(spec).map((value) => (
          <option key={value} value={value}>{spec.labelOf(value)}</option>
        ))}
      </select>
    </div>
  ));
  function clearFilters() {
    setSearch('');
    setFilters(NO_FILTERS);
    document.getElementById('reference-search')?.focus();
  }

  // Reading only: the coach detail endpoint is a GET. A request counter keeps a
  // slow answer for a drill the coach has already left from landing on the one
  // they opened next.
  async function openReferenceDrill(referenceDrillId: string, openerId: string) {
    const request = openRequestRef.current + 1;
    openRequestRef.current = request;
    openerRef.current = openerId;
    setPromoteNotice('');
    setWithdrawConfirmFor('');
    setLooksRightError('');
    setRestoreCueNeededFor('');
    setRestoreCues('');
    setEditingId('');
    setOpenReferenceId(referenceDrillId);
    setOpenReference(null);
    setOpenReferenceDetail(null);
    setOpenReferenceHomeSafe(null);
    setHomeSafeError('');
    setOpenReferenceError('');
    setOpenReferenceLoading(true);
    setPromoteError('');
    // The detail renders in the reference section; an operational card far
    // below it opens it too, so bring the coach to where it appears.
    referenceSectionRef.current?.scrollIntoView?.({ block: 'start' });
    try {
      const response = await fetch(
        `${apiBase()}/api/pilot/drill-library?drill_id=${encodeURIComponent(referenceDrillId)}`,
        { method: 'GET', credentials: 'include' },
      );
      // 404 is an answer, not a failure: the drill is not in this gym's library.
      if (response.status === 404) throw new Error(REFERENCE_NOT_FOUND);
      if (!response.ok) throw new Error('This reference drill could not be loaded.');
      const payload = (await response.json()) as {
        drill?: DrillWithDetail;
        lifecycle?: ReferenceLifecycle | null;
        floor_tested?: DrillFloorValidation | null;
        home_safe?: boolean | null;
        grounding_evidence?: GroundingEvidence[];
      };
      if (!payload.drill) throw new Error('This reference drill could not be loaded.');
      if (openRequestRef.current !== request) return;
      setOpenReference(fromCoachDrillDetail(payload.drill, payload.grounding_evidence ?? null));
      setOpenReferenceDetail(payload.drill);
      setOpenReferenceHomeSafe(typeof payload.home_safe === 'boolean' ? payload.home_safe : null);
      // The detail's own lifecycle is read with the drill, so it is fresher
      // than the list's; it replaces this drill's entry. Same for the mark.
      const fresh = payload.lifecycle;
      if (fresh) {
        setLifecycle((prev) => ({ ...prev, [referenceDrillId]: fresh }));
      }
      if (payload.floor_tested !== undefined) {
        const mark = payload.floor_tested;
        setFloorTested((prev) => {
          const next = { ...prev };
          if (mark) next[referenceDrillId] = mark; else delete next[referenceDrillId];
          return next;
        });
      }
    } catch (error) {
      if (openRequestRef.current !== request) return;
      setOpenReferenceError(error instanceof Error ? error.message : 'This reference drill could not be loaded.');
    } finally {
      if (openRequestRef.current === request) setOpenReferenceLoading(false);
    }
  }

  function putDrillBack() {
    openRequestRef.current += 1;
    // A notice ("Retired. It can no longer...") speaks of the drill being
    // left; above the library it would name no drill at all.
    setPromoteNotice('');
    setWithdrawConfirmFor('');
    setRestoreCueNeededFor('');
    setRestoreCues('');
    setEditingId('');
    setReviewing(false);
    setOpenReferenceId('');
    setOpenReference(null);
    setOpenReferenceDetail(null);
    setOpenReferenceHomeSafe(null);
    setHomeSafeError('');
    setOpenReferenceError('');
    setOpenReferenceLoading(false);
    setPromoteError('');
  }

  // Back returns focus -- and the page -- to the control that opened the
  // drill, including an operational card far below the reference grid.
  function closeReferenceDrill() {
    putDrillBack();
    const openerId = openerRef.current;
    if (openerId && typeof window !== 'undefined') {
      window.requestAnimationFrame(() => {
        // The card that opened it can be gone by now -- filtered out by the
        // state an action just changed, or retired off the operational list --
        // and then the search box, at the head of the list, takes focus rather
        // than the page body; if the library itself failed to load, so there is
        // no search box either, the section's heading does.
        const opener = document.getElementById(openerId)
          ?? document.getElementById('reference-search')
          ?? document.getElementById('reference-library-heading');
        opener?.scrollIntoView?.({ block: 'center' });
        opener?.focus();
      });
    }
  }

  // A LINK THAT NAMES ONE DRILL OPENS IT (lane AS-11, app scrub CF-23; Q6 = A).
  // The Cue Library's drill names link here with ?drill_id=<reference drill
  // id>. A drill id names gym content, not a person, so it may sit in the
  // address, and the address can be bookmarked. Read once per mount, after the
  // library's first read has answered (either way): a list read that failed
  // after the drill's own read would clear the status the drill was read with.
  // Next writes the new address before the arriving page's effects run
  // (HistoryUpdater's insertion effect, next/dist/client/components/
  // app-router.js), so a link from another page is read here. A second
  // ?drill_id= while this page stays mounted is not read. The drill opens
  // through openReferenceDrill, whose read answers a drill this gym's library
  // does not hold with REFERENCE_NOT_FOUND. Back returns to the drill's card,
  // or to the search box when the card is not shown; the address keeps the id,
  // so a reload opens the drill again.
  const arrivalDrillReadRef = useRef(false);
  useEffect(() => {
    if (referenceLoading || arrivalDrillReadRef.current) return;
    arrivalDrillReadRef.current = true;
    const drillId = new URLSearchParams(window.location.search).get('drill_id')?.trim() ?? '';
    if (!drillId) return;
    // Deferred behind an await so no state is set while the effect body runs.
    void (async () => {
      await Promise.resolve();
      await openReferenceDrill(drillId, `view-reference-${drillId}`);
    })();
  }, [referenceLoading]);

  // After an action, succeeded or failed: focus goes to the drill's lifecycle
  // control, re-rendered under the same id with its new label -- or, when the
  // new state offers no action, to the drill's heading, so it never falls to
  // the page body. Requested in the same render as the action's end, so the
  // control is enabled again by the time the effect runs, then moved on the
  // next frame -- but only from where the action left it (the page body, once
  // the button it was on was disabled or removed, or somewhere in this drill).
  // Focus the coach moved elsewhere while it saved -- into the Add a drill
  // form, say -- stays there.
  function focusLifecycleControl(referenceDrillId: string) {
    setFocusRequest({ referenceDrillId });
  }
  useEffect(() => {
    if (!focusRequest) return;
    const id = focusRequest.referenceDrillId;
    window.requestAnimationFrame(() => {
      const heading = document.getElementById(`drill-detail-${id}`);
      const drill = heading?.closest('article');
      const current = document.activeElement;
      if (current && current !== document.body && !drill?.contains(current)) return;
      (document.getElementById(`lifecycle-${id}`) ?? document.getElementById(`floor-tested-${id}`) ?? heading)?.focus();
    });
  }, [focusRequest]);

  // The open drill's own detail, read again after a refusal the page may have
  // been out of date for: whether its reference is still in the library, and
  // what it lacks to be adopted, come from the detail, not the list. Only for
  // the drill that was open when the action STARTED (`openRequest`, the open
  // counter captured then) and is open still -- navigation is disabled while
  // the action runs, and this holds even if it were not. A failed read keeps
  // what is shown.
  async function rereadOpenDetail(referenceDrillId: string, openRequest: number) {
    if (openRequestRef.current !== openRequest) return;
    const request = openRequest;
    try {
      const response = await fetch(
        `${apiBase()}/api/pilot/drill-library?drill_id=${encodeURIComponent(referenceDrillId)}`,
        { method: 'GET', credentials: 'include' },
      );
      if (!response.ok) return;
      const payload = (await response.json()) as {
        drill?: DrillWithDetail;
        lifecycle?: ReferenceLifecycle | null;
        floor_tested?: DrillFloorValidation | null;
        home_safe?: boolean | null;
        grounding_evidence?: GroundingEvidence[];
      };
      if (!payload.drill || openRequestRef.current !== request) return;
      setOpenReference(fromCoachDrillDetail(payload.drill, payload.grounding_evidence ?? null));
      setOpenReferenceDetail(payload.drill);
      setOpenReferenceHomeSafe(typeof payload.home_safe === 'boolean' ? payload.home_safe : null);
      const fresh = payload.lifecycle;
      if (fresh) {
        setLifecycle((prev) => ({ ...prev, [referenceDrillId]: fresh }));
      }
      if (payload.floor_tested) {
        const mark = payload.floor_tested;
        setFloorTested((prev) => ({ ...prev, [referenceDrillId]: mark }));
      }
    } catch {
      // Keep what is shown; the list's status was already read again.
    }
  }

  // After a failed action: re-read what it may have left out of date (both
  // lists, then the open drill's detail) and say what is then known. A plain
  // refusal left the page current, so nothing is read. The alert is shown only
  // after this settles, so it never describes a re-read still in flight.
  async function afterFailedAction(status: number | null, referenceDrillId: string, openRequest: number): Promise<ActionOutcome> {
    const unknown = status === null || status >= 500;
    if (!unknown && status !== 409) return 'refused';
    const [, libraryRead] = await Promise.all([load(), loadReferenceLibrary()]);
    if (libraryRead) await rereadOpenDetail(referenceDrillId, openRequest);
    if (unknown) return libraryRead ? 'unknown' : 'unknown_unread';
    return libraryRead ? 'reread' : 'reread_failed';
  }

  async function promoteReference(referenceDrillId: string) {
    if (promotingRef.current || changingLifecycleRef.current || markingFloorTestedRef.current) return;

    promotingRef.current = true;
    const openRequest = openRequestRef.current;
    setPromotingReferenceId(referenceDrillId);
    setPromoteError('');
    setPromoteNotice('');
    setActionOutcome('refused');

    let status: number | null = null;
    try {
      const response = await fetch(`${apiBase()}/api/pilot/drills/promote`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reference_drill_id: referenceDrillId }),
      });
      status = response.status;

      const payload = (await response.json().catch(() => ({}))) as { error?: string; missing?: string[]; updated_from_drill_id?: string };
      if (!response.ok) {
        const missing = Array.isArray(payload.missing) && payload.missing.length > 0 ? ` ${payload.missing.join(' ')}` : '';
        throw new Error(`${payload.error || 'The drill could not be promoted.'}${missing}`);
      }

      // Reload rather than patching local state: the server decides what this
      // gym has adopted, and the lifecycle shown should be its answer, not this
      // component's optimism.
      await Promise.all([load(), loadReferenceLibrary()]);
      // The open drill's detail too: after an adoption or an update in place it
      // carries the gym's home-safe mark (lane HOME-1), which the unadopted
      // detail read as null, so the coach can see and clear it right here.
      await rereadOpenDetail(referenceDrillId, openRequest);
      // The route says which it did: updated the gym's drill in place, or adopted a new one.
      setPromoteNotice(payload.updated_from_drill_id
        ? "Updated. The gym's drill now runs this version; its earlier versions are kept in its history."
        : 'Promoted. It is now an operational drill: coaches can assign it, and athletes in this gym can read it in Learn.');
    } catch (error) {
      const outcome = await afterFailedAction(status, referenceDrillId, openRequest);
      setActionOutcome(outcome);
      setPromoteError(error instanceof Error ? error.message : 'The drill could not be promoted.');
    } finally {
      promotingRef.current = false;
      setPromotingReferenceId('');
      focusLifecycleControl(referenceDrillId);
    }
  }

  // After the Edit form's save. The server wrote the next version (or nothing):
  // the library is read again -- a drill this gym runs now shows its newer
  // version -- and the new version opens, read from the server, not from the
  // form. Busy stays on through both reads, as for every other action here.
  async function afterEditSaved(outcome: DrillEditOutcome) {
    setEditingId('');
    if (!outcome.changed) {
      setEditBusy(false);
      setPromoteNotice('Nothing changed. No new version was written.');
      return;
    }
    try {
      await loadReferenceLibrary();
      await openReferenceDrill(outcome.drillId, openerRef.current);
      setPromoteNotice(`Saved as version ${outcome.version}.`);
    } finally {
      setEditBusy(false);
    }
  }

  // After a failed save: the same re-reads every other action here makes
  // (afterFailedAction). A 409 or an unknown outcome may mean this page is out
  // of date -- another version, or this save, may have landed -- so the lists
  // and the open drill are read again; a plain refusal reads nothing.
  async function afterEditFailed(status: number | null) {
    try {
      await afterFailedAction(status, openReferenceId, openRequestRef.current);
    } finally {
      setEditBusy(false);
    }
  }

  // "LOOKS RIGHT" (OW25-55; lane ED-UI PR4): the server writes the next version; as after a save, it opens from the server.
  async function pressLooksRight(target: string) {
    const detail = openReferenceDetail;
    if (!detail || actionInFlight) return;
    setEditBusy(true);
    setPromoteNotice('');
    setPromoteError('');
    setLooksRightError('');
    let status: number | null = null;
    try {
      const response = await fetch(`${apiBase()}/api/pilot/drill-library`, {
        method: 'PATCH',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ drill_id: detail.drill_id, looks_right: target }),
      });
      status = response.status;
      const payload = (await response.json().catch(() => ({}))) as { error?: string; changed?: boolean; drill_id?: unknown; version?: unknown };
      if (!response.ok) throw new Error(payload.error || LOOKS_RIGHT_FAILED);
      if (payload.changed !== true || typeof payload.drill_id !== 'string' || typeof payload.version !== 'number') {
        // A 2xx that does not say what it wrote: what happened is not known.
        status = null;
        throw new Error(LOOKS_RIGHT_UNKNOWN);
      }
      await loadReferenceLibrary();
      await openReferenceDrill(payload.drill_id, openerRef.current);
      setPromoteNotice(`Recorded as looks right. Saved as version ${payload.version}.`);
      setEditBusy(false);
    } catch (failure) {
      const unknown = status === null || status >= 500;
      setLooksRightError(unknown ? LOOKS_RIGHT_UNKNOWN : (failure instanceof Error && failure.message) || LOOKS_RIGHT_FAILED);
      await afterEditFailed(status);
    }
  }

  // Mark a draft reference drill floor-tested for this gym (OD-2026-10-06-026
  // ruling 3). The server records who and when; the library and the open
  // detail are then read again so the mark shown is the server's answer.
  async function markFloorTested(referenceDrillId: string) {
    if (markingFloorTestedRef.current || promotingRef.current || changingLifecycleRef.current) return;
    markingFloorTestedRef.current = true;
    const openRequest = openRequestRef.current;
    setMarkingFloorTestedId(referenceDrillId);
    setPromoteError('');
    setPromoteNotice('');
    setActionOutcome('refused');

    let status: number | null = null;
    try {
      const response = await fetch(`${apiBase()}/api/pilot/drills/floor-tested`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reference_drill_id: referenceDrillId }),
      });
      status = response.status;
      const payload = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) {
        throw new Error(payload.error || 'The drill could not be marked floor-tested.');
      }
      await loadReferenceLibrary();
      await rereadOpenDetail(referenceDrillId, openRequest);
      setPromoteNotice('Marked floor-tested for this gym.');
    } catch (error) {
      // Same as a failed Promote: the mark may have landed before the answer
      // was lost (the write and its audit are separate steps), so read again
      // and say what is then known rather than "nothing changed".
      const outcome = await afterFailedAction(status, referenceDrillId, openRequest);
      setActionOutcome(outcome);
      setPromoteError(error instanceof Error ? error.message : 'The drill could not be marked floor-tested.');
    } finally {
      markingFloorTestedRef.current = false;
      setMarkingFloorTestedId('');
      focusLifecycleControl(referenceDrillId);
    }
  }

  // Retire or Restore the gym's adoption of a reference drill -- always the SAME
  // operational identity (the adopted lineage's newest version), through the
  // drills route's PATCH, whose restore guard the server enforces for every
  // caller. Nothing is created: promoting again after a retirement is refused.
  async function changeLifecycle(referenceDrillId: string, operationalDrillId: string, active: boolean) {
    if (changingLifecycleRef.current || promotingRef.current || markingFloorTestedRef.current) return;
    // Cues typed after a restore was refused for want of one go in with the
    // retry (F-068); sent only with a restore, and only when there are some.
    const restoreCueList = active && restoreCueNeededFor === referenceDrillId
      ? restoreCues.split('\n').map((cue) => cue.trim()).filter(Boolean)
      : [];
    changingLifecycleRef.current = true;
    const openRequest = openRequestRef.current;
    setChangingLifecycle(true);
    setPromoteError('');
    setPromoteNotice('');
    setActionOutcome('refused');
    // Whether Restore will be possible afterwards: not when the reference itself
    // has been withdrawn, so the notice must not promise it then.
    const restorable = openReferenceDetail?.active !== false;
    let status: number | null = null;
    try {
      const response = await fetch(`${apiBase()}/api/pilot/drills`, {
        method: 'PATCH',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(restoreCueList.length > 0
          ? { drill_id: operationalDrillId, active, cues: restoreCueList }
          : { drill_id: operationalDrillId, active }),
      });
      status = response.status;
      const payload = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) {
        if (active && typeof payload.error === 'string' && payload.error.includes('Add a cue first')) {
          setRestoreCueNeededFor(referenceDrillId);
        }
        throw new Error(payload.error || (active ? 'The drill could not be restored.' : 'The drill could not be retired.'));
      }
      setRestoreCueNeededFor('');
      setRestoreCues('');
      await Promise.all([load(), loadReferenceLibrary()]);
      setPromoteNotice(active
        ? 'Restored. It is operational again: coaches can assign it, and athletes in this gym can read it in Learn.'
        : restorable
          ? 'Retired. It can no longer be newly assigned, and athletes no longer find it in Learn. Assigned work that is still open keeps its instructions. Restore brings the same drill back.'
          : 'Retired. It can no longer be newly assigned. Its reference has been withdrawn, so it cannot be restored.');
    } catch (error) {
      const outcome = await afterFailedAction(status, referenceDrillId, openRequest);
      setActionOutcome(outcome);
      setPromoteError(error instanceof Error ? error.message : 'The drill could not be changed.');
    } finally {
      changingLifecycleRef.current = false;
      setChangingLifecycle(false);
      focusLifecycleControl(referenceDrillId);
    }
  }

  // Withdraws the catalog drill from this gym's library (lane DRILLOUT-1, D26):
  // POST /api/pilot/drill-library/withdraw, which admits organization admins
  // only and refuses it while the gym runs the drill. Nothing is deleted; the
  // lists and the open drill are read again so the page shows the server's
  // answer, as after Retire.
  async function withdrawReference(referenceDrillId: string) {
    if (withdrawingRef.current || promotingRef.current || changingLifecycleRef.current || markingFloorTestedRef.current) return;
    withdrawingRef.current = true;
    const openRequest = openRequestRef.current;
    setWithdrawing(true);
    setPromoteError('');
    setPromoteNotice('');
    setActionOutcome('refused');
    let status: number | null = null;
    try {
      const response = await fetch(`${apiBase()}/api/pilot/drill-library/withdraw`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ drill_id: referenceDrillId }),
      });
      status = response.status;
      const payload = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) {
        throw new Error(payload.error || 'The drill could not be withdrawn.');
      }
      setWithdrawConfirmFor('');
      await Promise.all([load(), loadReferenceLibrary()]);
      await rereadOpenDetail(referenceDrillId, openRequest);
      setPromoteNotice('Withdrawn. It has left this gym\'s library, and athletes can no longer open its instructions. Issued and completed work keep their record.');
    } catch (error) {
      setWithdrawConfirmFor('');
      const outcome = await afterFailedAction(status, referenceDrillId, openRequest);
      setActionOutcome(outcome);
      setPromoteError(error instanceof Error ? error.message : 'The drill could not be withdrawn.');
    } finally {
      withdrawingRef.current = false;
      setWithdrawing(false);
      focusLifecycleControl(referenceDrillId);
    }
  }

  // Marks or clears "safe to do at home" on the gym's drill (lane HOME-1). It
  // changes no other state on this page, so nothing is re-read after it; while
  // it saves, the other actions wait (actionInFlight), so its answer always
  // lands on the drill it was sent for.
  async function changeHomeSafe(referenceDrillId: string, operationalDrillId: string, homeSafe: boolean) {
    if (savingHomeSafeRef.current) return;
    savingHomeSafeRef.current = true;
    const openRequest = openRequestRef.current;
    setSavingHomeSafe(true);
    setHomeSafeError('');
    try {
      const response = await fetch(`${apiBase()}/api/pilot/drills`, {
        method: 'PATCH',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ drill_id: operationalDrillId, home_safe: homeSafe }),
      });
      const payload = (await response.json().catch(() => ({}))) as { home_safe?: unknown; error?: string };
      if (!response.ok || typeof payload.home_safe !== 'boolean') {
        throw new Error(payload.error || 'The home list could not be changed.');
      }
      if (openRequestRef.current === openRequest) setOpenReferenceHomeSafe(payload.home_safe);
    } catch (error) {
      if (openRequestRef.current === openRequest) {
        setHomeSafeError(error instanceof Error ? error.message : 'The home list could not be changed.');
      }
    } finally {
      savingHomeSafeRef.current = false;
      setSavingHomeSafe(false);
      // The button disabled itself while saving, which drops keyboard focus;
      // it is back, under the same id, once enabled again.
      window.requestAnimationFrame(() => {
        const control = document.getElementById(`home-safe-${referenceDrillId}`);
        if (document.activeElement === document.body) control?.focus();
      });
    }
  }

  async function createDrill() {
    // Held in a ref as well as state: a second click lands before React has
    // re-rendered the disabled button, and a duplicate drill is a duplicate
    // anchor that splits a lesson across two names.
    if (savingRef.current) return;

    if (!name.trim() || !category.trim() || !focus.trim()) {
      setFormError('A drill needs a name, a category, and what it is for.');
      return;
    }

    savingRef.current = true;
    setSaving(true);
    setFormError('');
    setSaved('');

    try {
      const response = await fetch(`${apiBase()}/api/pilot/drills`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: name.trim(),
          category: category.trim(),
          focus: focus.trim(),
          difficulty,
          cues: cues.split('\n').map((cue) => cue.trim()).filter(Boolean),
        }),
      });

      const payload = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) {
        throw new Error(payload.error || 'The drill could not be saved.');
      }

      setSaved(`"${name.trim()}" is in the library.`);
      setName('');
      setCategory('');
      setFocus('');
      setCues('');
      setDifficulty('beginner');
      await load();
    } catch (error) {
      setFormError(error instanceof Error ? error.message : 'The drill could not be saved.');
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  // THE PARTS BOTH LOOKS DRAW. One copy of each: a control, a refusal or a state
  // added to one of these is on the page in either look.
  const addADrill = (
        <section className="mat-leather mt-[var(--s6)] rounded-[var(--r-lg)] p-[var(--s5)]">
          <h2 className="t-command text-[length:var(--t-lg)]">Add a drill</h2>

          <div className="mt-[var(--s4)] grid gap-[var(--s4)] md:grid-cols-2">
            <div className="field">
              <label htmlFor="drill-name" className="t-label">Name</label>
              <input
                id="drill-name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                className="input input--kiosk"
                placeholder="Straight jab retraction"
              />
            </div>
            <div className="field">
              <label htmlFor="drill-category" className="t-label">Category</label>
              <input
                id="drill-category"
                value={category}
                onChange={(event) => setCategory(event.target.value)}
                className="input input--kiosk"
                placeholder="Striking"
              />
            </div>
          </div>

          <div className="field mt-[var(--s4)]">
            <label htmlFor="drill-focus" className="t-label">What it is for</label>
            <textarea
              id="drill-focus"
              value={focus}
              onChange={(event) => setFocus(event.target.value)}
              rows={2}
              className="textarea input--kiosk"
              placeholder="Quick fist return to protect the chin after the jab."
            />
          </div>

          <div className="mt-[var(--s4)] grid gap-[var(--s4)] md:grid-cols-2">
            <div className="field">
              <label htmlFor="drill-cues" className="t-label">
                Coaching cues, one per line
              </label>
              <textarea
                id="drill-cues"
                value={cues}
                onChange={(event) => setCues(event.target.value)}
                rows={4}
                className="textarea input--kiosk font-mono"
                placeholder={'Elbow tucked\nShoulder covers chin\nSnap the fist back'}
              />
            </div>
            <div className="field">
              <label htmlFor="drill-difficulty" className="t-label">Difficulty</label>
              <select
                id="drill-difficulty"
                value={difficulty}
                onChange={(event) => setDifficulty(event.target.value)}
                className="select input--kiosk"
              >
                {DIFFICULTIES.map((level) => (
                  <option key={level} value={level}>{level}</option>
                ))}
              </select>
            </div>
          </div>

          {formError && (
            <p role="alert" className="mt-[var(--s4)] rounded-[var(--r-md)] border-2 border-[color:var(--brass-300)] bg-[rgba(0,0,0,.28)] px-[var(--s3)] py-[var(--s3)] text-[length:var(--t-md)] font-semibold text-[color:var(--bone-100)]">
              <span aria-hidden="true">▲</span> <span>{formError}</span>
            </p>
          )}
          {saved && (
            <p className="mt-[var(--s4)] rounded-[var(--r-md)] border-2 border-[var(--cleared)] bg-[rgba(0,0,0,.28)] px-[var(--s3)] py-[var(--s3)] text-[length:var(--t-md)] font-semibold text-[var(--cleared-ink)]">
              ✓ {saved}
            </p>
          )}

          <button
            type="button"
            onClick={() => void createDrill()}
            disabled={saving}
            className="btn mt-[var(--s5)] disabled:cursor-not-allowed disabled:opacity-60"
          >
            {saving ? 'Saving…' : 'Add drill'}
          </button>
        </section>
  );

  const libraryNews = (
        <>
          {promoteNotice && (
            <p role="status" className="t-body mt-[var(--s3)] text-[color:var(--bone-200)]">{promoteNotice}</p>
          )}

          {promoteError && (
            <div role="alert" className="mt-[var(--s3)] rounded-[var(--r-md)] border-2 border-[color:var(--brass-300)] bg-[rgba(0,0,0,.28)] p-[var(--s4)]">
              <p className="text-[length:var(--t-md)] font-semibold text-[color:var(--bone-100)]"><span aria-hidden="true">▲</span> <span>{promoteError}</span></p>
              <p className="t-body mt-[var(--s2)] text-[color:var(--bone-300)]">
                {OUTCOME_EXPLANATIONS[actionOutcome]}
              </p>
            </div>
          )}

          {referenceLoading && <p className="t-body mt-[var(--s3)] text-[color:var(--bone-300)]">Loading reference drills...</p>}

          {!referenceLoading && referenceLoadError && (
            <div className="mt-[var(--s3)] rounded-[var(--r-md)] border-2 border-[color:var(--brass-300)] bg-[rgba(0,0,0,.28)] p-[var(--s4)]">
              <p className="text-[length:var(--t-md)] font-semibold text-[color:var(--bone-100)]"><span aria-hidden="true">▲</span> <span>{referenceLoadError}</span></p>
              <p className="t-body mt-[var(--s2)] text-[color:var(--bone-300)]">
                This is a failure to load, not an empty reference library.
              </p>
            </div>
          )}

          {!referenceLoading && !referenceLoadError && referenceDrills.length === 0 && (
            <p className="t-body mt-[var(--s3)] text-[color:var(--bone-300)]">No reference drills are available.</p>
          )}
        </>
  );

  // In the new look the opened card carries the news, beside the button that made
  // it. It has no card while the drill is loading, failed to load or is being edited.
  // The short card has no review controls, so the news shows above it instead.
  const newsOnCard = look === 'new' && reviewing && !openReferenceLoading && openReference !== null
    && (editingId !== openReference.id || !openReferenceDetail);

  // LEVEL 2: the opened reference drill, with Promote on it.
  const openedDrill = openReferenceId && (
            <div className="mt-[var(--s4)] space-y-[var(--s4)]">
              <button type="button" onClick={closeReferenceDrill} disabled={leavingLocked} className="btn btn--ghost">
                Back to the reference library
              </button>
              {looksRightError && (
                // Promote's error box, on solid leather: its own ground wherever the page scrolls it (a phone's backdrop poster).
                <div ref={looksRightAlertRef} tabIndex={-1} role="alert" className="rounded-[var(--r-md)] border-2 border-[color:var(--brass-300)] bg-[color:var(--hide-900)] p-[var(--s4)]">
                  <p className="text-[length:var(--t-md)] font-semibold text-[color:var(--bone-100)]"><span aria-hidden="true">▲</span> <span>{looksRightError}</span></p>
                </div>
              )}
              {/* In review it shows beside its button; that button is not on the short card. */}
              {homeSafeError && !reviewing && (
                <p role="alert" className="t-body text-[color:var(--restricted-ink)]">{homeSafeError}</p>
              )}
              {openReferenceLoading && <p className="t-body text-[color:var(--bone-300)]">Loading the drill...</p>}
              {!openReferenceLoading && openReferenceError && (
                <p className="t-body text-[color:var(--bone-300)]">
                  {openReferenceError}
                  {openReferenceError !== REFERENCE_NOT_FOUND ? ' This is a failure to load, not a missing drill.' : ''}
                </p>
              )}
              {!openReferenceLoading && openReference && openReferenceDetail && editingId === openReference.id && (
                <DrillEditForm
                  key={openReferenceDetail.drill_id}
                  drill={openReferenceDetail}
                  onCancel={() => setEditingId('')}
                  onSaved={(outcome) => void afterEditSaved(outcome)}
                  onSaving={() => setEditBusy(true)}
                  onFailed={(status) => void afterEditFailed(status)}
                  busy={editBusy}
                />
              )}
              {!openReferenceLoading && openReference && (editingId !== openReference.id || !openReferenceDetail) && (
                <DrillDetail
                  view={openReference}
                  audience="coach"
                  focusOnMount
                  review={{
                    open: reviewing,
                    onChange: (open) => {
                      setReviewing(open);
                      // A half-made choice does not wait behind the short card.
                      if (!open) setWithdrawConfirmFor('');
                    },
                  }}
                  // Where the drill stands in this gym, when it is not simply available. In review, ReferenceActions says it.
                  actions={!reviewing && lifecycle[openReference.id]?.state !== 'available' ? (
                    <p className="t-label text-[color:var(--bone-300)]">
                      {lifecycle[openReference.id] ? LIFECYCLE_LABELS[lifecycle[openReference.id].state] : LIFECYCLE_NOT_READ}
                    </p>
                  ) : undefined}
                  looksRight={canEdit && openReferenceDetail && openReferenceDetail.superseded_at === null
                    ? (target, label, describedBy) => (
                      // "Looks right" (OW25-55; Q7 = A), named for its field; the page owns the action, the detail places it.
                      <button type="button" className="btn btn--secondary ml-[var(--s2)]" aria-label={`Looks right: ${label}`}
                        aria-describedby={describedBy} onClick={() => void pressLooksRight(target)} disabled={actionInFlight}>
                        Looks right
                      </button>
                    )
                    : undefined}
                  reviewActions={(
                    <>
                      {/* Only the current version: the route refuses any other
                          (DRILL_VERSION_STALE), and an older one already says it
                          is superseded. */}
                      {canEdit && openReferenceDetail && openReferenceDetail.superseded_at === null && (
                        <button
                          type="button"
                          id={`edit-drill-${openReference.id}`}
                          onClick={() => {
                            setPromoteNotice('');
                            setPromoteError('');
                            setLooksRightError('');
                            setEditingId(openReference.id);
                          }}
                          disabled={actionInFlight}
                          className="btn btn--ghost"
                          aria-label={`Edit: ${openReference.name}`}
                        >
                          Edit
                        </button>
                      )}
                      <ReferenceActions
                        referenceDrillId={openReference.id}
                        name={openReference.name}
                        state={lifecycle[openReference.id]}
                        detail={openReferenceDetail}
                        gymRunsDrill={drills.some((d) => d.drill_id === lifecycle[openReference.id]?.operational_drill_id && d.active !== false)}
                        floorTested={floorTested[openReference.id]}
                        promotingReferenceId={promotingReferenceId}
                        changingLifecycle={changingLifecycle}
                        markingFloorTested={markingFloorTestedId === openReference.id}
                        busy={actionInFlight}
                        onPromote={(id) => void promoteReference(id)}
                        onChangeLifecycle={(id, operationalId, restoring) => void changeLifecycle(id, operationalId, restoring)}
                        onMarkFloorTested={(id) => void markFloorTested(id)}
                        restoreCueNeeded={restoreCueNeededFor === openReference.id}
                        restoreCues={restoreCues}
                        onRestoreCuesChange={setRestoreCues}
                      />
                      {newsOnCard && <CardNews told={promoteError || promoteNotice}>{libraryNews}</CardNews>}
                      {/* Safe to do at home (lane HOME-1): on a drill the gym runs or
                          has retired. A retired drill is off the families' list but
                          keeps its mark, so it is shown and can be cleared here. */}
                      {(() => {
                        const standing = lifecycle[openReference.id];
                        if ((standing?.state !== 'operational' && standing?.state !== 'retired') || !standing.operational_drill_id) return null;
                        if (openReferenceDetail?.active === false || openReferenceHomeSafe === null) return null;
                        const operationalDrillId = standing.operational_drill_id;
                        const retired = standing.state === 'retired';
                        return (
                          <div className="basis-full space-y-[var(--s2)]">
                            <p className="t-label" role="status">
                              {openReferenceHomeSafe ? 'Marked safe to do at home' : 'Not marked safe to do at home'}
                            </p>
                            <button
                              type="button"
                              id={`home-safe-${openReference.id}`}
                              onClick={() => void changeHomeSafe(openReference.id, operationalDrillId, !openReferenceHomeSafe)}
                              disabled={actionInFlight}
                              aria-pressed={openReferenceHomeSafe}
                              className="btn btn--ghost"
                            >
                              {savingHomeSafe ? 'Saving…' : openReferenceHomeSafe ? 'Take off the home list' : 'Mark safe to do at home'}
                            </button>
                            {/* Where parents read the marked drills arrives with that screen
                                (HOME-1b), so this says nothing of it until then. */}
                            {retired && (
                              <p className="t-body">
                                Retired drills are not on the families&apos; home list. The mark is kept and counts again if the drill is restored.
                              </p>
                            )}
                            {homeSafeError && (
                              <p role="alert" className="t-body text-[color:var(--restricted-ink)]">{homeSafeError}</p>
                            )}
                          </div>
                        );
                      })()}
                      {/* Withdraw (lane DRILLOUT-1, D26): organization admins only, the
                          roles the route admits; on the current version of a drill
                          still in the library. While the gym runs the drill the server
                          refuses it, so the page says what to do instead. */}
                      {canReview && openReferenceDetail?.active === true && openReferenceDetail.superseded_at === null && (() => {
                        const id = openReference.id;
                        const standing = lifecycle[id]?.state;
                        if (standing === 'operational' || standing === 'newer_version_available') {
                          return (
                            <p className="t-body basis-full">
                              To withdraw this drill from the library, retire the gym&apos;s drill first.
                            </p>
                          );
                        }
                        if (withdrawConfirmFor !== id) {
                          return (
                            <button
                              type="button"
                              id={`withdraw-${id}`}
                              onClick={() => {
                                setPromoteNotice('');
                                setPromoteError('');
                                setWithdrawConfirmFor(id);
                              }}
                              disabled={actionInFlight}
                              className="btn btn--ghost"
                              aria-label={`Withdraw from the library: ${openReference.name}`}
                            >
                              Withdraw from the library
                            </button>
                          );
                        }
                        // The one confirm: this action has no undo on any screen.
                        return (
                          <div className="basis-full space-y-[var(--s2)]" role="group" aria-labelledby={`withdraw-what-${id}`}>
                            <p className="t-body" id={`withdraw-what-${id}`} tabIndex={-1}>
                              Withdraw &ldquo;{openReference.name}&rdquo; from this gym&apos;s library? It leaves the library, and
                              athletes can no longer open its instructions, open work included. Issued and completed work
                              keep their record. Workout templates that use it can no longer be given out. Class plans that
                              already use it keep it, marked &ldquo;withdrawn&rdquo;, and still run. It cannot be put
                              back from the app.
                            </p>
                            <div className="flex flex-wrap gap-[var(--s2)]">
                              <button
                                type="button"
                                id={`withdraw-confirm-${id}`}
                                onClick={() => void withdrawReference(id)}
                                disabled={actionInFlight}
                                className="btn"
                              >
                                {withdrawing ? 'Withdrawing…' : 'Withdraw'}
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setWithdrawConfirmFor('');
                                  window.requestAnimationFrame(() => document.getElementById(`withdraw-${id}`)?.focus());
                                }}
                                disabled={actionInFlight}
                                className="btn btn--ghost"
                              >
                                Keep it
                              </button>
                            </div>
                          </div>
                        );
                      })()}
                    </>
                  )}
                />
              )}
            </div>
  );

  const gymDrills = (
        <section className="mt-[var(--s6)]">
          {/* "Gym-authored" was false for every promoted drill (OD-2026-09-19-001).
              These are the gym's operational drills -- promoted or written here --
              and each one says which. */}
          <h2 className="t-command text-[length:var(--t-lg)]">Operational drills</h2>
          <p className="t-body mt-[var(--s2)] max-w-3xl text-[color:var(--bone-300)]">
            The drills this gym runs and assigns: promoted from the reference library, or written here.
          </p>

          {loading && <p className="t-body mt-[var(--s3)] text-[color:var(--bone-300)]">Loading...</p>}

          {!loading && loadError && (
            <div className="mt-[var(--s3)] rounded-[var(--r-md)] border-2 border-[color:var(--brass-300)] bg-[rgba(0,0,0,.28)] p-[var(--s4)]">
              <p className="text-[length:var(--t-md)] font-semibold text-[color:var(--bone-100)]"><span aria-hidden="true">▲</span> <span>{loadError}</span></p>
              <p className="t-body mt-[var(--s2)] text-[color:var(--bone-300)]">
                This is a failure to load, not an empty library.
              </p>
            </div>
          )}

          <h3 className="t-command mt-[var(--s4)] text-[length:var(--t-md)]">Proposals waiting</h3>
          {waitingError && <p className="t-body mt-[var(--s2)] text-[color:var(--bone-100)]"><span aria-hidden="true">▲</span> <span>{waitingError}</span></p>}
          {!waitingError && waiting.length === 0 && (
            <p className="t-body mt-[var(--s2)] text-[color:var(--bone-300)]">No proposed changes are waiting for review.</p>
          )}
          {waiting.length > 0 && (
            <ul className="mt-[var(--s2)] space-y-[var(--s2)]">
              {waiting.map((proposal) => {
                const drillName = drills.find((drill) => drill.drill_id === proposal.current_drill_id)?.name
                  ?? (proposal.lineage_retired ? 'A retired drill' : 'A drill not in this list');
                return (
                  <li key={proposal.proposal_id} className="flex flex-wrap items-center gap-[var(--s3)]">
                    <p className="t-body">
                      {drillName}: {proposal.rationale}
                      <span className="t-label ml-[var(--s2)] text-[color:var(--bone-300)]">
                        {proposal.review_state === 'under_review' ? 'Under review' : 'Proposed'} {gymDayIso(proposal.created_at)}
                      </span>
                    </p>
                    <button
                      type="button"
                      className="btn btn--ghost"
                      onClick={() => setLineageDrillId(proposal.based_on_drill_id)}
                      aria-label={`Review proposal: ${drillName}`}
                    >
                      Review
                    </button>
                  </li>
                );
              })}
            </ul>
          )}

          {lineageDrillId && (
            <DrillLineageReview
              key={lineageDrillId}
              drillId={lineageDrillId}
              canReview={canReview}
              canReinstate={canReinstate}
              onClose={() => setLineageDrillId('')}
              onChanged={() => {
                // An adopt retires the old version and starts a new live one, so the reference
                // library's lifecycle (which names the drill Retire acts on) is read again too, and
                // the open reference's detail with it (TRAIN-1, 17A-F1).
                const openRequest = openRequestRef.current;
                void (async () => {
                  const [, , libraryRead] = await Promise.all([load(), loadWaiting(), loadReferenceLibrary()]);
                  // Read at answer time, with the request counter taken at the same moment, so a
                  // reference opened meanwhile is neither overwritten nor skipped.
                  const openId = openReferenceIdRef.current;
                  if (libraryRead && openId && openRequestRef.current === openRequest) await rereadOpenDetail(openId, openRequest);
                })();
              }}
            />
          )}

          {!loading && !loadError && drills.length === 0 && (
            <p className="t-body mt-[var(--s3)] text-[color:var(--bone-300)]">
              Nothing yet. Promote a drill from the reference library, or add one above; assignments can only
              point at operational drills.
            </p>
          )}

          <div className="mt-[var(--s4)] grid gap-[var(--s4)] md:grid-cols-2">
            {drills.map((drill) => (
              <article key={drill.drill_id} className="mat-leather--raised rounded-[var(--r-lg)] p-[var(--s4)]">
                <div className="flex items-baseline justify-between gap-[var(--s3)]">
                  <h3 className="t-command text-[length:var(--t-md)]">{drill.name}</h3>
                  <span className="plaque"><span className="in-data-[surface=kiosk]:text-[length:var(--t-md)]">{drill.difficulty}</span></span>
                </div>
                <p className="t-label mt-[var(--s2)]">
                  {drill.category} · {drill.reference_drill_id ? 'From the reference library' : 'Written by this gym'}
                </p>
                <p className="t-body mt-[var(--s3)] text-[color:var(--bone-300)]">{drill.focus}</p>
                {/* A promoted drill's instructions live on its reference drill, so
                    this opens that exact reference -- the pointer, never a name
                    match. A hand-written drill has no reference to open. */}
                {drill.reference_drill_id && (
                  <button
                    type="button"
                    id={`view-instructions-${drill.drill_id}`}
                    onClick={() => {
                      // From one drill straight to another, with no Back between them.
                      setReviewing(false);
                      void openReferenceDrill(drill.reference_drill_id as string, `view-instructions-${drill.drill_id}`);
                    }}
                    disabled={leavingLocked}
                    className="btn btn--ghost mt-[var(--s3)]"
                    aria-label={`View instructions: ${drill.name}`}
                  >
                    View instructions
                  </button>
                )}
                {drill.cues.length > 0 && (
                  <ul className="mt-[var(--s3)] flex flex-wrap gap-[var(--s2)]">
                    {drill.cues.map((cue) => (
                      <li key={`${drill.drill_id}-${cue}`} className="rounded-[var(--r-sm)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] bg-[rgba(0,0,0,.28)] px-[var(--s3)] py-[var(--s2)] text-[length:var(--t-md)] text-[color:var(--bone-300)]">
                        {cue}
                      </li>
                    ))}
                  </ul>
                )}
                {canEdit && !drill.reference_drill_id && (
                  <GymDrillControls
                    key={drill.drill_id}
                    drill={drill}
                    disabled={leavingLocked}
                    onBusy={setGymDrillBusy}
                    onChanged={async () => { await Promise.all([load(), loadWaiting()]); }}
                  />
                )}
                <button
                  type="button"
                  onClick={() => setLineageDrillId(drill.drill_id)}
                  className="btn btn--ghost mt-[var(--s3)]"
                  aria-label={`Versions and proposals: ${drill.name}`}
                >
                  Versions and proposals
                </button>
              </article>
            ))}
          </div>
        </section>
  );

  if (look === 'new') {
    const besideDrawers = FILTERS.filter((spec) => spec.key !== 'category');
    // A cue typed for Restore, while Restore is still what the drill offers: using
    // the cabinet would put the drill back and lose it. Only while the box it sits in is on screen:
    // from the short card the cue is still there on going back, but taking up the cabinet lets it go.
    const standing = lifecycle[openReferenceId]?.state;
    const cueTyped = reviewing && restoreCues.trim() !== '' && (standing === 'retired' || standing === 'newer_version_retired');
    return (
      <DrillCabinet
        drills={referenceDrills}
        lifecycle={lifecycle}
        search={search}
        onSearch={(value) => { usingCabinet(); setSearch(value); }}
        drawer={filters.category}
        onDrawer={(value) => { usingCabinet(); setFilters((prev) => ({ ...prev, category: value })); }}
        matches={(drill, anyDrawer) => matchesSearch(drill, anyDrawer ? besideDrawers : FILTERS)}
        filtersOn={besideDrawers.filter((spec) => filters[spec.key] !== '').length}
        onClear={clearFilters}
        filterFields={filterFields(besideDrawers)}
        openId={openReferenceId}
        shut={leavingLocked || cueTyped}
        onOpen={(id) => void openReferenceDrill(id, `view-reference-${id}`)}
        tableRef={referenceSectionRef}
        news={newsOnCard ? null : libraryNews}
        opened={openedDrill}
        gymDrills={gymDrills}
        addADrill={addADrill}
        whatToScore={<WhatToScorePanel />}
        backHome={<BackHome className="btn btn--ghost" />}
      />
    );
  }

  return (
    <main className="ge-drillcase room room--floor min-h-screen bg-[var(--hide-950)] px-[var(--s5)] py-[var(--s6)] text-[length:var(--t-md)] text-[color:var(--bone-200)]">
      <div className="mx-auto max-w-5xl">
        <header className="border-b-[3px] border-[color:var(--brass-700)] pb-[var(--s5)]">
          <p className="t-eyebrow">Coach</p>
          <h1 className="t-command mt-[var(--s3)] text-[length:var(--t-2xl)]">Drill Library</h1>
          {/* Truthful since W-D2: athletes read a drill in Learn only when it was
              promoted from the reference library. A drill written by hand here
              is assignable, and its name and purpose reach the athlete on the
              assignment, but it has no reference instructions to read. */}
          <p className="t-body mt-[var(--s3)] max-w-3xl text-[color:var(--bone-300)]">
            Operational drills are what assignments point at, so the same drill means the same thing for
            every coach and every athlete. Athletes can read a drill&apos;s full instructions once this gym
            promotes it from the reference library.
          </p>
          <BackHome className="btn btn--ghost mt-[var(--s4)]" />
        </header>

        <WhatToScorePanel />

        {addADrill}

        <section ref={referenceSectionRef} className="mt-[var(--s6)]">
          <h2 id="reference-library-heading" tabIndex={-1} className="t-command text-[length:var(--t-lg)]">Reference library</h2>
          <p className="t-body mt-[var(--s2)] max-w-3xl text-[color:var(--bone-300)]">
            Seeded coaching material for planning and review. Open a
            drill for its short card, and press Full details and review to read all of it. Promoting it from there adopts that exact version into this gym&apos;s
            operational drills below, where assignments point. Once promoted, athletes in this gym can read
            it in Learn. Promoting does not assign the drill to any athlete.
          </p>

          {libraryNews}

          {openedDrill}

          {/* DISCOVERY: name search and durable filters (W-D4C). Hidden while a
              drill is open, with the grid it narrows. */}
          {!referenceLoading && !referenceLoadError && referenceDrills.length > 0 && (
            <div className={`mat-leather mt-[var(--s4)] rounded-[var(--r-lg)] p-[var(--s4)]${openReferenceId ? ' hidden' : ''}`}>
              <div className="grid gap-[var(--s3)] md:grid-cols-3">
                <div className="field md:col-span-3">
                  <label htmlFor="reference-search" className="t-label">Search by name</label>
                  <input
                    id="reference-search"
                    type="search"
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                    className="input input--kiosk"
                    autoComplete="off"
                  />
                </div>
                {filterFields(FILTERS)}
              </div>
              <div className="mt-[var(--s3)] flex flex-wrap items-center gap-[var(--s3)]">
                <p role="status" className="t-label text-[color:var(--bone-300)]">
                  Showing {visibleReferenceDrills.length} of {referenceDrills.length} reference drills
                </p>
                {filtering && (
                  <button
                    type="button"
                    onClick={clearFilters}
                    className="btn btn--ghost"
                  >
                    Clear filters
                  </button>
                )}
              </div>
            </div>
          )}

          {!referenceLoading && !referenceLoadError && referenceDrills.length > 0 && visibleReferenceDrills.length === 0 && !openReferenceId && (
            <p className="t-body mt-[var(--s3)] text-[color:var(--bone-300)]">No reference drills match this search and these filters.</p>
          )}

          {/* LEVEL 1: concise cards. Equipment is labelled as equipment -- it
              used to be printed under "Setup:", which for most of the corpus
              made an equipment word look like the setup instructions. */}
          <div className={`mt-[var(--s4)] grid gap-[var(--s4)] md:grid-cols-2${openReferenceId ? ' hidden' : ''}`}>
            {visibleReferenceDrills.map((drill) => (
              <article key={drill.drill_id} className="mat-leather--raised rounded-[var(--r-lg)] p-[var(--s4)]">
                <div className="flex items-baseline justify-between gap-[var(--s3)]">
                  <h3 className="t-command text-[length:var(--t-md)]">{drill.name}</h3>
                  <span className="plaque"><span className="in-data-[surface=kiosk]:text-[length:var(--t-md)]">{drill.difficulty}</span></span>
                </div>
                <p className="t-label mt-[var(--s2)]">{drill.discipline} · {drill.category}</p>
                <p className="t-body mt-[var(--s3)] text-[color:var(--bone-300)]">{drill.purpose}</p>
                <p className="t-body mt-[var(--s3)] text-[color:var(--bone-300)]">
                  <span className="font-semibold text-[color:var(--bone-200)]">Contact:</span> {humanizeContactLevel(drill.contact_level)}
                </p>
                {equipmentLabel(drill.equipment_needed, drill.drill_id, drill.lineage_id) && (
                  <p className="t-body mt-[var(--s2)] text-[color:var(--bone-300)]">
                    <span className="font-semibold text-[color:var(--bone-200)]">Equipment:</span> {equipmentLabel(drill.equipment_needed, drill.drill_id, drill.lineage_id)}
                  </p>
                )}
                {/* .t-body: the parchment card's dark ink (golden-era .mat-leather--raised .t-body) and the kiosk size. */}
                {drill.requires_coach_authorization && (
                  <p data-kept="" className="t-body mt-[var(--s3)] font-semibold">
                    <span aria-hidden="true">▲</span> <span>Coach authorization required</span>
                  </p>
                )}
                <div className="mt-[var(--s4)] flex flex-wrap items-center gap-[var(--s3)]">
                  <button
                    type="button"
                    id={`view-reference-${drill.drill_id}`}
                    onClick={() => void openReferenceDrill(drill.drill_id, `view-reference-${drill.drill_id}`)}
                    disabled={leavingLocked}
                    className="btn btn--ghost"
                    aria-label={`View drill: ${drill.name}`}
                  >
                    View drill
                  </button>
                  {lifecycle[drill.drill_id] && lifecycle[drill.drill_id].state !== 'available' && (
                    <p className="t-label text-[color:var(--bone-300)]">{LIFECYCLE_LABELS[lifecycle[drill.drill_id].state]}</p>
                  )}
                </div>
              </article>
            ))}
          </div>
        </section>

        {gymDrills}
      </div>
    </main>
  );
}

export default function CoachDrillLibraryPage() {
  const look = useRoomLook('drills');
  return (
    <RoleSessionGate allowedRoles={['coach', 'admin']}>
      <CoachDrillLibrary look={look} />
    </RoleSessionGate>
  );
}
