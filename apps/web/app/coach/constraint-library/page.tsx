'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import KioskSurface from '@/components/KioskSurface';
import RoleSessionGate from '@/components/RoleSessionGate';
import { useRoomLook } from '@/components/look/roomLook';
import { apiBase } from '@/lib/apiBase';
import { LIFECYCLE_LABELS, scaleLevelName } from '@/src/lib/drillPresentation';
import { AI_DRAFT_MARK, DRAFT_NOT_CHECKED } from '@/src/lib/sessionScriptWords';
import type { ConstraintEntry, ConstraintLibrary, ConstraintUse } from '@/src/server/pilot/constraintLibrary';

import s from './GearPegs.module.css';

// The Constraint Library (CAP-F-007, lane CONSTR-1): the constraints the gym's
// drills already use, written into their scale levels, browsable and searchable
// in one place. Read-only, as the Cue Library is: a constraint is written on its
// drill (the drill's Edit form), never here. No invented content and no
// grouping beyond identical text: an empty library says none is written yet.
// Each drill level shows what the drill page shows a coach about it -- where it
// stands in this gym, and whether it is a draft -- in the drill page's words.

const KIOSK_TEXT = 'in-data-[surface=kiosk]:text-[length:var(--t-md)]';

/** The search runs over what the page shows: the constraint's spellings and the drill names. */
function matches(entry: ConstraintEntry, search: string): boolean {
  const needle = search.trim().toLowerCase();
  if (!needle) return true;
  return [entry.text, ...entry.also_written, ...entry.uses.map((use) => use.drill_name)]
    .some((text) => text.toLowerCase().includes(needle));
}

/**
 * As the drill page marks a scale level for a coach (DrillDetail.tsx): the draft mark, nothing when
 * the label says not a draft, and "draft status not checked" otherwise -- a version with no label row,
 * or a failed read, included (the drill page says that once under its header). Unknown never looks done.
 */
function DraftMark({ use, newLook }: { use: ConstraintUse; newLook: boolean }) {
  if (use.labelled === true && use.draft === false) return null;
  if (use.labelled === true && use.draft === true) {
    return <span className="badge badge--filed ml-[var(--s2)]"><i aria-hidden="true">◉</i>{AI_DRAFT_MARK}</span>;
  }
  return (
    <span className={newLook ? `ml-[var(--s2)] ${s.unsure}` : `ml-[var(--s2)] font-[family-name:var(--font-body)] text-[length:var(--t-sm)] ${KIOSK_TEXT} text-[color:var(--bone-200)]`}>
      ({DRAFT_NOT_CHECKED})
    </span>
  );
}

function UseLine({ use, newLook }: { use: ConstraintUse; newLook: boolean }) {
  return (
    <li className={newLook ? `t-data ${s.use}` : 't-data'}>
      {/* One link per drill level: it carries the gym-floor height itself, because the
          app's 44px floor (globals.css) deliberately skips links (as the Cue Library's). */}
      <Link
        className={newLook ? s.drill : 'inline-flex min-h-[var(--tap)] items-center underline'}
        href={`/coach/drills?drill_id=${encodeURIComponent(use.drill_id)}`}
      >
        {use.drill_name}
      </Link>
      {' · '}{scaleLevelName(use.scale_level)}
      {' · '}{use.discipline} / {use.category}
      {use.lifecycle ? ` · ${LIFECYCLE_LABELS[use.lifecycle] ?? use.lifecycle}` : ''}
      {use.authoring_state && use.authoring_state !== 'authored' ? ' · draft, not floor-validated' : ''}
      <DraftMark use={use} newLook={newLook} />
    </li>
  );
}

export default function ConstraintLibraryPage() {
  // The page's own drawing in the new look: a peg board of strike pads, one for each constraint. One page, two drawings:
  // only what the same words are drawn on is chosen here.
  const newLook = useRoomLook('gearPegs') === 'new';
  const hang = (old: string, pegs: string, paper = false) =>
    newLook ? { className: pegs, ...(paper ? { 'data-paper': true } : {}) } : { className: old };
  const [library, setLibrary] = useState<ConstraintLibrary | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [search, setSearch] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(`${apiBase()}/api/pilot/coach/constraint-library`, {
          credentials: 'include',
          signal: controller.signal,
        });
        if (!response.ok) throw new Error('Unable to load the constraint library.');
        const payload = (await response.json()) as Partial<ConstraintLibrary>;
        if (controller.signal.aborted) return;
        setLibrary({ entries: payload.entries ?? [], levels_without_constraint: payload.levels_without_constraint ?? 0 });
      } catch (error) {
        // An aborted load is the page unmounting, not a failure to report.
        if (controller.signal.aborted) return;
        setErrorMessage(error instanceof Error ? error.message : 'Unable to load the constraint library.');
      }
    })();
    return () => controller.abort();
  }, []);

  const shown = useMemo(() => (library?.entries ?? []).filter((entry) => matches(entry, search)), [library, search]);
  const loading = !library && !errorMessage;
  const written = (entry: ConstraintEntry) => (
    <>
      {/* pre-wrap: two entries can differ only in the spacing or line breaks inside their text
          (different wording is never merged), so the spacing is shown as written. */}
      <h2 {...hang('t-body whitespace-pre-wrap font-semibold text-[color:var(--bone-100)]', `${s.says} ${s.asWritten}`)}>&ldquo;{entry.text}&rdquo;</h2>
      {entry.also_written.length > 0 && (
        <p {...hang('t-body mt-[var(--s1)] whitespace-pre-wrap text-[color:var(--bone-300)]', `${s.also} ${s.asWritten}`)}>
          Also written as: {entry.also_written.map((text) => `“${text}”`).join(', ')}
        </p>
      )}
    </>
  );

  return (
    <KioskSurface>
      <RoleSessionGate allowedRoles={['coach', 'admin']}>
        <main className="room room--floor min-h-screen bg-[var(--hide-950)] p-[var(--s5)] text-[color:var(--bone-200)]">
          <div {...hang('mx-auto w-full max-w-4xl', s.room)}>
            <header {...hang('mb-[var(--s5)]', s.top)}>
              <p className="t-eyebrow">Coach Workspace</p>
              <h1 className="t-command mt-[var(--s3)]" style={newLook ? undefined : { fontSize: 'var(--t-xl)' }}>Constraint Library</h1>
              <p {...hang('t-body mt-[var(--s3)] text-[color:var(--bone-300)]', 't-body')}>
                Every constraint written into a drill&apos;s scale levels, searchable in one place.
                Read-only: constraints are written on their drills.
              </p>
            </header>

            <div {...hang('field mb-[var(--s4)]', `field ${s.find}`)}>
              <label className="t-label" htmlFor="constraint-search">Search</label>
              <input id="constraint-search" className="input input--kiosk" value={search}
                placeholder="Constraint text or drill name…" onChange={(e) => setSearch(e.target.value)} />
            </div>

            {errorMessage && (
              <div className="alert alert--warning" role="alert">
                <span className="alert-icon" aria-hidden="true">▲</span>
                <div className="alert-body">
                  <p className="alert-title">Failed</p>
                  <p className="alert-msg">{errorMessage} Constraints may exist that are not shown here.</p>
                </div>
              </div>
            )}

            {loading ? (
              <div {...hang('flex justify-center py-[var(--s7)]', s.slip, true)}>
                <span className="working">Loading constraints...</span>
              </div>
            ) : library && shown.length === 0 ? (
              <div {...hang('mat-leather rounded-[var(--r-lg)]', `${s.pegs} ${s.bench} ${s.bare}`)}>
                <div className="empty">
                  <div className="empty-title">No constraints found</div>
                  <p className="empty-msg mx-auto">
                    {search.trim() && library.entries.length > 0
                      ? 'Nothing matches this search.'
                      : 'Constraints written into drill scale levels appear here; none is written yet.'}
                  </p>
                </div>
              </div>
            ) : (
              <ul {...hang('space-y-[var(--s4)]', shown.length > 0 ? s.pegs : '')} data-own={newLook || undefined}>
                {shown.map((entry) => (
                  <li key={entry.text} {...hang('mat-leather rounded-[var(--r-lg)] p-[var(--s4)]', s.tool)}>
                    {newLook ? <div className={s.pad}><i className={s.loops} aria-hidden="true" />{written(entry)}</div> : written(entry)}
                    <ul {...hang('mt-[var(--s2)] space-y-[var(--s1)]', s.uses, true)}>
                      {entry.uses.map((use) => (
                        <UseLine key={`${use.drill_id}-${use.scale_level}`} use={use} newLook={newLook} />
                      ))}
                    </ul>
                  </li>
                ))}
              </ul>
            )}

            {library && library.levels_without_constraint > 0 && (
              <p {...hang('t-body mt-[var(--s4)] text-[color:var(--bone-300)]', `t-body ${s.slip}`, true)}>
                {library.levels_without_constraint === 1
                  ? '1 drill level has no constraint written.'
                  : `${library.levels_without_constraint} drill levels have no constraint written.`}
              </p>
            )}

            <div className={newLook ? undefined : 'mt-[var(--s5)]'}>
              <Link href="/coach/drills" className="btn btn--ghost btn--tap">Open the Drill Library</Link>
            </div>
          </div>
        </main>
      </RoleSessionGate>
    </KioskSurface>
  );
}
