'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';

import { useRoomLook } from '@/components/look/roomLook';
import RoleStandaloneView from '@/components/RoleStandaloneView';
import { isOrganizationAdminSessionRole, usePilotSession } from '@/components/usePilotSession';
import { apiBase } from '@/lib/apiBase';
import { fetchAllResearchRequirements } from '@/client/researchRequirementsList';
import { evidenceReviewLine, type EvidenceApprovalState, type EvidenceVerificationState } from '../researchLabels';
import s from '../ReadingDesk.module.css';

// The missing surface for issue #345's submission-review lifecycle. The
// requirement/gap workspace (/research) already lets a curator SUBMIT a
// source against a requirement; nothing before this page let them move that
// submission through its review verdicts. reviewResearchSubmission and its
// PATCH route have existed since that slice shipped -- this panel is the
// first caller.
//
// Deliberately a standalone page rather than a new section on /research:
// that file is large and under concurrent edit by unrelated work (a
// classification-taxonomy axis, staff credentials), and this panel's data
// (open requirements + their submissions) is self-contained enough not to
// need anything else already on that page.

type ApplicabilityState = 'unreviewed' | 'responsive' | 'partially_responsive' | 'not_responsive' | 'duplicate';

const REVIEW_VERDICTS: readonly Exclude<ApplicabilityState, 'unreviewed'>[] = [
  'responsive', 'partially_responsive', 'not_responsive', 'duplicate',
];

const VERDICT_LABEL: Record<Exclude<ApplicabilityState, 'unreviewed'>, string> = {
  responsive: 'Responsive',
  partially_responsive: 'Partially Responsive',
  not_responsive: 'Not Responsive',
  duplicate: 'Duplicate',
};

/* Law 3: a review verdict is a queue outcome -- glyph + uppercase label,
   never colour alone. Matches the vocabulary /evidence and /research already
   use for the same ladder shape. */
const APPLICABILITY_BADGES: Record<ApplicabilityState, { className: string; glyph: string; label: string }> = {
  unreviewed: { className: 'badge badge--monitor', glyph: '◉', label: 'Unreviewed' },
  responsive: { className: 'badge badge--cleared', glyph: '✓', label: 'Responsive' },
  partially_responsive: { className: 'badge badge--restricted', glyph: '▲', label: 'Partially Responsive' },
  not_responsive: { className: 'badge badge--restricted', glyph: '▲', label: 'Not Responsive' },
  duplicate: { className: 'badge badge--filed', glyph: '◌', label: 'Duplicate' },
};

const PAPER_LABEL = 'font-mono text-[length:var(--t-xs)] font-bold uppercase tracking-[0.13em] text-[color:var(--hide-600)]';

interface OpenRequirement {
  research_requirement_id: number;
  source_event_name: string;
  research_requirement: string;
  knowledge_gap: string;
  status: 'open' | 'resolved';
}

/* A reader the server does not count as research staff or as the shelf's
   curator is sent only the id, the requirement, the verdict and the two dates
   (#1475 Part F, researchFamilyView.ts). This page admits the platform owner,
   who is such a reader off its own shelf, so the rest is optional here. */
interface SubmissionRow {
  submission_id: string;
  research_requirement_id: number;
  source_id?: string;
  document_id?: string | null;
  provenance?: Record<string, unknown>;
  submission_note?: string;
  applicability_state: ApplicabilityState;
  reviewed_by_account_id?: string | null;
  reviewed_at: string | null;
  review_note?: string;
  submitted_by_account_id?: string;
  created_at: string;
}

interface LibrarySourceOption {
  source_id: string;
  title: string;
  source_type: string;
  /* The source's own evidence review on /evidence. A submission's verdict here
     says whether it answers the question; only these say whether SHADOW may
     cite it. */
  approval_state?: EvidenceApprovalState;
  verification_state?: EvidenceVerificationState;
}

function formatProvenance(provenance: Record<string, unknown> | undefined): string | null {
  const entries = Object.entries(provenance ?? {}).filter(([, value]) => typeof value === 'string' && value.trim());
  if (entries.length === 0) return null;
  return entries.map(([key, value]) => `${key.replaceAll('_', ' ')}: ${String(value)}`).join(' · ');
}

export default function ResearchSubmissionReviewPage() {
  // The page's own drawing in the new look: the reading desk, with a tray for each question and what was sent in for it as
  // sheets. One page, two drawings: the reads, the actions and the words are the same lines below. A verdict is only ever
  // told by its tag; every sheet is drawn alike.
  const newLook = useRoomLook('researchDesk') === 'new';
  const hang = (old: string, desk: string, paper = false, own = false) =>
    newLook ? { className: desk, ...(paper ? { 'data-paper': true } : {}), ...(own ? { 'data-own': true } : {}) } : { className: old };
  const [requirements, setRequirements] = useState<OpenRequirement[]>([]);
  const [submissionsByRequirement, setSubmissionsByRequirement] = useState<Record<number, SubmissionRow[]>>({});
  const [sourceTitles, setSourceTitles] = useState<Record<string, LibrarySourceOption>>({});
  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState('');
  const [reviewNoteDrafts, setReviewNoteDrafts] = useState<Record<string, string>>({});
  // Every submission whose verdict is on its way: one answered never lets go of another.
  const [busySubmissionIds, setBusySubmissionIds] = useState<ReadonlySet<string>>(new Set());
  const [submissionMessages, setSubmissionMessages] = useState<Record<string, string>>({});
  // Closing is a coach's or organization admin's act (OD-2026-10-06-003); the
  // platform owner reviews its own shelf here but closes no gym requirement.
  const session = usePilotSession();
  const mayClose = isOrganizationAdminSessionRole(session.role);
  const [closingSubmissionId, setClosingSubmissionId] = useState<string | null>(null);
  const [closedRequirements, setClosedRequirements] = useState<Record<number, string>>({});
  // A closed question leaves the desk with the button that was pressed. In the new look the line that says so, at the top of
  // the page, is brought into sight and takes the keyboard with it.
  const closedRef = useRef<HTMLElement>(null);
  const closedCount = Object.keys(closedRequirements).length;
  useEffect(() => {
    // Only when the keyboard was left on nothing, never from somebody who has gone on to something else.
    if (!newLook || closedCount === 0 || (document.activeElement && document.activeElement !== document.body)) return;
    closedRef.current?.focus({ preventScroll: true });
    closedRef.current?.scrollIntoView?.({ block: 'center' });
  }, [newLook, closedCount]);

  useEffect(() => {
    const controller = new AbortController();

    void (async () => {
      try {
        // Every page: an open requirement can sit behind many resolved ones.
        const allRequirements = await fetchAllResearchRequirements<OpenRequirement>({ signal: controller.signal });
        const openRequirements = allRequirements.filter((item) => item.status === 'open');
        if (controller.signal.aborted) return;
        setRequirements(openRequirements);

        const submissionEntries = await Promise.all(
          openRequirements.map(async (requirement) => {
            const response = await fetch(
              `${apiBase()}/api/pilot/shadow/research-submissions?research_requirement_id=${requirement.research_requirement_id}`,
              { credentials: 'include', signal: controller.signal },
            );
            // A refused read is null, not []: it used to become "no submissions",
            // and with the error then cleared the page said "No sources have
            // been submitted" over reads that never answered (#991 class,
            // Lane 14 batch 8 R2).
            if (!response.ok) return [requirement.research_requirement_id, null] as const;
            const payload = (await response.json()) as { items?: SubmissionRow[] };
            return [requirement.research_requirement_id, payload.items ?? []] as const;
          }),
        );
        if (controller.signal.aborted) return;
        const unread = submissionEntries.filter(([, rows]) => rows === null).length;
        setSubmissionsByRequirement(
          Object.fromEntries(submissionEntries.filter(([, rows]) => rows !== null)) as Record<number, SubmissionRow[]>,
        );
        setErrorMessage(
          unread > 0
            ? `Submissions for ${unread} open requirement${unread === 1 ? '' : 's'} could not be read. Anything listed below is not the full set.`
            : '',
        );
      } catch (error) {
        if (controller.signal.aborted) return;
        setErrorMessage(error instanceof Error ? error.message : 'Unable to load submitted sources.');
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    })();

    // Best-effort title enrichment. A viewer who cannot curate (403 on this
    // read too, since it shares SHADOW_LIBRARY_CURATOR_ROLES) simply sees
    // submissions by source id instead of title -- no different from the
    // requirements/submissions reads above already having failed for them.
    void (async () => {
      try {
        const response = await fetch(`${apiBase()}/api/pilot/shadow/library/sources?limit=200`, {
          credentials: 'include',
          signal: controller.signal,
        });
        if (!response.ok) return;
        const payload = (await response.json()) as { sources?: LibrarySourceOption[]; items?: LibrarySourceOption[] };
        const sources = payload.sources ?? payload.items ?? [];
        if (controller.signal.aborted) return;
        setSourceTitles(Object.fromEntries(sources.map((source) => [source.source_id, source])));
      } catch {
        // Enrichment only; the review panel stands without it.
      }
    })();

    return () => controller.abort();
  }, []);

  async function handleReview(submissionId: string, requirementId: number, applicabilityState: Exclude<ApplicabilityState, 'unreviewed'>) {
    setBusySubmissionIds((current) => new Set(current).add(submissionId));
    setSubmissionMessages((current) => ({ ...current, [submissionId]: '' }));
    try {
      const reviewNote = (reviewNoteDrafts[submissionId] ?? '').trim();
      const response = await fetch(`${apiBase()}/api/pilot/shadow/research-submissions`, {
        credentials: 'include',
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          submission_id: submissionId,
          applicability_state: applicabilityState,
          ...(reviewNote ? { review_note: reviewNote } : {}),
        }),
      });
      if (!response.ok) {
        const err = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(err.error || `Review failed (${response.status})`);
      }
      const payload = (await response.json()) as { item?: SubmissionRow };
      const updated = payload.item;
      setSubmissionsByRequirement((current) => {
        const forRequirement = current[requirementId] ?? [];
        return {
          ...current,
          [requirementId]: forRequirement.map((submission) =>
            submission.submission_id === submissionId
              ? (updated ?? { ...submission, applicability_state: applicabilityState, review_note: reviewNote })
              : submission,
          ),
        };
      });
      setSubmissionMessages((current) => ({
        ...current,
        [submissionId]: `Marked ${VERDICT_LABEL[applicabilityState]}.`,
      }));
    } catch (error) {
      setSubmissionMessages((current) => ({
        ...current,
        [submissionId]: error instanceof Error ? error.message : 'Unable to record the review.',
      }));
    } finally {
      setBusySubmissionIds((current) => new Set([...current].filter((id) => id !== submissionId)));
    }
  }

  // A Responsive verdict may close the requirement (OD-2026-10-08-005 A-Q13;
  // N6-02-Q1 A). The server checks the submission again; the review itself
  // never closes anything (D6).
  async function handleClose(submissionId: string, requirement: OpenRequirement) {
    setClosingSubmissionId(submissionId);
    setSubmissionMessages((current) => ({ ...current, [submissionId]: '' }));
    try {
      const response = await fetch(`${apiBase()}/api/pilot/shadow/research-requirements`, {
        credentials: 'include',
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'resolve',
          research_requirement_id: requirement.research_requirement_id,
          closing_submission_id: submissionId,
          metadata: { resolved_from: 'research_review_page' },
        }),
      });
      if (!response.ok) {
        const err = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(err.error || `Close failed (${response.status})`);
      }
      setRequirements((current) => current.filter((item) => item.research_requirement_id !== requirement.research_requirement_id));
      setClosedRequirements((current) => ({ ...current, [requirement.research_requirement_id]: requirement.research_requirement }));
    } catch (error) {
      setSubmissionMessages((current) => ({
        ...current,
        [submissionId]: error instanceof Error ? error.message : 'Unable to close the requirement.',
      }));
    } finally {
      setClosingSubmissionId(null);
    }
  }

  const requirementsWithSubmissions = requirements.filter(
    (requirement) => (submissionsByRequirement[requirement.research_requirement_id] ?? []).length > 0,
  );
  const totalSubmissions = requirementsWithSubmissions.reduce(
    (sum, requirement) => sum + (submissionsByRequirement[requirement.research_requirement_id] ?? []).length,
    0,
  );
  const unreviewedCount = requirementsWithSubmissions.reduce(
    (sum, requirement) =>
      sum + (submissionsByRequirement[requirement.research_requirement_id] ?? [])
        .filter((submission) => submission.applicability_state === 'unreviewed').length,
    0,
  );
  const countsKnown = !loading && !errorMessage;
  const nothingRead = !countsKnown && requirementsWithSubmissions.length === 0;

  const trays = requirementsWithSubmissions.map((requirement) => {
    const submissions = submissionsByRequirement[requirement.research_requirement_id] ?? [];
    return (
      <section
        key={requirement.research_requirement_id}
        {...hang('mat-leather rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] p-[var(--s5)] space-y-[var(--s4)]', s.tray)}
      >
        <div {...(newLook ? { className: s.question, 'data-paper': true } : {})}>
          {/* PAPER_LABEL sets --hide-600, which is a paper ink. This
              label stands on mat-leather, where the sheet's own .t-label
              (bone-300) is the tuned voice; the paper ink was dark on
              dark. */}
          <p {...hang('t-label', '')}>{requirement.source_event_name}</p>
          <h2 {...(newLook ? { className: 't-command' } : { className: 't-command mt-[var(--s2)]', style: { fontSize: 'var(--t-md)' } })}>
            {requirement.research_requirement}
          </h2>
          <p {...hang('t-muted mt-[var(--s2)]', '')}>Gap: {requirement.knowledge_gap}</p>
        </div>

        <div {...hang('space-y-[var(--s3)]', s.sheets)}>
          {submissions.map((submission) => {
            const badge = APPLICABILITY_BADGES[submission.applicability_state];
            const source = submission.source_id ? sourceTitles[submission.source_id] : undefined;
            const sourceLabel = source
              ? `${source.title} (${source.source_type})`
              : submission.source_id ? `Source ${submission.source_id}` : 'Unnamed source';
            const provenanceLine = formatProvenance(submission.provenance);
            const evidenceReview = evidenceReviewLine(source);
            const busy = busySubmissionIds.has(submission.submission_id);
            const message = submissionMessages[submission.submission_id];
            return (
              <article
                key={submission.submission_id}
                {...hang('mat-paper rounded-[var(--r-sm)] p-[var(--s5)] relative', s.sheet, true)}
              >
                {newLook ? null : <span className="pin pin--brass" aria-hidden="true" />}
                <div {...hang('flex flex-wrap items-start justify-between gap-[var(--s3)]', s.about)}>
                  <div>
                    <p {...hang('t-typed text-[length:var(--t-md)] font-bold', s.title)}>
                      {sourceLabel}
                    </p>
                    {evidenceReview ? (
                      <p {...hang('t-typed mt-[var(--s2)] text-[length:var(--t-sm)]', s.line)}>
                        {evidenceReview}{' '}
                        <Link href="/evidence" className="underline">Evidence Review Queue</Link>
                      </p>
                    ) : null}
                    {submission.submission_note ? (
                      <p {...hang('t-typed mt-[var(--s2)] text-[length:var(--t-sm)]', s.line)}>{submission.submission_note}</p>
                    ) : null}
                    {provenanceLine ? (
                      <p {...hang('t-data mt-[var(--s2)] text-[length:var(--t-xs)] text-[color:var(--hide-700)]', s.line)}>{provenanceLine}</p>
                    ) : null}
                  </div>
                  <span className={badge.className}>
                    <i aria-hidden="true">{badge.glyph}</i>
                    {badge.label}
                  </span>
                </div>

                {/* .t-muted pins --bone-400, tuned for leather; this
                    article is mat-paper, and the sheet restates
                    t-body/t-label/t-command/t-eyebrow for paper but not
                    t-muted, so these three lines were bone on paper at
                    about 2:1. They take the typed paper voice and the
                    caption ink the rest of this card already uses. */}
                {submission.applicability_state !== 'unreviewed' && submission.review_note ? (
                  <p {...hang('t-typed mt-[var(--s3)] text-[length:var(--t-sm)] text-[color:var(--hide-600)]', s.wrote)}>
                    Review note: {submission.review_note}
                  </p>
                ) : null}

                <div {...hang('mt-[var(--s4)] space-y-[var(--s3)] border-t border-[color:rgba(51,41,27,.26)] pt-[var(--s4)]', s.act)}>
                  <label {...hang('field', s.note)}>
                    <span {...hang(PAPER_LABEL, s.kind)}>Review note (optional)</span>
                    <textarea
                      className={newLook ? 'textarea' : 'textarea h-[55px]'}
                      value={reviewNoteDrafts[submission.submission_id] ?? ''}
                      onChange={(event) =>
                        setReviewNoteDrafts((current) => ({ ...current, [submission.submission_id]: event.target.value }))
                      }
                    />
                  </label>
                  <div {...hang('flex flex-wrap gap-[var(--s3)]', s.verdicts)}>
                    {REVIEW_VERDICTS.map((verdict) => (
                      <button
                        key={verdict}
                        type="button"
                        // Not while a close is in flight: a verdict changed under it
                        // would land on a requirement that has just left the queue.
                        disabled={busy || closingSubmissionId !== null}
                        onClick={() => void handleReview(submission.submission_id, requirement.research_requirement_id, verdict)}
                        className={`${verdict === submission.applicability_state ? 'btn' : 'btn btn--ghost'} disabled:cursor-not-allowed disabled:opacity-60`}
                      >
                        {`Mark ${VERDICT_LABEL[verdict]}`}
                      </button>
                    ))}
                  </div>
                  {mayClose && submission.applicability_state === 'responsive' ? (
                    <button
                      type="button"
                      disabled={busy || closingSubmissionId !== null}
                      onClick={() => void handleClose(submission.submission_id, requirement)}
                      className="btn disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      {closingSubmissionId === submission.submission_id ? 'Closing…' : 'Close requirement with this submission'}
                    </button>
                  ) : null}
                  {busy ? (
                    <p {...hang('t-typed text-[length:var(--t-sm)] text-[color:var(--hide-600)]', '')} role="status">
                      Saving…
                    </p>
                  ) : null}
                  {!busy && message ? (
                    <p {...hang('t-typed text-[length:var(--t-sm)] text-[color:var(--hide-600)]', '')} role="status">
                      {message}
                    </p>
                  ) : null}
                </div>
              </article>
            );
          })}
        </div>
      </section>
    );
  });

  return (
    <RoleStandaloneView
      roleLabel="Submission Review"
      routeLabel="/research/review"
      allowedRoles={['admin', 'platform_owner']}
      room="file"
      breadcrumbs={[{ label: 'Research Inbox', href: '/research' }, { label: 'Submission Review' }]}
    >
      <div {...hang('space-y-[var(--s5)]', s.room)}>
        <header {...hang('mat-leather rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] p-[var(--s5)]', s.head)}>
          <p className="t-eyebrow">SHADOW Research</p>
          <h1 className="t-command mt-[var(--s2)]" style={newLook ? undefined : { fontSize: 'var(--t-xl)' }}>
            Submission Review
          </h1>
          <p {...hang('t-body mt-[var(--s3)] max-w-[64ch]', s.lead)}>
            Sources submitted against open research requirements. A submission never resolves a
            requirement by itself -- review it here as responsive, partially responsive, not
            responsive, or a duplicate link.
          </p>
          <div {...hang('mt-[var(--s4)] flex flex-wrap gap-[var(--s3)]', s.counts)}>
            {/* Withheld as '--' unless every read answered: a partial or
                failed load would print an undercount that looks measured. */}
            <span className="plaque">SUBMISSIONS: {countsKnown ? String(totalSubmissions) : '--'}</span>
            <span className="plaque">UNREVIEWED: {countsKnown ? String(unreviewedCount) : '--'}</span>
          </div>
        </header>

        {errorMessage ? (
          <section role="alert" {...hang('mat-leather rounded-[var(--r-md)] border-2 border-[color:var(--restricted)] p-[var(--s4)]', s.failed, true)}>
            <span className="badge badge--restricted">
              <i>▲</i>Unable to Load
            </span>
            <p {...hang('t-body mt-[var(--s3)]', '')}>{errorMessage}</p>
          </section>
        ) : null}

        {closedCount > 0 ? (
          <section role="status" aria-label="Closed requirements" {...(newLook ? { ref: closedRef, tabIndex: -1 } : {})} {...hang('mat-leather rounded-[var(--r-md)] p-[var(--s4)] space-y-[var(--s1)]', s.closed, true)}>
            {Object.entries(closedRequirements).map(([id, text]) => (
              <p key={id} {...hang('t-body', '')}>Closed on a Responsive submission: {text}</p>
            ))}
          </section>
        ) : null}

        {!loading && !errorMessage && requirementsWithSubmissions.length === 0 ? (
          <section {...hang('mat-paper note-torn rounded-[var(--r-sm)] p-[var(--s5)]', s.slip, true)}>
            <p {...hang(PAPER_LABEL, s.kind)}>Empty State</p>
            <p {...hang('t-typed mt-[var(--s2)] text-[length:var(--t-sm)]', '')}>
              No sources have been submitted against an open requirement yet.
            </p>
          </section>
        ) : null}

        {newLook ? (
          <div className={s.desk}>
            <div className={`${s.ground} ${s.trays}`}>
              {/* Down while the questions are on their way or could not be read, and nothing is on the desk. */}
              {nothingRead ? <div className={s.rolltop} aria-hidden="true" /> : null}
              {trays}
            </div>
          </div>
        ) : trays}
      </div>
    </RoleStandaloneView>
  );
}
