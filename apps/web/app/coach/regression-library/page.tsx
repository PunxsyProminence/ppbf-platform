'use client';

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import KioskSurface from '@/components/KioskSurface';
import RoleSessionGate from '@/components/RoleSessionGate';
import { apiBase } from '@/lib/apiBase';
import { humanizeContactLevel, LIFECYCLE_LABELS, scaleLevelName } from '@/src/lib/drillPresentation';
import { AI_DRAFT_MARK, DRAFT_NOT_CHECKED } from '@/src/lib/sessionScriptWords';
import type { DrillLibraryRow } from '@/src/server/pilot/drillLibraryV3';
import type { EasierOptions, FamilyPrerequisites, RecordedLevel } from '@/src/server/pilot/regressionLibrary';

// The Regression Library (CAP-D-011, lane REGLAD-1): what the drill library
// records about easier options for one drill. Read-only. The library records one easier
// step per drill (its Easier (A) level) and no drill as an easier version of
// another, so the page says so; same-skill drills and registry families are named
// as what they are. Draft and lifecycle words are the drill page's.

const KIOSK_TEXT = 'in-data-[surface=kiosk]:text-[length:var(--t-md)]';
const MATCHES_SHOWN = 25;
const LIST_FAILED = 'Unable to load the drill library.';
const OPTIONS_FAILED = 'Unable to load what the library records for this drill.';

/** As the drill page marks a field for a coach: the draft mark, nothing when not a draft, "not checked" otherwise. */
function DraftMark({ draft, labelled }: { draft: boolean | null; labelled: boolean | null }) {
  if (labelled === true && draft === false) return null;
  if (labelled === true && draft === true) return <span className="badge badge--filed ml-[var(--s2)]"><i aria-hidden="true">◉</i>{AI_DRAFT_MARK}</span>;
  return <span className={`ml-[var(--s2)] text-[length:var(--t-sm)] ${KIOSK_TEXT} text-[color:var(--bone-200)]`}>({DRAFT_NOT_CHECKED})</span>;
}

function DrillLink({ id, children }: { id: string; children: ReactNode }) {
  // The link carries the gym-floor height itself: the app's 44px floor (globals.css) skips links.
  return <Link className="inline-flex min-h-[var(--tap)] items-center underline" href={`/coach/drills?drill_id=${encodeURIComponent(id)}`}>{children}</Link>;
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mat-leather rounded-[var(--r-lg)] p-[var(--s4)]">
      <h2 className="t-body font-semibold text-[color:var(--bone-100)]">{title}</h2>
      <div className="mt-[var(--s2)] space-y-[var(--s2)]">{children}</div>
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

function EasierOptionsView({ options }: { options: EasierOptions }) {
  const { drill } = options;
  const bands = options.earlier_bands;
  return (
    <div className="space-y-[var(--s4)]">
      <header>
        <h2 className="t-command" style={{ fontSize: 'var(--t-lg)' }}><DrillLink id={drill.drill_id}>{drill.name}</DrillLink></h2>
        <p className="t-body mt-[var(--s1)] text-[color:var(--bone-300)]">
          {drill.discipline} / {drill.category} · {drill.difficulty}
          <DraftMark draft={drill.difficulty_draft} labelled={drill.labelled} />
          {drill.lifecycle ? ` · ${LIFECYCLE_LABELS[drill.lifecycle] ?? drill.lifecycle}` : ''}
        </p>
        {!drill.current_version && <p className="t-body mt-[var(--s1)]">This is not the current version of this drill.</p>}
      </header>

      <Section title="As designed: Standard (B)">
        <LevelBody level={options.as_designed} labelled={drill.labelled} missing="No Standard level is recorded for this drill." />
      </Section>
      <Section title="One step easier, inside this drill: Easier (A)">
        <LevelBody level={options.easier} labelled={drill.labelled} missing="No easier level is recorded for this drill." />
      </Section>
      <p className="t-body">
        No drill in this library is recorded as an easier version of this one. The library records one easier step
        per drill: its Easier (A) level.
      </p>

      <Section title="Same skill, earlier difficulty band">
        {bands.status === 'no_skill' && <p className="t-body">This drill has no primary skill recorded, so no same-skill drill can be read.</p>}
        {bands.status === 'band_not_ordered' && <p className="t-body">This drill&apos;s difficulty band is not one the library orders.</p>}
        {bands.status === 'listed' && (
          <>
            <p className="t-body text-[color:var(--bone-300)]">
              Difficulty is what a drill needs before it can be tried, not how hard a level is run. These drills are
              listed because their records share this drill&apos;s skill; none is recorded as an easier version of it,
              and the order is only the band.
            </p>
            {bands.bands.length === 0 && <p className="t-body">No drill of this skill is recorded at an earlier band.</p>}
            {bands.bands.map((group) => (
              <div key={group.band}>
                <h3 className="t-label mt-[var(--s2)]">{group.band}</h3>
                <ul className="space-y-[var(--s1)]">
                  {group.drills.map((row) => (
                    <li key={row.drill_id} className="t-data">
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
  const [drills, setDrills] = useState<DrillLibraryRow[] | null>(null);
  const [drillId, setDrillId] = useState('');
  const [options, setOptions] = useState<EasierOptions | null>(null);
  const [search, setSearch] = useState('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // One drill's options; a later choice aborts an earlier read still on its way.
  const openRef = useRef<AbortController | null>(null);
  async function openDrill(id: string) {
    openRef.current?.abort();
    const controller = new AbortController();
    openRef.current = controller;
    setDrillId(id);
    setOptions(null);
    setErrorMessage(null);
    try {
      const payload = await readJson<EasierOptions>(`${apiBase()}/api/pilot/coach/regression-library?drill_id=${encodeURIComponent(id)}`,
        controller.signal, OPTIONS_FAILED);
      if (!controller.signal.aborted) setOptions(payload);
    } catch (error) {
      if (!controller.signal.aborted) setErrorMessage(failure(error, OPTIONS_FAILED));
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
          <div className="mx-auto w-full max-w-4xl space-y-[var(--s4)]">
            <header>
              <p className="t-eyebrow">Coach Workspace</p>
              <h1 className="t-command mt-[var(--s3)]" style={{ fontSize: 'var(--t-xl)' }}>Regression Library</h1>
              <p className="t-body mt-[var(--s3)] text-[color:var(--bone-300)]">
                For one drill, what the drill library records about easier options: its own Easier (A) level, and related records named as what they are. Read-only.
              </p>
            </header>

            <div className="field">
              <label className="t-label" htmlFor="regression-search">Find a drill</label>
              <input id="regression-search" className="input input--kiosk" value={search}
                placeholder={drills ? 'Drill name…' : 'Loading drills…'} onChange={(e) => setSearch(e.target.value)} />
            </div>
            {search.trim() && drills && (
              matches.length === 0 ? <p className="t-body">No drill name matches this search.</p> : (
                <ul className="space-y-[var(--s1)]">
                  {matches.slice(0, MATCHES_SHOWN).map((drill) => (
                    <li key={drill.drill_id}>
                      <button type="button" className="btn btn--ghost btn--tap" onClick={() => { setSearch(''); void openDrill(drill.drill_id); }}>
                        {drill.name} · {drill.difficulty}
                      </button>
                    </li>
                  ))}
                  {matches.length > MATCHES_SHOWN && (
                    <li className="t-body">Showing the first {MATCHES_SHOWN} matches; type more of the name.</li>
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
              <p className="working py-[var(--s7)] text-center">Loading...</p>
            )}
            {options && <EasierOptionsView options={options} />}

            <div>
              <Link href="/coach/drills" className="btn btn--ghost btn--tap">Open the Drill Library</Link>
            </div>
          </div>
        </main>
      </RoleSessionGate>
    </KioskSurface>
  );
}
