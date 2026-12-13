"use client";

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import RoleSessionGate from '@/components/RoleSessionGate';
import { apiBase } from '@/lib/apiBase';
import RefusalStamp from '@/components/RefusalStamp';
import MyInjuries from '@/components/MyInjuries';
import { MedicalRestrictionFromRead, familyRestrictionRead } from '@/components/MedicalRestrictionNotice';

type TrainingHoldScope = 'all_training' | 'contact_only' | 'conditioning_only';

interface AthleteFacingHold {
  scope: TrainingHoldScope;
  athlete_explanation: string;
  lift_condition_text: string;
  placed_at: string;
  expires_at: string | null;
  placed_by_name: string;
}

interface GateSummaryRow {
  gate_key: string;
  name: string;
  category: string;
  outcome: 'passed' | 'blocked' | 'flagged' | 'not_evaluated';
  evaluated_at: string | null;
}

interface AthleteSafety {
  athlete_id: string;
  athlete_name: string | null;
  hold: AthleteFacingHold | null;
  gates: GateSummaryRow[];
  /* Every tracked waiver type's status, returned by the route since #799
     (api/pilot/parent/safety/route.ts, `waivers`). Typed loosely on purpose:
     the page renders whatever actually arrives, and anything outside the
     vocabulary below reads Unknown -- never Signed, never Not on file. */
  waivers?: Record<string, unknown> | null;
  /* USA Boxing medical restriction (lane P22c; OW25-06 A): on file, minimum
     end date, release needed -- or null when nothing blocks today. Checked
     before it renders (familyRestrictionRead). A failed read arrives as
     medical_restriction_unread: true; that, or anything that is neither null
     nor the three fields, shows the neutral "could not be checked" line,
     never nothing (OD-2026-11-17-009 ruling 3, OW25-35 A). */
  medical_restriction?: unknown;
  medical_restriction_unread?: unknown;
}

/* The four types the route reads (TRACKED_WAIVER_TYPES in
   src/server/pilot/waiverCompliance.ts, which imports the database client and
   so cannot be imported into this client page). Listed here so a type the
   response leaves out still gets a row, reading Unknown, rather than silently
   dropping off a list a guardian would take as complete. */
const TRACKED_WAIVER_TYPES = ['general', 'medical_release', 'photo_media', 'travel'] as const;
type TrackedWaiverType = (typeof TRACKED_WAIVER_TYPES)[number];

// Same labels /admin/waiver-status uses for the same four types.
const WAIVER_TYPE_LABEL: Record<TrackedWaiverType, string> = {
  general: 'General',
  medical_release: 'Medical release',
  photo_media: 'Photo & media',
  travel: 'Travel',
};

// Plus 'photo_only', which the route reports for photo_media alone: every
// guardian signed and at least one excluded video, so the video gates refuse
// (the ruling's own words, "Photos only", as the compliance queue shows it).
const WAIVER_STATUSES = ['signed', 'photo_only', 'declined', 'withdrawn', 'missing'] as const;
type WaiverStatus = (typeof WAIVER_STATUSES)[number];

interface WaiverStatusDisplay {
  label: string;
  glyph: string;
  badge: string;
}

/* Glyph + uppercase label (.badge sets text-transform), never colour alone
   (design-system README, Law 3). Signed/other split and glyphs match
   /admin/waiver-status for the same statuses, except Not on file (F-065: a
   family is told what to do, not warned); it and Unknown use the ◌ / --filed
   mark other pages use for a state that is not a problem. */
const WAIVER_STATUS_DISPLAY: Record<WaiverStatus, WaiverStatusDisplay> = {
  signed: { label: 'Signed', glyph: '✓', badge: 'badge--cleared' },
  photo_only: { label: 'Photos only', glyph: '▲', badge: 'badge--restricted' },
  declined: { label: 'Declined', glyph: '▲', badge: 'badge--restricted' },
  withdrawn: { label: 'Withdrawn', glyph: '▲', badge: 'badge--restricted' },
  // Not a warning (F-065): nothing is wrong with the child, a form is not in
  // yet. The row says what the family can do about it (WAIVER_MISSING_ACTION).
  missing: { label: 'Not on file', glyph: '◌', badge: 'badge--filed' },
};

/* What a family does about a waiver the gym has no signed copy of. The office
   records a signed paper general, medical release or travel waiver on Waiver
   Compliance (OD-2026-10-12-009, #1543); photo & media is the guardian's own
   consent, signed on /parent/consent. Wording PROPOSED (F-065). */
const WAIVER_MISSING_ACTION: Record<TrackedWaiverType, string> = {
  general: 'Hand the signed paper form to the gym office, and they record it.',
  medical_release: 'Hand the signed paper form to the gym office, and they record it.',
  photo_media: 'Sign it on the Photo & Video Consent page below.',
  travel: 'Hand the signed paper form to the gym office, and they record it.',
};

const UNKNOWN_WAIVER_STATUS: WaiverStatusDisplay = { label: 'Unknown', glyph: '◌', badge: 'badge--filed' };

function isTrackedWaiverType(type: string): type is TrackedWaiverType {
  return (TRACKED_WAIVER_TYPES as readonly string[]).includes(type);
}

function waiverTypeLabel(type: string): string {
  return isTrackedWaiverType(type) ? WAIVER_TYPE_LABEL[type] : type.replace(/_/g, ' ');
}

function waiverStatusDisplay(raw: unknown): WaiverStatusDisplay {
  return typeof raw === 'string' && (WAIVER_STATUSES as readonly string[]).includes(raw)
    ? WAIVER_STATUS_DISPLAY[raw as WaiverStatus]
    : UNKNOWN_WAIVER_STATUS;
}

/** The four tracked types in a fixed order, then any other type the route
 *  returned, so nothing it sends is hidden. */
function waiverRows(waivers: AthleteSafety['waivers']): Array<{ type: string; status: unknown }> {
  const source: Record<string, unknown> =
    waivers && typeof waivers === 'object' && !Array.isArray(waivers) ? waivers : {};
  const others = Object.keys(source).filter((type) => !isTrackedWaiverType(type));
  return [...TRACKED_WAIVER_TYPES, ...others].map((type) => ({ type, status: source[type] }));
}

// Same headline copy TrainingHoldBanner.tsx already uses for the athlete
// themselves -- a guardian reads the identical, non-punitive framing.
const SCOPE_HEADLINE: Record<TrainingHoldScope, string> = {
  all_training: 'Training is paused right now',
  contact_only: 'Contact work is paused right now',
  conditioning_only: 'Conditioning is paused right now',
};

type EvaluatedOutcome = Exclude<GateSummaryRow['outcome'], 'not_evaluated'>;

const GATE_OUTCOME_LABEL: Record<EvaluatedOutcome, string> = {
  passed: 'Clear',
  blocked: 'Not clear',
  flagged: 'Needs a look',
};

// Glyph + label, never colour alone (Law 3), as the waiver badges below.
const GATE_OUTCOME_DISPLAY: Record<EvaluatedOutcome, { glyph: string; badge: string }> = {
  passed: { glyph: '✓', badge: 'badge--cleared' },
  blocked: { glyph: '▲', badge: 'badge--restricted' },
  flagged: { glyph: '▲', badge: 'badge--restricted' },
};

/* The hold row reads the hold itself (the route's `hold`), in the scope the
   heading above names. The training-hold gate's last evaluation is written
   only when someone tries to register the child for a class, so it read "Not
   yet checked" under an active hold, and could read "Not clear" after one was
   lifted (#1537). The route no longer sends that gate; it is skipped here too
   in case an older response does. The name is the seeded gate's. */
const TRAINING_HOLD_GATE_KEY = 'training_hold';
const TRAINING_HOLD_ROW_NAME = 'Active Training Hold';

const HOLD_ROW_LABEL: Record<TrainingHoldScope, string> = {
  all_training: 'Training hold',
  contact_only: 'Training hold: contact',
  conditioning_only: 'Training hold: conditioning',
};

/* The clearance gate's last evaluation says whether clearance was current
   when contact was last logged, not whether it is on file now, and a guardian
   is not sent medical status. The route no longer sends it; the page leaves
   it out as well (#1537). */
const UNANSWERABLE_GATE_KEYS: ReadonlySet<string> = new Set([TRAINING_HOLD_GATE_KEY, 'contact_medical_clearance']);

interface SafetyCheckRow {
  key: string;
  name: string;
  label: string;
  glyph: string;
  badge: string;
}

function holdRow(hold: AthleteFacingHold | null): SafetyCheckRow {
  return hold
    ? {
        key: TRAINING_HOLD_GATE_KEY,
        name: TRAINING_HOLD_ROW_NAME,
        label: HOLD_ROW_LABEL[hold.scope] ?? HOLD_ROW_LABEL.all_training,
        glyph: '▲',
        badge: 'badge--restricted',
      }
    : { key: TRAINING_HOLD_GATE_KEY, name: TRAINING_HOLD_ROW_NAME, label: 'No training hold', glyph: '✓', badge: 'badge--cleared' };
}

/** The rows the page can answer from what it was sent: the hold row, then
 *  each other gate that has been evaluated and whose answer a guardian may
 *  read. */
function safetyCheckRows(item: AthleteSafety): SafetyCheckRow[] {
  const gateRows = item.gates.flatMap((gate): SafetyCheckRow[] => {
    if (gate.outcome === 'not_evaluated' || UNANSWERABLE_GATE_KEYS.has(gate.gate_key)) return [];
    return [{ key: gate.gate_key, name: gate.name, label: GATE_OUTCOME_LABEL[gate.outcome], ...GATE_OUTCOME_DISPLAY[gate.outcome] }];
  });
  return [holdRow(item.hold), ...gateRows];
}

function SafetyChecks({ rows }: { readonly rows: readonly SafetyCheckRow[] }) {
  return (
    <div className="mt-[var(--s4)]">
      <p className="t-label">Safety checks</p>
      <div className="mt-[var(--s2)] flex flex-col gap-[var(--s2)]">
        {rows.map((row) => (
          <div key={row.key} className="t-body flex items-center justify-between gap-[var(--s3)]">
            <span>{row.name}</span>
            <span className={`badge ${row.badge}`}>
              <i aria-hidden="true">{row.glyph}</i>
              {row.label}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

export default function GuardianSafetyPage() {
  const [items, setItems] = useState<AthleteSafety[] | null>(null);
  const [errorMessage, setErrorMessage] = useState('');

  const load = useCallback(async () => {
    try {
      const response = await fetch(`${apiBase()}/api/pilot/parent/safety`, { credentials: 'include' });
      const payload = (await response.json().catch(() => ({}))) as { items?: AthleteSafety[]; error?: string };
      if (!response.ok) {
        throw new Error(payload.error || 'Unable to load safety status.');
      }
      setItems(payload.items ?? []);
      setErrorMessage('');
    } catch (error) {
      setItems([]);
      setErrorMessage(error instanceof Error ? error.message : 'Unable to load safety status.');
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
    void load();
  }, [load]);

  const isLoading = items === null;

  return (
    <RoleSessionGate allowedRoles={['parent']}>
      {/* T7 (Plate Set v1): a family surface takes the warm ground or none --
          never another room's wall. This route is gated to `parent`, which
          roleGround.ts calls family. It stands on the family ground now, as
          the hub, film and progress pages do (app scrub FAM-28; AS-9 Q9 = A):
          the canvas, with paper panels on it. The conversion this note used
          to defer is done here: the page's text goes through the design
          system's voices (.t-body, .t-label, .t-eyebrow, .badge), which the
          sheet restates in ink for this ground, and the raw bone colours this
          file carried for the dark ground are gone, and so is the one the
          shared MyInjuries component carried on its "who reported / expected
          back" line (now .t-muted; Overwatch Q-D = A on AS9-5).
          .ge-family is the hub's family dress: its focus ring is what makes
          keyboard focus visible here, because on canvas `.on-canvas
          .btn--ghost` replaces the box-shadow ring `.btn` draws and the brass
          ring is about 1.2:1 on cream (golden-era.css, "FOCUS THAT SHOWS"); it
          also floors every .btn at --tap and makes the h1 the brass
          nameplate. The loading, failed and nobody-linked panels are .pap as
          well: .empty's inks are bone, written for leather, and the sheet
          restates them in ink only under .pap ("The empty state on paper");
          measured on a local render, 2026-11-21, the title read 1.36:1 down to
          1.12:1 on this paper without it. */}
      <main className="ge-family on-canvas min-h-screen">
        <div className="mx-auto w-full max-w-4xl px-[var(--s5)] py-[var(--s6)] lg:px-[var(--s6)]">
          <header className="mat-paper rounded-[var(--r-lg)] p-[var(--s5)]">
            <p className="t-eyebrow">Guardian</p>
            <h1 className="t-command mt-[var(--s3)]" style={{ fontSize: 'var(--t-xl)' }}>Safety Status</h1>
            {/* The "same information your child can see" claim covers the hold
                and the checks only: no athlete screen shows waivers. And the
                waiver list is the four tracked types, not every waiver on file
                (the route reads those four only), so the copy names them. */}
            <p className="t-body mt-[var(--s3)] max-w-3xl">
              Whether your child&rsquo;s training is currently paused for any reason, and their standing
              against the gym&rsquo;s safety checks &mdash; the same information your child can see about
              themselves, nothing more.
            </p>
            {/* LAYOUT ONLY (parent walk 2026-10-19 item 14: three long
                paragraphs stood between the title and the status). The first
                paragraph stays: it is the claim about what this page shows.
                The other two, which explain the injury record and the
                waivers, move into a disclosure one tap away. Not a word of
                either changed except the "--" now written as a dash (item 12),
                and nothing is removed: the header's text still holds all of
                it, in the same order. The summary line is PROPOSED copy. The
                summary carries the tap floor the page's other controls do. */}
            <details className="mt-[var(--s3)] max-w-3xl">
              <summary className="t-label min-h-[var(--tap)] cursor-pointer py-[var(--s3)]">
                How to read the injury record and the waivers
              </summary>
              <p className="t-body mt-[var(--s2)]">
                Then your child&rsquo;s injury record: each injury the gym recorded, where and what kind, who
                reported it and when they are expected back &mdash; the same record your child sees, without staff notes.
              </p>
              <p className="t-body mt-[var(--s2)]">
                Below that, the status of the four waivers the gym tracks: general, medical release, photo
                &amp; media and travel. Photo &amp; media reads Signed only when every guardian on file for
                your child has signed it with video included. Photos only means a guardian&rsquo;s consent on file,
                including a former guardian&rsquo;s, covers photos but not video, so the gym cannot use video.
                The Photo &amp; Video Consent page below is where you sign or withdraw yours. Not on file means
                the gym has no signed waiver of that kind yet, and the row says what to do.
              </p>
            </details>
            {errorMessage ? (
              <p role="alert" className="alert alert--warning mt-[var(--s3)]">
                <span className="alert-icon" aria-hidden="true">▲</span>
                <span className="alert-msg">{errorMessage}</span>
              </p>
            ) : null}
          </header>

          {isLoading ? (
            /* Names what is loading and says it can take a few seconds (parent
               walk 2026-10-19 item 13: a bare "Loading…" stood for 2 to 5
               seconds). A status region. The sheet's
               `.working` cue is not used: it pinned 11px when this was written
               (the kiosk floor now raises it, kiosk sweep part A, 2026-11-23). Wording PROPOSED. */
            <div className="mat-paper pap mt-[var(--s5)] rounded-[var(--r-lg)]">
              <div className="empty" role="status">
                <div className="empty-glyph" aria-hidden="true">◌</div>
                <div className="empty-title">Loading safety status…</div>
                <div className="empty-msg">This can take a few seconds.</div>
              </div>
            </div>
          ) : errorMessage ? (
            <div className="mat-paper pap mt-[var(--s5)] rounded-[var(--r-lg)]">
              <div className="empty">
                <div className="empty-glyph" aria-hidden="true">✕</div>
                <div className="empty-title">Safety status could not be loaded</div>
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
              {items.map((item) => (
                <article
                  key={item.athlete_id}
                  className="mat-paper rounded-[var(--r-lg)] p-[var(--s5)]"
                >
                  {/* A missing name says so; the athlete id is never shown to a
                      family (UXB-12). Wording PROPOSED. */}
                  <p className="t-eyebrow">{item.athlete_name ?? 'Your child (name not loaded)'}</p>

                  {item.hold ? (
                    <div className="mt-[var(--s3)] space-y-[var(--s2)]">
                      {/* Same shared mark TrainingHoldBanner.tsx and the Sports Medicine
                          board render for the same real thing (Room DNA: the stamp does
                          not change by room). Owner decision, 2026-08-19: a guardian now
                          reads the same coach name their child does -- a real point of
                          contact, not an unattributed note. */}
                      <h2 className="t-command" style={{ fontSize: 'var(--t-md)' }}>
                        {SCOPE_HEADLINE[item.hold.scope] ?? SCOPE_HEADLINE.all_training}
                      </h2>
                      <RefusalStamp
                        kind="training_hold"
                        coachExplanation={item.hold.athlete_explanation}
                        coachName={item.hold.placed_by_name}
                        endsWhen={
                          item.hold.lift_condition_text ||
                          `Ask ${item.hold.placed_by_name} what has to happen next.`
                        }
                      />
                    </div>
                  ) : (
                    <p className="t-muted mt-[var(--s3)]">No training hold on file right now.</p>
                  )}

                  {/* While a restriction is in force, or when it could not be
                      read; nothing once it lifts. Under any hold "Training below
                      sparring is fine." is dropped, as on the child's own screen
                      (31B-F4, Overwatch Q1 A): the hold speaks for training below
                      sparring, and a guardian and their child read the same thing. */}
                  {(() => {
                    const read = familyRestrictionRead(item.medical_restriction, item.medical_restriction_unread === true);
                    return read.kind === 'none' ? null : (
                      <div className="mt-[var(--s3)]">
                        <MedicalRestrictionFromRead read={read} belowSparring={!item.hold} />
                      </div>
                    );
                  })()}

                  <SafetyChecks rows={safetyCheckRows(item)} />

                  <MyInjuries athleteId={item.athlete_id} />

                  <div className="mt-[var(--s4)]">
                    <p className="t-label">Waivers</p>
                    <div className="mt-[var(--s2)] flex flex-col gap-[var(--s2)]">
                      {waiverRows(item.waivers).map(({ type, status }) => {
                        const display = waiverStatusDisplay(status);
                        const action =
                          status === 'missing' && isTrackedWaiverType(type) ? WAIVER_MISSING_ACTION[type] : null;
                        return (
                          <div key={type} data-waiver-type={type} className="t-body">
                            <div className="flex items-center justify-between gap-[var(--s3)]">
                              <span>{waiverTypeLabel(type)}</span>
                              <span className={`badge ${display.badge}`}>
                                <i aria-hidden="true">{display.glyph}</i>
                                {display.label}
                              </span>
                            </div>
                            {action ? <p className="t-body mt-[var(--s1)]">{action}</p> : null}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </article>
              ))}
            </section>
          )}

          <div className="mt-[var(--s6)] flex flex-wrap gap-[var(--s3)]">
            <Link href="/parent/consent" className="btn btn--ghost">
              Photo &amp; Video Consent
            </Link>
            <Link href="/parent/dashboard" className="btn btn--ghost">
              Back to Parent Hub
            </Link>
          </div>
        </div>
      </main>
    </RoleSessionGate>
  );
}
