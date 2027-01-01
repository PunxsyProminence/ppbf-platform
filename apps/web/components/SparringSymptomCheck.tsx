'use client';

import Link from 'next/link';
import { useCallback, useId, useRef, useState } from 'react';

import { apiBase } from '@/lib/apiBase';
import { useRereadOnReturn } from '@/components/useRereadOnReturn';
import {
  SPARRING_SYMPTOMS,
  SPARRING_SYMPTOM_MESSAGE,
  SPARRING_SYMPTOM_NONE,
  SPARRING_SYMPTOM_QUESTION,
  sparringSymptomLabel,
  sparringSymptomSentLine,
  type SparringSymptom,
  type SparringSymptomContext,
} from '@/src/shared/sparringSymptoms';

// The sparring symptom flag on the athlete's own screens (OD-2026-10-17-023
// item 1, OD-2026-10-17-029). 'after_sparring' shows where the athlete ended
// training (My Corner and the top of the Floor, beside End training) after
// check-out of a session tagged Sparring, until it is answered (the server
// says so after a refresh too); 'next_day' shows on "How I feel today" only
// when the server says the athlete sparred recently and has not been asked
// since. A FLAG ONLY: the athlete taps what they have, any tick sends the
// flag, and the athlete sees one fixed message (plus the gym's own protocol
// words when it has some). Nothing is scored, counted or explained here.
// Copy PROPOSED.
//
// The after-sparring check links the Sparring Log, by its page title (lane
// AS-8, ATH-21; Overwatch Q7 A on #2020): the session just ended was sparring,
// and that page, where rounds and contact are written down, had no link from
// here. The next-day check does not carry it.

interface ReportView {
  symptoms: SparringSymptom[];
}

interface TodayView {
  after_sparring: ReportView | null;
  next_day: ReportView | null;
  after_sparring_due: boolean;
  next_day_due: boolean;
  protocol_text: string;
  recipient_role: string;
}

/** What a check assumes when today's status cannot be read: it is asked anyway
 * (after a sparring check-out, or on "How I feel today"), and the save decides
 * what was stored. */
const UNREAD_DUE: TodayView = {
  after_sparring: null,
  next_day: null,
  after_sparring_due: true,
  next_day_due: true,
  protocol_text: '',
  recipient_role: 'coach',
};

const UNREAD_LINE = 'Today\u2019s check could not be read.';

export default function SparringSymptomCheck({
  context,
  justCheckedOut = false,
  showLogLink = true,
}: {
  context: SparringSymptomContext;
  /** Set by the check-out that just closed a session tagged Sparring. */
  justCheckedOut?: boolean;
  /** False on a marked gym tablet (ROUND-62 F2): the Sparring Log page has no "Done, sign me out". The check itself stays. */
  showLogLink?: boolean;
}) {
  const headingId = useId();
  const [today, setToday] = useState<TodayView | null>(null);
  const [picked, setPicked] = useState<SparringSymptom[]>([]);
  const [none, setNone] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [adding, setAdding] = useState(false);

  // A good read is read again when the screen comes back into view (REREAD-4). A read that
  // fails never hides a check that may be due: the question shows as due (the save decides what
  // is stored) and the screen says today's check could not be read. A failed re-read after a good
  // read keeps what was read.
  const [readFailed, setReadFailed] = useState(false);
  const haveGoodRead = useRef(false);
  // Reads are numbered, and a save takes a number too: an older read never lands over a newer
  // answer or over a save that finished after it began.
  const newest = useRef(0);
  const read = useCallback(async (signal: AbortSignal) => {
    const mine = ++newest.current;
    const response = await fetch(`${apiBase()}/api/pilot/athlete/sparring-symptoms`, { credentials: 'include', signal }).catch(() => null);
    if (signal.aborted || newest.current !== mine) return;
    const view = response?.ok ? ((await response.json().catch(() => null)) as TodayView | null) : null;
    if (signal.aborted || newest.current !== mine) return;
    if (view) {
      haveGoodRead.current = true;
      setReadFailed(false);
      setToday(view);
      return;
    }
    if (haveGoodRead.current) return;
    setReadFailed(true);
    setToday((current) => current ?? (context === 'next_day' || justCheckedOut ? UNREAD_DUE : null));
  }, [context, justCheckedOut]);
  useRereadOnReturn(read);

  if (!today) return readFailed ? <p role="status" className="t-data">{UNREAD_LINE}</p> : null;
  const saved = context === 'after_sparring' ? today.after_sparring : today.next_day;
  const due = context === 'after_sparring' ? justCheckedOut || today.after_sparring_due : today.next_day_due;
  if (!due && !saved) return null;

  const question = SPARRING_SYMPTOM_QUESTION[context];
  const alreadyTicked = saved?.symptoms ?? [];
  // A failed send of a tick still owes the athlete the fixed message: nobody was told.
  const failedMessage = none ? 'That was not saved. Try again.' : `That was not sent. ${SPARRING_SYMPTOM_MESSAGE}`;

  const toggle = (symptom: SparringSymptom) => {
    setNone(false);
    setPicked((current) => (current.includes(symptom) ? current.filter((key) => key !== symptom) : [...current, symptom]));
  };

  const send = async () => {
    if (saving) return;
    setSaving(true);
    setError('');
    try {
      const response = await fetch(`${apiBase()}/api/pilot/athlete/sparring-symptoms`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ context, symptoms: none ? [] : picked }),
      });
      if (!response.ok) {
        // Nothing is shown as sent until the server says so.
        setError(failedMessage);
        return;
      }
      const payload = (await response.json()) as { item: ReportView; protocol_text: string; recipient_role: string };
      newest.current += 1;
      haveGoodRead.current = true;
      setReadFailed(false);
      setToday((current) => {
        if (!current) return current;
        const settings = { protocol_text: payload.protocol_text, recipient_role: payload.recipient_role };
        return context === 'after_sparring'
          ? { ...current, ...settings, after_sparring: payload.item }
          : { ...current, ...settings, next_day: payload.item };
      });
      setPicked([]);
      setNone(false);
      setAdding(false);
    } catch {
      setError(failedMessage);
    } finally {
      setSaving(false);
    }
  };

  const showList = !saved || adding;

  return (
    <section className="space-y-[var(--s3)]" aria-labelledby={headingId} data-kept="">
      <h3 className="t-label" id={headingId}>{question}</h3>
      {readFailed && <p className="t-data" role="status">{UNREAD_LINE}</p>}

      {saved && alreadyTicked.length > 0 && (
        <div role="status" className="space-y-[var(--s2)]">
          <p className="t-data">You said: {alreadyTicked.map(sparringSymptomLabel).join(', ')}.</p>
          <p className="t-data">{SPARRING_SYMPTOM_MESSAGE}</p>
          {today.protocol_text.trim() !== '' && <p className="t-data">{today.protocol_text}</p>}
          <p style={{ fontSize: 'var(--t-md)', color: 'var(--bone-400)' }}>{sparringSymptomSentLine(today.recipient_role)}</p>
        </div>
      )}
      {saved && alreadyTicked.length === 0 && (
        <p className="t-data" role="status">Saved: none of these.</p>
      )}

      {showList ? (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-[var(--s2)]">
            {SPARRING_SYMPTOMS.filter((symptom) => !alreadyTicked.includes(symptom.key)).map((symptom) => (
              <button
                key={symptom.key}
                type="button"
                aria-pressed={picked.includes(symptom.key)}
                aria-label={`${question} ${symptom.label}`}
                onClick={() => toggle(symptom.key)}
                className={`btn btn--kiosk ${picked.includes(symptom.key) ? '' : 'btn--ghost'} text-left`}
              >
                {symptom.label}
              </button>
            ))}
            {!saved && (
              <button
                type="button"
                aria-pressed={none}
                aria-label={`${question} ${SPARRING_SYMPTOM_NONE}`}
                onClick={() => { setNone(true); setPicked([]); }}
                className={`btn btn--kiosk ${none ? '' : 'btn--ghost'} text-left`}
              >
                {SPARRING_SYMPTOM_NONE}
              </button>
            )}
          </div>
          <div className="flex gap-[var(--s2)]">
            <button
              type="button"
              onClick={() => void send()}
              disabled={saving || (!none && picked.length === 0)}
              className="btn btn--kiosk disabled:opacity-50 disabled:grayscale"
            >
              {saving ? 'Sending…' : 'Send'}
            </button>
            {adding && (
              <button type="button" className="btn btn--ghost" onClick={() => { setAdding(false); setPicked([]); }}>
                Back
              </button>
            )}
          </div>
          {!none && picked.length === 0 && (
            <p style={{ fontSize: 'var(--t-md)', color: 'var(--bone-400)' }}>
              {saved ? 'Tap anything new, then Send.' : `Tap what you have, or ${SPARRING_SYMPTOM_NONE.toLowerCase()}, then Send.`}
            </p>
          )}
        </>
      ) : (
        <button type="button" className="btn btn--ghost" onClick={() => setAdding(true)}>
          {context === 'next_day' ? 'Something else today?' : 'Something else now?'}
        </button>
      )}

      {error !== '' && <p className="t-data" role="alert">{error}</p>}

      {context === 'after_sparring' && showLogLink && (
        <Link href="/athlete/dashboard/sparring" className="btn btn--ghost">
          Sparring Log
        </Link>
      )}
    </section>
  );
}
