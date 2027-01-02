"use client";

import { useCallback, useEffect, useState } from 'react';
import RoleSessionGate from '@/components/RoleSessionGate';
import { apiBase } from '@/lib/apiBase';
import { formatGymDateTimeShort } from '@/src/lib/gymTime';
import { canCarryStaffDisplayName } from '@/src/shared/staffDisplayName';
import { STAFF_LIST_NAME_FLOOR, staffListLabels, staffListNameFor, type StaffListSource } from '@/src/shared/staffListNames';
import Link from 'next/link';
import BackHome from '@/components/BackHome';
import { useRoomLook } from '@/components/look/roomLook';

import s from './RotaSlate.module.css';

interface ActiveCoverageRow {
  coverage_id: string;
  athlete_id: string;
  athlete_full_name: string;
  covering_coach_id: string;
  covering_coach_email: string | null;
  granted_by_account_id: string;
  granted_by_email: string | null;
  starts_at: string;
  expires_at: string;
}

function formatDate(value: string): string {
  return formatGymDateTimeShort(value) ?? value;
}

/** One option in the athlete picker, from /api/pilot/athletes/list. */
interface RosterAthleteOption {
  athlete_id: string;
  full_name: string;
}

/** One option in the coach picker, from /api/pilot/admin/staff's member roster. */
interface CoachOption {
  account_id: string;
  /** The name the picker prints; never the sign-in address (OD-2026-10-06-025). */
  label: string;
}

export default function CoachCoveragePage() {
  const slate = useRoomLook('coachCover') === 'new';
  const [items, setItems] = useState<ActiveCoverageRow[] | null>(null);
  const [errorMessage, setErrorMessage] = useState('');
  const [actionMessage, setActionMessage] = useState('');
  const [pendingCoverageIds, setPendingCoverageIds] = useState<Set<string>>(new Set());

  const [athleteId, setAthleteId] = useState('');
  const [coveringCoachId, setCoveringCoachId] = useState('');
  const [ttlHours, setTtlHours] = useState('');
  const [granting, setGranting] = useState(false);
  const [grantError, setGrantError] = useState('');

  // The pickers' feeds. Both reads answer to the same organization-admin
  // session this console already requires, and both are existing routes.
  // 'unavailable' disables granting: with no list to pick from, the honest
  // states are "here is who exists" or "the list could not be loaded" --
  // never a blank field inviting a transcribed id.
  const [roster, setRoster] = useState<RosterAthleteOption[]>([]);
  const [rosterState, setRosterState] = useState<'loading' | 'loaded' | 'unavailable'>('loading');
  const [coaches, setCoaches] = useState<CoachOption[]>([]);
  const [coachesState, setCoachesState] = useState<'loading' | 'loaded' | 'unavailable'>('loading');
  // Every staff member of the gym (not only coaches: a grant is made by an
  // admin), so the table can name who covers and who granted.
  const [directory, setDirectory] = useState<ReadonlyMap<string, string>>(new Map());

  // Who a grant row names: the directory's label, else the name the row's own
  // address gives (a coach who has since left), else the floor. Never an id.
  const nameFor = (accountId: string, loginEmail: string | null): string =>
    directory.get(accountId) ?? staffListNameFor({ account_id: accountId, login_email: loginEmail });

  const load = useCallback(async () => {
    try {
      const response = await fetch(`${apiBase()}/api/pilot/admin/coach-coverage`, { credentials: 'include' });
      const payload = (await response.json().catch(() => ({}))) as { coverage?: ActiveCoverageRow[]; error?: string };
      if (!response.ok) {
        throw new Error(payload.error || 'Unable to load active coverage grants.');
      }
      setItems(payload.coverage ?? []);
      setErrorMessage('');
    } catch (error) {
      setItems([]);
      setErrorMessage(error instanceof Error ? error.message : 'Unable to load active coverage grants.');
    }
  }, []);

  const loadRoster = useCallback(async () => {
    try {
      const response = await fetch(`${apiBase()}/api/pilot/athletes/list`, { credentials: 'include' });
      if (!response.ok) throw new Error('roster');
      const payload = (await response.json()) as { items?: Array<{ athlete_id?: unknown; full_name?: unknown }> };
      setRoster(
        (payload.items ?? [])
          .filter((row): row is { athlete_id: string; full_name?: unknown } => typeof row.athlete_id === 'string' && row.athlete_id !== '')
          .map((row) => ({
            athlete_id: row.athlete_id,
            full_name: typeof row.full_name === 'string' && row.full_name.trim() !== '' ? row.full_name : row.athlete_id,
          })),
      );
      setRosterState('loaded');
    } catch {
      setRoster([]);
      setRosterState('unavailable');
    }
  }, []);

  const loadCoaches = useCallback(async () => {
    try {
      const response = await fetch(`${apiBase()}/api/pilot/admin/staff`, { credentials: 'include' });
      if (!response.ok) throw new Error('members');
      const payload = (await response.json()) as {
        members?: Array<{
          account_id?: unknown;
          login_email?: unknown;
          staff_display_name?: unknown;
          role?: unknown;
          active_flag?: unknown;
          membership_active?: unknown;
        }>;
      };
      // Names, never sign-in addresses (OD-2026-10-06-025); two staff who read
      // the same are numbered. The same labels name the table's people.
      const staff: StaffListSource[] = (payload.members ?? []).flatMap((member) =>
        typeof member.account_id === 'string' && member.account_id !== '' && canCarryStaffDisplayName(String(member.role))
          ? [{
            account_id: member.account_id,
            login_email: typeof member.login_email === 'string' ? member.login_email : null,
            staff_display_name: typeof member.staff_display_name === 'string' ? member.staff_display_name : null,
            role: String(member.role),
            membership_active: member.membership_active !== false,
          }]
          : []);
      const labels = staffListLabels(staff);
      setDirectory(labels);
      // Only what the server itself would accept: grantCoachCoverage requires
      // an ACTIVE coach account in this organization, so the picker offers
      // exactly that set rather than every member.
      setCoaches(
        (payload.members ?? [])
          .filter((member) =>
            member.role === 'coach'
            && member.active_flag !== false
            && member.membership_active !== false
            && typeof member.account_id === 'string'
            && member.account_id !== '')
          .map((member) => ({
            account_id: member.account_id as string,
            label: labels.get(member.account_id as string) ?? STAFF_LIST_NAME_FLOOR,
          })),
      );
      setCoachesState('loaded');
    } catch {
      setCoaches([]);
      setCoachesState('unavailable');
    }
  }, []);

  useEffect(() => {
    void (async () => {
      await Promise.all([load(), loadRoster(), loadCoaches()]);
    })();
  }, [load, loadRoster, loadCoaches]);

  async function grant(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setGrantError('');
    setGranting(true);
    try {
      const body: { athlete_id: string; covering_coach_id: string; ttl_hours?: number } = {
        athlete_id: athleteId.trim(),
        covering_coach_id: coveringCoachId.trim(),
      };
      const parsedTtl = ttlHours.trim();
      if (parsedTtl) {
        body.ttl_hours = Number(parsedTtl);
      }

      const response = await fetch(`${apiBase()}/api/pilot/admin/coach-coverage`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const payload = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) {
        throw new Error(payload.error || 'Unable to grant coverage.');
      }
      setAthleteId('');
      setCoveringCoachId('');
      setTtlHours('');
      setActionMessage('Coverage granted.');
      await load();
    } catch (error) {
      setGrantError(error instanceof Error ? error.message : 'Unable to grant coverage.');
    } finally {
      setGranting(false);
    }
  }

  async function revoke(coverageId: string) {
    const confirmed = window.confirm('Revoke this coverage grant? The cover ends immediately. Every coach can still see every athlete in the gym.');
    if (!confirmed) return;

    setPendingCoverageIds((prev) => new Set(prev).add(coverageId));
    try {
      const response = await fetch(`${apiBase()}/api/pilot/admin/coach-coverage`, {
        method: 'DELETE',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ coverage_id: coverageId }),
      });
      if (!response.ok) {
        const payload = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(payload.error || 'Unable to revoke coverage.');
      }
      setActionMessage('Coverage revoked.');
      await load();
    } catch (error) {
      setActionMessage(error instanceof Error ? error.message : 'Unable to revoke coverage.');
    } finally {
      setPendingCoverageIds((prev) => {
        const next = new Set(prev);
        next.delete(coverageId);
        return next;
      });
    }
  }

  const isLoading = items === null;
  /** How a part is drawn: as before, or in the new look, where a sheet of the room's own says it is paper. */
  const hang = (old: string, own: string, paper = false) =>
    slate ? { className: own, 'data-paper': paper || undefined } : { className: old };
  /** A grant's cell. On a phone the row is a block of its own, so its column's name is chalked over it. */
  const cell = (label: string, own?: string) => (slate ? { role: 'cell', className: own, 'data-label': label } : {});
  const part = (role: string) => (slate ? role : undefined);

  return (
    <RoleSessionGate allowedRoles={['admin']}>
      <main className="room room--office min-h-screen bg-[var(--hide-950)] text-[color:var(--bone-200)]">
        <div className={slate ? s.room : 'mx-auto w-full max-w-6xl px-[var(--s5)] py-[var(--s6)] lg:px-[var(--s6)]'}>
          <header className={slate ? s.top : 'mat-leather rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] p-[var(--s5)]'}>
            <p className="t-eyebrow">Members &amp; staff</p>
            <h1 className="t-command mt-[var(--s3)]" style={{ fontSize: 'var(--t-xl)' }}>Coach Coverage</h1>
            <p className="t-body mt-[var(--s3)] max-w-4xl">
              Every coach in your gym can already see every athlete. A coverage grant puts one athlete on a covering
              coach&rsquo;s own lists and alerts for a while -- a sub, a guest instructor, a coach filling in on
              short notice. Grants expire on their own; revoke ends one immediately.
            </p>
            {errorMessage ? (
              <p role="alert" className="alert alert--warning mt-[var(--s3)]">
                <span className="alert-icon">▲</span>
                <span className="alert-msg">{errorMessage}</span>
              </p>
            ) : null}
            {actionMessage ? <p {...hang('t-body mt-[var(--s3)] font-semibold text-[color:var(--brass-300)]', s.said, true)}>{actionMessage}</p> : null}
          </header>

          <section {...hang('mat-leather mt-[var(--s5)] rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.14)] p-[var(--s5)]', s.note, true)}>
            <h2 className={slate ? undefined : 't-eyebrow'}>Grant coverage</h2>
            <form onSubmit={(event) => void grant(event)} className={slate ? s.form : 'mt-[var(--s3)] flex flex-wrap items-end gap-[var(--s3)]'}>
              <label className={slate ? s.field : 'flex flex-col gap-[var(--s1)]'}>
                <span className={slate ? undefined : 't-eyebrow'}>Athlete</span>
                <select
                  required
                  value={athleteId}
                  onChange={(event) => setAthleteId(event.target.value)}
                  disabled={rosterState !== 'loaded'}
                  className="select min-h-[44px]"
                >
                  <option value="">
                    {rosterState === 'loading' ? 'Loading athletes...' : 'Choose an athlete'}
                  </option>
                  {roster.map((athlete) => (
                    <option key={athlete.athlete_id} value={athlete.athlete_id}>
                      {athlete.full_name}
                    </option>
                  ))}
                </select>
              </label>
              <label className={slate ? s.field : 'flex flex-col gap-[var(--s1)]'}>
                <span className={slate ? undefined : 't-eyebrow'}>Covering coach</span>
                <select
                  required
                  value={coveringCoachId}
                  onChange={(event) => setCoveringCoachId(event.target.value)}
                  disabled={coachesState !== 'loaded'}
                  className="select min-h-[44px]"
                >
                  <option value="">
                    {coachesState === 'loading' ? 'Loading coaches...' : 'Select a coach'}
                  </option>
                  {coaches.map((coach) => (
                    <option key={coach.account_id} value={coach.account_id}>
                      {coach.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className={slate ? s.field : 'flex flex-col gap-[var(--s1)]'}>
                <span className={slate ? undefined : 't-eyebrow'}>Hours (default 24, max 336)</span>
                <input
                  type="number"
                  min={1}
                  max={336}
                  value={ttlHours}
                  onChange={(event) => setTtlHours(event.target.value)}
                  /* Width is page-level control per design-system/README.md, and
                     `.input { width: 100% }` in the unlayered sheet defeats
                     `w-32`, so it is stated here rather than in the sheet. */
                  style={slate ? undefined : { width: 128 }}
                  className="input min-h-[44px]"
                />
              </label>
              <button
                type="submit"
                disabled={granting || rosterState !== 'loaded' || coachesState !== 'loaded'}
                className={slate ? 'btn' : 'btn--lever min-h-[44px] disabled:opacity-50'}
              >
                Grant
              </button>
            </form>
            {(rosterState === 'unavailable' || coachesState === 'unavailable') && (
              <p role="alert" className="alert alert--warning mt-[var(--s3)]">
                <span className="alert-icon">▲</span>
                <span className="alert-msg">
                  {rosterState === 'unavailable' && 'The athlete roster could not be loaded. '}
                  {coachesState === 'unavailable' && 'The coach list could not be loaded. '}
                  Granting is disabled until the lists load -- reload to retry.
                </span>
              </p>
            )}
            {coachesState === 'loaded' && coaches.length === 0 && (
              <p className={slate ? undefined : 't-body mt-[var(--s3)] text-[color:var(--bone-300)]'}>
                No active coach accounts exist in this organization, so there is nobody to grant
                coverage to.
              </p>
            )}
            {grantError ? (
              <p role="alert" className="alert alert--warning mt-[var(--s3)]">
                <span className="alert-icon">▲</span>
                <span className="alert-msg">{grantError}</span>
              </p>
            ) : null}
          </section>

          {isLoading ? (
            <div className={slate ? 'empty' : 'empty mt-[var(--s5)]'}>
              <div className="empty-glyph" aria-hidden="true">◌</div>
              <div className="empty-title">Loading active grants…</div>
            </div>
          ) : errorMessage ? (
            <div className={slate ? 'empty' : 'empty mt-[var(--s5)]'}>
              <div className="empty-glyph" aria-hidden="true">✕</div>
              <div className="empty-title">The list could not be loaded</div>
              <div className="empty-msg">The list above is unavailable, not empty. Reload to retry.</div>
            </div>
          ) : items.length === 0 ? (
            <div className={slate ? 'empty' : 'empty mt-[var(--s5)]'}>
              <div className="empty-glyph" aria-hidden="true">◌</div>
              <div className="empty-title">No active coverage grants</div>
              <div className="empty-msg">Nobody is currently covering another coach&rsquo;s athlete.</div>
            </div>
          ) : (
            /* A ruled sheet on the desk. .ledger is the office's own record
                furniture -- rules, head rule, and the mono voice Law 4 gives
                anything auditable -- so every hand-rolled px/py/border on the
                rows below is gone with it. */
            <section className={slate ? s.slate : 'mat-paper mt-[var(--s5)] overflow-x-auto rounded-[var(--r-lg)] p-[var(--s5)]'}>
              <table role={part('table')} className={slate ? s.rota : 'ledger'}>
                <caption className={slate ? undefined : 'text-left'}>Active coverage grants</caption>
                <thead role={part('rowgroup')}>
                  <tr role={part('row')}>
                    <th scope="col" role={part('columnheader')}>Athlete</th>
                    <th scope="col" role={part('columnheader')}>Covering coach</th>
                    <th scope="col" role={part('columnheader')}>Granted by</th>
                    <th scope="col" role={part('columnheader')}>Expires</th>
                    <th scope="col" role={part('columnheader')}>Actions</th>
                  </tr>
                </thead>
                <tbody role={part('rowgroup')}>
                  {items.map((item) => (
                    <tr key={item.coverage_id} role={part('row')}>
                      <td {...cell('Athlete', s.chalked)}>{item.athlete_full_name}</td>
                      <td {...cell('Covering coach', s.chalked)}>{nameFor(item.covering_coach_id, item.covering_coach_email)}</td>
                      <td {...cell('Granted by')}>{nameFor(item.granted_by_account_id, item.granted_by_email)}</td>
                      <td {...cell('Expires', s.until)}>{formatDate(item.expires_at)}</td>
                      <td {...cell('Actions')}>
                        <button
                          type="button"
                          disabled={pendingCoverageIds.has(item.coverage_id)}
                          onClick={() => void revoke(item.coverage_id)}
                          className="btn--lever min-h-[44px] disabled:opacity-50"
                        >
                          Revoke
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          )}

          <div className={slate ? s.doors : 'mt-[var(--s6)] flex flex-wrap gap-[var(--s3)]'}>
            {/* A covering coach's papers are checked there (lane AS-10, OFF-17). */}
            <Link href="/admin/credentials" className="btn btn--ghost">Staff Credentials</Link>
            <BackHome />
          </div>
        </div>
      </main>
    </RoleSessionGate>
  );
}
