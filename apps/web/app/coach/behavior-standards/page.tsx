'use client';

import { formatGymDateShort } from '@/src/lib/gymTime';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import RoleSessionGate from '@/components/RoleSessionGate';
import { getRoleSessionSnapshot } from '@/components/roleSession';
import { apiBase } from '@/lib/apiBase';
import { RECOGNITION_KINDS } from '@/src/shared/achievementPaths';
import BackHome from '@/components/BackHome';
import { useRoomLook } from '@/components/look/roomLook';

import s from './RollerDoor.module.css';

// Behavior standards (module 125). Two paths, and the page keeps them
// visibly apart because that separation is the whole design:
//
//   MET a standard  -> a recognition, in the athlete's own record, in the
//                      gym's own words.
//   A CONCERN       -> the safeguarding queue, where an org admin sees it
//                      and it is acknowledged and resolved. It is not
//                      written into the notes list below.
//
//   A NOTE          -> a coach's Behavior & Habit Note from the Decision
//                      Loop. Listed at the bottom of the page for coaches and
//                      the organization admin of this gym only (F-070,
//                      OD-2026-10-10-003 items 3 and 4): no athlete or
//                      parent sees it.
//
// The page says where each goes rather than leaving a coach to guess.

interface StandardRow {
  standard_id: string;
  standard_name: string;
  description: string;
  recognition_kind: string;
  active: boolean;
}

interface AthleteOption {
  athlete_id: string;
  full_name: string;
}

interface BehaviourNote {
  note_id: string;
  athlete_id: string;
  athlete_name: string | null;
  note_text: string;
  created_at: string;
}

const SEVERITIES = ['low', 'moderate', 'high', 'critical'] as const;

const EMPTY_POST_FORM = { standard_name: '', recognition_kind: '', description: '' };

/* The retry key for one recognise send, or null when this browser cannot make
   one. randomUUID exists only in a secure context; getRandomValues does not
   need one. The fallback is the RFC 9562 version 4 layout: random octets, with
   version 0100 in the top of octet 6 and variant 10 in the top of octet 8. */
function newRecognitionId(): string | null {
  const source = globalThis.crypto;
  if (typeof source?.randomUUID === 'function') return source.randomUUID();
  if (typeof source?.getRandomValues !== 'function') return null;
  const octets = source.getRandomValues(new Uint8Array(16));
  octets[6] = (octets[6] & 0x0f) | 0x40;
  octets[8] = (octets[8] & 0x3f) | 0x80;
  const hex = Array.from(octets, (octet) => octet.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

export default function BehaviorStandardsPage() {
  // In the new look the standards are painted on the gym's roller door and the forms hang beside it. One page, two
  // drawings: the reads, the sends and the words are the same lines, and only what they are drawn on is chosen here.
  const newLook = useRoomLook('houseRules') === 'new';
  const hang = (old: string, door: string, paper = false) =>
    newLook ? { className: door, ...(paper ? { 'data-paper': true } : {}) } : { className: old };
  const [standards, setStandards] = useState<StandardRow[]>([]);
  const [athletes, setAthletes] = useState<AthleteOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  /* Whether the standards READ failed. Not errorMessage, which also carries
     form validation: an empty list after a failed read must not claim that
     no standards are posted. */
  const [standardsUnreadable, setStandardsUnreadable] = useState(false);
  /* The notes list reads on its own: a failed read says so rather than
     claiming there are no notes. null = still loading. */
  const [notes, setNotes] = useState<BehaviourNote[] | null>(null);
  const [notesUnreadable, setNotesUnreadable] = useState(false);
  const [notesTruncated, setNotesTruncated] = useState(false);

  const [recognizeForm, setRecognizeForm] = useState({ standard_id: '', athlete_id: '', note: '' });
  const [concernForm, setConcernForm] = useState({ athlete_id: '', reason: '', severity: 'moderate' });
  const [postForm, setPostForm] = useState(EMPTY_POST_FORM);
  /* One POST per press. `busy` disables the buttons, but only after a render;
     a double-click lands both clicks before that, so the in-flight mark is a
     ref (#1445: duplicate submission). */
  const inFlight = useRef(false);
  /* RECOG-RETRY: one id per intended recognition (this athlete, standard and
     note), as in CoachRecognitionPad. Reused on a retry after a failed or lost
     send, dropped after a confirmed save. It lives as long as this page is
     open: after a reload the server cannot tell a retry from a new send. */
  const recognizeIds = useRef<Map<string, string>>(new Map());
  /* What the page says to a press stands at its top, which on a phone is off
     the screen from every one of its buttons: the new look brings it into sight. */
  const failedRef = useRef<HTMLDivElement>(null);
  const savedRef = useRef<HTMLDivElement>(null);
  const [answered, setAnswered] = useState(0);
  useEffect(() => {
    if (answered > 0) (failedRef.current ?? savedRef.current)?.scrollIntoView?.({ block: 'center' });
  }, [answered]);
  const press = (act: () => Promise<void>) => {
    void act().finally(() => { if (newLook) setAnswered((n) => n + 1); });
  };

  const reload = useCallback(async (signal?: AbortSignal) => {
    try {
      const response = await fetch(`${apiBase()}/api/pilot/coach/behavior-standards`, {
        credentials: 'include',
        signal,
      });
      if (!response.ok) throw new Error('Unable to load standards.');
      const payload = (await response.json()) as { items?: StandardRow[] };
      setStandards(payload.items ?? []);
      setStandardsUnreadable(false);
    } catch (error) {
      // Set here, not in the caller's catch: that one also catches the
      // athlete list, which says nothing about the standards.
      if (!signal?.aborted) setStandardsUnreadable(true);
      throw error;
    }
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
        setLoading(false);
      } catch (error) {
        if (controller.signal.aborted) return;
        setErrorMessage(error instanceof Error ? error.message : 'Unable to load standards.');
        setLoading(false);
      }
    })();
    return () => controller.abort();
  }, [reload]);

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(`${apiBase()}/api/pilot/coach/behavior-notes`, {
          credentials: 'include',
          signal: controller.signal,
        });
        if (!response.ok) throw new Error('Unable to load notes.');
        const payload = (await response.json()) as { items?: BehaviourNote[]; truncated?: boolean };
        if (!controller.signal.aborted) {
          setNotes(payload.items ?? []);
          setNotesTruncated(payload.truncated === true);
          setNotesUnreadable(false);
        }
      } catch {
        if (!controller.signal.aborted) setNotesUnreadable(true);
      }
    })();
    return () => controller.abort();
  }, []);

  const send = async (body: Record<string, unknown>, failure: string) => {
    if (inFlight.current) return null;
    inFlight.current = true;
    setBusy(true);
    setNotice(null);
    try {
      const response = await fetch(`${apiBase()}/api/pilot/coach/behavior-standards`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!response.ok) {
        const err = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(err.error || `${failure} (${response.status})`);
      }
      setErrorMessage(null);
      return (await response.json()) as Record<string, unknown>;
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : failure);
      return null;
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  const handleRecognize = async () => {
    if (!recognizeForm.standard_id || !recognizeForm.athlete_id) {
      setErrorMessage('Pick a standard and an athlete.');
      return;
    }
    const note = recognizeForm.note.trim();
    const sendKey = JSON.stringify([recognizeForm.athlete_id, recognizeForm.standard_id, note]);
    const failure = 'Unable to record the recognition.';
    const recognitionId = recognizeIds.current.get(sendKey) ?? newRecognitionId();
    // Without a retry key a retry could save a second recognition: do not send.
    if (!recognitionId) {
      setNotice(null);
      setErrorMessage(failure);
      return;
    }
    recognizeIds.current.set(sendKey, recognitionId);
    const result = await send({
      action: 'recognize',
      ...recognizeForm,
      note,
      recognition_id: recognitionId,
    }, failure);
    if (!result) return;
    recognizeIds.current.delete(sendKey);
    setRecognizeForm({ standard_id: '', athlete_id: '', note: '' });
    setNotice('Recognition recorded — it is in that athlete’s own record, in your name.');
  };

  // The organization admin posts the gym's standards (OD-2026-10-07-010).
  // The server's post_standard is gated to the org admin; this form only
  // saves the trip for anyone else by not being shown.
  const handlePost = async () => {
    if (!postForm.standard_name.trim() || !postForm.recognition_kind) {
      setErrorMessage('A standard needs a name and the recognition that evidences it.');
      return;
    }
    const result = await send({
      action: 'post_standard',
      standard_name: postForm.standard_name.trim(),
      recognition_kind: postForm.recognition_kind,
      description: postForm.description.trim() || undefined,
    }, 'Unable to post the standard.');
    if (!result) return;
    setPostForm(EMPTY_POST_FORM);
    setNotice('Standard posted.');
    await reload().catch(() => undefined);
  };

  const handleRetire = async (standardId: string) => {
    const result = await send({ action: 'retire_standard', standard_id: standardId }, 'Unable to retire the standard.');
    if (!result) return;
    // The picker must not keep a standard that is no longer offered.
    setRecognizeForm((f) => (f.standard_id === standardId ? { ...f, standard_id: '' } : f));
    setNotice('Standard retired. Recognitions already recorded against it stay.');
    await reload().catch(() => undefined);
  };

  const handleConcern = async () => {
    if (!concernForm.athlete_id || !concernForm.reason.trim()) {
      setErrorMessage('A concern needs an athlete and a reason in your own words.');
      return;
    }
    const result = await send({ action: 'raise_concern', ...concernForm }, 'Unable to raise the concern.');
    if (!result) return;
    setConcernForm({ athlete_id: '', reason: '', severity: 'moderate' });
    setNotice('Concern filed to the safeguarding queue. An org admin sees it and it stays open until resolved.');
  };

  return (
    <RoleSessionGate allowedRoles={['coach', 'admin']}>
      <main className="room room--floor min-h-screen bg-[var(--hide-950)] p-[var(--s5)] text-[color:var(--bone-200)]">
        <div {...hang('mx-auto w-full max-w-4xl', s.room)}>
          <header {...hang('mb-[var(--s5)]', s.top)}>
            <p className="t-eyebrow">Coach Workspace</p>
            <h1 className="t-command mt-[var(--s3)]" style={newLook ? undefined : { fontSize: 'var(--t-xl)' }}>Standards</h1>
            <p {...hang('t-body mt-[var(--s3)] text-[color:var(--bone-300)]', s.says)}>
              What this gym expects, and the two things you can do about it. Meeting a standard
              becomes a recognition in the athlete&rsquo;s own record. A concern goes to the
              safeguarding queue to be handled. A Behavior &amp; Habit Note you log from the
              Decision Loop is listed at the bottom of this page, for coaches and the
              organization admin only. Athletes and parents do not see it.
            </p>
          </header>

          {errorMessage && (
            <div ref={failedRef} className="alert alert--warning" role="alert">
              <span className="alert-icon" aria-hidden="true">▲</span>
              <div className="alert-body">
                <p className="alert-title">Failed</p>
                <p className="alert-msg">{errorMessage}</p>
              </div>
            </div>
          )}

          {notice && (
            <div ref={savedRef} className="alert alert--success" role="status">
              <span className="alert-icon" aria-hidden="true">✓</span>
              <div className="alert-body">
                <p className="alert-title">Recorded</p>
                <p className="alert-msg">{notice}</p>
              </div>
            </div>
          )}

          {loading ? (
            <div className="flex justify-center py-[var(--s6)]">
              <span className="working">Loading standards...</span>
            </div>
          ) : standardsUnreadable ? (
            <p {...hang('t-body', `${s.slip} ${s.unread}`, true)} data-testid="standards-unreadable">
              The standards could not be read, so this page cannot say whether any are posted.
              Reload to try again.
            </p>
          ) : standards.length === 0 ? (
            <p {...hang('t-body', s.slip, true)}>
              No standards posted yet. An admin posts them, and each one names the recognition that
              evidences it.
            </p>
          ) : (
            <>
              <section {...hang('mat-leather mb-[var(--s4)] rounded-[var(--r-lg)] p-[var(--s4)]', s.door)}>
                <h2 {...hang('t-label mb-[var(--s3)]', s.housing)}>Posted standards</h2>
                <ul {...hang('space-y-[var(--s2)]', s.rules)}>
                  {standards.map((standard) => (
                    <li key={standard.standard_id} {...hang('flex flex-wrap items-baseline gap-[var(--s3)]', s.rule)}>
                      <span {...hang('t-body font-semibold text-[color:var(--bone-100)]', s.painted)}>
                        {standard.standard_name}
                      </span>
                      <span className="badge badge--filed">
                        <i aria-hidden="true">▣</i>{standard.recognition_kind.replace(/_/g, ' ')}
                      </span>
                      {standard.description ? (
                        <span {...hang('t-body', s.under)}>{standard.description}</span>
                      ) : null}
                      <OrgAdminOnly>
                        <button type="button" className="btn btn--ghost" disabled={busy}
                          aria-label={`Retire ${standard.standard_name}`}
                          onClick={() => press(() => handleRetire(standard.standard_id))}>
                          Retire
                        </button>
                      </OrgAdminOnly>
                    </li>
                  ))}
                </ul>
              </section>

              <section {...hang('mat-leather mb-[var(--s4)] rounded-[var(--r-lg)] p-[var(--s4)]', s.card, true)}>
                <h2 {...hang('t-label mb-[var(--s3)]', s.title)}>Someone met a standard</h2>
                <div {...hang('grid gap-[var(--s3)] md:grid-cols-3', s.fields)}>
                  <div className="field">
                    <label className="t-label" htmlFor="rec-standard">Standard</label>
                    <select id="rec-standard" className="select" value={recognizeForm.standard_id}
                      onChange={(e) => setRecognizeForm((f) => ({ ...f, standard_id: e.target.value }))}>
                      <option value="">Select…</option>
                      {standards.map((s) => (
                        <option key={s.standard_id} value={s.standard_id}>{s.standard_name}</option>
                      ))}
                    </select>
                  </div>
                  <div className="field">
                    <label className="t-label" htmlFor="rec-athlete">Athlete</label>
                    <select id="rec-athlete" className="select" value={recognizeForm.athlete_id}
                      onChange={(e) => setRecognizeForm((f) => ({ ...f, athlete_id: e.target.value }))}>
                      <option value="">Select…</option>
                      {athletes.map((a) => (
                        <option key={a.athlete_id} value={a.athlete_id}>{a.full_name}</option>
                      ))}
                    </select>
                  </div>
                  <div className="field">
                    <label className="t-label" htmlFor="rec-note">What happened (optional)</label>
                    <input id="rec-note" className="input" value={recognizeForm.note}
                      onChange={(e) => setRecognizeForm((f) => ({ ...f, note: e.target.value }))} />
                  </div>
                </div>
                <div {...hang('mt-[var(--s3)]', s.send)}>
                  <button type="button" className="btn" disabled={busy} onClick={() => press(handleRecognize)}>
                    {busy ? 'Recording…' : 'Record recognition'}
                  </button>
                </div>
              </section>

              <section data-kept="" {...hang('mat-leather rounded-[var(--r-lg)] p-[var(--s4)]', s.clipboard, true)}>
                <h2 {...hang('t-label mb-[var(--s2)]', s.title)}>Raise a concern</h2>
                <p {...hang('t-body mb-[var(--s3)]', s.goes)}>
                  This goes to the safeguarding queue, not into a file on the athlete. An org admin
                  sees it, and it stays open until somebody resolves it on the record. If it is
                  urgent or unsafe, tell someone in person as well.
                </p>
                <div {...hang('grid gap-[var(--s3)] md:grid-cols-3', s.fields)}>
                  <div className="field">
                    <label className="t-label" htmlFor="con-athlete">Athlete</label>
                    <select id="con-athlete" className="select" value={concernForm.athlete_id}
                      onChange={(e) => setConcernForm((f) => ({ ...f, athlete_id: e.target.value }))}>
                      <option value="">Select…</option>
                      {athletes.map((a) => (
                        <option key={a.athlete_id} value={a.athlete_id}>{a.full_name}</option>
                      ))}
                    </select>
                  </div>
                  <div className="field">
                    <label className="t-label" htmlFor="con-severity">How serious (your judgement)</label>
                    <select id="con-severity" className="select" value={concernForm.severity}
                      onChange={(e) => setConcernForm((f) => ({ ...f, severity: e.target.value }))}>
                      {SEVERITIES.map((s) => <option key={s} value={s}>{s}</option>)}
                    </select>
                  </div>
                  <div className="field">
                    <label className="t-label" htmlFor="con-reason">What happened</label>
                    <input id="con-reason" className="input" value={concernForm.reason}
                      onChange={(e) => setConcernForm((f) => ({ ...f, reason: e.target.value }))} />
                  </div>
                </div>
                <div {...hang('mt-[var(--s3)]', s.send)}>
                  <button type="button" className="btn btn--ghost" disabled={busy} onClick={() => press(handleConcern)}>
                    Send to safeguarding
                  </button>
                </div>
              </section>
            </>
          )}

          {!loading && (
            <OrgAdminOnly>
              <section {...hang('mat-leather mt-[var(--s4)] rounded-[var(--r-lg)] p-[var(--s4)]', s.stencil, true)} aria-labelledby="post-standard-heading">
                <h2 id="post-standard-heading" {...hang('t-label mb-[var(--s3)]', s.title)}>Post a standard</h2>
                <div {...hang('grid gap-[var(--s3)] md:grid-cols-3', s.fields)}>
                  <div className="field">
                    <label className="t-label" htmlFor="post-name">Standard name</label>
                    <input id="post-name" className="input" value={postForm.standard_name}
                      onChange={(e) => setPostForm((f) => ({ ...f, standard_name: e.target.value }))} />
                  </div>
                  <div className="field">
                    <label className="t-label" htmlFor="post-kind">Recognition that evidences it</label>
                    <select id="post-kind" className="select" value={postForm.recognition_kind}
                      onChange={(e) => setPostForm((f) => ({ ...f, recognition_kind: e.target.value }))}>
                      <option value="">Select…</option>
                      {RECOGNITION_KINDS.map((kind) => (
                        <option key={kind} value={kind}>{kind.replace(/_/g, ' ')}</option>
                      ))}
                    </select>
                  </div>
                  <div className="field">
                    <label className="t-label" htmlFor="post-description">Description (optional)</label>
                    <input id="post-description" className="input" value={postForm.description}
                      onChange={(e) => setPostForm((f) => ({ ...f, description: e.target.value }))} />
                  </div>
                </div>
                <div {...hang('mt-[var(--s3)]', s.send)}>
                  <button type="button" className="btn" disabled={busy} onClick={() => press(handlePost)}>
                    Post standard
                  </button>
                </div>
              </section>
            </OrgAdminOnly>
          )}

          <section {...hang('mat-leather mt-[var(--s5)] rounded-[var(--r-lg)] p-[var(--s4)]', s.book, true)} data-testid="behaviour-notes">
            <h2 {...hang('t-label mb-[var(--s3)]', s.title)}>Behavior &amp; Habit Notes</h2>
            {notesUnreadable ? (
              <p {...hang('t-body', `${s.line} ${s.unread}`)} data-testid="behaviour-notes-unreadable">
                The notes could not be read, so this page cannot say whether any are saved. Reload to try again.
              </p>
            ) : notes === null ? (
              <p {...hang('t-body', s.line)}>Loading notes...</p>
            ) : notes.length === 0 ? (
              <p {...hang('t-body', s.line)}>No notes saved yet. Log one from the Decision Loop.</p>
            ) : (
              <>
              {notesTruncated && (
                <p {...hang('t-body mb-[var(--s3)]', s.line)} data-testid="behaviour-notes-truncated">
                  Showing the newest {notes.length} notes. Older notes are kept and are not listed here.
                </p>
              )}
              <ul {...hang('space-y-[var(--s3)]', s.notes)}>
                {notes.map((note) => (
                  <li key={note.note_id}>
                    <p {...hang('t-body', s.about)}>
                      <span {...hang('font-semibold text-[color:var(--bone-100)]', s.name)}>
                        {note.athlete_name ?? note.athlete_id}
                      </span>
                      {' '}
                      <span className="t-muted">{formatGymDateShort(note.created_at) ?? note.created_at}</span>
                    </p>
                    <p {...hang('t-body whitespace-pre-wrap', s.wrote)}>{note.note_text}</p>
                  </li>
                ))}
              </ul>
              </>
            )}
          </section>

          <div {...hang('mt-[var(--s5)]', s.back)}>
            <BackHome />
          </div>
        </div>
      </main>
    </RoleSessionGate>
  );
}

/** Rendered for the organization admin only (client role 'admin'; the server
 *  gates the same writes to organization_admin/admin). Read inside the
 *  RoleSessionGate, as admin/video-review reads its session. */
function OrgAdminOnly({ children }: Readonly<{ children: ReactNode }>) {
  return getRoleSessionSnapshot()?.role === 'admin' ? <>{children}</> : null;
}
