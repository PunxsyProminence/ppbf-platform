'use client';

import { useId, useRef, useState } from 'react';

import { apiBase } from '@/lib/apiBase';

import { ADULT_MEDIA_FRAMES_WORDS, ADULT_PLAYBACK_WORDS } from './mediaConsentWords';

// The adult athlete's own photo and video consent (OD-2026-10-08-015: at 18 a
// guardian's consent stops counting for anything new, and the athlete decides
// for themselves). It talks only to /api/pilot/athlete/media-consent, which
// only the athlete reaches, for their own record. Copy PROPOSED.
//
// CLOSED UNTIL TAPPED, like the cycle card: this sits on a screen that may be
// a shared tablet, so it reads nothing until the athlete opens it, and
// closing it drops what it read.

interface ConsentView {
  is_adult: boolean;
  consent: { status: string; covers_video: boolean; public_use_allowed: boolean; recorded_at: string } | null;
  counts_for_new_publication: boolean;
  retracted_publication_ids?: string[];
}

// What the consent is about, then where still frames go, in the owner's words
// (HF9-1, Q3 = A on #2083; mediaConsentWords.ts).
const SCOPE_LINE = `This is about photos and video of you that the gym uses: the research library, and anything shared outside the gym. ${ADULT_MEDIA_FRAMES_WORDS}`;

/** What is on file, in the athlete's words. */
export function currentWords(view: ConsentView): string {
  const consent = view.consent;
  if (consent === null) {
    return "You haven't decided yet. Until you do, no new video of you is published. Anything already published stays as it is.";
  }
  const status = consent.status.trim().toLowerCase();
  if (status === 'withdrawn') return 'You said no. No new video of you is published.';
  if (status === 'signed' && !consent.covers_video) return 'You said yes to photos only. No new video of you is published.';
  if (view.counts_for_new_publication) {
    return consent.public_use_allowed
      ? 'You said yes to photos and video, including use outside the gym (website, social media, print).'
      : 'You said yes to photos and video, for use inside the gym only.';
  }
  return "Your answer on file doesn't count. Choose again below.";
}

/** A refusal from the server, said plainly; anything unknown is "not saved". */
function refusalWords(payload: { code?: unknown } | null): string {
  if (payload?.code === 'ATHLETE_NOT_ADULT') return 'Until you are 18, your guardian decides this. Nothing was saved.';
  if (payload?.code === 'NOT_OWN_LOGIN') return 'Only you, signed in as yourself, can change this. Nothing was saved.';
  return 'That was not saved. Try again.';
}

export default function AthleteMediaConsentPanel() {
  const headingId = useId();
  const toggleRef = useRef<HTMLButtonElement>(null);
  const openRef = useRef(false);
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<ConsentView | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  // null: nothing chosen. A "no" or no answer on file starts with nothing
  // chosen, so Save cannot quietly send a yes the athlete never picked.
  const [coversVideo, setCoversVideo] = useState<boolean | null>(null);
  const [publicUse, setPublicUse] = useState(false);
  const [confirmWithdraw, setConfirmWithdraw] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');

  // The choices start at what is on file, so saving without touching them changes nothing.
  const showAnswer = (next: ConsentView) => {
    setView(next);
    if (next.consent && next.consent.status.trim().toLowerCase() === 'signed') {
      setCoversVideo(next.consent.covers_video);
      setPublicUse(next.consent.public_use_allowed);
    } else {
      setCoversVideo(null);
      setPublicUse(false);
    }
  };

  // Each read takes a ticket (as AdultPathwayPanel does). Closing the panel,
  // starting another read, or a save's own answer voids older tickets, so a
  // slow read from before a close and reopen, or from before a save, can
  // never land over what is newer (CONSENTFIX-1 16G-F7). Only the newest
  // read's answer, or its failure, is applied.
  const readTicket = useRef(0);

  const load = async () => {
    const mine = ++readTicket.current;
    setLoadFailed(false);
    // Closed means closed: a read finishing after that is not shown or kept.
    if (!openRef.current) return;
    try {
      const response = await fetch(`${apiBase()}/api/pilot/athlete/media-consent`, { credentials: 'include' });
      if (!response.ok) throw new Error('read failed');
      const next = (await response.json()) as ConsentView;
      if (mine === readTicket.current && openRef.current) showAnswer(next);
    } catch {
      if (mine !== readTicket.current || !openRef.current) return;
      // What was on screen may no longer be what is on file: never leave it up as current.
      setView(null);
      setLoadFailed(true);
    }
  };

  const toggle = () => {
    if (open) {
      openRef.current = false;
      readTicket.current += 1;
      setOpen(false);
      setView(null);
      setConfirmWithdraw(false);
      setError('');
      setSaved('');
      return;
    }
    openRef.current = true;
    setOpen(true);
    void load();
  };

  const send = async (body: Record<string, unknown>) => {
    if (busy) return;
    setBusy(true);
    setError('');
    setSaved('');
    try {
      const response = await fetch(`${apiBase()}/api/pilot/athlete/media-consent`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const payload = (await response.json().catch(() => null)) as (ConsentView & { code?: unknown }) | null;
      // Closed while saving: no message is left waiting for the next open
      // (review finding on #2539). The next open reads what is on file.
      if (response.status >= 400 && response.status < 500) {
        if (openRef.current) setError(refusalWords(payload));
        await load();
        return;
      }
      if (!response.ok || payload === null) {
        // A 5xx or a lost reply: whether it saved is unknown, so say so and read again.
        if (openRef.current) setError("We couldn't confirm that was saved. Check what's shown below before trying again.");
        await load();
        return;
      }
      // The save's answer is newer than any read still out.
      readTicket.current += 1;
      // Closed while saving: the answer is not put back on a closed panel.
      if (!openRef.current) return;
      showAnswer(payload);
      setConfirmWithdraw(false);
      const taken = payload.retracted_publication_ids?.length ?? 0;
      setSaved(`Saved.${taken > 0 ? ` ${taken} published video${taken === 1 ? ' was' : 's were'} taken down.` : ''}`);
      toggleRef.current?.focus();
    } catch {
      if (openRef.current) setError("We couldn't confirm that was saved. Check what's shown below before trying again.");
      await load();
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="space-y-[var(--s3)]" aria-labelledby={headingId} data-kept="">
      <h3 className="t-label" id={headingId}>
        <button
          ref={toggleRef}
          type="button"
          className="btn btn--ghost"
          aria-expanded={open}
          onClick={toggle}
        >
          Photos and video of me
        </button>
      </h3>

      {open && (
        <>
          {loadFailed && (
            <div className="flex items-center gap-[var(--s2)]">
              <p className="t-data" role="alert">That didn&apos;t load.</p>
              <button type="button" className="btn btn--ghost" onClick={() => void load()}>Try again</button>
            </div>
          )}

          {view && !view.is_adult && (
            <p className="t-data">
              Until you are 18, your guardian decides whether photos and video of you can be used. From your 18th
              birthday you decide here yourself.
            </p>
          )}

          {view?.is_adult && (
            <>
              <p style={{ fontSize: 'var(--t-sm)', color: 'var(--bone-300)' }}>{SCOPE_LINE}</p>
              <p className="t-data" data-testid="media-consent-current">{currentWords(view)}</p>

              <fieldset className="space-y-[var(--s2)]">
                <legend className="t-label">What may the gym use?</legend>
                <label className="flex items-center gap-[var(--s2)] min-h-[var(--tap)]">
                  <input type="radio" name="media-scope" checked={coversVideo === true} onChange={() => setCoversVideo(true)} />
                  <span className="t-data">Photos and video</span>
                </label>
                <label className="flex items-center gap-[var(--s2)] min-h-[var(--tap)]">
                  <input type="radio" name="media-scope" checked={coversVideo === false} onChange={() => setCoversVideo(false)} />
                  <span className="t-data">Photos only</span>
                </label>
                <label className="flex items-center gap-[var(--s2)] min-h-[var(--tap)]">
                  <input type="checkbox" checked={publicUse} onChange={(event) => setPublicUse(event.target.checked)} />
                  <span className="t-data">Also outside the gym (website, social media, print)</span>
                </label>
                {coversVideo === false && (
                  <p style={{ fontSize: 'var(--t-sm)', color: 'var(--bone-300)' }}>
                    Photos only takes down any video of you that is already published. {ADULT_PLAYBACK_WORDS}
                  </p>
                )}
              </fieldset>
              <button
                type="button"
                className="btn btn--kiosk"
                disabled={busy || coversVideo === null}
                onClick={() => void send({ decision: 'grant', covers_video: coversVideo, public_use_allowed: publicUse })}
              >
                Save my answer
              </button>

              {view.consent?.status.trim().toLowerCase() !== 'withdrawn' && (
                confirmWithdraw ? (
                  <div className="space-y-[var(--s2)]" role="group" aria-label="Say no to photos and video">
                    <p className="t-data">Saying no takes down your published videos, and nothing new of you is published. {ADULT_PLAYBACK_WORDS}</p>
                    <div className="flex gap-[var(--s2)]">
                      <button type="button" className="btn btn--danger" disabled={busy} onClick={() => void send({ decision: 'withdraw' })}>
                        Say no and take them down
                      </button>
                      <button type="button" className="btn btn--ghost" onClick={() => { setConfirmWithdraw(false); toggleRef.current?.focus(); }}>
                        Keep my answer
                      </button>
                    </div>
                  </div>
                ) : (
                  <button type="button" className="btn btn--ghost" onClick={() => setConfirmWithdraw(true)}>
                    Say no to all photos and video
                  </button>
                )
              )}
            </>
          )}

          {saved !== '' && <p className="t-data" role="status">{saved}</p>}
          {error !== '' && <p className="t-data" role="alert">{error}</p>}
        </>
      )}
    </section>
  );
}
