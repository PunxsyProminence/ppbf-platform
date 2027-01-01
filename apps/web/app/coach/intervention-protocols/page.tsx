'use client';

import { type FocusEvent, type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import RoleSessionGate from '@/components/RoleSessionGate';
import { apiBase } from '@/lib/apiBase';
import BackHome from '@/components/BackHome';
import { formatGymDateShort } from '@/src/lib/gymTime';
import ClusterNav from '@/components/ClusterNav';
import InterventionComparePanel from '@/components/InterventionComparePanel';
import { useRoomLook } from '@/components/look/roomLook';

import s from './ToolRoll.module.css';

// Intervention protocols (module 026 slice 1): the durable record of what
// we INTENDED to do about a problem -- the hypothesis, the intervention as
// designed, the intended exposure, and what would count as contradiction.
// Nothing here is evidence anything was delivered; executions (slice 2)
// record what actually happened, and the gap between the two is where half
// the learning lives.
//
// Exposure is structured -- dimension by dimension in real units. There is
// deliberately no single "difficulty" or "dose" number to type anywhere on
// this page.

interface ProtocolRow {
  protocol_id: string;
  lineage_id: string;
  version: number;
  athlete_id: string | null;
  athlete_name: string | null;
  title: string;
  target_problem: string;
  hypothesis: string;
  intervention_description: string;
  intended_task_context: string;
  intended_exposure: Record<string, number>;
  expected_outcome: string;
  contradicting_evidence: string;
  alternative_explanations: string;
  evaluation_plan: string;
  status: 'active' | 'retired' | 'superseded';
  created_at: string;
  /** The gym's behaviour name it targets; null, or left out by an older answer, when none is named. */
  behaviour_key?: string | null;
}

interface BehaviourName {
  behaviour_key: string;
  label: string;
  status: string;
}

interface AthleteOption {
  athlete_id: string;
  full_name: string;
}

const EXPOSURE_DIMENSIONS: Array<{ key: string; label: string }> = [
  { key: 'sessions', label: 'Sessions' },
  { key: 'rounds', label: 'Rounds' },
  { key: 'minutes', label: 'Minutes' },
  { key: 'repetitions', label: 'Repetitions' },
  { key: 'live_opportunities', label: 'Live opportunities' },
  { key: 'constrained_opportunities', label: 'Constrained opportunities' },
  { key: 'cue_exposures', label: 'Cue exposures' },
  { key: 'task_exposures', label: 'Task exposures' },
];

// Shown when a write went through and only the reload after it failed: the
// work is saved, and saying "Failed" would invite doing it twice.
const NOT_REFRESHED = 'The list could not be refreshed. Reload the page to see the latest.';
/** Sent, and no answer came: it may be in. */
const NOT_KNOWN = 'It is not known whether that was saved. Reload the page and look at the list before you send it again.';

const EMPTY_FORM = {
  title: '',
  target_problem: '',
  hypothesis: '',
  intervention_description: '',
  intended_task_context: '',
  expected_outcome: '',
  contradicting_evidence: '',
  alternative_explanations: '',
  evaluation_plan: '',
};

/** A text box is brought into sight by its first line, so a phone's foot bar could stand over the rest of it. */
function clearOfTheFoot({ currentTarget: box }: FocusEvent<HTMLTextAreaElement>) {
  window.requestAnimationFrame(() => {
    if (document.activeElement !== box) return; // the keyboard has moved on
    const under = box.getBoundingClientRect().bottom + Math.min(96, window.innerHeight * 0.2) - window.innerHeight;
    if (under > 0) window.scrollBy(0, under);
  });
}

/** The tool roll in the new look: strapped up, with why on its tag, until what is in it was read. */
function Roll({ on, shut, children }: { on: boolean; shut: string | null; children: ReactNode }) {
  if (!on) return <>{children}</>;
  return <div className={shut ? `${s.roll} ${s.shut}` : s.roll}>{shut && <p data-paper="">{shut}</p>}{children}</div>;
}

export default function InterventionProtocolsPage() {
  // THE TOOL ROLL (ToolRoll.module.css) or the page from before it: one drawing, dressed twice.
  const roll = useRoomLook('cornerWork') === 'new';
  const [athletes, setAthletes] = useState<AthleteOption[]>([]);
  const [protocols, setProtocols] = useState<ProtocolRow[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  // Whether the list was ever read: until then nobody can say that there is none.
  const [listRead, setListRead] = useState(false);
  // Where the new look says it: on the sheet that was filed or in a protocol's pocket, by a key for each; null is over
  // the page, and there it says whose it was.
  const [failedAt, setFailedAt] = useState<string | null>(null);
  const [failedAbout, setFailedAbout] = useState('');
  const [failuresSaid, setFailuresSaid] = useState(0);
  const failureRef = useRef<HTMLDivElement>(null);
  const fail = useCallback((words: string, at: string | null = null, about = '') => {
    setErrorMessage(words);
    setFailedAt(at);
    setFailedAbout(about);
    setFailuresSaid((said) => said + 1);
  }, []);
  // Brings it into sight, clear of the bars. In an effect, so the notice is on the page before it is looked for.
  useEffect(() => {
    if (roll && failuresSaid > 0) failureRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [roll, failuresSaid]);
  // What is on its way: 'filing', or the id of the protocol being retired.
  const [sending, setSending] = useState<string | null>(null);
  const busy = sending !== null;
  const [form, setForm] = useState(EMPTY_FORM);
  const [athleteId, setAthleteId] = useState('');
  const [behaviourKey, setBehaviourKey] = useState('');
  // The gym's behaviour names: null until read, or when the read failed.
  const [behaviours, setBehaviours] = useState<BehaviourName[] | null>(null);
  const [behavioursFailed, setBehavioursFailed] = useState(false);
  const [exposure, setExposure] = useState<Record<string, string>>({});
  // The words and numbers on the sheet now, for a filing that is answered while the coach writes on.
  const written = useRef({ form, exposure });
  useEffect(() => { written.current = { form, exposure }; }, [form, exposure]);
  // A revision is a full re-statement filed as the next version, so it uses
  // the same form, loaded with the protocol being revised.
  const [revising, setRevising] = useState<ProtocolRow | null>(null);
  // The lineage whose versions are open side by side (CAP-G-016): read-only.
  const [comparing, setComparing] = useState<string | null>(null);

  const reload = useCallback(async (signal?: AbortSignal) => {
    const response = await fetch(`${apiBase()}/api/pilot/coach/intervention-protocols`, {
      credentials: 'include',
      signal,
    });
    if (!response.ok) throw new Error('Unable to load protocols.');
    const payload = (await response.json()) as { items?: ProtocolRow[] };
    setProtocols(payload.items ?? []);
    setListRead(true);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const [, athleteResponse] = await Promise.all([
          reload(controller.signal),
          fetch(`${apiBase()}/api/pilot/athletes/list`, { credentials: 'include', signal: controller.signal }),
        ]);
        if (controller.signal.aborted) return;
        if (athleteResponse.ok) {
          const payload = (await athleteResponse.json()) as { items?: AthleteOption[] };
          if (!controller.signal.aborted) setAthletes(payload.items ?? []);
        }
        setLoaded(true);
      } catch {
        if (controller.signal.aborted) return;
        fail('Unable to load protocols.');
        setLoaded(true);
      }
    })();
    // On its own: the page works without the names, and says so.
    void (async () => {
      try {
        const response = await fetch(`${apiBase()}/api/pilot/coach/behaviour-keys`, { credentials: 'include', signal: controller.signal });
        if (!response.ok) throw new Error('load failed');
        const payload = (await response.json()) as { keys?: BehaviourName[] };
        if (!controller.signal.aborted) setBehaviours(payload.keys ?? []);
      } catch {
        if (!controller.signal.aborted) setBehavioursFailed(true);
      }
    })();
    return () => controller.abort();
  }, [fail, reload]);

  /** A behaviour in the gym's words; its key when the names could not be read. */
  const behaviourName = (key: string | null | undefined) => (key
    ? behaviours?.find((name) => name.behaviour_key === key)?.label ?? key.replaceAll('_', ' ')
    : 'not named');

  /** What was said on the sheet was about what it held: once that is something else it is said over the page. */
  const sheetIsAnother = () => setFailedAt((at) => (at?.startsWith('sheet') ? null : at));

  const clearForm = () => {
    sheetIsAnother();
    setRevising(null);
    setForm(EMPTY_FORM);
    setAthleteId('');
    setBehaviourKey('');
    setExposure({});
  };

  const startRevising = (protocol: ProtocolRow) => {
    sheetIsAnother();
    setRevising(protocol);
    setForm({
      title: protocol.title,
      target_problem: protocol.target_problem,
      hypothesis: protocol.hypothesis,
      intervention_description: protocol.intervention_description,
      intended_task_context: protocol.intended_task_context,
      expected_outcome: protocol.expected_outcome,
      contradicting_evidence: protocol.contradicting_evidence,
      alternative_explanations: protocol.alternative_explanations,
      evaluation_plan: protocol.evaluation_plan,
    });
    setAthleteId(protocol.athlete_id ?? '');
    setBehaviourKey(protocol.behaviour_key ?? '');
    setExposure(Object.fromEntries(
      Object.entries(protocol.intended_exposure).map(([dimension, amount]) => [dimension, String(amount)]),
    ));
    // The form sits above the list; bring it to the coach.
    document.getElementById('proto-form')?.scrollIntoView?.({ block: 'start' });
  };

  /** An athlete's name: from the roster, or from their protocols when the roster does not list them. */
  const athleteName = (id: string) => athletes.find((athlete) => athlete.athlete_id === id)?.full_name
    ?? [...(revising ? [revising] : []), ...protocols].find((protocol) => protocol.athlete_id === id && protocol.athlete_name)?.athlete_name ?? id;

  /** The sheet as it stands: whose protocol it is, and which one it revises. */
  const sheet = `sheet ${athleteId} ${revising?.protocol_id ?? ''}`;

  const handleCreate = async () => {
    const about = [form.title.trim(), athleteId ? athleteName(athleteId) : 'org-general']
      .filter(Boolean).join(' · ');
    const intendedExposure: Record<string, number> = {};
    for (const [dimension, raw] of Object.entries(exposure)) {
      if (raw.trim() === '') continue;
      const amount = Number(raw);
      if (!Number.isFinite(amount) || amount <= 0) {
        fail(`${dimension.replaceAll('_', ' ')} must be a positive number.`, sheet, about);
        return;
      }
      intendedExposure[dimension] = amount;
    }
    setSending('filing');
    let answered = false;
    try {
      const response = await fetch(`${apiBase()}/api/pilot/coach/intervention-protocols`, {
        method: revising ? 'PATCH' : 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        // A revision names the version it replaces and nothing about the
        // athlete: the new version stays in its lineage, on the same athlete.
        body: JSON.stringify(revising ? {
          action: 'revise',
          protocol_id: revising.protocol_id,
          ...form,
          intended_exposure: intendedExposure,
          // Sent only when changed: left out, the new version keeps the behaviour. Null takes it away.
          ...(behaviourKey === (revising.behaviour_key ?? '') ? {} : { behaviour_key: behaviourKey || null }),
        } : {
          ...form,
          athlete_id: athleteId || undefined,
          behaviour_key: behaviourKey || undefined,
          intended_exposure: intendedExposure,
        }),
      });
      // A server error is no answer: the routes write their log after the save, so it may be in.
      answered = response.status < 500;
      if (!response.ok) {
        const err = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(err.error || `${revising ? 'Revision' : 'Create'} failed (${response.status})`);
      }
      // The write is in. A revision is shown from the server's own answer,
      // so a reload that fails cannot leave the superseded version on screen.
      const filed = ((await response.json().catch(() => ({}))) as { item?: ProtocolRow }).item;
      const replaced = revising?.protocol_id;
      // Only what was sent is cleared: what was typed while it was on its way was not filed, and stays. It stays with whose
      // it is: without the athlete it would go out as an org-general protocol, which every coach can read.
      const formSince = Object.fromEntries(Object.entries(written.current.form)
        .map(([key, value]) => [key, value === form[key as keyof typeof form] ? '' : value])) as typeof EMPTY_FORM;
      const exposureSince = Object.fromEntries(Object.entries(written.current.exposure).filter(([dimension, amount]) => amount !== exposure[dimension]));
      const writtenSince = [...Object.values(formSince), ...Object.values(exposureSince)].some((value) => value.trim() !== '');
      setRevising(null);
      setForm(formSince);
      setExposure(exposureSince);
      if (!writtenSince) {
        setAthleteId((now) => (now === athleteId ? '' : now));
        setBehaviourKey((now) => (now === behaviourKey ? '' : now));
      }
      if (replaced && filed?.protocol_id) {
        setProtocols((rows) => rows.map((shown) => (shown.protocol_id === replaced ? filed : shown)));
      }
      setErrorMessage(null);
      await reload().catch(() => fail(NOT_REFRESHED));
    } catch (error) {
      if (!answered) fail(NOT_KNOWN, sheet, about);
      else fail(error instanceof Error ? error.message : `Unable to file the ${revising ? 'revision' : 'protocol'}.`, sheet, about);
    } finally {
      setSending(null);
    }
  };

  const handleRetire = async (protocolId: string) => {
    let answered = false;
    setSending(protocolId);
    try {
      const response = await fetch(`${apiBase()}/api/pilot/coach/intervention-protocols`, {
        method: 'PATCH',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'retire', protocol_id: protocolId }),
      });
      // A server error is no answer: the routes write their log after the save, so it may be in.
      answered = response.status < 500;
      if (!response.ok) {
        const err = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(err.error || `Retire failed (${response.status})`);
      }
      // A retired protocol cannot be revised; do not leave its revision open.
      if (revising?.protocol_id === protocolId) clearForm();
      setErrorMessage(null);
      // It is retired, whatever comes of the read after it.
      await reload().catch(() => fail(NOT_REFRESHED));
    } catch (error) {
      if (!answered) fail(NOT_KNOWN, protocolId);
      else fail(error instanceof Error ? error.message : 'Unable to retire the protocol.', protocolId);
    } finally {
      setSending(null);
    }
  };

  const activeBehaviours = (behaviours ?? []).filter((name) => name.status === 'active');
  // What the sheet holds is always on offer in its pickers: one that is not would read as "Org-general" or "Not named" and
  // still be sent.
  const athleteNotListed = athleteId !== '' && !athletes.some((athlete) => athlete.athlete_id === athleteId);
  const behaviourNotListed = [revising?.behaviour_key, behaviourKey].find((key) => key && !activeBehaviours.some((name) => name.behaviour_key === key));

  const textField = (key: keyof typeof EMPTY_FORM, label: string, hint?: string) => (
    <div className="field md:col-span-2">
      <label className="t-label" htmlFor={`proto-${key}`}>{label}{hint ? ` — ${hint}` : ''}</label>
      <textarea id={`proto-${key}`} className="input" rows={2} value={form[key]} onFocus={roll ? clearOfTheFoot : undefined}
        onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))} />
    </div>
  );

  // A pocket that is no longer in the roll says nothing: what was to be said there is said over the page.
  const saidAt = roll && (failedAt === sheet || protocols.some((protocol) => protocol.protocol_id === failedAt)) ? failedAt : null;
  const failure = errorMessage && (
    <div ref={failureRef} className="alert alert--warning" role="alert">
      <span className="alert-icon" aria-hidden="true">▲</span>
      <div className="alert-body">
        <p className="alert-title">{errorMessage === NOT_REFRESHED ? 'Saved' : errorMessage === NOT_KNOWN ? 'Not known' : 'Failed'}</p>
        {roll && saidAt === null && failedAbout && <p className="alert-msg">{failedAbout}</p>}
        {/* Written anew each time it is said, so that a screen reader says the same refusal twice. */}
        <p key={failuresSaid} className="alert-msg">{errorMessage}</p>
      </div>
    </div>
  );
  const tabs = (protocol: ProtocolRow) => (
    <>
      {protocol.status === 'active' && (
        <>
          <button type="button" className="btn btn--ghost" disabled={busy}
            onClick={() => startRevising(protocol)}>
            Revise
          </button>
          <button type="button" className="btn btn--ghost" disabled={busy}
            onClick={() => void handleRetire(protocol.protocol_id)}>
            Retire
          </button>
        </>
      )}
      {protocol.version > 1 && comparing !== protocol.lineage_id && (
        <button type="button" className="btn btn--ghost"
          onClick={() => setComparing(protocol.lineage_id)}>
          Compare versions
        </button>
      )}
    </>
  );

  return (
    <RoleSessionGate allowedRoles={['coach', 'admin']}>
      <main className="room room--floor min-h-screen bg-[var(--hide-950)] p-[var(--s5)] text-[color:var(--bone-200)]">
        <div className={roll ? s.room : 'mx-auto w-full max-w-4xl'}>
          <header className={roll ? s.top : 'mb-[var(--s5)]'}>
            <p className="t-eyebrow">Coach Workspace</p>
            <h1 className="t-command mt-[var(--s3)]" style={{ fontSize: 'var(--t-xl)' }}>Intervention Protocols</h1>
            <ClusterNav cluster="interventions" />
            <p className="t-body mt-[var(--s3)] text-[color:var(--bone-300)]">
              What we intend to do about a problem, written down before we do it: the hypothesis,
              the intervention as designed, and what would prove it wrong. A protocol is intent,
              not evidence — what actually happened gets recorded separately, against it.
            </p>
          </header>

          {saidAt === null && failure}

          <section id="proto-form" data-paper={roll ? '' : undefined}
            className={roll ? `${s.card}${revising ? ` ${s.revising}` : ''}` : 'mat-leather mb-[var(--s5)] rounded-[var(--r-lg)] p-[var(--s4)]'}>
            <h2 className={roll ? undefined : 't-label mb-[var(--s3)]'}>
              {revising ? `Revise protocol (files version ${revising.version + 1})` : 'File a protocol'}
            </h2>
            <div className={roll ? s.lines : 'grid gap-[var(--s3)] md:grid-cols-2'}>
              <div className="field md:col-span-2">
                <label className="t-label" htmlFor="proto-athlete">Athlete (leave unset for an org-general protocol)</label>
                <select id="proto-athlete" className="select" value={athleteId} disabled={revising !== null}
                  onChange={(e) => { sheetIsAnother(); setAthleteId(e.target.value); }}>
                  <option value="">Org-general</option>
                  {/* The athlete of a protocol that is or was just revised is shown even when the roster did not load them. */}
                  {athleteNotListed && (
                    <option value={athleteId}>{athleteName(athleteId)}</option>
                  )}
                  {athletes.map((athlete) => (
                    <option key={athlete.athlete_id} value={athlete.athlete_id}>{athlete.full_name}</option>
                  ))}
                </select>
              </div>
              <div className="field md:col-span-2">
                <label className="t-label" htmlFor="proto-behaviour">Behaviour it targets (optional)</label>
                <select id="proto-behaviour" className="select" value={behaviourKey} aria-describedby="proto-behaviour-hint"
                  onChange={(e) => setBehaviourKey(e.target.value)}>
                  <option value="">Not named</option>
                  {/* The revised protocol's own behaviour stays on offer when its name was retired since or did not load. */}
                  {behaviourNotListed && (
                    <option value={behaviourNotListed}>{behaviourName(behaviourNotListed)} (current)</option>
                  )}
                  {activeBehaviours.map((name) => (
                    <option key={name.behaviour_key} value={name.behaviour_key}>{name.label}</option>
                  ))}
                </select>
                <p id="proto-behaviour-hint" className="t-body text-[color:var(--bone-300)]" style={{ fontSize: 'var(--t-sm)' }}>
                  {behavioursFailed ? 'The behaviour names could not be loaded. You can still file without one.'
                    : behaviours?.length === 0 ? 'This gym has no behaviour names yet.'
                      : 'The names coaches use when they report what they saw.'}
                </p>
              </div>
              {textField('title', 'Title')}
              {textField('target_problem', 'Target problem', 'the observed problem, specifically')}
              {textField('hypothesis', 'Hypothesis', 'why we believe this problem exists')}
              {textField('intervention_description', 'Intervention', 'as designed')}
              {textField('intended_task_context', 'Task context (optional)', 'controlled, constrained-live, live…')}
              {textField('expected_outcome', 'Expected outcome', 'what should change, and by roughly when')}
              {textField('contradicting_evidence', 'What would contradict this (optional)', 'written before, not after')}
              {textField('alternative_explanations', 'Alternative explanations (optional)')}
              {textField('evaluation_plan', 'Evaluation plan (optional)')}
            </div>

            <fieldset className={roll ? s.amounts : 'mt-[var(--s4)]'}>
              <legend className="t-label">Intended exposure — per dimension, in real units. There is no single dose number.</legend>
              <div className={roll ? s.loops : 'mt-[var(--s2)] grid gap-[var(--s2)] md:grid-cols-4'}>
                {EXPOSURE_DIMENSIONS.map((dimension) => (
                  <div className="field" key={dimension.key}>
                    <label className="t-label" htmlFor={`exposure-${dimension.key}`} style={{ fontSize: 'var(--t-xs)' }}>
                      {dimension.label}
                    </label>
                    <input id={`exposure-${dimension.key}`} className="input" inputMode="decimal"
                      value={exposure[dimension.key] ?? ''}
                      onChange={(e) => setExposure((x) => ({ ...x, [dimension.key]: e.target.value }))} />
                  </div>
                ))}
              </div>
            </fieldset>

            <div className={roll ? s.file : 'mt-[var(--s4)] flex flex-wrap gap-[var(--s2)]'}>
              <button type="button" className="btn" disabled={busy} onClick={() => void handleCreate()}>
                {sending === 'filing' ? 'Filing…' : revising ? 'File revision' : 'File protocol'}
              </button>
              {revising && (
                <button type="button" className="btn btn--ghost" disabled={busy} onClick={clearForm}>Cancel</button>
              )}
              {saidAt === sheet && failure}
            </div>
          </section>

          <Roll on={roll} shut={!loaded ? 'Loading…' : listRead ? null : 'Unable to load protocols.'}>
            {loaded && (
              protocols.length === 0 && listRead ? (
                <div data-paper={roll ? '' : undefined} className={roll ? s.none : 'mat-leather rounded-[var(--r-lg)]'}>
                  <div className="empty">
                    <div className="empty-title">No protocols on record</div>
                    <p className="empty-msg mx-auto">Intent gets written down before the work starts.</p>
                  </div>
                </div>
              ) : (
                <ul className={roll ? s.pockets : 'space-y-[var(--s2)]'}>
                  {protocols.map((protocol) => (
                    <li key={protocol.protocol_id} data-paper={roll ? '' : undefined}
                      className={roll ? `${s.pocket}${protocol.status === 'retired' ? ` ${s.retired}` : ''}` : 'mat-leather rounded-[var(--r-md)] p-[var(--s3)]'}>
                      <div className={roll ? s.facts : 'flex flex-wrap items-center gap-[var(--s3)]'}>
                        {protocol.status === 'retired' ? (
                          <span className="badge badge--restricted"><i aria-hidden="true">◼</i>retired</span>
                        ) : (
                          <span className="badge badge--cleared"><i aria-hidden="true">●</i>active</span>
                        )}
                        <span className="t-body font-semibold text-[color:var(--bone-100)]">{protocol.title}</span>
                        <span className="t-data" style={{ fontSize: 'var(--t-xs)' }}>
                          v{protocol.version} · {protocol.athlete_name ?? 'org-general'} · {formatGymDateShort(protocol.created_at) ?? protocol.created_at}
                        </span>
                        {!roll && tabs(protocol)}
                      </div>
                      <p className="t-body mt-[var(--s2)]" style={{ fontSize: 'var(--t-sm)' }}>
                        <strong>Problem:</strong> {protocol.target_problem}
                      </p>
                      <p className="t-body mt-[var(--s1)]" style={{ fontSize: 'var(--t-sm)' }}>
                        <strong>Behaviour:</strong> {behaviourName(protocol.behaviour_key)}
                      </p>
                      <p className="t-body mt-[var(--s1)]" style={{ fontSize: 'var(--t-sm)' }}>
                        <strong>Hypothesis:</strong> {protocol.hypothesis}
                      </p>
                      <p className="t-body mt-[var(--s1)]" style={{ fontSize: 'var(--t-sm)' }}>
                        <strong>Expected:</strong> {protocol.expected_outcome}
                      </p>
                      {([
                        ['Intervention', protocol.intervention_description],
                        ['Task context', protocol.intended_task_context],
                        ['Alternative explanations', protocol.alternative_explanations],
                        ['Evaluation plan', protocol.evaluation_plan],
                      ] as const).map(([label, value]) => (
                        <p key={label} className="t-body mt-[var(--s1)]" style={{ fontSize: 'var(--t-sm)' }}>
                          <strong>{label}:</strong> {value.trim() === '' ? 'not written' : value}
                        </p>
                      ))}
                      {Object.keys(protocol.intended_exposure).length > 0 && (
                        <p className="t-data mt-[var(--s2)]" style={{ fontSize: 'var(--t-xs)' }}>
                          {Object.entries(protocol.intended_exposure)
                            .map(([dimension, amount]) => `${dimension.replaceAll('_', ' ')}: ${amount}`)
                            .join(' · ')}
                        </p>
                      )}
                      {protocol.contradicting_evidence ? (
                        <p className="t-body mt-[var(--s1)] text-[color:var(--bone-300)]" style={{ fontSize: 'var(--t-sm)' }}>
                          <strong>Would contradict:</strong> {protocol.contradicting_evidence}
                        </p>
                      ) : null}
                      {/* In the new look the buttons are on the lip of the pocket, under the card that stands in it. */}
                      {roll && <div className={s.lip}>{tabs(protocol)}</div>}
                      {saidAt === protocol.protocol_id && failure}
                      {comparing === protocol.lineage_id && (
                        // Keyed on the status too: a Retire while it is open re-reads the versions.
                        <InterventionComparePanel key={protocol.status} lineageId={protocol.lineage_id} behaviourName={behaviourName}
                          onClose={() => setComparing(null)} />
                      )}
                    </li>
                  ))}
                </ul>
              )
            )}
          </Roll>

          <div className={roll ? s.back : 'mt-[var(--s5)]'}>
            <BackHome />
          </div>
        </div>
      </main>
    </RoleSessionGate>
  );
}
