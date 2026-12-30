'use client';

import { type RefObject, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import Link from 'next/link';

import RoleSessionGate from '@/components/RoleSessionGate';
import { getRoleSessionSnapshot, subscribeRoleSession } from '@/components/roleSession';
import { apiBase } from '@/lib/apiBase';
import BackHome from '@/components/BackHome';
import RoleLink from '@/components/RoleLink';
import { useRoomLook } from '@/components/look/roomLook';

import s from './MailRoom.module.css';

/**
 * Loading a gym's roster from a spreadsheet.
 *
 * The screen is built around one rule: you see exactly what will happen before
 * anything happens. Checking a file produces a plan; nothing is written until
 * that plan has been read and the second button pressed. Loading forty real
 * children is not an action anyone should discover the shape of afterwards.
 *
 * The preview and the commit are produced by the SAME server-side planning
 * function, so what is approved is what runs -- not a second implementation
 * that can drift from it.
 */

type Outcome = 'create' | 'skip_exists' | 'reject';

interface RowPlan {
  line: number;
  athlete_id: string;
  full_name: string;
  outcome: Outcome;
  reason: string;
}

interface ImportResult {
  /** The text this is the answer to. Add sends this one. */
  csv: string;
  committed: boolean;
  rows: RowPlan[];
  counts: { create: number; skip_exists: number; reject: number };
}

const OUTCOME_LABEL: Record<Outcome, string> = {
  create: 'Will be added',
  skip_exists: 'Already on the roster',
  reject: 'Cannot be added',
};

const COMMITTED_LABEL: Record<Outcome, string> = {
  create: 'Added',
  skip_exists: 'Already on the roster',
  reject: 'Not added',
};

function RosterImportConsole() {
  const [csv, setCsv] = useState('');
  const [result, setResult] = useState<ImportResult | null>(null);
  const [errorMessage, setErrorMessage] = useState('');
  const [isBusy, setIsBusy] = useState(false);
  // The export is organization-admin only (its page and its API), so a coach
  // following that link would be bounced away. Read the way the door register
  // reads it: from the session store, deciding a link and nothing else.
  const session = useSyncExternalStore(subscribeRoleSession, getRoleSessionSnapshot, () => null);
  const canExport = session?.role === 'admin';
  // In the new look this is the goods-in hatch of the mail room (MailRoom.module.css): the same words, controls and requests.
  const newLook = useRoomLook('paperwork') === 'new';
  const hang = (old: string, made?: string, paper = false) =>
    newLook ? { className: made, ...(paper ? { 'data-paper': true } : {}) } : { className: old };
  const door = newLook ? 'btn btn--ghost' : 'inline-flex min-h-[44px] items-center border-2 border-[var(--black)] bg-[var(--canvas-tan-light)] px-4 text-xs font-bold uppercase tracking-[0.12em]';

  // What the server said is brought into sight: under a long pasted roster it would land off a phone's screen.
  const answer = useRef<HTMLElement>(null);
  // Reached with Tab, the browser brings only the line with the caret into sight, which can stop under the top bar.
  const intoSight = (box: HTMLElement) => { window.requestAnimationFrame(() => box.scrollIntoView?.({ block: 'nearest' })); };
  useEffect(() => {
    if (newLook && (result || errorMessage)) answer.current?.scrollIntoView?.({ block: 'nearest' });
  }, [newLook, result, errorMessage]);

  // What the box holds at this moment, and how many chosen files are still being read into it. Somebody can paste or
  // choose another roster while a check is out: its answer is then about a text that is gone, and is dropped.
  const box = useRef('');
  const filesBeingRead = useRef(0);

  async function send(commit: boolean) {
    // Add loads the text whose plan is on the page, and no other.
    const sent = commit && result ? result.csv : csv;
    const isOutOfDate = () => !commit && (box.current !== sent || filesBeingRead.current > 0);
    setIsBusy(true);
    setErrorMessage('');
    try {
      const response = await fetch(`${apiBase()}/api/pilot/admin/roster-import`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ csv: sent, commit }),
      });
      const payload = (await response.json().catch(() => ({}))) as {
        error?: string;
        committed?: boolean;
        rows?: RowPlan[];
        counts?: ImportResult['counts'];
      };
      if (!response.ok) {
        throw new Error(payload.error || 'That file could not be read.');
      }
      if (isOutOfDate()) return;
      setResult({
        csv: sent,
        committed: payload.committed === true,
        rows: payload.rows ?? [],
        counts: payload.counts ?? { create: 0, skip_exists: 0, reject: 0 },
      });
    } catch (error) {
      if (isOutOfDate()) return;
      // The plan is cleared on failure. Leaving a previous preview on screen
      // beside a new error would invite someone to press Add against a plan
      // that no longer describes the file in the box.
      setResult(null);
      setErrorMessage(error instanceof Error ? error.message : 'That file could not be read.');
    } finally {
      setIsBusy(false);
    }
  }

  async function readFile(file: File) {
    setErrorMessage('');
    setResult(null);
    filesBeingRead.current += 1;
    try {
      const text = await file.text();
      box.current = text;
      setCsv(text);
    } catch {
      setErrorMessage('That file could not be read.');
    } finally {
      filesBeingRead.current -= 1;
    }
  }

  const previewed = result !== null && !result.committed;

  return (
    <main className="min-h-screen bg-[var(--canvas-tan)] px-4 py-8 text-[var(--black)]">
      <div {...hang('mx-auto max-w-4xl', s.room)}>
        <p {...hang('text-[length:var(--t-xs)] font-mono uppercase tracking-[0.3em] text-[color:var(--brass-800)]', `t-eyebrow ${s.over}`)}>
          Roster
        </p>
        <h1 {...hang('mt-2 font-display text-3xl font-black tracking-tight')}>Load a Roster</h1>
        <p {...hang('mt-2 text-sm leading-6 text-[var(--gray-dark)]', s.says)}>
          Paste a spreadsheet or choose a file. Nothing is written until you have seen what it would
          do and pressed Add. An athlete already on the roster is never overwritten, and nobody gets
          a sign-in from this screen &mdash; PINs are issued afterwards.
          <span className="mt-2 block">
            Every athlete needs a coach: put the account ID of an active coach in this gym in the
            Coach account ID column. When a coach loads the file, a blank Coach cell means that
            coach; when an admin loads it, the cell has to be filled in.
          </span>
        </p>

        <div {...hang('mt-4 flex flex-wrap gap-3', s.doors)}>
          <BackHome className={door} />
          {canExport ? (
            <Link
              href="/admin/export"
              className={door}
            >
              Export the roster first
            </Link>
          ) : null}
          {/* Where the PINs are issued afterwards (lane AS-10, OFF-21). Shown only to the roles Gym
              Office admits; this page also admits a coach. */}
          <RoleLink
            href="/admin/people?tab=add-athlete"
            roles={['admin', 'platform_owner']}
            className={door}
          >
            Gym Office
          </RoleLink>
        </div>

        <section {...hang('mt-6 border-2 border-[var(--black)] bg-[var(--canvas-tan-light)] p-4', s.hatch)}>
          <label {...hang('block text-[length:var(--t-xs)] font-mono uppercase tracking-[0.14em] text-[var(--gray-dark)]', s.parcel, true)}>
            Choose a CSV file
            <input
              type="file"
              accept=".csv,text/csv"
              aria-label="Choose a CSV file"
              // Emptied when it is pressed, not once a file is chosen: a browser fires no change for the same name chosen
              // again, so a corrected file would be ignored, and nothing else here says which file was read.
              onClick={(event) => { event.currentTarget.value = ''; }}
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) void readFile(file);
              }}
              {...hang('mt-1 w-full border-2 border-[var(--black)] bg-[var(--canvas-tan)] px-2 py-2 text-sm normal-case tracking-normal')}
            />
          </label>

          <label {...hang('mt-4 block text-[length:var(--t-xs)] font-mono uppercase tracking-[0.14em] text-[var(--gray-dark)]', s.waybill, true)}>
            Or paste it here
            <textarea
              aria-label="Roster CSV"
              value={csv}
              onFocus={newLook ? (event) => intoSight(event.currentTarget) : undefined}
              onChange={(event) => {
                box.current = event.target.value;
                setCsv(event.target.value);
                setResult(null);
              }}
              placeholder={'Athlete ID,Full name,Date of birth,Weight class,Gym status,Coach account ID\nath-001,A Name,2012-03-14,lightweight,training,coach-001'}
              {...hang('mt-1 h-40 w-full border-2 border-[var(--black)] bg-[var(--canvas-tan)] px-3 py-2 font-mono text-xs normal-case tracking-normal')}
            />
          </label>

          <div {...hang('mt-4 flex flex-wrap gap-3', s.counter)}>
            <button
              type="button"
              disabled={csv.trim() === '' || isBusy}
              onClick={() => { void send(false); }}
              {...hang('min-h-[44px] border-2 border-[var(--black)] bg-[var(--canvas-tan)] px-4 text-xs font-black uppercase tracking-[0.12em] disabled:cursor-not-allowed disabled:opacity-50', 'btn btn--ghost')}
            >
              {isBusy ? 'Checking...' : 'Check this file'}
            </button>
            <button
              type="button"
              // Only after a preview, and only when it has something to add.
              // Without the preview requirement this screen would be a button
              // that writes a file nobody has read.
              disabled={!previewed || result.counts.create === 0 || isBusy}
              onClick={() => { void send(true); }}
              {...hang('min-h-[44px] border-2 border-[var(--black)] bg-[color:var(--brass-800)] px-4 text-xs font-black uppercase tracking-[0.12em] text-[var(--white)] disabled:cursor-not-allowed disabled:opacity-50', 'btn')}
            >
              {previewed ? `Add ${result.counts.create} athlete${result.counts.create === 1 ? '' : 's'}` : 'Add athletes'}
            </button>
          </div>

          {errorMessage ? (
            <p ref={answer as RefObject<HTMLParagraphElement>} {...hang('mt-3 border-l-4 border-[color:var(--rust-500)] bg-[var(--canvas-tan)] px-3 py-2 text-sm leading-6', s.refused, true)}>
              {errorMessage}
            </p>
          ) : null}
        </section>

        {result ? (
          /* Only a plan, or done: never the same paper. A plan is pencilled on dashed flimsies; what was loaded is a
             parcel for each athlete added, under a green plate. A load that added nobody has a plain one. */
          <section {...hang('mt-6', `${s.sorted} ${!result.committed ? s.plan : result.counts.create > 0 ? s.done : s.nobody}`)} data-own={newLook || undefined}>
            <h2 {...hang('font-display text-xl font-black tracking-tight')}>
              {result.committed ? 'What was loaded' : 'What this would do'}
            </h2>

            <div ref={answer as RefObject<HTMLDivElement>} {...hang('mt-3 flex flex-wrap gap-3 text-sm', s.holes)}>
              <span {...hang('border-2 border-[var(--black)] bg-[var(--canvas-tan-light)] px-3 py-2')}>
                {result.committed ? 'Added' : 'To add'}: <strong>{result.counts.create}</strong>
              </span>
              <span {...hang('border-2 border-[var(--black)] bg-[var(--canvas-tan-light)] px-3 py-2')}>
                Already on the roster: <strong>{result.counts.skip_exists}</strong>
              </span>
              <span {...hang('border-2 border-[var(--black)] bg-[var(--canvas-tan-light)] px-3 py-2')}>
                {result.committed ? 'Not added' : 'Cannot be added'}: <strong>{result.counts.reject}</strong>
              </span>
            </div>

            {result.committed && result.counts.reject > 0 ? (
              <p {...hang('mt-3 border-l-4 border-[color:var(--rust-500)] bg-[var(--canvas-tan-light)] px-3 py-2 text-sm leading-6', s.refused)}>
                The rest of the file was loaded. Fix the rows below and load the file again &mdash;
                the athletes already added will be reported as already on the roster rather than
                duplicated.
              </p>
            ) : null}

            <ul {...hang('mt-4 grid gap-2', s.rows)}>
              {result.rows.map((row) => (
                <li
                  key={`${row.line}-${row.athlete_id}`}
                  {...hang('border-2 border-[var(--black)] bg-[var(--canvas-tan-light)] p-3 text-sm', `${s.row} ${s[row.outcome]}`)}
                >
                  <div {...hang('flex flex-wrap items-center gap-2 text-[length:var(--t-xs)] font-mono uppercase tracking-[0.12em] text-[var(--gray-dark)]')}>
                    <span {...hang('border-2 border-[var(--black)] bg-[var(--canvas-tan)] px-2 py-1 text-[var(--black)]')}>
                      Row {row.line}
                    </span>
                    <span
                      {...hang(
                        row.outcome === 'reject'
                          ? 'border-2 border-[color:var(--rust-500)] bg-[var(--canvas-tan)] px-2 py-1 text-[color:var(--rust-500)]'
                          : 'border-2 border-[var(--black)] bg-[var(--canvas-tan)] px-2 py-1 text-[var(--black)]',
                        s.mark,
                      )}
                    >
                      {(result.committed ? COMMITTED_LABEL : OUTCOME_LABEL)[row.outcome]}
                    </span>
                  </div>
                  <p {...hang('mt-2 leading-6')}>
                    <strong>{row.full_name || '(no name)'}</strong>
                    {row.athlete_id ? ` · ${row.athlete_id}` : ''}
                  </p>
                  {row.reason ? (
                    <p {...hang('mt-1 leading-6 text-[var(--gray-dark)]')}>{row.reason}</p>
                  ) : null}
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </div>
    </main>
  );
}

export default function RosterImportPage() {
  // Matches the route: organization admins and coaches, each into their own
  // gym (Jason, 2026-09-29, "9d. B", OD-2026-09-29-002 item 9d). The platform
  // owner is not admitted -- it never opens a gym's athlete records
  // (OD-2026-09-28-005).
  return (
    <RoleSessionGate allowedRoles={['admin', 'coach']}>
      <RosterImportConsole />
    </RoleSessionGate>
  );
}
