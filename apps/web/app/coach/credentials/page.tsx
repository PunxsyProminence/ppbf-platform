'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import RoleSessionGate from '@/components/RoleSessionGate';
import { useRoomLook } from '@/components/look/roomLook';
import { apiBase } from '@/lib/apiBase';
import { formatCalendarDay } from '@/lib/calendarDay';
import BackHome from '@/components/BackHome';

import s from './Licences.module.css';

// Self-upload for staff credentials (SafeSport, USA Boxing coach cert,
// background check, CPR/First Aid, ...). Uploading always lands as
// 'submitted' -- an administrator has to look at the document and confirm
// issue/expiry dates before it ever shows as current. This page never shows
// or links to anyone else's document, and never shows its own document back
// either: it shows STATUS, which is what /staff-credentials also shows
// (broadly, to every signed-in person) and /admin/credentials reviews.

interface CredentialItem {
  clearance_type_id: string;
  name: string;
  issuing_authority: string;
  validity_months: number | null;
  status: string;
  band: string;
  issued_on: string | null;
  expires_on: string | null;
  verification_note: string | null;
  has_document: boolean;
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

/** Sent, and no answer came: it may be in. */
const NOT_KNOWN = 'It is not known whether that document arrived. Reload the page and look at its card. A card that was awaiting review already looks the same either way: upload it again then, the newest one counts.';

export default function StaffCredentialsUploadPage() {
  // One page, two drawings. In the new look each credential is a licence card in a stitched leather wallet, with the
  // envelope its document goes in under it. Every card is drawn the same, whatever its standing: the tag says that. The
  // reads, the upload and the words are the same lines below.
  const newLook = useRoomLook('myPapers') === 'new';
  const draw = (old: string, card: string, paper = false) =>
    newLook ? { className: card, ...(paper ? { 'data-paper': true } : {}) } : { className: old };
  const [items, setItems] = useState<CredentialItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyTypeId, setBusyTypeId] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  /* Whether the credential READ failed. Separate from errorMessage, which
     also carries upload validation ("Choose a file...") -- a rejected upload
     must not make the list claim it could not be read. */
  const [credentialsUnreadable, setCredentialsUnreadable] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const fileInputRefs = useRef<Record<string, HTMLInputElement | null>>({});

  // What an upload came to is said at the top of the page, and the cards run a long way down a phone: the new look
  // brings that word into sight, each time.
  const [said, setSaid] = useState(0);
  const errorRef = useRef<HTMLDivElement | null>(null);
  const noticeRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (newLook && said > 0) (errorRef.current ?? noticeRef.current)?.scrollIntoView?.({ block: 'center' });
  }, [newLook, said]);

  const reload = useCallback(async (signal?: AbortSignal) => {
    const response = await fetch(`${apiBase()}/api/pilot/coach/credentials`, { credentials: 'include', signal });
    if (!response.ok) throw new Error('Unable to load your credentials.');
    const payload = (await response.json()) as { items?: CredentialItem[] };
    setItems(payload.items ?? []);
    setCredentialsUnreadable(false);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        await reload(controller.signal);
        if (!controller.signal.aborted) setLoading(false);
      } catch (error) {
        if (controller.signal.aborted) return;
        setCredentialsUnreadable(true);
        setErrorMessage(error instanceof Error ? error.message : 'Unable to load your credentials.');
        setLoading(false);
      }
    })();
    return () => controller.abort();
  }, [reload]);

  const handleUpload = async (clearanceTypeId: string) => {
    const input = fileInputRefs.current[clearanceTypeId];
    const file = input?.files?.[0];
    if (!file) {
      setErrorMessage('Choose a file (PDF, JPG, or PNG) before uploading.');
      setSaid((count) => count + 1);
      return;
    }

    setBusyTypeId(clearanceTypeId);
    setErrorMessage(null);
    setNotice(null);
    let answered = false;
    try {
      const formData = new FormData();
      formData.append('clearance_type_id', clearanceTypeId);
      formData.append('document', file);

      const response = await fetch(`${apiBase()}/api/pilot/coach/credentials`, {
        method: 'POST',
        credentials: 'include',
        body: formData,
      });
      // A server error is no answer: the route writes its log after the save, so it may be in.
      answered = response.status < 500;

      if (!response.ok) {
        const err = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(err.error || `Unable to upload the document (${response.status})`);
      }

      if (input) input.value = '';
      // It is in, whatever comes of the read after it.
      const notRead = await reload().then(() => '', () => ' The list could not be read again: reload the page to see it there.');
      setNotice(`Uploaded. An administrator verifies it before it shows as current.${notRead}`);
    } catch (error) {
      if (!answered) setErrorMessage(NOT_KNOWN);
      else setErrorMessage(error instanceof Error ? error.message : 'Unable to upload the document.');
    } finally {
      setBusyTypeId(null);
      setSaid((count) => count + 1);
    }
  };

  return (
    <RoleSessionGate allowedRoles={['coach', 'admin', 'staff', 'volunteer']}>
      <main className="room room--floor min-h-screen bg-[var(--hide-950)] p-[var(--s5)] text-[color:var(--bone-200)]">
        <div {...draw('mx-auto w-full max-w-4xl', s.room)}>
          <header {...draw('mb-[var(--s5)]', s.top)}>
            <p className="t-eyebrow">Coach Workspace</p>
            <h1 className="t-command mt-[var(--s3)]" style={newLook ? undefined : { fontSize: 'var(--t-xl)' }}>My Credentials</h1>
            <p className="t-body mt-[var(--s3)] text-[color:var(--bone-300)]">
              Upload your own certification documents -- SafeSport, USA Boxing coach certification,
              background check, CPR/First Aid. An upload sets your status to &ldquo;awaiting review&rdquo;;
              only an administrator can confirm a document and move it to &ldquo;current&rdquo;. Your status
              (not the document itself) is visible to everyone signed in, so parents and athletes can see
              the gym&rsquo;s staff are trained and certified.
            </p>
          </header>

          {errorMessage && (
            <div ref={errorRef} className="alert alert--warning" role="alert">
              <span className="alert-icon" aria-hidden="true">▲</span>
              <div className="alert-body">
                <p className="alert-title">{errorMessage === NOT_KNOWN ? 'Not known' : 'Failed'}</p>
                <p className="alert-msg">{errorMessage}</p>
              </div>
            </div>
          )}

          {notice && (
            <div ref={noticeRef} className="alert alert--success" role="status">
              <span className="alert-icon" aria-hidden="true">✓</span>
              <div className="alert-body">
                <p className="alert-title">Uploaded</p>
                <p className="alert-msg">{notice}</p>
              </div>
            </div>
          )}

          {loading ? (
            <div {...draw('flex justify-center py-[var(--s6)]', s.word, true)}>
              <span className="working">Loading your credentials...</span>
            </div>
          ) : credentialsUnreadable ? (
            /* A failed read of YOUR OWN credential record is not a fact about
               the ORGANISATION'S configuration. Ungated, this sent a coach to
               chase a non-existent admin task instead of retrying -- while
               their SafeSport, CPR and background-check state stayed
               unknown. */
            <p {...draw('t-body text-[var(--restricted-ink)]', `${s.word} ${s.unread}`, true)}>
              Your credentials could not be read. This is not a statement that none are set up,
              and not a statement that yours are current.
            </p>
          ) : items.length === 0 ? (
            <p {...draw('t-body', s.word, true)}>
              No credential types are set up for this organization yet. Ask an administrator.
            </p>
          ) : (
            <ul {...draw('space-y-[var(--s3)]', s.wallet)}>
              {items.map((item) => {
                const badge = bandBadge(item.band);
                const busy = busyTypeId === item.clearance_type_id;
                return (
                  <li key={item.clearance_type_id} {...draw('mat-leather rounded-[var(--r-lg)] p-[var(--s4)]', s.card, true)}>
                    <div {...draw('flex flex-wrap items-baseline gap-[var(--s3)]', s.face)}>
                      <span {...draw('t-body font-semibold text-[color:var(--bone-100)]', s.name)}>{item.name}</span>
                      <span className={`badge ${badge.className}`}>
                        <i aria-hidden="true">▣</i>{badge.label}
                      </span>
                      <span {...draw('t-data', s.from)} style={newLook ? undefined : { fontSize: 'var(--t-xs)' }}>{item.issuing_authority}</span>
                    </div>

                    {item.expires_on && (item.band === 'current' || item.band === 'expiring_soon' || item.band === 'expired') && (
                      <p {...draw('t-body mt-[var(--s2)]', s.line)} style={newLook ? undefined : { fontSize: 'var(--t-sm)' }}>
                        {item.band === 'expired' ? 'Expired' : 'Expires'} {formatCalendarDay(item.expires_on.slice(0, 10))}
                      </p>
                    )}

                    {item.verification_note && (
                      <p {...draw('t-body mt-[var(--s2)]', `${s.line} ${s.note}`)} style={newLook ? undefined : { fontSize: 'var(--t-sm)' }}>
                        Note from the office: {item.verification_note}
                      </p>
                    )}

                    <div {...draw('field mt-[var(--s3)]', `field ${s.envelope}`)}>
                      <label className="t-label" htmlFor={`file-${item.clearance_type_id}`}>
                        {item.has_document ? 'Replace document (PDF, JPG, or PNG)' : 'Upload document (PDF, JPG, or PNG)'}
                      </label>
                      <input
                        id={`file-${item.clearance_type_id}`}
                        className="input"
                        type="file"
                        accept="application/pdf,image/jpeg,image/png"
                        ref={(node) => { fileInputRefs.current[item.clearance_type_id] = node; }}
                      />
                    </div>
                    <div {...draw('mt-[var(--s3)]', s.send)}>
                      <button
                        type="button"
                        className="btn"
                        disabled={busy}
                        onClick={() => void handleUpload(item.clearance_type_id)}
                      >
                        {busy ? 'Uploading…' : item.has_document ? 'Replace document' : 'Upload document'}
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}

          <div {...draw('mt-[var(--s5)]', s.door)}>
            <BackHome />
          </div>
        </div>
      </main>
    </RoleSessionGate>
  );
}
