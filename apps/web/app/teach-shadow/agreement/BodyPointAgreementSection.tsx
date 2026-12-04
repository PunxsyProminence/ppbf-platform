"use client";

import { useCallback, useEffect, useRef, useState } from 'react';
import KioskSurface from '@/components/KioskSurface';
import { apiBase } from '@/lib/apiBase';

/*
 * BODY POINTS ON THE LABEL AGREEMENT PAGE (lane PUNCH-1, item 6). How closely
 * body-point marks agree in one study, from
 * GET /api/pilot/calibration/body-points/agreement (item 5).
 *
 * TWO BLOCKS, NEVER ONE NUMBER. "Same coach, re-marked" (a coach's first pass
 * against their own blind re-mark) and "Two coaches" measure different things
 * (PUNCH-0 s4.2), so each has its own sentence, its own clip count and its own
 * detail.
 *
 * THE SENTENCE NAMES EVERY KIND OF DISAGREEMENT FOUND, WITH NO COUNTS AND NO
 * RANKING (OD-2026-10-02-011 s4), as the page's own headline() does: the kinds
 * are listed in one fixed order, whatever their counts. A placed point's
 * distance is measured, not counted as a disagreement, so it is in the detail.
 *
 * BELOW THE CLIP MINIMUM, COUNTS ONLY, in the page's own words ("Not enough
 * clips yet for percentages: N of the M needed"). The route withholds the
 * figures; this never fills one in. Nothing measured reads "Not measured
 * yet", never 0.
 *
 * PER POINT AND MOMENT, never per coach or boxer: the route sends nothing that
 * could name either, and this shows only what it sends.
 *
 * FLOOR SIZES. The section sits on the kiosk surface (KioskSurface.tsx), so
 * its text is at least 19.1 px and its button at least 55 px.
 *
 * Wire shapes are declared here, not imported: the calibration modules would
 * pull the Postgres driver into the browser bundle.
 */

interface Cell {
  momentSlot: string;
  pointCode: string;
  pointPairs: number;
  measured: number;
  clipsMeasured: number;
  agreedNotVisible: number;
  visibilityDisagreements: number;
  notMeasured: number;
  medianError: number | null;
  p90Error: number | null;
}

interface ForKind {
  clipsCompared: number;
  readingPairs: number;
  matchedEvents: number;
  middleReadDifferently: number;
  markedAtDifferentTimes: number;
  momentsOnOneSideOnly: number;
  cells: Cell[];
}

interface BodyPointPayload {
  project_name: string;
  agreement: {
    minimumClips: number;
    momentToleranceMs: number;
    kinds: { same_coach_remarked: ForKind; two_coaches: ForKind };
  } | null;
  error?: string;
}

const BLOCKS = [
  {
    kind: 'same_coach_remarked',
    title: 'Same coach, re-marked',
    who: 'The two passes',
    waiting: 'A clip is compared once a coach has re-marked it without looking, and nothing on it is still being labelled.',
  },
  {
    kind: 'two_coaches',
    title: 'Two coaches',
    who: 'The two coaches',
    waiting: 'A clip is compared once two coaches have both finished labelling it, and nothing on it is still being labelled.',
  },
] as const;

const SLOTS = ['start', 'middle', 'end'] as const;

function clips(count: number): string {
  return count === 1 ? '1 clip' : `${count} clips`;
}

/** Every kind found, in this one order and never sorted by count. */
function kindsFound(block: ForKind): string[] {
  const found: string[] = [];
  if (block.middleReadDifferently > 0) found.push('what the middle moment was');
  if (block.markedAtDifferentTimes > 0) found.push('when a moment was marked');
  if (block.momentsOnOneSideOnly > 0) found.push('whether a moment was marked at all');
  if (block.cells.some((cell) => cell.visibilityDisagreements > 0)) found.push('whether a point could be seen');
  return found;
}

function sentence(block: ForKind, who: string, waiting: string): string {
  if (block.clipsCompared === 0) return `No clips can be compared yet. ${waiting}`;
  const compared = `${clips(block.clipsCompared)} compared.`;
  const kinds = kindsFound(block);
  // Never "they agreed": nothing counted is also what unmarked moments give.
  return kinds.length === 0
    ? `${compared} No disagreements were recorded on them.`
    : `${compared} ${who} differed on: ${kinds.join(', ')}.`;
}

function pointName(code: string): string {
  const words = code.replace(/_/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function share(value: number): string {
  return `${Math.round(value * 1000) / 10}%`;
}

/** How far apart two coaches' marks of one point were. Below ten values the
 * 90th percentile is the largest value (bodyPointAgreement.ts), so it is
 * called that rather than "9 in 10". */
function spread(cell: Cell, minimumClips: number): string {
  if (cell.measured === 0) return 'Not measured yet';
  if (cell.medianError === null || cell.p90Error === null) {
    return `Not enough clips yet for percentages: ${cell.clipsMeasured} of the ${minimumClips} needed`;
  }
  const widest = cell.measured >= 10 ? `9 in 10 within ${share(cell.p90Error)}` : `the widest ${share(cell.p90Error)}`;
  return `typically ${share(cell.medianError)} of the body's size apart; ${widest}`;
}

export default function BodyPointAgreementSection({ studyId }: Readonly<{ studyId: string }>) {
  const [payload, setPayload] = useState<BodyPointPayload | null>(null);
  const [error, setError] = useState('');
  const [showDetail, setShowDetail] = useState(false);
  // An answer for a study no longer asked for is dropped, as on the page.
  const wanted = useRef('');

  const load = useCallback(async (id: string) => {
    setPayload(null);
    setError('');
    setShowDetail(false);
    try {
      const response = await fetch(
        `${apiBase()}/api/pilot/calibration/body-points/agreement?calibration_project_id=${encodeURIComponent(id)}`,
        { credentials: 'include', cache: 'no-store' },
      );
      const body = (await response.json().catch(() => ({}))) as Partial<BodyPointPayload>;
      if (!response.ok) throw new Error(body.error || 'The body-point figures could not be read.');
      const kinds = body.agreement?.kinds;
      if (body.agreement === undefined || (body.agreement !== null && !(kinds?.same_coach_remarked?.cells && kinds?.two_coaches?.cells))) {
        throw new Error('The body-point figures could not be read.');
      }
      if (wanted.current === id) setPayload(body as BodyPointPayload);
    } catch (readError) {
      if (wanted.current !== id) return;
      setError(readError instanceof Error ? readError.message : 'The body-point figures could not be read.');
    }
  }, []);

  useEffect(() => {
    wanted.current = studyId;
    void (async () => { await load(studyId); })();
  }, [studyId, load]);

  const agreement = payload?.agreement;

  return (
    <KioskSurface>
      <section
        className="mat-leather mt-[var(--s5)] rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.14)] p-[var(--s5)] space-y-[var(--s3)]"
        data-testid="body-points"
      >
        <h2 className="t-command" style={{ fontSize: 'var(--t-lg)' }}>Body points</h2>

        {error ? (
          <div role="alert" className="alert alert--warning">
            <span className="alert-icon" aria-hidden="true">&#9650;</span>
            <div className="alert-body">
              <p className="alert-title">Attention</p>
              <p className="alert-msg">{error}</p>
            </div>
          </div>
        ) : null}

        {!payload && !error ? <p className="t-body">Reading body points&hellip;</p> : null}

        {payload && !agreement ? (
          <p className="t-body" data-testid="no-body-points">
            This study&rsquo;s labels have no body points, so there is nothing to compare here.
          </p>
        ) : null}

        {agreement ? BLOCKS.map(({ kind, title, who, waiting }) => {
          const block = agreement.kinds[kind];
          const below = block.clipsCompared > 0 && block.clipsCompared < agreement.minimumClips;
          return (
            <div key={kind} className="mt-[var(--s4)]" data-testid={`block-${kind}`}>
              <h3 className="t-eyebrow">{title}</h3>
              <p className="t-body mt-[var(--s2)]" data-testid={`sentence-${kind}`}>{sentence(block, who, waiting)}</p>
              {below ? (
                <p className="t-body mt-[var(--s2)]" data-testid={`below-minimum-${kind}`}>
                  Not enough clips yet for percentages: {block.clipsCompared} of the {agreement.minimumClips} needed.
                </p>
              ) : null}

              {showDetail && block.clipsCompared > 0 ? (
                <div className="mt-[var(--s3)]" data-testid={`detail-${kind}`}>
                  <ul className="t-body">
                    <li>Actions matched: {block.matchedEvents}.</li>
                    <li>Middle moment read differently (contact against full extension): {block.middleReadDifferently}.</li>
                    <li>A moment marked more than {agreement.momentToleranceMs} ms apart: {block.markedAtDifferentTimes}.</li>
                    <li>A moment marked on one side only: {block.momentsOnOneSideOnly}.</li>
                  </ul>
                  <p className="t-body mt-[var(--s3)]">
                    Where both placed a point, the distance between the two marks is measured as a share of the
                    body&rsquo;s size: neck to mid-hip, or shoulder centre to mid-hip when a reading has no neck.
                  </p>
                  {SLOTS.map((slot) => {
                    const cells = block.cells.filter((cell) => cell.momentSlot === slot && cell.pointPairs > 0);
                    if (cells.length === 0) return null;
                    return (
                      <div key={slot} className="mt-[var(--s3)]">
                        <h4 className="t-eyebrow">{pointName(slot)} of the action</h4>
                        <ul className="t-body">
                          {cells.map((cell) => (
                            <li key={cell.pointCode} data-testid={`cell-${kind}-${slot}-${cell.pointCode}`}>
                              {pointName(cell.pointCode)}: {spread(cell, agreement.minimumClips)}. Placed by both{' '}
                              {cell.measured}; seen by one only {cell.visibilityDisagreements}; seen by neither{' '}
                              {cell.agreedNotVisible}; could not be measured {cell.notMeasured}.
                            </li>
                          ))}
                        </ul>
                      </div>
                    );
                  })}
                </div>
              ) : null}
            </div>
          );
        }) : null}

        {agreement && (agreement.kinds.same_coach_remarked.clipsCompared > 0 || agreement.kinds.two_coaches.clipsCompared > 0) ? (
          <button
            type="button"
            className="btn mt-[var(--s4)]"
            aria-expanded={showDetail}
            onClick={() => { setShowDetail((open) => !open); }}
          >
            {showDetail ? 'Hide body-point detail' : 'Show body-point detail'}
          </button>
        ) : null}
      </section>
    </KioskSurface>
  );
}
