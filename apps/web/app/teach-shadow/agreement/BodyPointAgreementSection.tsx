"use client";

import { useCallback, useEffect, useRef, useState } from 'react';
import KioskSurface from '@/components/KioskSurface';
import { apiBase } from '@/lib/apiBase';

import { Laid, useBench } from '../bench';
import s from '../TapeBench.module.css';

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
 * distance is measured, not counted as a disagreement, so the sentence never
 * claims there was none: it says the distances are in the detail.
 *
 * NOTHING MEASURED READS "Not measured yet", NEVER 0 AND NEVER A CLEAN PASS:
 * no clip compared, no action matched and no point measured each say so.
 * Below the clip minimum, counts only, in the page's own words ("Not enough
 * clips yet for percentages: N of the M needed"). The route withholds the
 * figures; this never fills one in.
 *
 * PER POINT AND MOMENT, never per coach or boxer: the route sends nothing that
 * could name either, and this shows only what it sends.
 *
 * FLOOR SIZES. The section sits on the kiosk surface (KioskSurface.tsx), so
 * its text is at least 19.1 px and its button at least 55 px.
 *
 * Wire shapes are declared here, not imported: the calibration modules would
 * pull the Postgres driver into the browser bundle. Every field is checked
 * before anything renders (readAgreement).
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

interface Agreement {
  minimumClips: number;
  momentToleranceMs: number;
  kinds: { same_coach_remarked: ForKind; two_coaches: ForKind };
}

/** What was read. A null agreement is a study whose labels have no body points. */
interface BodyPointPayload {
  agreement: Agreement | null;
}

const UNREADABLE = 'The body-point figures could not be read.';

const KIND_COUNTS = [
  'clipsCompared',
  'readingPairs',
  'matchedEvents',
  'middleReadDifferently',
  'markedAtDifferentTimes',
  'momentsOnOneSideOnly',
] as const;

const CELL_COUNTS = [
  'pointPairs',
  'measured',
  'clipsMeasured',
  'agreedNotVisible',
  'visibilityDisagreements',
  'notMeasured',
] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasNumbers(record: Record<string, unknown>, fields: readonly string[]): boolean {
  return fields.every((field) => typeof record[field] === 'number');
}

function isFigure(value: unknown): boolean {
  return value === null || typeof value === 'number';
}

function isCell(value: unknown): boolean {
  return isRecord(value)
    && typeof value.momentSlot === 'string'
    && typeof value.pointCode === 'string'
    && hasNumbers(value, CELL_COUNTS)
    && isFigure(value.medianError)
    && isFigure(value.p90Error);
}

function isKind(value: unknown): boolean {
  return isRecord(value) && hasNumbers(value, KIND_COUNTS) && Array.isArray(value.cells) && value.cells.every(isCell);
}

/** The agreement in the shape route.ts's toWire sends it; null for a study
 * with no body points; undefined when any part is not that shape, so
 * half-formed figures are an error, never a crash or "undefined" on screen. */
function readAgreement(body: unknown): Agreement | null | undefined {
  if (!isRecord(body)) return undefined;
  const { agreement } = body;
  if (agreement === null) return null;
  if (!isRecord(agreement) || !hasNumbers(agreement, ['minimumClips', 'momentToleranceMs']) || !isRecord(agreement.kinds)) {
    return undefined;
  }
  return isKind(agreement.kinds.same_coach_remarked) && isKind(agreement.kinds.two_coaches)
    ? (agreement as unknown as Agreement)
    : undefined;
}

/* The waiting sentences say what loadBodyPointAgreement (bodyPoints.ts) needs
 * before it reads a clip: every reading on it submitted, at every pass; both
 * readings stamped with the study's own vocabulary version (0.4 and 0.5 share
 * their body points, so "the same body points" would not be enough); and for
 * two coaches, the QA report's own pair (choosePair, qaReportLoader.ts),
 * which with more than two first passes needs a pair settled after the last
 * submission. */
const BLOCKS = [
  {
    kind: 'same_coach_remarked',
    title: 'Same coach, re-marked',
    who: 'The two passes',
    waiting: 'A clip is compared once a coach has re-marked it without looking, both passes under this study’s version of the vocabulary, and nothing on it is still being labelled.',
  },
  {
    kind: 'two_coaches',
    title: 'Two coaches',
    who: 'The two coaches',
    waiting: 'A clip is compared once two coaches have both finished labelling it under this study’s version of the vocabulary, nothing on it is still being labelled, and, where more than two coaches labelled it, the two to compare have been chosen.',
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

/** The distances the detail gives for a cell, or null when it gives none:
 * nothing measured, or the route withheld them below the clip minimum. */
function figures(cell: Cell): { median: number; p90: number } | null {
  return cell.measured > 0 && cell.medianError !== null && cell.p90Error !== null
    ? { median: cell.medianError, p90: cell.p90Error }
    : null;
}

function sentence(block: ForKind, who: string, waiting: string): string {
  if (block.clipsCompared === 0) return `Not measured yet. ${waiting}`;
  const compared = `${clips(block.clipsCompared)} compared.`;
  // Every kind is counted on a matched action (bodyPointAgreement.ts), so with
  // none matched no moment and no point was looked at.
  if (block.matchedEvents === 0) return `${compared} Not measured yet: no action was matched between the two readings.`;
  const kinds = kindsFound(block);
  if (kinds.length === 0 && !block.cells.some((cell) => cell.measured > 0)) {
    return `${compared} Not measured yet: no body point could be measured on them.`;
  }
  // Never "they agreed", and never "no disagreements" unqualified: how far
  // apart two placed marks were is not one of the kinds named here.
  const found = kinds.length === 0
    ? 'No disagreements were recorded on which moments were marked or which points could be seen.'
    : `${who} differed on: ${kinds.join(', ')}.`;
  return block.cells.some((cell) => figures(cell) !== null)
    ? `${compared} ${found} How far apart the placed points were is in the detail.`
    : `${compared} ${found}`;
}

function pointName(code: string): string {
  const words = code.replace(/_/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** A share of the body's size. A distance above 0 never prints as 0%. */
function share(value: number): string {
  const tenths = Math.round(value * 1000) / 10;
  return value > 0 && tenths === 0 ? 'under 0.1%' : `${tenths}%`;
}

/** How far apart two marks of one point were. Below ten values the 90th
 * percentile is the largest value (bodyPointAgreement.ts), so it is called
 * that rather than "9 in 10". */
function spread(cell: Cell, minimumClips: number): string {
  if (cell.measured === 0) return 'Not measured yet';
  const shown = figures(cell);
  if (!shown) return `Not enough clips yet for percentages: ${cell.clipsMeasured} of the ${minimumClips} needed`;
  const widest = cell.measured >= 10 ? `9 in 10 within ${share(shown.p90)}` : `the widest ${share(shown.p90)}`;
  return `typically ${share(shown.median)} of the body's size apart; ${widest}`;
}

/** A cell's counts. "Measured" needs both marks placed AND a shared frame size
 * and a body size on both readings (bodyPointAgreement.ts), so it is not
 * called "placed by both". A cell with nothing measured already reads "Not
 * measured yet", so it shows no "Measured 0". */
function counts(cell: Cell): string {
  const seen = `by one only ${cell.visibilityDisagreements}; seen by neither ${cell.agreedNotVisible}; could not be measured ${cell.notMeasured}.`;
  return cell.measured > 0 ? `Measured ${cell.measured}; seen ${seen}` : `Seen ${seen}`;
}

export default function BodyPointAgreementSection({ studyId }: Readonly<{ studyId: string }>) {
  const { newLook, lay, sized } = useBench('labelAgreement');
  const [payload, setPayload] = useState<BodyPointPayload | null>(null);
  const [error, setError] = useState('');
  const [showDetail, setShowDetail] = useState(false);
  // Each request takes the next number, and only the latest may write. So an
  // answer to an earlier request is dropped, even for the same study asked for
  // again (A, then B, then A): checking the study id alone let it through.
  const latest = useRef(0);

  const load = useCallback(async (id: string) => {
    latest.current += 1;
    const request = latest.current;
    setPayload(null);
    setError('');
    setShowDetail(false);
    try {
      const response = await fetch(
        `${apiBase()}/api/pilot/calibration/body-points/agreement?calibration_project_id=${encodeURIComponent(id)}`,
        { credentials: 'include', cache: 'no-store' },
      );
      const body: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        const refusal = isRecord(body) && typeof body.error === 'string' ? body.error : '';
        throw new Error(refusal || UNREADABLE);
      }
      const agreement = readAgreement(body);
      if (agreement === undefined) throw new Error(UNREADABLE);
      if (latest.current === request) setPayload({ agreement });
    } catch (readError) {
      if (latest.current !== request) return;
      setError(readError instanceof Error ? readError.message : UNREADABLE);
    }
  }, []);

  useEffect(() => {
    void (async () => { await load(studyId); })();
  }, [studyId, load]);

  const agreement = payload?.agreement;

  return (
    <KioskSurface>
      <section
        {...lay('mat-leather mt-[var(--s5)] rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.14)] p-[var(--s5)] space-y-[var(--s3)]', s.edge)}
        data-testid="body-points"
      >
        <Laid on={newLook} className={s.band} paper>
          <h2 {...lay('t-command', s.name)} style={sized('var(--t-lg)')}>Body points</h2>
        </Laid>

        {error ? (
          <div role="alert" {...lay('alert alert--warning', `alert alert--warning ${s.alarm}`)}>
            <span className="alert-icon" aria-hidden="true">&#9650;</span>
            <div className="alert-body">
              <p className="alert-title">Attention</p>
              <p className="alert-msg">{error}</p>
            </div>
          </div>
        ) : null}

        {!payload && !error ? <p {...lay('t-body', s.scrap, true)}>Reading body points&hellip;</p> : null}

        {payload && !agreement ? (
          <p {...lay('t-body', s.scrap, true)} data-testid="no-body-points">
            This study&rsquo;s labels have no body points, so there is nothing to compare here.
          </p>
        ) : null}

        {agreement ? <Laid on={newLook} className={s.pair}>{BLOCKS.map(({ kind, title, who, waiting }) => {
          const block = agreement.kinds[kind];
          const below = block.clipsCompared > 0 && block.clipsCompared < agreement.minimumClips;
          // On the bench a block with nothing measured, or too few clips, is bare board with a broken edge: it can
          // never be taken for one that came out well.
          const thin = below || !block.cells.some((cell) => figures(cell) !== null);
          return (
            <div key={kind} {...lay('mt-[var(--s4)]', thin ? `${s.sheet} ${s.thin}` : s.sheet, true)} data-testid={`block-${kind}`}>
              <h3 {...lay('t-eyebrow', s.name)}>{title}</h3>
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
                    <li>
                      Middle moment read differently (contact against full extension, or against furthest point
                      for a defense): {block.middleReadDifferently}.
                    </li>
                    <li>A moment marked more than {agreement.momentToleranceMs} ms apart: {block.markedAtDifferentTimes}.</li>
                    <li>A moment marked on one side only: {block.momentsOnOneSideOnly}.</li>
                  </ul>
                  <p className="t-body mt-[var(--s3)]">
                    Where both placed a point, the distance between the two marks is measured as a share of the
                    body&rsquo;s size: neck to mid-hip, or shoulder centre to mid-hip when a reading has no neck.
                  </p>
                  {SLOTS.map((slot) => {
                    const cells = block.cells.filter((cell) => cell.momentSlot === slot && cell.pointPairs > 0);
                    return (
                      <div key={slot} {...lay('mt-[var(--s3)]', s.slot)} data-testid={`slot-${kind}-${slot}`}>
                        <h4 className="t-eyebrow">{pointName(slot)} of the action</h4>
                        {cells.length === 0 ? (
                          <p className="t-body">Not measured yet.</p>
                        ) : (
                          <ul className="t-body">
                            {cells.map((cell) => (
                              <li key={cell.pointCode} data-testid={`cell-${kind}-${slot}-${cell.pointCode}`}>
                                {pointName(cell.pointCode)}: {spread(cell, agreement.minimumClips)}. {counts(cell)}
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    );
                  })}
                </div>
              ) : null}
            </div>
          );
        })}</Laid> : null}

        {agreement && (agreement.kinds.same_coach_remarked.clipsCompared > 0 || agreement.kinds.two_coaches.clipsCompared > 0) ? (
          <button
            type="button"
            {...lay('btn mt-[var(--s4)]', `btn ${s.alone}`)}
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
