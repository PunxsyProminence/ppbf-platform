"use client";

import { SaveRefusal, connectionDroppedLine, isConnectionDrop } from '@/components/saveFailureWords';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import RoleSessionGate from '@/components/RoleSessionGate';
import { GUARDIAN_PAGE_INTRO_WORDS, guardianMediaWords } from '@/components/mediaConsentWords';
import { apiBase } from '@/lib/apiBase';
import { formatGymDate } from '@/lib/gymTime';

// The caller's own rows carry full detail; a co-guardian's row carries
// status only (owner ruling 2026-10-05).
type GuardianConsentRow =
  | {
      you: true;
      status: string | null;
      covers_video: boolean | null;
      public_use_allowed: boolean | null;
      signed_at: string | null;
    }
  | { you: false; status: 'granted' | 'photo_only' | 'declined' | 'withdrawn' | 'not_on_file' };

type OwnConsentRow = Extract<GuardianConsentRow, { you: true }>;

interface AthleteConsent {
  athlete_id: string;
  athlete_name: string | null;
  consent_ok: boolean;
  guardian_count: number;
  missing_guardian_count: number;
  per_guardian: GuardianConsentRow[];
}

// A guardian deciding consent must know WHICH child they are acting on. A
// missing name says so; the athlete id is never shown to a family (UXB-12).
// Wording PROPOSED.
function childLabel(item: Pick<AthleteConsent, 'athlete_name'>): string {
  return item.athlete_name ?? 'Your child (name not loaded)';
}

// The same child inside the withdraw confirmation sentence.
function childInSentence(item: Pick<AthleteConsent, 'athlete_name'>): string {
  return item.athlete_name ?? 'your child';
}

/* What this guardian's consent covers, and since which gym day it has been
   on file, from the row the route already sends (UXB-22). The route's
   signed_at is the row's created_at -- when the consent was entered, which
   for a paper form can be later than the day it was signed -- so it is
   "on file since", never "you signed". A part the row does not carry is left
   out rather than guessed. Wording PROPOSED. */
function signedSummary(row: OwnConsentRow): string {
  const date = formatGymDate(row.signed_at);
  const scope = row.covers_video === true ? 'photos and video' : row.covers_video === false ? 'photos only' : null;
  const publicUse = row.public_use_allowed === true ? ', public use allowed' : '';
  const head = date ? `On file since ${date}` : 'On file';
  return `${head}${scope ? `: ${scope}` : ''}${publicUse}`;
}

type ActionMessage = { text: string; tone: 'done' | 'failed' };

export default function GuardianMediaConsentPage() {
  const [items, setItems] = useState<AthleteConsent[] | null>(null);
  const [errorMessage, setErrorMessage] = useState('');
  const [actionMessage, setActionMessage] = useState<ActionMessage | null>(null);
  const [pendingIds, setPendingIds] = useState<Set<string>>(new Set());
  const [videoByAthlete, setVideoByAthlete] = useState<Record<string, boolean>>({});
  // The one read of the video choice: the box shows it and Grant sends it.
  const videoChoice = (athleteId: string): boolean => videoByAthlete[athleteId] ?? true;

  const load = useCallback(async () => {
    try {
      const response = await fetch(`${apiBase()}/api/pilot/parent/consent`, { credentials: 'include' });
      const payload = (await response.json().catch(() => ({}))) as { items?: AthleteConsent[]; error?: string };
      if (!response.ok) {
        throw new Error(payload.error || 'Unable to load consent status.');
      }
      setItems(payload.items ?? []);
      setErrorMessage('');
    } catch (error) {
      setItems([]);
      setErrorMessage(error instanceof Error ? error.message : 'Unable to load consent status.');
    }
  }, []);

  useEffect(() => {
    void (async () => {
      await load();
    })();
  }, [load]);

  // "Check again" re-runs the same read; the page reads Loading until it
  // answers, never the failure it is retrying (UXB-13).
  const checkAgain = useCallback(() => {
    setItems(null);
    setErrorMessage('');
    // An earlier "Consent granted." must not sit above a page that is
    // re-reading after a failure.
    setActionMessage(null);
    void load();
  }, [load]);

  /* "Change to photos only" (app scrub FAM-19; Jason's ruling on card
     OW27-14, "B: Build it, with a confirm", OD-2026-11-20-001). Before it, a
     guardian who wanted video out had to withdraw everything and grant again.
     It is the grant the route already takes, with covers_video false: the
     route records a new signed row and takes published video down in the same
     transaction (OD-2026-10-05-021). The confirm is worded like the withdraw
     one and says what follows from a photos-only consent: the child's
     published videos are retracted, and the child's videos are not published
     while it is in place. "In place" ends in two ways this page does not
     drive: at 18 the child's own consent governs and the guardian's row stops
     counting (OD-2026-10-08-015; adults leave this page's list), and a staff
     unlink of this guardian drops their row from the check (a photos-only
     row does not block an unlink; only a withdrawn one does,
     staffProvisioning.ts). Like the withdraw confirm it promises nothing
     about playback: for a minor the server refuses every NEW playback link
     while any linked guardian's signed consent leaves video out
     (videoPlaybackConsent.ts), but a link issued before the change is a
     60-minute credential that can still start or keep playing until it
     expires (the same file says so of withdrawal; the compliance queue issues
     such links when it loads), so "will not be played" would be false for up
     to an hour.
     "The child's videos" and not "any video of the child": the takedown
     covers publications filed under this child, and a clip filed under
     another athlete stays up (OD-2026-10-12-003). "While … in place" and not
     "until you grant video again": the refusal lasts while this consent
     counts, and a grant from this guardian alone does not lift another
     guardian's. A grant from this page never carries public use (A-Q14), so
     when the consent on file allows it, the confirm says that it ends.
     Wording PROPOSED. */
  function confirmPhotosOnly(childName: string, publicUseOnFile: boolean): boolean {
    return window.confirm(
      `Change consent for ${childName} to photos only? If you do, ${childName}’s published videos will be retracted from distribution immediately, and ${childName}’s videos will not be published while your photos-only consent is in place.${
        publicUseOnFile ? ' Public use, which is allowed now, will end too.' : ''
      }`,
    );
  }

  async function decide(
    athleteId: string,
    decision: 'grant' | 'withdraw' | 'photos_only',
    childName: string,
    publicUseOnFile = false,
  ) {
    if (decision === 'photos_only' && !confirmPhotosOnly(childName, publicUseOnFile)) return;
    if (decision === 'withdraw') {
      // Named, not generic: the confirmation is the last moment to catch a
      // wrong-child mistake, and withdrawal now immediately retracts this
      // child's published media.
      const confirmed = window.confirm(
        `Withdraw consent for ${childName}’s photos and videos? Anything already published of ${childName} will be retracted from distribution immediately, and future publications will be blocked until consent is granted again.`,
      );
      if (!confirmed) return;
    }

    setPendingIds((prev) => new Set(prev).add(athleteId));
    try {
      const response = await fetch(`${apiBase()}/api/pilot/parent/consent`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          athlete_id: athleteId,
          // Photos only is a grant that leaves video out.
          decision: decision === 'withdraw' ? 'withdraw' : 'grant',
          covers_video: decision === 'grant' ? videoChoice(athleteId) : decision === 'photos_only' ? false : undefined,
          /* A-Q14 (OD-2026-10-08-005, "Hide until used"): the "Allow public
             use" box is not shown. The API field stays and a grant always
             sends false. Public use is recorded only from a guardian's own
             signed paper form (admin/athlete-consent), never from here. */
          public_use_allowed: decision === 'withdraw' ? undefined : false,
        }),
      });
      if (!response.ok) {
        const payload = (await response.json().catch(() => ({}))) as { error?: string };
        throw new SaveRefusal(payload.error || 'Unable to record your decision.');
      }
      setActionMessage({
        text: decision === 'grant' ? 'Consent granted.' : decision === 'withdraw' ? 'Consent withdrawn.' : 'Consent changed to photos only.',
        tone: 'done',
      });
      await load();
    } catch (error) {
      setActionMessage({
        text: isConnectionDrop(error)
          ? connectionDroppedLine('your decision was recorded', `Check the consent shown for ${childName} on this page, and press the button again if it is not what you chose.`)
          : error instanceof Error ? error.message : 'Unable to record your decision.',
        tone: 'failed',
      });
    } finally {
      setPendingIds((prev) => {
        const next = new Set(prev);
        next.delete(athleteId);
        return next;
      });
    }
  }

  const isLoading = items === null;

  return (
    <RoleSessionGate allowedRoles={['parent']}>
      {/* T7 (Plate Set v1): family surfaces take the warm ground or none.
          This page stands on the family ground, as the hub, film and progress
          pages do (app scrub FAM-28; AS-9 Q9 = A): the canvas, with paper
          panels on it. Its type goes through the design system's voices
          (.t-body, .t-eyebrow, .badge, .alert), which the sheet restates in
          ink for this ground. .ge-family is the hub's family dress: its focus
          ring is what makes keyboard focus visible here, because on canvas
          `.on-canvas .btn--ghost` replaces the box-shadow ring `.btn` draws
          and the brass ring is about 1.2:1 on cream (golden-era.css, "FOCUS
          THAT SHOWS"); it also floors every .btn at --tap and makes the h1
          the brass nameplate. The loading, failed and nobody-linked panels
          are .pap as well: .empty's inks are bone, written for leather, and
          the sheet restates them in ink only under .pap ("The empty state on
          paper"); measured on a local render, 2026-11-21, the title read
          1.36:1 down to 1.12:1 on this paper without it. The one colour set
          here is the checkbox's accent (below). */}
      <main className="ge-family on-canvas min-h-screen">
        <div className="mx-auto w-full max-w-4xl px-[var(--s5)] py-[var(--s6)] lg:px-[var(--s6)]">
          <header className="mat-paper rounded-[var(--r-lg)] p-[var(--s5)]">
            <p className="t-eyebrow">Guardian</p>
            <h1 className="t-command mt-[var(--s3)]" style={{ fontSize: 'var(--t-xl)' }}>Photo &amp; Video Consent</h1>
            {/* The owner's answer (Overwatch on #2083, comment 7085637440):
                no longer "controls one thing"; the same choice also decides
                playback and the frames sent to Microsoft's Azure AI service
                (mediaConsentWords.ts). */}
            <p className="t-body mt-[var(--s3)] max-w-3xl">{GUARDIAN_PAGE_INTRO_WORDS}</p>
            {errorMessage ? (
              <p role="alert" className="alert alert--warning mt-[var(--s3)]">
                <span className="alert-icon" aria-hidden="true">▲</span>
                <span className="alert-msg">{errorMessage}</span>
              </p>
            ) : null}
            {/* A refused decision reads as an alert, a recorded one as a
                status line (UXB-23), as ParentObservations does. */}
            {actionMessage?.tone === 'failed' ? (
              <p role="alert" className="alert alert--warning mt-[var(--s3)]">
                <span className="alert-icon" aria-hidden="true">▲</span>
                <span className="alert-msg">{actionMessage.text}</span>
              </p>
            ) : actionMessage ? (
              <p role="status" className="t-body mt-[var(--s3)] font-semibold">{actionMessage.text}</p>
            ) : null}
          </header>

          {isLoading ? (
            /* Names what is loading and says it can take a few seconds (parent
               walk 2026-10-19 item 13). A status region. Wording PROPOSED. */
            <div className="mat-paper pap mt-[var(--s5)] rounded-[var(--r-lg)]">
              <div className="empty" role="status">
                <div className="empty-glyph" aria-hidden="true">◌</div>
                <div className="empty-title">Loading consent status…</div>
                <div className="empty-msg">This can take a few seconds.</div>
              </div>
            </div>
          ) : errorMessage ? (
            <div className="mat-paper pap mt-[var(--s5)] rounded-[var(--r-lg)]">
              <div className="empty">
                <div className="empty-glyph" aria-hidden="true">✕</div>
                <div className="empty-title">Consent status could not be loaded</div>
                <button type="button" onClick={checkAgain} className="btn btn--ghost mt-[var(--s3)]">
                  Check again
                </button>
              </div>
            </div>
          ) : items.length === 0 ? (
            <div className="mat-paper pap mt-[var(--s5)] rounded-[var(--r-lg)]">
              <div className="empty">
                <div className="empty-glyph" aria-hidden="true">◌</div>
                <div className="empty-title">No linked children found</div>
                <div className="empty-msg">Contact the gym if this doesn&rsquo;t look right.</div>
              </div>
            </div>
          ) : (
            <section className="mt-[var(--s5)] flex flex-col gap-[var(--s5)]">
              {items.map((item) => {
                const myRow = item.per_guardian.find((g): g is OwnConsentRow => g.you);
                // Normalised the same way the server now compares it
                // (guardianConsent.ts, owner decision 2026-08-28). The route
                // passes the raw stored string through, so without this a
                // guardian whose consent the server accepts would be told on
                // their own screen that they had not signed.
                const currentlySigned = (myRow?.status ?? '').trim().toLowerCase() === 'signed';
                return (
                  <article
                    key={item.athlete_id}
                    className="mat-paper rounded-[var(--r-lg)] p-[var(--s5)]"
                  >
                    <div className="flex items-center justify-between gap-[var(--s3)]">
                      <p className="t-eyebrow">{childLabel(item)}</p>
                      <span className={`badge ${item.consent_ok ? 'badge--cleared' : 'badge--restricted'}`}>
                        <i>{item.consent_ok ? '✓' : '▲'}</i>
                        {item.consent_ok ? 'Consent on file' : 'Consent needed'}
                      </span>
                    </div>
                    {item.guardian_count > 1 ? (
                      <p className="t-body mt-[var(--s2)]">
                        This child has {item.guardian_count} guardians. {item.missing_guardian_count} still need to
                        consent before anything can be published.
                      </p>
                    ) : null}
                    {currentlySigned && myRow ? (
                      <p className="t-body mt-[var(--s2)]">{signedSummary(myRow)}</p>
                    ) : null}
                    {!currentlySigned ? (
                      <div className="mt-[var(--s3)] flex flex-col gap-[var(--s2)]">
                        {/* THE LABEL IS THE TARGET, not the box. These two carried no
                            size class at all and rendered at the browser default --
                            about 13x13px, the smallest targets on the page, deciding
                            whether a minor's photograph goes on social media.

                            globals.css deliberately excludes checkboxes from its 44px
                            interactive floor ("a 44px checkbox is a layout bug, and
                            their labels are the real target"), so the fix is the one
                            that file already names: the wrapping <label> carries
                            --tap (55px) and stretches the full width of the card --
                            it is a flex item in a flex-col, so it stretches without
                            asking -- and the input stays a 21px (--s5) mark inside it.
                            Anywhere on the line toggles the box.

                            Unlike the button below, both of these utilities actually
                            win: nothing unlayered sets min-height on a <label> or
                            width/height on a checkbox, so there is no ppbf.css rule
                            for them to lose to. The same pattern is already on
                            /athlete/dashboard/sparring.

                            The box's accent is --brass-700 on this paper: a
                            checked box is a non-text mark (3:1), and
                            --brass-600 computes to 3.16:1 at the panel's top
                            and 2.61:1 at its foot; --brass-700 is 4.36:1 to
                            3.6:1.

                            CONTROLLED, from the same value Grant sends
                            (CONSENTFIX-1, 3D-F2). It used to be defaultChecked
                            while the send read state: after untick + Grant
                            and a Withdraw, the box came back ticked and Grant
                            sent photos only. Ticked on first view, as before;
                            after that it keeps this guardian's last choice
                            for the child, which is what Grant sends. */}
                        <label className="t-body flex min-h-[var(--tap)] cursor-pointer items-center gap-[var(--s3)]">
                          <input
                            type="checkbox"
                            checked={videoChoice(item.athlete_id)}
                            className="h-[var(--s5)] w-[var(--s5)] accent-[var(--brass-700)]"
                            onChange={(event) => setVideoByAthlete((prev) => ({ ...prev, [item.athlete_id]: event.target.checked }))}
                          />
                          Include video (unchecked = photos only)
                        </label>
                        {/* No "Allow public use" box here (A-Q14, hide until
                            used). What is granted on this page is gym-only
                            use; the words under this block name who inside
                            the gym can see it (the clip library is gym-wide,
                            OD-2026-10-08-004; its readers are coaches, staff
                            and athletes, publications/library/route.ts). */}
                      </div>
                    ) : null}
                    {/* Where photos and video go, in the owner's words (HF9-1,
                        Q3 = A on #2083, OD-2026-11-21-008; mediaConsentWords.ts).
                        On every card, signed or not: a guardian who signed
                        before these words existed reads them too. They used to
                        sit inside the not-yet-signed block and said photos and
                        video "stay inside the gym", while still frames go to
                        Microsoft's Azure AI service. A card whose own consent
                        on file allows public use, the one that reads "public
                        use allowed" above, leaves out "Nothing is posted
                        publicly on this consent." (the owner's answer, comment
                        7085637440). */}
                    <p className="t-muted mt-[var(--s2)]">
                      {guardianMediaWords(currentlySigned && myRow?.public_use_allowed === true)}
                    </p>
                    {/* .btn .btn--kiosk, not `.btn--lever min-h-[44px]`.

                        The old class string asked for 44px and rendered 38. It is
                        the #498 cascade trap: design-system/ppbf.css is UNLAYERED
                        and Tailwind's utilities sit in `@layer utilities`, and an
                        unlayered rule beats a layered one whatever the selectors
                        say -- so `.btn--lever { min-height: 38px }` won and the
                        utility did nothing. Adding a second utility here would have
                        looked like a fix and changed nothing; the height had to come
                        from a rule in the same unlayered sheet.

                        Both classes are that. `.btn` (ppbf.css) floors at 44px and
                        `.btn--kiosk` follows it at equal specificity, so the sheet's
                        own source order takes min-height to var(--tap) -- 55px, the
                        system's ergonomic token, which the README pairs with the
                        WCAG floor rather than with the gym floor. `.btn--kiosk` is
                        already the app's decisive-action scale on desk surfaces:
                        admin/escalations, admin/compliance-center and
                        admin/video-compliance all use it for confirm/cancel pairs.

                        NOT data-surface="kiosk". That attribute raises EVERY control
                        in a subtree, present and future, and globals.css scopes it to
                        the gym floor on purpose. A guardian on a phone is not a
                        kiosk, and this page needs two named controls raised, not a
                        blanket escalation it would inherit silently.

                        Full width comes with .btn--kiosk, and it is the point of
                        defect 3: "Back to Parent Hub" was 230x44 while this button
                        was 156x38, so the control that leaves without deciding was a
                        bigger target than the control that decides. This one spans
                        the child's card and the escape hatch keeps its intrinsic
                        width. Under the family dress (.ge-family) both are at
                        least 55px tall, so on a phone 360px wide or more the decision is the
                        larger target (276x55 against 251x55 at 360); at 320 the
                        two are about the same size (236x57 against 251x55).
                        Measured on a local render, 2026-11-21. */}
                    <div className="mt-[var(--s4)] flex flex-wrap gap-[var(--s2)]">
                      {!currentlySigned ? (
                        <button
                          type="button"
                          disabled={pendingIds.has(item.athlete_id)}
                          onClick={() => void decide(item.athlete_id, 'grant', childInSentence(item))}
                          className="btn btn--kiosk disabled:opacity-50"
                        >
                          Grant Consent
                        </button>
                      ) : (
                        <>
                          <button
                            type="button"
                            disabled={pendingIds.has(item.athlete_id)}
                            onClick={() => void decide(item.athlete_id, 'withdraw', childInSentence(item))}
                            className="btn btn--kiosk disabled:opacity-50"
                          >
                            Withdraw Consent
                          </button>
                          {/* Only on the guardian's own signed row that
                              includes video: a photos-only row has nothing to
                              change, and a row whose scope did not arrive
                              (null) is not guessed at. Second, and ghost, so
                              Withdraw keeps its place and weight. */}
                          {myRow?.covers_video === true ? (
                            <button
                              type="button"
                              disabled={pendingIds.has(item.athlete_id)}
                              onClick={() => void decide(item.athlete_id, 'photos_only', childInSentence(item), myRow.public_use_allowed === true)}
                              className="btn btn--ghost btn--kiosk disabled:opacity-50"
                            >
                              Change to photos only
                            </button>
                          ) : null}
                        </>
                      )}
                    </div>
                  </article>
                );
              })}
            </section>
          )}

          <div className="mt-[var(--s6)] flex flex-wrap gap-[var(--s3)]">
            <Link href="/parent/dashboard" className="btn btn--ghost">
              Back to Parent Hub
            </Link>
          </div>
        </div>
      </main>
    </RoleSessionGate>
  );
}
