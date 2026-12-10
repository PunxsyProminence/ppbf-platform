'use client';

import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';

import RoleSessionGate from '@/components/RoleSessionGate';
import { apiBase } from '@/lib/apiBase';
import { formatCalendarDay } from '@/lib/calendarDay';
import BackHome from '@/components/BackHome';
import RoleLink from '@/components/RoleLink';

/**
 * Recording that a guardian signed.
 *
 * pilot.waivers has existed in the base schema since the beginning, and
 * POST /api/pilot/intake/domain-upsert with entity_type 'waiver' has written to
 * it, role-gated and behind no feature flag. What did not exist was any screen
 * that called it: a repo-wide search for `domain-upsert` across .tsx returned
 * nothing. So a signature could be recorded by an API call and by nobody
 * standing in the gym.
 *
 * That gap mattered more than a missing feature would have, because two
 * separate planning documents disagreed about whether consent capture existed
 * at all -- one said build it, the other said done -- and both were reasoning
 * from what they could see rather than from the route.
 *
 * WHAT THIS SCREEN DELIBERATELY DOES NOT DO. It does not collect a signature.
 * It records that one was given: who signed, in what capacity, on what date,
 * against which consent version. The paper or the conversation is still the
 * artifact; this is the gym's record that it happened, which is the thing that
 * has to be findable a year later when somebody asks.
 *
 * It also does not gate anything. Nothing here blocks training, and no code
 * reads these rows to decide whether an athlete may participate. Wiring that is
 * a separate decision with real consequences on a Tuesday evening, and it
 * should be made deliberately rather than arrived at.
 */

interface RosterAthlete {
  athlete_id: string;
  full_name: string;
  active_flag: boolean;
}

/** A row of pilot.waivers as domain-get returns it. */
interface WaiverRow {
  waiver_id: string;
  athlete_id: string;
  waiver_type: string;
  signed_by_name: string;
  signed_by_role: string;
  signed_at: string;
  consent_version: string;
  status: string;
  notes: string;
  /** Set on a guardian's media consent row (the Media Consent desk names the
   *  guardian); null on this register's own rows and on the adult's own. */
  parent_id?: string | null;
}

/**
 * pilot.waivers.waiver_type is plain `text` with no database constraint, so
 * this list is the only thing holding the vocabulary together. Free text here
 * would produce four spellings of "medical" inside a month and make the
 * question "does this athlete have a medical release on file" unanswerable.
 */
const WAIVER_TYPES = [
  { value: 'general', label: 'General participation' },
  { value: 'medical_release', label: 'Medical release' },
  { value: 'travel', label: 'Travel and competition' },
  // Backbone P14 member agreements (lane BB-2, BB2-13; docs/backbone/SCHEMA_PROPOSAL.md
  // P14 "Reuse (SP-4)", DATA_MODEL.md "Signed documents"). Plan Q4 A: `release` is its own
  // type, not `general` reused. Research consent never shares a document with the release.
  // The register keeps that a version was signed (consent_version), not the text. Not in
  // TRACKED_WAIVER_TYPES (waiverCompliance.ts), so Waiver Compliance and gym setup read as
  // before. Labels PROPOSED, lane BB-2; Jason's to change. Signer roles stay guardian, athlete
  // and organization_admin: the design's self, parent_1 and parent_2 map onto them (the plan's GO on #2309: no new values).
  { value: 'release', label: 'Release of liability' },
  { value: 'risk_acknowledgment', label: 'Risk acknowledgment' },
  { value: 'research_consent', label: 'Research consent' },
];

/**
 * Photo and media is NOT offered here (Jason 2026-10-07, OD-2026-10-07-009:
 * "Remove it, send to consent screen"). A row filed from this form carried no
 * parent_id, and the gates that decide whether a child's footage may be shown
 * (guardianConsent.ts checkGuardianMediaConsent) read consent guardian by
 * guardian and ignore such rows -- so the register could say Signed while
 * every media gate refused. That consent is recorded on the Guardian Media
 * Consent desk instead, against the named guardian who signed.
 *
 * Rows filed under photo_media before this change stay in the register below
 * and keep their label; only the way to file a NEW one moved.
 */
const RETIRED_WAIVER_TYPES = [
  { value: 'photo_media', label: 'Photo and media' },
];
const WAIVER_TYPE_LABELS = [...WAIVER_TYPES, ...RETIRED_WAIVER_TYPES];

/** Who signed, in what capacity. Same reasoning as the type list above. */
const SIGNER_ROLES = [
  { value: 'guardian', label: 'Parent or legal guardian' },
  { value: 'athlete', label: 'Athlete (18 or over)' },
  { value: 'organization_admin', label: 'Gym administrator, on file' },
];

const STATUSES = [
  { value: 'signed', label: 'Signed' },
  { value: 'declined', label: 'Declined' },
  { value: 'withdrawn', label: 'Withdrawn' },
];

/**
 * The same three vocabularies, read backwards.
 *
 * pilot.waivers stores the KEY -- `medical_release`, `organization_admin`,
 * `withdrawn` -- and the register used to print it raw, so a screen whose whole
 * job is answering "who signed, and what" answered in column names. The clerk
 * who filed it wrote "Medical release". Nothing is invented here: the labels
 * are the ones the form already offers, so the record reads back in the words
 * it was entered in. The key is not dropped -- it moves to the mono "Filed
 * under" column, because that is what somebody searches the cabinet by.
 */
function labelFor(options: { value: string; label: string }[], value: string): string {
  return options.find((option) => option.value === value)?.label ?? value;
}

/*
 * WHAT THE MEDIA GATES MAKE OF A photo_media ROW, said on the row so Signed is
 * not misread (CONSENTFIX-1 8C-F5). guardianConsent.ts decides; this mirrors it:
 *   - parent_id set: a guardian's consent. For a minor the gates read each
 *     linked guardian's latest row (currentConsentByGuardian, parent_id is not
 *     null). For an athlete 18 or older a new publication never reads it, and
 *     their own decision outranks it (OD-2026-10-08-015); this page does not
 *     know the age, so the words say "under 18".
 *   - parent_id null, signed_by_role 'athlete_self' (ATHLETE_SELF_SIGNED_BY_ROLE):
 *     an adult athlete's own, counted when recorded by their own sign-in
 *     (readOwnMediaConsent, ownConsentCoversNewPublication).
 *   - any other parent_id-null row: this register's old entries, which no gate
 *     reads -- except that a deleted guardian's row also loses its parent_id
 *     (ON DELETE SET NULL) and its refusal is still kept by ruling
 *     (retained_media_consent_restrictions). This page cannot tell the two
 *     apart, so the words cover both.
 */
function mediaRowNote(waiver: WaiverRow): ReactNode {
  const audit = <Link href="/admin/athlete-consent" className="underline">Media Consent Audit</Link>;
  if (waiver.parent_id) {
    return <>guardian consent · for an athlete under 18 the media gates read each linked guardian&apos;s latest · {audit}</>;
  }
  if (waiver.signed_by_role === 'athlete_self') {
    return <>the athlete&apos;s own consent · counts for an athlete 18 or older who recorded it themselves</>;
  }
  return <>not counted, unless it is a deleted guardian&apos;s refusal the gates keep · record on the {audit}</>;
}

/** Today as a calendar day, for the date input's default. */
function todayValue(): string {
  const now = new Date();
  const month = `${now.getMonth() + 1}`.padStart(2, '0');
  const day = `${now.getDate()}`.padStart(2, '0');
  return `${now.getFullYear()}-${month}-${day}`;
}

function ConsentConsole() {
  const [roster, setRoster] = useState<RosterAthlete[]>([]);
  const [rosterError, setRosterError] = useState('');
  const [athleteId, setAthleteId] = useState('');
  /* ONE ATHLETE AT A TIME (CONSENTFIX-1, 8C-F2 and 8C-F3). The athlete now
     picked, for code that answers after an await: a read or a save that
     returns once the desk has moved on to another athlete must not land on
     that athlete. Set only where the pick changes (changeAthlete). */
  const pickedRef = useRef('');
  // Each register read is numbered; only the newest one's answer is applied.
  const readSeq = useRef(0);
  // Counts every fresh start of the form (each change of athlete). A save
  // clears the signer and notes it sent only if the form has not been started
  // again since the press, so it never wipes a waiver typed afterwards.
  const formStarts = useRef(0);

  /* The register is held WITH the athlete it was read for, and shown only
     while that athlete is picked. Before this, one athlete's rows stayed under
     "Consent records for <the next athlete>" until the next read answered, and
     for good when the earlier read answered last. */
  const [register, setRegister] = useState<{ athleteId: string; rows: WaiverRow[]; error: string } | null>(null);

  const [waiverType, setWaiverType] = useState('general');
  const [signedByName, setSignedByName] = useState('');
  const [signedByRole, setSignedByRole] = useState('guardian');
  const [signedAt, setSignedAt] = useState(todayValue);
  const [consentVersion, setConsentVersion] = useState('v1');
  const [status, setStatus] = useState('signed');
  const [notes, setNotes] = useState('');

  // The athlete a save is running for; null when none is. The outcome of a
  // save is held with its athlete too, and shown only under that athlete.
  const [savingFor, setSavingFor] = useState<string | null>(null);
  // Keyed by athlete: a save for one athlete never replaces or clears
  // another athlete's outcome.
  const [outcomes, setOutcomes] = useState<Record<string, { tone: 'saved' | 'refused'; text: string }>>({});

  // The empty register's invite has to land somewhere on THIS page: an empty
  // state that only tells you to go and do it elsewhere is not a front desk.
  const whoSignedRef = useRef<HTMLInputElement>(null);

  // No state is set before the first await: a synchronous setState inside an
  // effect cascades a render before the request has left.
  const loadRoster = useCallback(async () => {
    try {
      // GET: the route exports nothing else, and a POST here answered 405 in
      // production (F-001).
      const response = await fetch(`${apiBase()}/api/pilot/athletes/list`, {
        method: 'GET',
        credentials: 'include',
      });
      // `items`, and only `items`. Every branch of
      // app/api/pilot/athletes/list/route.ts answers with that key. Accepting a
      // second spelling as a fallback is what let the drill library read
      // `drills` from a route that always sent `items` and render empty for
      // weeks without a single test noticing.
      const payload = (await response.json().catch(() => ({}))) as {
        error?: string;
        items?: RosterAthlete[];
      };
      if (!response.ok) {
        throw new Error(payload.error || 'The roster could not be loaded.');
      }
      setRoster(payload.items ?? []);
      setRosterError('');
    } catch (error) {
      setRoster([]);
      setRosterError(error instanceof Error ? error.message : 'The roster could not be loaded.');
    }
  }, []);

  const loadWaivers = useCallback(async (forAthlete: string) => {
    const seq = ++readSeq.current;
    // An answer for an athlete no longer picked, or overtaken by a newer
    // read, is dropped.
    const stale = () => seq !== readSeq.current || forAthlete !== pickedRef.current;
    if (!forAthlete) {
      setRegister(null);
      return;
    }
    try {
      const response = await fetch(`${apiBase()}/api/pilot/intake/domain-get`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ athlete_id: forAthlete }),
      });
      const payload = (await response.json().catch(() => ({}))) as {
        error?: string;
        waivers?: WaiverRow[];
      };
      if (!response.ok) {
        throw new Error(payload.error || 'What is already on file could not be loaded.');
      }
      if (stale()) return;
      setRegister({ athleteId: forAthlete, rows: payload.waivers ?? [], error: '' });
    } catch (error) {
      if (stale()) return;
      setRegister({
        athleteId: forAthlete,
        rows: [],
        error: error instanceof Error ? error.message : 'What is already on file could not be loaded.',
      });
    }
  }, []);

  useEffect(() => {
    void (async () => {
      await loadRoster();
    })();
  }, [loadRoster]);

  useEffect(() => {
    void (async () => {
      await loadWaivers(athleteId);
    })();
  }, [athleteId, loadWaivers]);

  const selectedAthlete = useMemo(
    () => roster.find((athlete) => athlete.athlete_id === athleteId),
    [roster, athleteId],
  );

  // What the register shows: only the picked athlete's own read. Until that
  // read answers, nothing (not "nothing on file").
  const shownRegister = register !== null && register.athleteId === athleteId ? register : null;
  const waivers = shownRegister?.rows ?? [];
  const waiversLoaded = shownRegister !== null;
  const waiversError = shownRegister?.error ?? '';

  const isSaving = savingFor !== null && savingFor === athleteId;
  const canSave = athleteId !== '' && signedByName.trim() !== '' && signedAt !== '' && savingFor === null;

  /* A change of athlete starts the form again (CONSENTFIX-1, 8C-F2). Before
     this, a waiver typed for one athlete (what was signed, who, capacity,
     date, version, status, notes) stayed in the form and was saved on the
     next athlete picked, and the first athlete's "Recorded." stayed under the
     next one's name. A save's outcome is not cleared here: it is held with its
     athlete and shows only under that athlete, so a save that fails after the
     desk has moved on still says "Not recorded" when that athlete is picked
     again. */
  function changeAthlete(next: string) {
    pickedRef.current = next;
    formStarts.current += 1;
    setAthleteId(next);
    setWaiverType('general');
    setSignedByName('');
    setSignedByRole('guardian');
    setSignedAt(todayValue());
    setConsentVersion('v1');
    setStatus('signed');
    setNotes('');
  }

  async function recordConsent() {
    // The athlete this save is for, fixed at the press.
    const forAthlete = athleteId;
    const formStart = formStarts.current;
    setSavingFor(forAthlete);
    setOutcomes((previous) => {
      const next = { ...previous };
      delete next[forAthlete];
      return next;
    });
    try {
      const response = await fetch(`${apiBase()}/api/pilot/intake/domain-upsert`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          entity_type: 'waiver',
          athlete_id: forAthlete,
          payload: {
            waiver_type: waiverType,
            signed_by_name: signedByName.trim(),
            signed_by_role: signedByRole,
            // The column is timestamptz and the input gives a calendar day.
            // Noon rather than midnight so the stored instant lands on the day
            // that was typed in every timezone this gym will ever be read from,
            // instead of the day before it west of Greenwich.
            signed_at: `${signedAt}T12:00:00.000Z`,
            consent_version: consentVersion.trim() || 'v1',
            status,
            notes: notes.trim(),
          },
        }),
      });
      const payload = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) {
        throw new Error(payload.error || 'That could not be recorded.');
      }
      setOutcomes((previous) => ({ ...previous, [forAthlete]: { tone: 'saved', text: 'Recorded.' } }));
      // Only if the desk is still on this athlete: otherwise the form already
      // belongs to the next one, and the next one's register is being read.
      if (pickedRef.current === forAthlete) {
        if (formStarts.current === formStart) {
          setSignedByName('');
          setNotes('');
        }
        await loadWaivers(forAthlete);
      }
    } catch (error) {
      const text = error instanceof Error ? error.message : 'That could not be recorded.';
      setOutcomes((previous) => ({ ...previous, [forAthlete]: { tone: 'refused', text } }));
    } finally {
      setSavingFor(null);
    }
  }

  return (
    /* FRONT OFFICE. The door files this under office (buildingMap.ts) and the
       header comment above says why: this screen RECORDS that a guardian
       signed, and recording is desk work.

       The class is the PAIR. `.room` carries the light (.room::before) and the
       plate layer (.room::after); `.room--office` only DECLARES the --plate
       that .room::after consumes, so a surface wearing the modifier alone gets
       a plank texture, no lamp and no plate -- defect #498.

       And nothing below this element may carry a full-viewport background. An
       unlayered .room--office beats a layered bg-[...] on the SAME element,
       but a child painting `min-h-screen bg-[...]` covers the wall, the light
       and the plate at once. The container below states width, padding and
       rhythm and deliberately no ground. */
    <main className="room room--office min-h-screen bg-[var(--hide-950)] px-[var(--s4)] py-[var(--s6)] text-[color:var(--bone-200)] sm:px-[var(--s5)]">
      <div className="mx-auto w-full max-w-3xl space-y-[var(--s5)]">
        <header className="relative mat-leather rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] p-[var(--s5)]">
          {/* The desk lamp. .lamp draws the shade and the pool of light under
              it -- the office's own fixture, hung the way /admin and
              /admin/people hang theirs. */}
          <span className="lamp" aria-hidden="true" style={{ left: '50%', translate: '-50% 0' }} />
          <p className="t-eyebrow">Consent on file</p>
          <h1 className="t-command mt-[var(--s3)]" style={{ fontSize: 'var(--t-xl)' }}>
            Waivers &amp; Consent
          </h1>
          <p className="t-body mt-[var(--s3)] max-w-[68ch]">
            This records that a consent or waiver was given, so the gym can answer later who signed and
            when. It does not collect a signature, and it does not stop anyone training.
          </p>
          {/* Lane AS-10, OFF-19: both pages write the same waiver record (POST domain-upsert,
              entity_type 'waiver'), and neither said so. */}
          <p className="t-body mt-[var(--s3)] max-w-[68ch]">
            The office&rsquo;s Waiver Compliance page records the same waivers, and shows every athlete
            against every tracked waiver type.
          </p>
          <p className="mt-[var(--s4)] flex flex-wrap gap-[var(--s3)]">
            {/* Ghost is correct HERE and nowhere else on this page: it is bone
                text on a translucent black wash, tuned for leather. Every
                secondary control that landed on the paper below is a
                .btn--lever instead -- ppbf.css documents ghost-on-light as
                grey-on-grey. */}
            <BackHome className="btn btn--ghost" />
            {/* Shown only to the roles Waiver Compliance admits; this page also admits a coach. */}
            <RoleLink href="/admin/waiver-status" roles={['admin']} className="btn btn--ghost">Waiver Compliance</RoleLink>
          </p>
        </header>

        {rosterError ? (
          /* Law 3: a glyph and an uppercase label, never the red on its own. */
          <div role="alert" className="alert alert--warning alert--tight">
            <span className="alert-icon" aria-hidden="true">▲</span>
            <div className="alert-body">
              <p className="alert-title">Roster unavailable</p>
              <p className="alert-msg">{rosterError}</p>
            </div>
          </div>
        ) : null}

        {/* "Paper forms" is this room's Feel line and this is the form. The
            .field / .t-label / .input / .select / .btn set is the design
            system's own paper-form pattern -- the same one /admin/credentials
            and /admin/memberships moved to. */}
        <section className="mat-paper rounded-[var(--r-lg)] p-[var(--s5)]">
          <div className="field">
            <label className="t-label" htmlFor="consent-athlete">Athlete</label>
            <select
              id="consent-athlete"
              value={athleteId}
              onChange={(event) => changeAthlete(event.target.value)}
              className="select"
            >
              <option value="">Choose an athlete</option>
              {roster.map((athlete) => (
                <option key={athlete.athlete_id} value={athlete.athlete_id}>
                  {athlete.full_name}
                  {athlete.active_flag ? '' : ' (inactive)'}
                </option>
              ))}
            </select>
          </div>

          {athleteId ? (
            <>
              <div className="mt-[var(--s4)] grid gap-[var(--s4)] sm:grid-cols-2">
                <div className="field">
                  <label className="t-label" htmlFor="consent-what">What was signed</label>
                  <select
                    id="consent-what"
                    value={waiverType}
                    onChange={(event) => setWaiverType(event.target.value)}
                    className="select"
                  >
                    {WAIVER_TYPES.map((option) => (
                      <option key={option.value} value={option.value}>{option.label}</option>
                    ))}
                  </select>
                  {/* The pointer for the one form this list no longer offers.
                      Sits under the dropdown, where the person looking for
                      "Photo and media" will look. */}
                  <p className="t-body mt-[var(--s2)] text-[length:var(--t-xs)]">
                    Photo and video consent is recorded guardian by guardian on the{' '}
                    <Link href="/admin/athlete-consent" className="underline">
                      Media Consent Audit
                    </Link>
                    , not here.
                  </p>
                </div>

                <div className="field">
                  <label className="t-label" htmlFor="consent-who">Who signed</label>
                  <input
                    id="consent-who"
                    ref={whoSignedRef}
                    type="text"
                    value={signedByName}
                    onChange={(event) => setSignedByName(event.target.value)}
                    placeholder="Full name"
                    className="input"
                  />
                </div>

                <div className="field">
                  <label className="t-label" htmlFor="consent-capacity">In what capacity</label>
                  <select
                    id="consent-capacity"
                    value={signedByRole}
                    onChange={(event) => setSignedByRole(event.target.value)}
                    className="select"
                  >
                    {SIGNER_ROLES.map((option) => (
                      <option key={option.value} value={option.value}>{option.label}</option>
                    ))}
                  </select>
                </div>

                <div className="field">
                  <label className="t-label" htmlFor="consent-date">Date signed</label>
                  <input
                    id="consent-date"
                    type="date"
                    value={signedAt}
                    onChange={(event) => setSignedAt(event.target.value)}
                    className="input"
                  />
                </div>

                <div className="field">
                  <label className="t-label" htmlFor="consent-version">Consent version</label>
                  <input
                    id="consent-version"
                    type="text"
                    value={consentVersion}
                    onChange={(event) => setConsentVersion(event.target.value)}
                    className="input"
                  />
                </div>

                <div className="field">
                  <label className="t-label" htmlFor="consent-status">Status</label>
                  <select
                    id="consent-status"
                    value={status}
                    onChange={(event) => setStatus(event.target.value)}
                    className="select"
                  >
                    {STATUSES.map((option) => (
                      <option key={option.value} value={option.value}>{option.label}</option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="field mt-[var(--s4)]">
                <label className="t-label" htmlFor="consent-notes">Notes</label>
                <textarea
                  id="consent-notes"
                  value={notes}
                  onChange={(event) => setNotes(event.target.value)}
                  placeholder="Where the paper is kept, or anything the next person needs"
                  className="textarea h-20"
                />
              </div>

              <button
                type="button"
                disabled={!canSave}
                onClick={() => { void recordConsent(); }}
                className="btn mt-[var(--s4)] w-full disabled:cursor-not-allowed disabled:opacity-50"
              >
                {isSaving ? 'Recording...' : `Record consent for ${selectedAthlete?.full_name ?? 'this athlete'}`}
              </button>

              {/* Outcomes INSIDE the paper panel are a badge and a line of
                  prose, not .alert. Every .alert--* rule in ppbf.css pins
                  `color: var(--bone-100)` and the sheet restates it for
                  .on-canvas only -- an alert dropped on .mat-paper is bone on
                  cream. The badge carries its own dark chip and its own ink,
                  which is why #514 moved the needs-review cell onto one, and
                  the glyph plus the uppercase label keep Law 3. The two alerts
                  on this page that ARE .alert both stand on the wall. */}
              {outcomes[athleteId]?.tone === 'refused' ? (
                <div role="alert" className="mt-[var(--s4)] flex flex-wrap items-center gap-[var(--s3)]">
                  <span className="badge badge--restricted"><i aria-hidden="true">▲</i>Not recorded</span>
                  <p className="t-body">{outcomes[athleteId].text}</p>
                </div>
              ) : null}
              {outcomes[athleteId]?.tone === 'saved' ? (
                <div role="status" className="mt-[var(--s4)] flex flex-wrap items-center gap-[var(--s3)]">
                  <span className="badge badge--cleared"><i aria-hidden="true">✓</i>On file</span>
                  <p className="t-body">{outcomes[athleteId].text}</p>
                </div>
              ) : null}
            </>
          ) : null}
        </section>

        {athleteId ? (
          <section className="space-y-[var(--s4)]">
            <h2 className="t-command" style={{ fontSize: 'var(--t-lg)' }}>Already on file</h2>
            {waiversError ? (
              <div role="alert" className="alert alert--warning alert--tight">
                <span className="alert-icon" aria-hidden="true">▲</span>
                <div className="alert-body">
                  <p className="alert-title">Records unavailable</p>
                  <p className="alert-msg">{waiversError}</p>
                </div>
              </div>
            ) : null}
            {/*
              An empty list and a list that failed to load are different facts,
              and saying "nothing on file" when the request failed would be the
              worst possible error on this screen -- it reads as "no consent was
              ever given" for a child whose guardian signed.
            */}
            {waiversLoaded && !waiversError && waivers.length === 0 ? (
              /* The room's own named empty state rather than a lone sentence.
                 .pap so .empty takes its paper inks -- the bone rungs are
                 authored against leather and go faint on the sheet. */
              <div className="mat-paper pap rounded-[var(--r-lg)] p-[var(--s5)]">
                <div className="empty">
                  <div className="empty-glyph" aria-hidden="true">▤</div>
                  <div className="empty-title">Nothing filed yet.</div>
                  <p className="empty-msg">Nothing recorded for this athlete yet.</p>
                  <div className="empty-action">
                    <button type="button" className="btn" onClick={() => whoSignedRef.current?.focus()}>
                      Record the first one
                    </button>
                  </div>
                </div>
              </div>
            ) : null}
            {waivers.length > 0 ? (
              /* A register, not a stack of cards: one ruled row per record, in
                 the mono voice Law 4 gives anything auditable. .ledger is the
                 office's record furniture and this page is the office's record.
                 The raw column values -- `medical_release`, `signed` -- are
                 machine keys, so the cells read the vocabulary's own labels and
                 the keys move to a mono "Filed under" column rather than being
                 dropped: they are what somebody searches the cabinet by. */
              <div className="mat-paper pap overflow-x-auto rounded-[var(--r-lg)] p-[var(--s5)]">
                <table className="ledger">
                  <caption className="text-left">
                    Consent records for {selectedAthlete?.full_name ?? 'this athlete'}
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col">What was signed</th>
                      <th scope="col">Who signed</th>
                      <th scope="col">In what capacity</th>
                      <th scope="col">Date signed</th>
                      <th scope="col">Status</th>
                      <th scope="col">Notes</th>
                      <th scope="col">Filed under</th>
                    </tr>
                  </thead>
                  <tbody>
                    {waivers.map((waiver) => (
                      <tr key={waiver.waiver_id}>
                        <td>
                          {labelFor(WAIVER_TYPE_LABELS, waiver.waiver_type)}
                          {RETIRED_WAIVER_TYPES.some((option) => option.value === waiver.waiver_type) ? (
                            <span className="ledger-id block">{mediaRowNote(waiver)}</span>
                          ) : null}
                        </td>
                        <td className="font-bold">{waiver.signed_by_name}</td>
                        <td>{labelFor(SIGNER_ROLES, waiver.signed_by_role)}</td>
                        <td className="whitespace-nowrap">{formatCalendarDay(waiver.signed_at?.slice(0, 10))}</td>
                        <td>{labelFor(STATUSES, waiver.status)}</td>
                        <td>{waiver.notes ? waiver.notes : <span aria-hidden="true">—</span>}</td>
                        <td className="ledger-id whitespace-nowrap">
                          {waiver.waiver_type} · {waiver.status} · {waiver.consent_version}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
          </section>
        ) : null}
      </div>
    </main>
  );
}

export default function ConsentPage() {
  // Matches POST /api/pilot/intake/domain-upsert exactly, which admits
  // organization_admin and coach. A wider gate here would render a console
  // whose every request failed, which is the pattern this codebase keeps
  // having to remove.
  return (
    <RoleSessionGate allowedRoles={['admin', 'coach']}>
      <ConsentConsole />
    </RoleSessionGate>
  );
}
