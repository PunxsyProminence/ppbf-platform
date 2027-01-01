'use client';

import { useEffect, useState } from 'react';
import BackHome from '@/components/BackHome';
import RoleSessionGate from '@/components/RoleSessionGate';
import { useRoomLook } from '@/components/look/roomLook';
import { apiBase } from '@/lib/apiBase';
import s from '@/app/coach/credentials/Licences.module.css';

// /staff-credentials -- credential STATUS, broadly visible.
//
// The product owner asked for this by name: parents and athletes should be
// able to see the gym's staff are trained and certified. Matching the house
// precedent for a broadly-visible page (/names -- see its own header on why
// every signed-in role reads it), this page is behind a session but open to
// every role that can sign in, not gated to admin or coach.
//
// It shows STATUS only. It never shows or links to a document -- there is
// no download control on this page at all, on purpose. Reviewing an actual
// document is /admin/credentials's job.

interface CredentialBadge {
  clearance_type_id: string;
  clearance_name: string;
  band: string;
  expires_on: string | null;
}

interface StaffRow {
  // Opaque and stable, not an account id: the route hashes the account id
  // because this platform's provisioning makes that the staff member's work
  // email. This page only ever needed a row key, which is all this is.
  staff_key: string;
  display_name: string;
  role: string;
  credentials: CredentialBadge[];
}

const BAND_BADGE: Record<string, { className: string; label: string }> = {
  current: { className: 'badge--cleared', label: 'Current' },
  expiring_soon: { className: 'badge--monitor', label: 'Expiring soon' },
  expired: { className: 'badge--restricted', label: 'Expired' },
  submitted: { className: 'badge--monitor', label: 'Awaiting review' },
  revoked: { className: 'badge--restricted', label: 'Revoked' },
  not_required: { className: 'badge--filed', label: 'Not required' },
  missing: { className: 'badge--restricted', label: 'Not on file' },
};

function bandBadge(band: string) {
  return BAND_BADGE[band] ?? BAND_BADGE.missing;
}

const ROLE_LABEL: Record<string, string> = {
  coach: 'Coach', admin: 'Administrator', organization_admin: 'Administrator', staff: 'Staff', volunteer: 'Volunteer',
};

function StaffCredentialsBoard() {
  // One page, two drawings. In the new look each person's row of the register hangs in a frame of its own, the way a gym
  // hangs its licences. Every frame is the same, whatever is in it: the tags say how each clearance stands.
  const newLook = useRoomLook('myPapers') === 'new';
  const draw = (old: string, card: string, paper = false) =>
    newLook ? { className: card, ...(paper ? { 'data-paper': true } : {}) } : { className: old };
  // A row drawn as a frame is still a row: some browsers drop a table's parts when they are laid out as anything else.
  const part = (role: string) => (newLook ? { role } : {});
  const [staff, setStaff] = useState<StaffRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(`${apiBase()}/api/pilot/staff-credentials`, {
          credentials: 'include',
          signal: controller.signal,
        });
        if (!response.ok) throw new Error('Unable to load staff credentials.');
        const payload = (await response.json()) as { staff?: StaffRow[] };
        if (!controller.signal.aborted) {
          setStaff(payload.staff ?? []);
          setLoading(false);
        }
      } catch (error) {
        if (controller.signal.aborted) return;
        setErrorMessage(error instanceof Error ? error.message : 'Unable to load staff credentials.');
        setLoadFailed(true);
        setLoading(false);
      }
    })();
    return () => controller.abort();
  }, []);

  return (
    <main className="room room--office min-h-screen bg-[var(--hide-950)] p-[var(--s5)] text-[color:var(--bone-200)]">
      <div {...draw('mx-auto w-full max-w-4xl', s.room)}>
        <header {...draw('mb-[var(--s5)]', s.top)}>
          <p className="t-eyebrow">Staff Credentials</p>
          <h1 className="t-command mt-[var(--s3)]" style={newLook ? undefined : { fontSize: 'var(--t-xl)' }}>Certified &amp; Cleared</h1>
          <p className="t-body mt-[var(--s3)] text-[color:var(--bone-300)]">
            The training and clearance status this gym&rsquo;s coaches and staff hold, verified by an
            administrator against the document each person submitted. This page shows status only --
            never the documents themselves.
          </p>
        </header>

        {errorMessage && (
          <div className="alert alert--warning" role="alert">
            <span className="alert-icon" aria-hidden="true">▲</span>
            <div className="alert-body">
              <p className="alert-title">Failed</p>
              <p className="alert-msg">{errorMessage}</p>
            </div>
          </div>
        )}

        {loading ? (
          <div {...draw('flex justify-center py-[var(--s6)]', s.word, true)}>
            <span className="working">Loading staff credentials...</span>
          </div>
        ) : loadFailed ? (
          /* A failed read is not an empty register: say it could not be read. */
          <p {...draw('empty-msg', `${s.word} ${s.unread}`, true)}>Staff credentials could not be loaded, so this is not a list of who is cleared.</p>
        ) : staff.length === 0 ? (
          <p {...draw('empty-msg', s.word, true)}>No staff credential records yet.</p>
        ) : (
          /* Who holds what is a register, and this office writes registers on
             ruled paper: .ledger, one row a person, the badges keeping their
             own grounds and their own glyphs (Law 3). */
          <section {...draw('mat-paper overflow-x-auto rounded-[var(--r-lg)] p-[var(--s5)]', s.wall)}>
            <table {...draw('ledger', s.register)} {...part('table')}>
              <caption {...draw('text-left', s.caption, true)}>Certified &amp; cleared</caption>
              <thead {...part('rowgroup')}>
                <tr {...part('row')}>
                  <th scope="col">Person</th>
                  <th scope="col">Role</th>
                  <th scope="col">Clearances</th>
                </tr>
              </thead>
              <tbody {...part('rowgroup')}>
                {staff.map((person) => (
                  <tr key={person.staff_key} {...(newLook ? { role: 'row', ...draw('', s.licence, true) } : {})}>
                    <td {...draw('font-bold', s.name)} {...part('cell')}>{person.display_name}</td>
                    <td {...(newLook ? { role: 'cell', className: s.role, 'data-label': 'Role' } : {})}>{ROLE_LABEL[person.role] ?? person.role}</td>
                    <td {...(newLook ? { role: 'cell', className: s.held, 'data-label': 'Clearances' } : {})}>
                      <ul {...draw('flex flex-wrap gap-[var(--s2)]', s.tags)}>
                        {person.credentials.map((credential) => {
                          const badge = bandBadge(credential.band);
                          return (
                            <li key={credential.clearance_type_id} className={`badge ${badge.className}`}>
                              <i aria-hidden="true">▣</i>
                              {credential.clearance_name}: {badge.label}
                            </li>
                          );
                        })}
                      </ul>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        )}

        <div {...draw('mt-[var(--s5)]', s.door)}>
          {/* The reader's own home, not the public front page (app scrub
              ATH-18; lane AS4-4D4E). */}
          <BackHome />
        </div>
      </div>
    </main>
  );
}

export default function StaffCredentialsPage() {
  return (
    <RoleSessionGate
      allowedRoles={[
        'athlete',
        'coach',
        'parent',
        'admin',
        'platform_owner',
        'staff',
        'volunteer',
        'board',
      ]}
    >
      <StaffCredentialsBoard />
    </RoleSessionGate>
  );
}
