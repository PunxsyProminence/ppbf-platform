'use client';

import React, { useCallback, useRef, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import EmailAlertSwitch, { type EmailAlertSwitchStyles } from './EmailAlertSwitch';
import FightCard from './FightCard';
import PushAlertSwitch from './PushAlertSwitch';
import { requiresDocumentLoad } from './cameraDocuments';
import { dropStartDayRecords } from '@/src/lib/gapStartDayRecords';
import { changingSession } from '@/src/lib/sessionChanged';
import { clearRoleSession } from './roleSession';
import {
  CORNER_OPTIONS,
  downscalePhoto,
  NICKNAME_MAX_LENGTH,
  PROGRAM_OPTIONS,
  type CornerChoice,
  type FightCardPayload,
  type ProfileSettingsPayload,
  type ProgramChoice,
} from './profileClient';
import { apiBase } from '@/lib/apiBase';
import { useRereadOnReturn } from './useRereadOnReturn';
import { useRoomLook } from './look/roomLook';

import s from './ProfileLocker.module.css';

/**
 * YOUR CORNER — the one screen in the platform that is about you rather than
 * about your training.
 *
 * Everything here is scoped to the signed-in member. There is no account
 * selector and there must not be one: reading or writing somebody else's
 * identity goes through routes that run the visibility gate, and a form that
 * can be pointed at an account id is a form that will eventually be pointed at
 * the wrong one.
 *
 * The card at the top is the actual FightCard component, not a preview of it,
 * so what a member is editing is the thing itself.
 */

type Saving = 'idle' | 'saving' | 'saved' | 'failed';

const PANEL = 'mat-leather rounded-[var(--r-lg)] p-[var(--s5)] space-y-[var(--s4)]';
const HEADING = 't-eyebrow';
// Sign out everywhere with no answer to read: neither "signed out" nor "still signed in" (21G-F4).
const SIGN_OUT_UNCONFIRMED = 'Could not confirm the sign-out. Try again.';
// Sign out everywhere answered 401: this device had no live session, so nothing was revoked (24F-F6).
const SIGN_OUT_THIS_DEVICE_ALREADY_OUT =
  'This device was already signed out. Sign in again, then use Sign out of every device.';
// Answered by a gateway in front of the API, possibly after the revoke ran.
const GATEWAY_STATUSES = new Set([502, 503, 504]);
const HELP = 'text-[length:var(--t-xs)] text-[color:var(--bone-400)] leading-[1.5]';
const CHOICE_BASE =
  'inline-flex min-h-[var(--tap)] items-center gap-[var(--s3)] rounded-[var(--r-sm)] border-2 px-[var(--s4)] '
  + 'font-mono text-[length:var(--t-xs)] font-bold uppercase tracking-[0.1em] transition '
  + 'focus-visible:outline-none focus-visible:shadow-[var(--focus)]';
const CHOICE_ON = 'border-[color:var(--brass-500)] bg-[rgb(var(--brass-400-rgb)_/_.14)] text-[color:var(--bone-100)]';
const CHOICE_OFF =
  'border-[color:rgb(var(--brass-400-rgb)_/_.22)] bg-[rgba(0,0,0,.28)] text-[color:var(--bone-300)] hover:border-[color:var(--brass-500)]';
const EMAIL_ALERT_STYLES: EmailAlertSwitchStyles = {
  panel: PANEL,
  heading: HEADING,
  help: HELP,
  choiceBase: CHOICE_BASE,
  choiceOn: CHOICE_ON,
  choiceOff: CHOICE_OFF,
};

const BAD = 'text-[length:var(--t-xs)] text-[color:var(--restricted-ink)]';
const GOOD = 'text-[length:var(--t-xs)] text-[color:var(--cleared-ink)]';

/** What each part is drawn on, by the names the parts below ask for: the leather panels, or the locker of the new look. */
const OLD_DRAWING = { email: EMAIL_ALERT_STYLES, push: EMAIL_ALERT_STYLES, picture: PANEL, ring: PANEL, corner: PANEL, program: PANEL, key: PANEL, panel: PANEL, heading: HEADING, help: HELP, bad: BAD, good: GOOD, said: 't-muted text-[length:var(--t-xs)]' };
const ON_A_SHELF: EmailAlertSwitchStyles = { panel: `${s.thing} ${s.card}`, heading: s.name, help: s.words, choiceBase: s.pick, choiceOn: '', choiceOff: '' };
const LOCKER: typeof OLD_DRAWING = {
  email: ON_A_SHELF, push: ON_A_SHELF, picture: `${s.thing} ${s.picture}`, ring: `${s.thing} ${s.ring}`, corner: s.thing, program: `${s.thing} ${s.program}`, key: `${s.thing} ${s.key}`, panel: s.thing,
  heading: s.name, help: s.words, bad: s.bad, good: s.good, said: s.said,
};
const TOWEL: Partial<Record<CornerChoice, string>> = { red: s.red, blue: s.blue };

export default function ProfileSettings() {
  const newLook = useRoomLook('myProfile') === 'new';
  const look = newLook ? LOCKER : OLD_DRAWING;
  const [settings, setSettings] = useState<ProfileSettingsPayload | null>(null);
  const removing = useRef(false);
  const [removingPhoto, setRemovingPhoto] = useState(false);
  const [card, setCard] = useState<FightCardPayload | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [nicknameDraft, setNicknameDraft] = useState('');
  const [nicknameError, setNicknameError] = useState<string | null>(null);
  const [saving, setSaving] = useState<Saving>('idle');
  const [photoNotice, setPhotoNotice] = useState<string | null>(null);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement | null>(null);
  const [signOutEverywhereError, setSignOutEverywhereError] = useState<string | null>(null);
  const [signingOutEverywhere, setSigningOutEverywhere] = useState(false);
  const [signInAgainOffered, setSignInAgainOffered] = useState(false);
  const router = useRouter();
  const pathname = usePathname();

  // The saved nickname as last read, and whether a read has landed: a re-read
  // (REREAD-1) must not overwrite a nickname the person is typing, and must not
  // replace a card they can see with an error for a failed background read.
  const savedNickname = useRef('');
  const loadedOnce = useRef(false);
  // Only the newest read lands: a background read begun before a save must not
  // put back what the save's own read has already replaced.
  const loadSeq = useRef(0);

  // Called with a signal by the re-read hook (mount, screen back in view), and
  // with none by "Try again" and after a save.
  const load = useCallback(async (signal?: AbortSignal) => {
    const mine = ++loadSeq.current;
    try {
      if (!signal) setLoadError(null);
      const response = await fetch(`${apiBase()}/api/pilot/profile/me`, { credentials: 'include', signal });
      if (!response.ok) throw new Error('Could not load your card.');
      const payload = (await response.json()) as {
        settings?: ProfileSettingsPayload;
        card?: FightCardPayload | null;
      };
      if (signal?.aborted || mine !== loadSeq.current) return;
      setLoadError(null);
      if (payload.settings) {
        const previousSaved = savedNickname.current;
        savedNickname.current = payload.settings.nickname ?? '';
        setSettings(payload.settings);
        // A background read keeps what is being typed; a save's own read sets it as before.
        setNicknameDraft((draft) => (signal && draft !== previousSaved ? draft : savedNickname.current));
      }
      setCard(payload.card ?? null);
      loadedOnce.current = true;
    } catch (error) {
      if (signal?.aborted || mine !== loadSeq.current) return;
      // A failed background re-read keeps the card the person is looking at.
      if (signal && loadedOnce.current) return;
      setLoadError(error instanceof Error ? error.message : 'Could not load your card.');
    }
  }, []);
  useRereadOnReturn(load);

  const patch = useCallback(async (body: Record<string, unknown>) => {
    setSaving('saving');
    setNicknameError(null);
    try {
      const response = await fetch(`${apiBase()}/api/pilot/profile/me`, {
        method: 'PATCH',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const payload = (await response.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!response.ok || !payload.ok) {
        setSaving('failed');
        if ('nickname' in body) setNicknameError(payload.error ?? 'That could not be saved.');
        return false;
      }
      setSaving('saved');
      await load();
      return true;
    } catch {
      setSaving('failed');
      return false;
    }
  }, [load]);

  const uploadPhoto = useCallback(async (file: File) => {
    setPhotoError(null);
    setPhotoNotice(null);
    // Downscaled here as a courtesy so a phone photo is not a 413. The server
    // measures the real dimensions itself and is the only authority on them.
    const prepared = await downscalePhoto(file);
    const form = new FormData();
    form.append('photo', prepared);
    try {
      const response = await fetch(`${apiBase()}/api/pilot/profile/photo`, {
        method: 'POST',
        credentials: 'include',
        body: form,
      });
      const payload = (await response.json().catch(() => ({}))) as { ok?: boolean; error?: string; message?: string };
      if (!response.ok || !payload.ok) {
        setPhotoError(payload.error ?? 'That photo could not be accepted.');
        return;
      }
      setPhotoNotice(payload.message ?? 'Uploaded.');
      await load();
    } catch {
      setPhotoError('That photo could not be uploaded.');
    }
  }, [load]);

  const removePhoto = useCallback(async () => {
    // One removal at a time: a second tap while one is out sends nothing.
    if (removing.current) return;
    removing.current = true;
    setRemovingPhoto(true);
    setPhotoError(null);
    setPhotoNotice(null);
    try {
      // The removal names the photo on screen: a newer one is not removed (HALFSAVE-1, 14C-F9).
      const response = await fetch(`${apiBase()}/api/pilot/profile/photo`, {
        method: 'DELETE',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ photo_version: settings?.photo_version ?? null }),
      });
      if (response.status === 409) {
        const payload = (await response.json().catch(() => ({}))) as { error?: string };
        setPhotoError(payload.error ?? 'That photo is no longer the one on file. Look again before removing.');
        await load();
        return;
      }
      if (!response.ok) {
        setPhotoError('That photo could not be removed.');
        return;
      }
      setPhotoNotice('Removed.');
      await load();
    } catch {
      setPhotoError('That photo could not be removed.');
    } finally {
      removing.current = false;
      setRemovingPhoto(false);
    }
  }, [load, settings]);

  /* SIGN OUT OF EVERY DEVICE (OD-2026-10-06-025 r3 "Build all", feature C7).
     POST /api/pilot/auth/logout-all has existed with no control calling it:
     it ends every session THIS account holds in this gym, the caller's own
     included, and clears the cookie. The account acted on is the session's --
     the route takes no account id, and this button sends none. After it, the
     exit is the one GlobalRoleHeader makes for an ordinary sign-out: the
     client role cache is cleared and the login page is loaded, by document
     load when leaving a camera page so camera permission does not travel.

     Not the People page's "Sign Out Everywhere": that is an admin acting on
     somebody else's account. This acts on your own, so it is worded as yours. */
  const leaveSignedOut = useCallback(() => {
    clearRoleSession();
    if (requiresDocumentLoad(pathname, '/login')) window.location.replace('/login');
    else router.replace('/login');
  }, [pathname, router]);

  const signOutEverywhere = useCallback(async () => {
    setSigningOutEverywhere(true);
    setSignOutEverywhereError(null);
    setSignInAgainOffered(false);
    try {
      const response = await changingSession(fetch(`${apiBase()}/api/pilot/auth/logout-all`, {
        method: 'POST',
        credentials: 'include',
      }));
      const payload = (await response.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      /* Review 21G-F4: the route now answers ok once the sessions are revoked,
         even if its audit row was lost, so an error answer here means the
         revoke itself did not happen and "still signed in" is true. An OK
         answer whose body did not arrive, or no answer at all, leaves this
         screen unable to know, and it says only that (Overwatch, #2572); so
         does a gateway's own 502/503/504, which may follow a done revoke. */
      /* 401 is NOT done here (review 24F-F6). The route refuses before it
         knows whose account this is (logout-all/route.ts: the principal is
         read before the revoke), so a 401 means nothing was revoked: this
         device's session had already expired or been ended, and every other
         device is exactly as it was. The session bar's sign-out counts a 401
         as done because it only asks to end THIS session (src/lib/signOut.ts);
         this asks to end the others too. So the screen says what is true and
         offers the way on: sign in, then press it again. It does not leave by
         itself, so the line is read before the page changes. If an earlier
         press's answer was lost and its revoke did run, the line is still
         true, and pressing it again after signing in is harmless. */
      if (response.status === 401) {
        setSignOutEverywhereError(SIGN_OUT_THIS_DEVICE_ALREADY_OUT);
        setSignInAgainOffered(true);
        setSigningOutEverywhere(false);
        return;
      }
      if (GATEWAY_STATUSES.has(response.status)) {
        setSignOutEverywhereError(SIGN_OUT_UNCONFIRMED);
        setSigningOutEverywhere(false);
        return;
      }
      if (!response.ok) {
        setSignOutEverywhereError(payload.error ?? 'That did not sign you out. You are still signed in here.');
        setSigningOutEverywhere(false);
        return;
      }
      if (!payload.ok) {
        setSignOutEverywhereError(SIGN_OUT_UNCONFIRMED);
        setSigningOutEverywhere(false);
        return;
      }
    } catch {
      setSignOutEverywhereError(SIGN_OUT_UNCONFIRMED);
      setSigningOutEverywhere(false);
      return;
    }
    dropStartDayRecords();
    leaveSignedOut();
  }, [leaveSignedOut]);

  if (loadError) {
    return (
      <div className={look.panel}>
        <p className={newLook ? s.bad : 'text-[color:var(--restricted-ink)] text-[length:var(--t-sm)]'}><span aria-hidden="true">▲ </span><span>{loadError}</span></p>
        <button type="button" className="btn btn--ghost" onClick={() => void load()}>Try again</button>
      </div>
    );
  }

  if (!settings) {
    return (
      <div className={look.panel}>
        <p className={newLook ? s.words : 't-muted'}>Loading your card…</p>
      </div>
    );
  }

  const reviewNotice =
    settings.photo_review_state === 'pending_review' && settings.has_photo
      ? 'Only you can see this until a coach or an administrator releases it.'
      : settings.photo_review_state === 'blocked'
        ? 'This photo was taken down by the gym. Talk to your coach.'
        : null;

  // The rope is the corner post's tape. It is the first thing on the member's
  // own screen, and it is the only place on this page the corner appears as a
  // large area of colour.
  const cardUnderItsRope = (
    <>
      <div className="corner-rope" aria-hidden="true" />

      {card && <FightCard card={card} />}
    </>
  );
  const parts = (
    <>
      {/* ------------------------------------------------------ PORTRAIT -- */}
      <section className={look.picture} aria-labelledby="portrait-heading">
        <h2 id="portrait-heading" className={look.heading}>Your portrait</h2>
        <p className={look.help}>
          JPEG or PNG, stored at 512 pixels. Location and camera data are stripped from the
          file before it is saved — the gym never keeps where a photo was taken.
        </p>
        <div className="flex flex-wrap items-center gap-[var(--s4)]">
          <input
            ref={fileInput}
            type="file"
            accept="image/jpeg,image/png"
            className="sr-only"
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) void uploadPhoto(file);
              event.target.value = '';
            }}
          />
          <button type="button" className="btn" onClick={() => fileInput.current?.click()}>
            {settings.has_photo ? 'Replace photo' : 'Add a photo'}
          </button>
          {(settings.has_photo || settings.photo_removal_unfinished) && (
            <button type="button" className="btn btn--ghost" disabled={removingPhoto} onClick={() => void removePhoto()}>
              Remove photo
            </button>
          )}
        </div>
        {reviewNotice && <p className={look.help}>{reviewNotice}</p>}
        {photoNotice && <p className={look.good}><span aria-hidden="true">✓ </span><span>{photoNotice}</span></p>}
        {photoError && <p className={look.bad}><span aria-hidden="true">▲ </span><span>{photoError}</span></p>}
        <p className={look.help}>
          With no photo your card shows a brass plate with your initials. That is a finished
          object, not a placeholder — nothing on your card looks unfinished without one.
        </p>
      </section>

      {/* ----------------------------------------------------- RING NAME -- */}
      <section className={look.ring} aria-labelledby="ring-heading">
        <h2 id="ring-heading" className={look.heading}>Your ring name</h2>
        {/* Says what the server does. Who sees it: resolveRelationship and
            decideRingName (an administrator sees an adult's, not a minor's; a
            guardian's link ends at 18). Who else takes it down: POST
            /api/pilot/profile/nickname/clear. Staff and parents have no coach
            or guardian relationship, so only a gym administrator can for them.
            When it is not known which the caller is, neither is said. No lock
            length is promised here. */}
        <p className={look.help}>
          What the gym calls you.{' '}
          {settings.has_athlete_record === true
            && 'Coaches at your gym can see it. While you are under 18, so can a parent or '
              + 'guardian linked to you; once you are 18 they cannot, and gym administrators '
              + 'can. It never appears on a public page or in front of another family. '}
          {settings.has_athlete_record === false
            && 'Gym coaches, staff and administrators can see it. If you coach, so can the '
              + 'athletes you are coach of record for, and the guardians of those under 18. '
              + 'It never appears on a public page. '}
          You can remove your own ring name with Clear it.
          {settings.has_athlete_record === true
            && ' Someone else can also take it down: any coach at the gym, a gym administrator '
              + 'or, while you are under 18, a parent or guardian linked to you.'}
          {settings.has_athlete_record === false
            && ' The only other person who can take it down is a gym administrator.'}
        </p>
        <label className="field">
          <span className="sr-only">Ring name</span>
          <input
            className="input input--kiosk"
            value={nicknameDraft}
            maxLength={NICKNAME_MAX_LENGTH}
            placeholder="Sugar, The Groundhog, Lefty…"
            disabled={settings.nickname_locked}
            onChange={(event) => setNicknameDraft(event.target.value)}
          />
        </label>
        <p className={look.help}>
          {[...nicknameDraft].length}/{NICKNAME_MAX_LENGTH} characters. Letters, numbers, spaces,
          apostrophes and hyphens.
        </p>
        {settings.nickname_locked && (
          <p className={look.bad}>
            Your ring name was cleared by the gym. Talk to your coach before setting a new one.
          </p>
        )}
        {nicknameError && (
          <p className={look.bad}><span aria-hidden="true">▲ </span><span>{nicknameError}</span></p>
        )}
        <div className="flex flex-wrap gap-[var(--s4)]">
          <button
            type="button"
            className="btn"
            disabled={settings.nickname_locked}
            onClick={() => void patch({ nickname: nicknameDraft })}
          >
            Save ring name
          </button>
          {settings.nickname && (
            <button
              type="button"
              className="btn btn--ghost"
              onClick={() => { setNicknameDraft(''); void patch({ nickname: null }); }}
            >
              Clear it
            </button>
          )}
        </div>
      </section>

      {/* -------------------------------------------------------- CORNER -- */}
      <section className={look.corner} aria-labelledby="corner-heading">
        <h2 id="corner-heading" className={look.heading}>Your corner</h2>
        <p className={look.help}>
          Red or blue. It tints your own card, your own plate and your own header — nobody
          else&rsquo;s screen changes. The dyes are kept deliberately quieter than the gym&rsquo;s
          safety colours, so a corner can never be mistaken for a clearance state.
        </p>
        <div {...(newLook ? { className: s.towels, 'data-own': true } : { className: 'flex flex-wrap gap-[var(--s3)]' })} role="group" aria-label="Corner">
          {CORNER_OPTIONS.map((option) => (
            <button
              key={option.value}
              type="button"
              aria-pressed={settings.corner === option.value}
              className={newLook ? TOWEL[option.value] : `${CHOICE_BASE} ${settings.corner === option.value ? CHOICE_ON : CHOICE_OFF}`}
              onClick={() => void patch({ corner: option.value satisfies CornerChoice })}
            >
              {newLook ? null : (
                <span
                  aria-hidden="true"
                  className="h-[13px] w-[13px] flex-none rounded-[2px] corner-scope"
                  data-corner={option.value}
                  style={{ backgroundColor: 'var(--corner-edge)' }}
                />
              )}
              {option.label}
            </button>
          ))}
        </div>
        <p className={look.help}>{CORNER_OPTIONS.find((o) => o.value === settings.corner)?.hint}</p>
      </section>

      {/* ----------------------------------------------------- PROGRAMME -- */}
      {/* A staff member's own card carries no program line (FightCard,
          PrintableFightCard), so a choice made here would show nowhere. */}
      {!card?.staffOwnCard && (
      <section className={look.program} aria-labelledby="programme-heading">
        <h2 id="programme-heading" className={look.heading}>Your program</h2>
        <p className={look.help}>
          What you come here for. Every program reads the same on a card — this gym runs
          fitness, adult recreational, youth mentorship and competitive, and none of them is a
          lesser version of another.
        </p>
        <div className="flex flex-wrap gap-[var(--s3)]" role="group" aria-label="Program">
          {PROGRAM_OPTIONS.map((option) => (
            <button
              key={option.value}
              type="button"
              aria-pressed={settings.program === option.value}
              className={newLook ? s.pick : `${CHOICE_BASE} ${settings.program === option.value ? CHOICE_ON : CHOICE_OFF}`}
              onClick={() => void patch({ program: option.value satisfies ProgramChoice })}
            >
              {option.label}
            </button>
          ))}
        </div>
      </section>
      )}

      {/* -------------------------------------------------- EMAIL ALERTS -- */}
      {/* Staff, parents and adult athletes; it renders nothing for anyone else (EM-2, EM-2b-3). */}
      <EmailAlertSwitch styles={look.email} />

      {/* -------------------------------------------- POP-UPS ON THIS DEVICE -- */}
      {/* Web push (W5-WP, WP-3): offered to the same people; nothing for anyone else. */}
      <PushAlertSwitch styles={look.push} />

      {/* -------------------------------------------------------- SIGN-IN -- */}
      <section className={look.key} aria-labelledby="signin-heading">
        <h2 id="signin-heading" className={look.heading}>Your sign-in</h2>
        <p className={look.help}>
          If you left yourself signed in on a gym tablet or a phone you no longer have, this ends
          every session you hold here, including this one. Your sign-in still works: you sign back
          in on the device you want.
        </p>
        <div className="flex flex-wrap items-center gap-[var(--s4)]">
          <button
            type="button"
            className="btn btn--ghost"
            disabled={signingOutEverywhere}
            onClick={() => void signOutEverywhere()}
          >
            {signingOutEverywhere ? 'Signing out…' : 'Sign out of every device'}
          </button>
          {signInAgainOffered && (
            <button type="button" className="btn btn--ghost" onClick={leaveSignedOut}>
              Sign in again
            </button>
          )}
        </div>
        {signOutEverywhereError && (
          <p role="alert" className={look.bad}><span aria-hidden="true">▲ </span><span>{signOutEverywhereError}</span></p>
        )}
      </section>

      <p className={look.said} aria-live="polite">
        {saving === 'saving' && 'Saving…'}
        {saving === 'saved' && 'Saved.'}
        {saving === 'failed' && 'That change was not saved.'}
      </p>
    </>
  );

  if (newLook) {
    return (
      <div className={`${s.locker} corner-scope`} data-corner={settings.corner}>
        <div className={s.door}><div className={s.holder}>{cardUnderItsRope}</div></div>
        <div className={s.inside}>{parts}</div>
      </div>
    );
  }
  return (
    <div className="space-y-[var(--s5)] corner-scope" data-corner={settings.corner}>
      {cardUnderItsRope}
      {parts}
    </div>
  );
}
