'use client';

import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import KioskSurface from '@/components/KioskSurface';
import RoleSessionGate from '@/components/RoleSessionGate';
import { useRoomLook } from '@/components/look/roomLook';
import { apiBase } from '@/lib/apiBase';
import { humanizeContactLevel, LIFECYCLE_LABELS, scaleLevelName } from '@/src/lib/drillPresentation';
import { formatGymDate } from '@/src/lib/gymTime';
import { AI_DRAFT_MARK, DRAFT_NOT_CHECKED } from '@/src/lib/sessionScriptWords';
import type { DrillLibraryRow } from '@/src/server/pilot/drillLibraryV3';
import type { EasierOptions, FamilyPrerequisites, RecordedLevel } from '@/src/server/pilot/regressionLibrary';

import s from '../constraint-library/GearPegs.module.css';

// The Regression Library (CAP-D-011, lane REGLAD-1): what the drill library
// records about easier options for one drill. A drill's own content records one
// easier step (its Easier (A) level); beside it, the easier options coaches
// recorded (lane EASYLINK-1), listed as written and followed no further, with the
// one write on this page: add or remove such a link. Same-skill drills and
// registry families are named as what they are. Draft and lifecycle words are the drill page's.

const KIOSK_TEXT = 'in-data-[surface=kiosk]:text-[length:var(--t-md)]';
const MATCHES_SHOWN = 25;
const LIST_FAILED = 'Unable to load the drill library.';
const OPTIONS_FAILED = 'Unable to load what the library records for this drill.';
const LINK_FAILED = 'That did not save.';
const LINK_REFUSALS: Record<string, string> = {
  LINK_EXISTS: 'That drill is already recorded as an easier option for this one.',
  SAME_DRILL: 'A drill cannot be an easier option for itself.',
  NOT_CURRENT_VERSION: 'Only the current version of a drill can be linked.',
};

/** True where the page draws itself in the new look: the drill on its pad, and what is easier on the pegs under it. One
 *  page, two drawings: only what the same words are drawn on is chosen. Read from the page, so that no part wears another. */
const NewLook = createContext(false);
function useHang() {
  const newLook = useContext(NewLook);
  return (old: string, pegs: string, paper = false) =>
    newLook ? { className: pegs, ...(paper ? { 'data-paper': true } : {}) } : { className: old };
}
/** A refusal said under a long card is brought to whoever pressed higher up on it. */
const intoSight = (said: HTMLElement | null) => said?.scrollIntoView?.({ block: 'nearest' });
const byName = (a: { name: string; drill_id: string }, b: { name: string; drill_id: string }) =>
  a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }) || a.drill_id.localeCompare(b.drill_id);

/** As the drill page marks a field for a coach: the draft mark, nothing when not a draft, "not checked" otherwise. */
function DraftMark({ draft, labelled }: { draft: boolean | null; labelled: boolean | null }) {
  const hang = useHang();
  if (labelled === true && draft === false) return null;
  if (labelled === true && draft === true) return <span className="badge badge--filed ml-[var(--s2)]"><i aria-hidden="true">◉</i>{AI_DRAFT_MARK}</span>;
  return <span {...hang(`ml-[var(--s2)] text-[length:var(--t-sm)] ${KIOSK_TEXT} text-[color:var(--bone-200)]`, `ml-[var(--s2)] ${s.unsure}`)}>({DRAFT_NOT_CHECKED})</span>;
}

function DrillLink({ id, children }: { id: string; children: ReactNode }) {
  const hang = useHang();
  // The link carries the gym-floor height itself: the app's 44px floor (globals.css) skips links.
  return <Link {...hang('inline-flex min-h-[var(--tap)] items-center underline', s.drill)} href={`/coach/drills?drill_id=${encodeURIComponent(id)}`}>{children}</Link>;
}

/** `hung`: what the card hangs under, in the new look: a ball for a level that is recorded, nothing for one that is not. */
function Section({ title, hung = '', children }: { title: string; hung?: string; children: ReactNode }) {
  const hang = useHang();
  return (
    <section {...hang('mat-leather rounded-[var(--r-lg)] p-[var(--s4)]', `${s.card} ${hung}`, true)}>
      <h2 {...hang('t-body font-semibold text-[color:var(--bone-100)]', s.title)}>{title}</h2>
      <div {...hang('mt-[var(--s2)] space-y-[var(--s2)]', s.inside)}>{children}</div>
    </section>
  );
}

function LevelBody({ level, labelled, missing }: { level: RecordedLevel | null; labelled: boolean | null; missing: string }) {
  if (!level) return <p className="t-body">{missing}</p>;
  return (
    <>
      <p className="t-body">
        {scaleLevelName(level.scale_level)} · {humanizeContactLevel(level.contact_level)}
        {level.authoring_state !== 'authored' ? ' · draft, not floor-validated' : ''}
        <DraftMark draft={level.draft} labelled={labelled} />
      </p>
      {level.demand_description && <p className="t-body">{level.demand_description}</p>}
      {level.constraint_applied && <p className="t-body"><span className="font-semibold">Constraint:</span> {level.constraint_applied}</p>}
      {level.coach_watch_point && <p className="t-body"><span className="font-semibold">Watch for:</span> {level.coach_watch_point}</p>}
    </>
  );
}

function familyLine(family: FamilyPrerequisites): string {
  switch (family.status) {
    case 'no_skill': return 'This drill has no primary skill recorded.';
    case 'no_family': return 'No skill family owns this drill\u2019s skill.';
    case 'across_all': return `${family.family_name} runs across all families; the registry says: “${family.registry_text}”.`;
    case 'families':
      return family.prerequisites.length === 0
        ? `Nothing comes before ${family.family_name} in the registry.`
        : `${family.family_name} needs: ${family.prerequisites.map((p) => p.name).join(', ')}.`;
  }
}

const NONE_RECORDED = 'No drill in this library is recorded as an easier version of this one. The library records one easier step per drill: its Easier (A) level.';

type Opener = (id: string, keep?: boolean) => Promise<void>;

/** The links coaches recorded on this drill, one step, alphabetical; and the add and remove writes. */
function RecordedLinks({ options, drills, open }: { options: EasierOptions; drills: DrillLibraryRow[] | null; open: Opener }) {
  const { drill } = options;
  const links = options.easier_links;
  const newLook = useContext(NewLook);
  const hang = useHang();
  const [choice, setChoice] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [writeError, setWriteError] = useState<string | null>(null);
  // A write that returns after the coach opened another drill does not reopen this one (review on #2530).
  const shown = useRef(true);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);
  const choices = useMemo(() => {
    const linked = new Set((links ?? []).map((link) => link.drill_id));
    return (drills ?? []).filter((row) => row.drill_id !== drill.drill_id && !linked.has(row.drill_id)).sort(byName);
  }, [drills, links, drill.drill_id]);

  async function send(method: 'POST' | 'DELETE', query: string, body?: Record<string, unknown>) {
    setBusy(true);
    setWriteError(null);
    try {
      const response = await fetch(`${apiBase()}/api/pilot/coach/regression-library/easier-links${query}`, {
        method,
        credentials: 'include',
        ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}),
      });
      if (!response.ok) {
        const payload = (await response.json().catch(() => ({}))) as { error?: string; code?: string };
        throw new Error((payload.code ? LINK_REFUSALS[payload.code] : undefined) ?? payload.error ?? LINK_FAILED);
      }
      if (method === 'POST') {
        setChoice('');
        setNote('');
      }
      if (shown.current) await open(drill.drill_id, true);
    } catch (error) {
      setWriteError(failure(error, LINK_FAILED));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Section title="Easier options coaches recorded">
      {links === null && <p className="t-body">The easier options coaches recorded could not be read.</p>}
      {links !== null && links.length === 0 && <p className="t-body">{NONE_RECORDED}</p>}
      {links !== null && links.length > 0 && (
        <ul {...hang('space-y-[var(--s2)]', s.rows)}>
          {links.map((link) => (
            <li key={link.link_id} {...hang('t-data', `t-data ${s.row}`)}>
              <button type="button" className="btn btn--ghost btn--tap" onClick={() => void open(link.drill_id)}>{link.name}</button>
              {' · '}{link.difficulty}
              {link.lifecycle ? ` · ${LIFECYCLE_LABELS[link.lifecycle] ?? link.lifecycle}` : ''}
              {link.version !== link.recorded_version ? ` · Recorded on version ${link.recorded_version}.` : ''}
              <p className="t-body">
                An easier option, recorded by {link.recorded_by_role === 'coach' ? 'a coach' : 'an organization admin'}
                {formatGymDate(link.recorded_at) ? ` on ${formatGymDate(link.recorded_at)}` : ''}.
              </p>
              {link.note && <p className="t-body">“{link.note}”</p>}
              <button type="button" className="btn btn--ghost btn--tap" disabled={busy}
                onClick={() => void send('DELETE', `?link_id=${encodeURIComponent(link.link_id)}`)}>
                Remove this link
              </button>
            </li>
          ))}
        </ul>
      )}

      {!drill.current_version ? (
        <p className="t-body">Open the current version of this drill to add an easier option.</p>
      ) : (
        <form {...hang('space-y-[var(--s2)]', s.add)} onSubmit={(event) => {
          event.preventDefault();
          void send('POST', '', { drill_id: drill.drill_id, easier_drill_id: choice, note });
        }}>
          <h3 {...hang('t-label mt-[var(--s2)]', s.sub)}>Add an easier option</h3>
          <div className="field">
            <label className="t-label" htmlFor="easier-option-drill">Drill</label>
            <select id="easier-option-drill" className="select input--kiosk" value={choice} required disabled={!drills || busy}
              onChange={(event) => setChoice(event.target.value)}>
              <option value="">{drills ? 'Choose a drill…' : 'Loading drills…'}</option>
              {choices.map((row) => <option key={row.drill_id} value={row.drill_id}>{row.name} · {row.difficulty}</option>)}
            </select>
          </div>
          <div className="field">
            <label className="t-label" htmlFor="easier-option-note">Note (optional)</label>
            <textarea id="easier-option-note" className="textarea" rows={2} maxLength={300} value={note} disabled={busy}
              onChange={(event) => setNote(event.target.value)} />
          </div>
          <button type="submit" className="btn btn--tap" disabled={busy || !choice}>Record as an easier option</button>
        </form>
      )}
      {writeError && <p {...hang('t-body', `t-body ${s.refused}`)} role="alert" ref={newLook ? intoSight : undefined}>{writeError}</p>}
    </Section>
  );
}

function EasierOptionsView({ options, drills, open }: { options: EasierOptions; drills: DrillLibraryRow[] | null; open: Opener }) {
  const { drill } = options;
  const bands = options.earlier_bands;
  const newLook = useContext(NewLook);
  const hang = useHang();
  return (
    <div {...hang('space-y-[var(--s4)]', `${s.pegs} ${s.bench}`)}>
      <header className={newLook ? s.pad : undefined} data-own={newLook || undefined}>
        {newLook && <i className={s.loops} aria-hidden="true" />}
        <h2 className={newLook ? s.drillName : 't-command'} style={newLook ? undefined : { fontSize: 'var(--t-lg)' }}><DrillLink id={drill.drill_id}>{drill.name}</DrillLink></h2>
        <p {...hang('t-body mt-[var(--s1)] text-[color:var(--bone-300)]', s.also)}>
          {drill.discipline} / {drill.category} · {drill.difficulty}
          <DraftMark draft={drill.difficulty_draft} labelled={drill.labelled} />
          {drill.lifecycle ? ` · ${LIFECYCLE_LABELS[drill.lifecycle] ?? drill.lifecycle}` : ''}
        </p>
        {!drill.current_version && <p {...hang('t-body mt-[var(--s1)]', s.also)}>This is not the current version of this drill.</p>}
      </header>

      <Section title="As designed: Standard (B)" hung={options.as_designed ? s.heavy : ''}>
        <LevelBody level={options.as_designed} labelled={drill.labelled} missing="No Standard level is recorded for this drill." />
      </Section>
      <Section title="One step easier, inside this drill: Easier (A)" hung={options.easier ? s.light : ''}>
        <LevelBody level={options.easier} labelled={drill.labelled} missing="No easier level is recorded for this drill." />
      </Section>
      <RecordedLinks key={drill.drill_id} options={options} drills={drills} open={open} />

      <Section title="Same skill, earlier difficulty band">
        {bands.status === 'no_skill' && <p className="t-body">This drill has no primary skill recorded, so no same-skill drill can be read.</p>}
        {bands.status === 'band_not_ordered' && <p className="t-body">This drill&apos;s difficulty band is not one the library orders.</p>}
        {bands.status === 'listed' && (
          <>
            <p {...hang('t-body text-[color:var(--bone-300)]', 't-body')}>
              Difficulty is what a drill needs before it can be tried, not how hard a level is run. These drills are
              listed because their records share this drill&apos;s skill; being listed here does not record one as an
              easier version of it, and the order is only the band.
            </p>
            {bands.bands.length === 0 && <p className="t-body">No drill of this skill is recorded at an earlier band.</p>}
            {bands.bands.map((group) => (
              <div key={group.band}>
                <h3 {...hang('t-label mt-[var(--s2)]', s.sub)}>{group.band}</h3>
                <ul {...hang('space-y-[var(--s1)]', s.rows)}>
                  {group.drills.map((row) => (
                    <li key={row.drill_id} {...hang('t-data', `t-data ${s.row}`)}>
                      <DrillLink id={row.drill_id}>{row.name}</DrillLink>
                      {' · '}{row.difficulty}<DraftMark draft={row.difficulty_draft} labelled={row.labelled} />
                      {' · '}{row.discipline} / {row.category}
                      {row.lifecycle ? ` · ${LIFECYCLE_LABELS[row.lifecycle] ?? row.lifecycle}` : ''}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </>
        )}
      </Section>

      <Section title="What this skill's family needs first (skill registry)">
        <p className="t-body">{familyLine(options.family)}</p>
      </Section>
    </div>
  );
}

async function readJson<T>(url: string, signal: AbortSignal, failure: string): Promise<T> {
  const response = await fetch(url, { credentials: 'include', signal });
  if (!response.ok) throw new Error(failure);
  return (await response.json()) as T;
}
const failure = (error: unknown, fallback: string) => (error instanceof Error ? error.message : fallback);

export default function RegressionLibraryPage() {
  const newLook = useRoomLook('gearPegs') === 'new';
  const hang = (old: string, pegs: string, paper = false) =>
    newLook ? { className: pegs, ...(paper ? { 'data-paper': true } : {}) } : { className: old };
  const [drills, setDrills] = useState<DrillLibraryRow[] | null>(null);
  const [drillId, setDrillId] = useState('');
  const [options, setOptions] = useState<EasierOptions | null>(null);
  const [search, setSearch] = useState('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // One drill's options; a later choice aborts an earlier read still on its way.
  const openRef = useRef<AbortController | null>(null);
  // keep: a reload after a write, with the entry left on screen while it reads.
  async function openDrill(id: string, keep = false) {
    openRef.current?.abort();
    const controller = new AbortController();
    openRef.current = controller;
    setDrillId(id);
    setErrorMessage(null);
    if (!keep) setOptions(null);
    try {
      const payload = await readJson<EasierOptions>(`${apiBase()}/api/pilot/coach/regression-library?drill_id=${encodeURIComponent(id)}`,
        controller.signal, OPTIONS_FAILED);
      if (!controller.signal.aborted) setOptions(payload);
    } catch (error) {
      // A failed reload after a write drops the entry it would have replaced, never leaves it stale.
      if (!controller.signal.aborted) {
        setOptions(null);
        setErrorMessage(failure(error, OPTIONS_FAILED));
      }
    }
  }

  // The drills the drill page lists a coach, through the same route; and a drill named in ?drill_id=,
  // opened behind an await so no state is set while the effect body runs (as /coach/drills does).
  useEffect(() => {
    const controller = new AbortController();
    const arrival = new URLSearchParams(window.location.search).get('drill_id')?.trim() ?? '';
    void (async () => {
      await Promise.resolve();
      if (arrival && !controller.signal.aborted) void openDrill(arrival);
      try {
        const payload = await readJson<{ drills?: DrillLibraryRow[] }>(`${apiBase()}/api/pilot/drill-library`, controller.signal, LIST_FAILED);
        if (!controller.signal.aborted) setDrills(payload.drills ?? []);
      } catch (error) {
        if (!controller.signal.aborted) setErrorMessage(failure(error, LIST_FAILED));
      }
    })();
    return () => {
      controller.abort();
      openRef.current?.abort();
    };
  }, []);

  const matches = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return needle ? (drills ?? []).filter((drill) => drill.name.toLowerCase().includes(needle)) : [];
  }, [drills, search]);

  return (
    <KioskSurface>
      <RoleSessionGate allowedRoles={['coach', 'admin']}>
        <main className="room room--floor min-h-screen bg-[var(--hide-950)] p-[var(--s5)] text-[color:var(--bone-200)]">
          <div {...hang('mx-auto w-full max-w-4xl space-y-[var(--s4)]', s.room)}>
            <header className={newLook ? s.top : undefined}>
              <p className="t-eyebrow">Coach Workspace</p>
              <h1 className="t-command mt-[var(--s3)]" style={newLook ? undefined : { fontSize: 'var(--t-xl)' }}>Regression Library</h1>
              <p {...hang('t-body mt-[var(--s3)] text-[color:var(--bone-300)]', 't-body')}>
                For one drill, what the drill library records about easier options: its own Easier (A) level, the easier options coaches recorded, and related records named as what they are.
              </p>
            </header>

            <div {...hang('field', `field ${s.find}`)}>
              <label className="t-label" htmlFor="regression-search">Find a drill</label>
              <input id="regression-search" className="input input--kiosk" value={search}
                placeholder={drills ? 'Drill name…' : 'Loading drills…'} onChange={(e) => setSearch(e.target.value)} />
            </div>
            {search.trim() && drills && (
              matches.length === 0 ? <p {...hang('t-body', `t-body ${s.slip}`, true)}>No drill name matches this search.</p> : (
                <ul {...hang('space-y-[var(--s1)]', s.found)}>
                  {matches.slice(0, MATCHES_SHOWN).map((drill) => (
                    <li key={drill.drill_id}>
                      <button type="button" className="btn btn--ghost btn--tap" onClick={() => { setSearch(''); void openDrill(drill.drill_id); }}>
                        {drill.name} · {drill.difficulty}
                      </button>
                    </li>
                  ))}
                  {matches.length > MATCHES_SHOWN && (
                    <li {...hang('t-body', `t-body ${s.slip}`, true)}>Showing the first {MATCHES_SHOWN} matches; type more of the name.</li>
                  )}
                </ul>
              )
            )}

            {errorMessage && (
              <div className="alert alert--warning" role="alert">
                <span className="alert-icon" aria-hidden="true">▲</span>
                <div className="alert-body">
                  <p className="alert-title">Failed</p>
                  <p className="alert-msg">{errorMessage}</p>
                </div>
              </div>
            )}

            {drillId && !options && !errorMessage && (
              <p {...hang('working py-[var(--s7)] text-center', `working ${s.slip}`, true)}>Loading...</p>
            )}
            {options && <NewLook.Provider value={newLook}><EasierOptionsView options={options} drills={drills} open={openDrill} /></NewLook.Provider>}

            <div>
              <Link href="/coach/drills" className="btn btn--ghost btn--tap">Open the Drill Library</Link>
            </div>
          </div>
        </main>
      </RoleSessionGate>
    </KioskSurface>
  );
}
