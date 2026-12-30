"use client";

import { useEffect, useMemo, useRef, useState } from 'react';
import RoleSessionGate from '@/components/RoleSessionGate';
import { apiBase } from '@/lib/apiBase';
import Link from 'next/link';
import BackHome from '@/components/BackHome';
import RoleLink from '@/components/RoleLink';
import { useRoomLook } from '@/components/look/roomLook';

import s from './ApronPegs.module.css';

interface VolunteerRecord {
  volunteer_id: string;
  full_name: string;
  role_focus: string;
  availability: string;
  certification_status: string;
  background_check_status: string;
  status: VolunteerStatus;
  notes: string | null;
}

const volunteerStatuses = ['active', 'pending', 'inactive'] as const;
type VolunteerStatus = (typeof volunteerStatuses)[number];

// Law 3: a volunteer's roster state carries a glyph and an uppercase label,
// never colour alone. Rungs are queue outcomes: active is cleared, pending is
// restricted (awaiting checks), inactive is monitor (tracked, not serving).
const VOLUNTEER_STATUS_BADGE: Record<VolunteerStatus, { rung: string; glyph: string }> = {
  active: { rung: 'badge--cleared', glyph: '✓' },
  pending: { rung: 'badge--restricted', glyph: '▲' },
  inactive: { rung: 'badge--monitor', glyph: '◉' },
};

interface VolunteerRowProps {
  item: VolunteerRecord;
  onStatusChange: (volunteerId: string, status: VolunteerStatus) => void;
  /** The new look: the row is that person's apron on its peg, each fact with its column's name on it. */
  pegs: boolean;
}

/* The roster was a grid of leather tiles -- a card per volunteer, with the
   same six facts on every one. Six facts repeated down a list is a register,
   and a register in this room is ruled paper: one row each, columns that line
   up, the mono record voice Law 4 gives anything auditable. The status levers
   move with the row they belong to. */
function VolunteerRow(props: Readonly<VolunteerRowProps>) {
  const { item, onStatusChange, pegs } = props;
  const badge = VOLUNTEER_STATUS_BADGE[item.status];
  const cell = (label: string, own?: string) => (pegs ? { role: 'cell', className: own, 'data-label': label } : {});
  return (
    <tr role={pegs ? 'row' : undefined} className={pegs ? `${s.apron} ${s[item.status] ?? ''}` : undefined} data-paper={pegs ? true : undefined}>
      <td {...cell('Volunteer', s.who)}>
        <h2 className={pegs ? s.strip : 'font-bold'}>{item.full_name}</h2>
        {/* .t-muted is bone-400, a dark-ground ink, and the sheet is a light
            ground: the note takes the register's own ink instead. */}
        {item.notes ? <p className={pegs ? s.slip : 'max-w-[34ch]'}>{item.notes}</p> : null}
      </td>
      <td {...cell('Role focus', s.bib)}>{item.role_focus}</td>
      <td {...cell('Availability')}>{item.availability}</td>
      <td {...cell('Certification')}>{item.certification_status}</td>
      <td {...cell('Background check')}>{item.background_check_status}</td>
      <td {...cell('Status')}><span className={`badge ${badge.rung}`}><i>{badge.glyph}</i>{item.status}</span></td>
      <td {...cell('Set status', s.pocket)}>
        <div className={pegs ? undefined : 'flex flex-wrap gap-[var(--s2)]'}>
          {volunteerStatuses.map((status) => (
            <button
              key={status}
              type="button"
              onClick={() => onStatusChange(item.volunteer_id, status)}
              className="btn--lever min-h-[44px]"
            >
              {status}
            </button>
          ))}
        </div>
      </td>
    </tr>
  );
}

export default function VolunteerManagementPage() {
  const pegs = useRoomLook('helpers') === 'new';
  // `null` is "not read", NOT "read and empty". This roster carries every
  // volunteer's background_check_status, so an absence shown here is a
  // safeguarding claim and must never be produced by a read that failed or
  // was refused. GET /api/admin/volunteers throws for both (requireRole
  // outside organization_admin/admin/platform_owner, and an expired session
  // failing requirePrincipal), and the old `useState([])` collapsed all three
  // facts -- not yet loaded, refused, genuinely empty -- into "no volunteers".
  const [items, setItems] = useState<VolunteerRecord[] | null>(null);
  const [errorMessage, setErrorMessage] = useState('');
  const [message, setMessage] = useState('');
  const [isCreating, setIsCreating] = useState(false);
  const creatingRef = useRef(false);
  const [draft, setDraft] = useState({
    full_name: '',
    role_focus: 'General Support',
    availability: 'Weekdays',
    certification_status: 'Pending',
    background_check_status: 'Pending',
    notes: '',
  });

  useEffect(() => {
    void (async () => {
      try {
        const response = await fetch(`${apiBase()}/api/admin/volunteers`, { credentials: 'include' });
        if (!response.ok) {
          throw new Error('Unable to load volunteer roster.');
        }

        const payload = (await response.json()) as { items?: VolunteerRecord[] };
        setItems(payload.items ?? []);
        setErrorMessage('');
      } catch (error) {
        // Back to "not read" rather than to an empty roster.
        setItems(null);
        setErrorMessage(error instanceof Error ? error.message : 'Unable to load volunteer roster.');
      }
    })();
  }, []);

  // null counts where there is no roster to count. A zero drawn from an
  // unread roster is a measurement the page never made.
  const counts = useMemo(
    () =>
      items === null
        ? { active: null, pending: null, inactive: null }
        : {
            active: items.filter((item) => item.status === 'active').length,
            pending: items.filter((item) => item.status === 'pending').length,
            inactive: items.filter((item) => item.status === 'inactive').length,
          },
    [items],
  );

  async function handleCreateVolunteer() {
    // The insert has no natural key, so a second submit while the first is in
    // flight writes a second volunteer row rather than colliding with it.
    if (creatingRef.current) {
      return;
    }

    const fullName = draft.full_name.trim();
    if (!fullName) {
      setMessage('Enter a full name before creating a volunteer.');
      return;
    }

    creatingRef.current = true;
    setIsCreating(true);

    try {
      const response = await fetch(`${apiBase()}/api/admin/volunteers`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...draft, full_name: fullName }),
      });

      if (!response.ok) {
        const payload = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(payload.error || 'Unable to create volunteer.');
      }

      const payload = (await response.json()) as { volunteer_id?: string };
      setItems((current) => [
        {
          volunteer_id: payload.volunteer_id ?? crypto.randomUUID(),
          full_name: fullName,
          role_focus: draft.role_focus,
          availability: draft.availability,
          certification_status: draft.certification_status,
          background_check_status: draft.background_check_status,
          status: 'pending',
          notes: draft.notes || null,
        },
        ...(current ?? []),
      ]);
      setDraft({
        full_name: '',
        role_focus: 'General Support',
        availability: 'Weekdays',
        certification_status: 'Pending',
        background_check_status: 'Pending',
        notes: '',
      });
      setMessage('Volunteer created.');
    } finally {
      creatingRef.current = false;
      setIsCreating(false);
    }
  }

  async function handleStatusUpdate(volunteerId: string, status: VolunteerStatus) {
    try {
      const response = await fetch(`${apiBase()}/api/admin/volunteers`, {
        method: 'PATCH',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ volunteer_id: volunteerId, status }),
      });

      const payload = (await response.json().catch(() => ({}))) as { error?: string; updated?: boolean };

      if (!response.ok) {
        throw new Error(payload.error || 'Unable to update volunteer status.');
      }

      // The route answers 200 with updated=false when no row matched this
      // organization, so an ok response alone does not mean anything changed.
      if (payload.updated === false) {
        throw new Error('That volunteer is no longer on this roster, so nothing was changed.');
      }

      setItems((current) => (current ?? []).map((item) => (item.volunteer_id === volunteerId ? { ...item, status } : item)));
      setMessage(`Volunteer status updated to ${status}.`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Unable to update volunteer status.');
    }
  }

  /** How a part is drawn: as before, or in the new look, where a sheet of the room's own says it is paper. */
  const hang = (old: string, own: string, paper = false) =>
    pegs ? { className: own, 'data-paper': paper || undefined } : { className: old };
  const part = (role: string) => (pegs ? role : undefined);

  return (
    <RoleSessionGate allowedRoles={['admin', 'platform_owner']}>
      <main className="room room--office min-h-screen bg-[var(--hide-950)] text-[color:var(--bone-200)]">
        <div className={pegs ? s.room : 'mx-auto w-full max-w-6xl px-[var(--s5)] py-[var(--s6)] lg:px-[var(--s6)]'}>
          <header className={pegs ? s.top : 'mat-leather rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] p-[var(--s5)]'}>
            <p className="t-eyebrow">Members &amp; staff</p>
            <h1 className="t-command mt-[var(--s3)]" style={{ fontSize: 'var(--t-xl)' }}>Volunteers</h1>
            <p className="t-body mt-[var(--s3)] max-w-4xl">
              Who volunteers here, what they help with, when they are free, and where their checks stand.
              Everything on this page is kept on file — nothing here is a sample.
            </p>
            {/* Lane AS-10, OFF-19: a volunteer's sign-in and their volunteer record are kept on two
                pages, and neither said which. Staff Credentials lists volunteers' credentials
                (STAFF_CREDENTIAL_ROLES includes volunteer). */}
            <p className="t-body mt-[var(--s3)] max-w-4xl">
              This page keeps the volunteer record. A volunteer&rsquo;s sign-in is given on{' '}
              <Link href="/admin/people" className="underline">Gym Office</Link>. The certification status typed
              here is a note: the certificates of a volunteer with a sign-in are checked on Staff Credentials.
            </p>
            {errorMessage ? (
              <p role="alert" className="alert alert--warning">
                <span className="alert-icon">▲</span>
                <span className="alert-msg">{errorMessage}</span>
              </p>
            ) : null}
          </header>

          <section className={pegs ? s.tags : 'mt-[var(--s5)] grid gap-[var(--s4)] md:grid-cols-3'}>
            {[
              { label: 'Active', value: counts.active },
              { label: 'Pending', value: counts.pending },
              { label: 'Inactive', value: counts.inactive },
            ].map((item) => (
              <article key={item.label} className={pegs ? s.tag : 'border border-[color:var(--hide-700)] bg-[var(--hide-900)] px-[var(--s4)] py-[var(--s4)]'}>
                <p className="t-eyebrow">{item.label}</p>
                {/* An em dash where the roster was never read. Printing 0 here
                    would put a measurement on screen that nothing measured. */}
                <p className={pegs ? s.count : 'mt-[var(--s3)] text-[length:var(--t-xl)] font-black text-[color:var(--bone-100)]'}>
                  {item.value === null ? '—' : item.value}
                </p>
              </article>
            ))}
          </section>

          {/* A form on paper -- the room's Feel line, and the pattern the
              design system's own guardian-portal screen uses. */}
          <section {...hang('mat-paper mt-[var(--s5)] space-y-[var(--s4)] rounded-[var(--r-lg)] p-[var(--s5)]', s.form, true)}>
            <h2 className="t-command" style={{ fontSize: 'var(--t-lg)' }}>Add Volunteer</h2>
            <label className="field">
              <span className="t-label">Full name</span>
              <input value={draft.full_name} onChange={(event) => setDraft((current) => ({ ...current, full_name: event.target.value }))} placeholder="Full name" className="input" />
            </label>
            <div className={pegs ? s.flat : 'grid gap-[var(--s4)] md:grid-cols-2'}>
              <label className="field">
                <span className="t-label">Role focus</span>
                <input value={draft.role_focus} onChange={(event) => setDraft((current) => ({ ...current, role_focus: event.target.value }))} placeholder="Role focus" className="input" />
              </label>
              <label className="field">
                <span className="t-label">Availability</span>
                <input value={draft.availability} onChange={(event) => setDraft((current) => ({ ...current, availability: event.target.value }))} placeholder="Availability" className="input" />
              </label>
            </div>
            <div className={pegs ? s.flat : 'grid gap-[var(--s4)] md:grid-cols-2'}>
              <label className="field">
                <span className="t-label">Certification status</span>
                <input value={draft.certification_status} onChange={(event) => setDraft((current) => ({ ...current, certification_status: event.target.value }))} placeholder="Certification status" className="input" />
              </label>
              <label className="field">
                <span className="t-label">Background check status</span>
                <input value={draft.background_check_status} onChange={(event) => setDraft((current) => ({ ...current, background_check_status: event.target.value }))} placeholder="Background check status" className="input" />
              </label>
            </div>
            <label className="field">
              <span className="t-label">Notes</span>
              <textarea value={draft.notes} onChange={(event) => setDraft((current) => ({ ...current, notes: event.target.value }))} placeholder="Notes" className="textarea min-h-[89px]" />
            </label>
            <button
              type="button"
              disabled={isCreating || !draft.full_name.trim()}
              onClick={() => void handleCreateVolunteer().catch((error) => setMessage(error instanceof Error ? error.message : 'Unable to create volunteer.'))}
              className="btn disabled:cursor-not-allowed disabled:opacity-50"
            >
              {isCreating ? 'Creating...' : 'Create Volunteer'}
            </button>
          </section>

          {/* Three facts, three renderings. "No volunteers on record" is a
              claim about the gym's safeguarding record and is reserved for a
              read that actually came back empty -- a roster that failed to
              load, or that this account is not permitted to read, says so
              instead. Same line /admin/compliance-center and
              /admin/escalations already hold. */}
          {items === null && errorMessage ? (
            <div className={pegs ? 'empty' : 'empty mt-[var(--s5)]'}>
              <div className="empty-glyph" aria-hidden="true">✕</div>
              <div className="empty-title">The volunteer roster could not be loaded</div>
              <div className="empty-msg">
                This list is unavailable, not empty — volunteers may be on record that are not shown here. Reload to retry.
              </div>
            </div>
          ) : items === null ? (
            <div className={pegs ? 'empty' : 'empty mt-[var(--s5)]'}>
              <div className="empty-glyph" aria-hidden="true">◌</div>
              <div className="empty-title">Loading the volunteer roster…</div>
            </div>
          ) : items.length === 0 ? (
            <div className={pegs ? 'empty' : 'empty mt-[var(--s5)]'}>
              <div className="empty-glyph" aria-hidden="true">◌</div>
              <div className="empty-title">No volunteers on record yet</div>
              <div className="empty-msg">Add the first volunteer above and they&apos;ll show up here.</div>
            </div>
          ) : (
            <section className={pegs ? undefined : 'mat-paper mt-[var(--s5)] overflow-x-auto rounded-[var(--r-lg)] p-[var(--s5)]'}>
              <table role={part('table')} className={pegs ? s.pegs : 'ledger'}>
                <caption {...hang('text-left', s.plate, true)}>Volunteer roster</caption>
                <thead role={part('rowgroup')}>
                  <tr role={part('row')}>
                    <th scope="col" role={part('columnheader')}>Volunteer</th>
                    <th scope="col" role={part('columnheader')}>Role focus</th>
                    <th scope="col" role={part('columnheader')}>Availability</th>
                    <th scope="col" role={part('columnheader')}>Certification</th>
                    <th scope="col" role={part('columnheader')}>Background check</th>
                    <th scope="col" role={part('columnheader')}>Status</th>
                    <th scope="col" role={part('columnheader')}>Set status</th>
                  </tr>
                </thead>
                <tbody role={part('rowgroup')}>
                  {items.map((item) => (
                    <VolunteerRow key={item.volunteer_id} item={item} pegs={pegs} onStatusChange={(volunteerId, status) => void handleStatusUpdate(volunteerId, status)} />
                  ))}
                </tbody>
              </table>
            </section>
          )}

          {message ? <p {...hang('t-body mt-[var(--s5)] font-semibold text-[color:var(--brass-300)]', s.said, true)}>{message}</p> : null}

          <div className={pegs ? s.doors : 'mt-[var(--s6)] flex flex-wrap gap-[var(--s3)]'}>
            {/* Staff Credentials is admin-only; this page also admits the platform owner. */}
            <RoleLink href="/admin/credentials" roles={['admin']} className="btn btn--ghost">Staff Credentials</RoleLink>
            <BackHome />
          </div>
        </div>
      </main>
    </RoleSessionGate>
  );
}
