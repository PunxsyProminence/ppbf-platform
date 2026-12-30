'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import RoleSessionGate from '@/components/RoleSessionGate';
import { apiBase } from '@/lib/apiBase';
import { formatCalendarDay } from '@/lib/calendarDay';
import { formatGymDateShort } from '@/src/lib/gymTime';

import { PAIN_ESCALATION_LABEL } from '@/src/shared/painScoreLabel';
import BackHome from '@/components/BackHome';
import ClusterNav from '@/components/ClusterNav';
import { AthleteNameLink } from '@/components/AthleteRecordLinks';
import { PROGRESSION_INTELLIGENCE_PAGE } from '@/components/athleteRecordPages';
import { handOffArrivalAthlete, isPlainClick } from '@/components/decisionLoopArrival';
import { useRoomLook } from '@/components/look/roomLook';
import s from './RingCorner.module.css';

/** Some of this digest's instants arrive as Postgres text ("2026-08-20
 *  00:00:00+00"), which not every browser parses. Written as ISO first. */
function gymDay(value: string): string {
  const iso = /\d{2}:\d{2}(:\d{2}(\.\d+)?)?[+-]\d{2}$/.test(value)
    ? value.replace(' ', 'T').replace(/([+-]\d{2})$/, '$1:00')
    : value.replace(' ', 'T');
  return formatGymDateShort(iso) ?? value;
}

// Coach Intelligence v1 (register module 111): the owner-approved morning
// read. Seven deterministic, read-only observations about the coach's own
// athletes -- every item is a stored fact plus a named threshold, organized
// by urgency. No ML, no scores, no predictions; the coach decides what any
// of it means, and acting on an item happens on the surface that owns it.
//
// The two safety registers render FIRST and are counted in `total`. Before
// they existed this page could total zero items -- and print "Nothing needs
// your eyes" -- for an athlete carrying an open safety escalation or an open
// compliance violation, because the digest never read either register. The
// empty state is the whole reason the omission mattered, so the fix has to
// reach the page and not stop at the API.

interface Digest {
  open_safety_escalations: Array<{
    athlete_id: string; athlete_name: string; escalation_id: string;
    source_type: string; severity: string; reason: string; created_at: string;
    pain_report?: boolean;
  }>;
  open_compliance_violations: Array<{
    athlete_id: string; athlete_name: string; violation_id: string;
    rule_id: string; rule_name: string; severity: string; status: string; days_open: number;
  }>;
  stalled_gaps: Array<{ athlete_id: string; athlete_name: string; gap_type: string; gap_description: string; days_open: number }>;
  readiness_concerns: Array<{ athlete_id: string; athlete_name: string; red_days: number }>;
  fading_attendance: Array<{ athlete_id: string; athlete_name: string; training_days_early: number; training_days_late: number }>;
  unreviewed_sessions: Array<{ athlete_id: string; athlete_name: string; session_id: string; session_date: string; days_waiting: number }>;
  expiring_holds: Array<{ athlete_id: string; athlete_name: string; hold_id: string; expires_at: string }>;
}

const EMPTY: Digest = {
  open_safety_escalations: [], open_compliance_violations: [],
  stalled_gaps: [], readiness_concerns: [], fading_attendance: [], unreviewed_sessions: [], expiring_holds: [],
};

// Severity rung -> the design system's status badge, for COMPLIANCE VIOLATIONS
// (open safety escalations use ESCALATION_BADGE below). A critical violation
// is not a medical stop either, so it is on the restricted rung too, told from
// high by its word (OW25-48 A applied app-wide; lane U1, SC2-2). Law 2: saturated colour is
// safety/status only, which is exactly what these are. Both vocabularies are
// listed ('moderate' and 'medium') rather than normalized -- renaming another
// capability's stored value on the way to the screen is how a surface starts
// lying about the record. Anything unrecognized falls to 'monitor' rather than
// disappearing: an unbadged safety row is still a safety row a coach must see.
const SEVERITY_BADGE: Record<string, string> = {
  critical: 'badge--restricted',
  high: 'badge--restricted',
  moderate: 'badge--monitor',
  medium: 'badge--monitor',
  low: 'badge--monitor',
};

function severityBadgeClass(severity: string): string {
  return SEVERITY_BADGE[severity] ?? 'badge--monitor';
}

/* Law 3: the glyph of the rung, beside the word. Critical and high now share a
   rung, so the word tells them apart and the glyph says which rung it is. */
function severityGlyph(severity: string): string {
  return severityBadgeClass(severity) === 'badge--restricted' ? '▲' : '◉';
}

// Open safety escalations: the same rungs and glyphs as /admin/escalations, so
// one escalation does not read two ways on two staff surfaces. Critical shares
// --restricted and ▲ with high (Jason, card OW25-48 A: "Medical-stop mark only
// for a medical stop"); --locked means a medical stop, and no escalation is
// one. A glyph and the word on every row, never colour alone (Law 3).
// Anything unrecognized falls to monitor rather than disappearing.
const ESCALATION_BADGE: Record<string, { rung: string; glyph: string }> = {
  critical: { rung: 'badge--restricted', glyph: '▲' },
  high: { rung: 'badge--restricted', glyph: '▲' },
  moderate: { rung: 'badge--monitor', glyph: '◉' },
  low: { rung: 'badge--monitor', glyph: '◉' },
};

function escalationBadge(severity: string): { rung: string; glyph: string } {
  return ESCALATION_BADGE[severity] ?? { rung: 'badge--monitor', glyph: '◉' };
}

// The stored source_type/status values read as database enums, so they are
// spaced for a human without being renamed.
function humanize(value: string): string {
  return value.replace(/_/g, ' ');
}

export default function CoachIntelligencePage() {
  // The new look draws this page and Athlete Intelligence as one corner of the
  // ring (RingCorner.module.css). The words, the order and the read are the same.
  const corner = useRoomLook('cornerNotes') === 'new';
  const as = (mine: string, old: string, paper = false) =>
    corner ? { className: mine, ...(paper ? { 'data-paper': true } : {}) } : { className: old };
  const size = (step: string) => (corner ? undefined : { fontSize: `var(--t-${step})` });
  const [digest, setDigest] = useState<Digest>(EMPTY);
  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(`${apiBase()}/api/pilot/coach/intelligence`, {
          credentials: 'include',
          signal: controller.signal,
        });
        if (!response.ok) throw new Error('Unable to load the digest.');
        const payload = (await response.json()) as Digest;
        if (controller.signal.aborted) return;
        setDigest({ ...EMPTY, ...payload });
        setErrorMessage(null);
        setLoading(false);
      } catch (error) {
        // An aborted load is the page unmounting, not a failure to report.
        if (controller.signal.aborted) return;
        setErrorMessage(error instanceof Error ? error.message : 'Unable to load the digest.');
        setLoading(false);
      }
    })();
    return () => controller.abort();
  }, []);

  const total =
    digest.open_safety_escalations.length + digest.open_compliance_violations.length
    + digest.stalled_gaps.length + digest.readiness_concerns.length + digest.fading_attendance.length
    + digest.unreviewed_sessions.length + digest.expiring_holds.length;

  return (
    <RoleSessionGate allowedRoles={['coach', 'admin']}>
      <main {...as('room', 'room room--floor min-h-screen bg-[var(--hide-950)] p-[var(--s5)] text-[color:var(--bone-200)]')}>
        <div {...as(s.room, 'mx-auto w-full max-w-4xl')}>
          <header {...as(s.top, 'mb-[var(--s5)]')}>
            <p className="t-eyebrow">Coach Workspace</p>
            <h1 {...as('t-command', 't-command mt-[var(--s3)]')} style={{ fontSize: corner ? 'clamp(34px, 3.9vw, 56px)' : 'var(--t-xl)' }}>The Morning Read</h1>
            <ClusterNav cluster="who-needs-me" />
            <p {...as(s.says, 't-body mt-[var(--s3)] text-[color:var(--bone-300)]', true)}>
              Seven reads of your own athletes&rsquo; records, most urgent first.
              Every item is a stored fact plus a stated threshold — no scores, no predictions.
              You decide what any of it means. Open safety escalations and open compliance
              violations lead the list; they are shown here, but they are acted on where they live.
            </p>
          </header>

          {errorMessage && (
            <div {...as(`alert alert--warning ${s.alarm}`, 'alert alert--warning')} role="alert">
              <span className="alert-icon" aria-hidden="true">▲</span>
              <div className="alert-body">
                <p className="alert-title">Failed</p>
                <p className="alert-msg">{errorMessage} Items may exist that are not shown here.</p>
              </div>
            </div>
          )}

          {loading ? (
            <div {...as(s.scrap, 'flex justify-center py-[var(--s7)]', true)}>
              <span className="working">Reading the ledger...</span>
            </div>
          ) : !errorMessage && total === 0 ? (
            <div {...as(s.scrap, 'mat-leather rounded-[var(--r-lg)]', true)}>
              <div className="empty">
                <div className="empty-title">Nothing needs your eyes</div>
                <p className="empty-msg mx-auto">No item crossed a threshold. This is a read of the ledger, not a guarantee the floor is fine.</p>
              </div>
            </div>
          ) : (
            <div {...as(s.reads, 'space-y-[var(--s4)]')}>
              {digest.open_safety_escalations.length > 0 && (
                <section data-kept="" {...as(s.side, 'mat-leather rounded-[var(--r-lg)] p-[var(--s4)]')}>
                  <h2 {...as(s.pad, 't-command')} style={size('md')}>Open safety escalations</h2>
                  <ul {...as(s.rope, 'mt-[var(--s3)] space-y-[var(--s2)]')}>
                    {digest.open_safety_escalations.map((item) => (
                      <li key={item.escalation_id} {...as(s.slip, 't-body', true)} style={size('sm')}>
                        {/* A pain-report escalation reads "Pain report", not a severity word (#1528). */}
                        <span className={`badge ${escalationBadge(item.severity).rung}`}>
                          <i aria-hidden="true">{escalationBadge(item.severity).glyph}</i>
                          {item.pain_report ? PAIN_ESCALATION_LABEL : item.severity}
                        </span>
                        {' '}<AthleteNameLink athleteId={item.athlete_id} name={item.athlete_name} />
                        {' '}— {humanize(item.source_type)}: {item.reason}
                        {' '}(filed {gymDay(item.created_at)}). <Link {...as('btn btn--ghost', 'underline')} href="/admin/escalations">Escalation queue</Link>
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              {digest.open_compliance_violations.length > 0 && (
                <section {...as(s.side, 'mat-leather rounded-[var(--r-lg)] p-[var(--s4)]')}>
                  <h2 {...as(s.pad, 't-command')} style={size('md')}>Open compliance violations</h2>
                  <ul {...as(s.rope, 'mt-[var(--s3)] space-y-[var(--s2)]')}>
                    {digest.open_compliance_violations.map((item) => (
                      <li key={item.violation_id} {...as(s.slip, 't-body', true)} style={size('sm')}>
                        <span className={`badge ${severityBadgeClass(item.severity)}`}><i aria-hidden="true">{severityGlyph(item.severity)}</i>{item.severity}</span>
                        {' '}<AthleteNameLink athleteId={item.athlete_id} name={item.athlete_name} />
                        {' '}— {item.rule_name} ({humanize(item.status)}, open {item.days_open} days).
                        {' '}Closing one out is an organization admin action.
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              {digest.expiring_holds.length > 0 && (
                <section data-kept="" {...as(s.side, 'mat-leather rounded-[var(--r-lg)] p-[var(--s4)]')}>
                  <h2 {...as(s.pad, 't-command')} style={size('md')}>Holds expiring within 14 days</h2>
                  <ul {...as(s.rope, 'mt-[var(--s3)] space-y-[var(--s2)]')}>
                    {digest.expiring_holds.map((item) => (
                      <li key={item.hold_id} {...as(s.slip, 't-body', true)} style={size('sm')}>
                        <AthleteNameLink athleteId={item.athlete_id} name={item.athlete_name} />
                        {' '}— hold expires {gymDay(item.expires_at)}. <Link {...as('btn btn--ghost', 'underline')} href="/coach/sports-medicine">Clearance board</Link>
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              {digest.readiness_concerns.length > 0 && (
                <section data-kept="" {...as(s.side, 'mat-leather rounded-[var(--r-lg)] p-[var(--s4)]')}>
                  <h2 {...as(s.pad, 't-command')} style={size('md')}>3+ RED readiness days this week</h2>
                  <ul {...as(s.rope, 'mt-[var(--s3)] space-y-[var(--s2)]')}>
                    {digest.readiness_concerns.map((item) => (
                      <li key={item.athlete_id} {...as(s.slip, 't-body', true)} style={size('sm')}>
                        <AthleteNameLink athleteId={item.athlete_id} name={item.athlete_name} />
                        {' '}— {item.red_days} RED check-in days in the last 7. Talk before training.
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              {digest.fading_attendance.length > 0 && (
                <section {...as(s.side, 'mat-leather rounded-[var(--r-lg)] p-[var(--s4)]')}>
                  <h2 {...as(s.pad, 't-command')} style={size('md')}>Attendance fading</h2>
                  <ul {...as(s.rope, 'mt-[var(--s3)] space-y-[var(--s2)]')}>
                    {digest.fading_attendance.map((item) => (
                      <li key={item.athlete_id} {...as(s.slip, 't-body', true)} style={size('sm')}>
                        <AthleteNameLink athleteId={item.athlete_id} name={item.athlete_name} />
                        {' '}— {item.training_days_late} training days this fortnight, down from {item.training_days_early}.
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              {digest.stalled_gaps.length > 0 && (
                <section {...as(s.side, 'mat-leather rounded-[var(--r-lg)] p-[var(--s4)]')}>
                  <h2 {...as(s.pad, 't-command')} style={size('md')}>Gaps waiting 14+ days for a drill</h2>
                  <ul {...as(s.rope, 'mt-[var(--s3)] space-y-[var(--s2)]')}>
                    {digest.stalled_gaps.map((item) => (
                      <li key={`${item.athlete_id}:${item.gap_type}:${item.days_open}`} {...as(s.slip, 't-body', true)} style={size('sm')}>
                        <AthleteNameLink athleteId={item.athlete_id} name={item.athlete_name} />
                        {' '}— {item.gap_type}: {item.gap_description} ({item.days_open} days).{' '}
                        {/* Opens Progression Intelligence on this athlete, in
                            page memory, never the address (lane AS-11 Q5 = A). */}
                        <Link
                          {...as('btn btn--ghost', 'underline')}
                          href="/coach/progression-intelligence"
                          onClick={(event) => {
                            if (isPlainClick(event)) handOffArrivalAthlete(item.athlete_id, PROGRESSION_INTELLIGENCE_PAGE);
                          }}
                        >
                          Assign a drill
                        </Link>
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              {digest.unreviewed_sessions.length > 0 && (
                <section {...as(s.side, 'mat-leather rounded-[var(--r-lg)] p-[var(--s4)]')}>
                  <h2 {...as(s.pad, 't-command')} style={size('md')}>Sessions unreviewed for 7+ days</h2>
                  <ul {...as(s.rope, 'mt-[var(--s3)] space-y-[var(--s2)]')}>
                    {digest.unreviewed_sessions.map((item) => (
                      <li key={item.session_id} {...as(s.slip, 't-body', true)} style={size('sm')}>
                        <AthleteNameLink athleteId={item.athlete_id} name={item.athlete_name} />
                        {' '}— session on {formatCalendarDay(item.session_date.slice(0, 10))}, waiting {item.days_waiting} days.
                      </li>
                    ))}
                  </ul>
                </section>
              )}
            </div>
          )}

          <div {...as(s.apron, 'mt-[var(--s5)]')}>
            <BackHome />
          </div>
        </div>
      </main>
    </RoleSessionGate>
  );
}
