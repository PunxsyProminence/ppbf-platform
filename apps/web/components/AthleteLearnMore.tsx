'use client';

import { Fragment, useCallback, useId, useRef, useState } from 'react';

import { apiBase } from '@/lib/apiBase';
import {
  ANTI_DOPING_HEADING,
  CHART_HEADING,
  CHART_UNAVAILABLE_LINE,
  LEARN_MORE_HIDE_LABEL,
  LEARN_MORE_LABEL,
  LEARN_MORE_LOADING_LINE,
  LONG_ROAD_CHART_COLUMNS,
  SECTION_UNAVAILABLE_LINE,
  TRY_AGAIN_LABEL,
  sourceLine,
} from '@/src/shared/nutritionLogLines';

import { useRereadOnReturn } from './useRereadOnReturn';

// The athlete's "Learn more" part of the Food and supplements card (NUTRI-1 PR 9, lane S2c screen; docs/current/NUTRI1_PLAN.md 4.3), over ONE read: GET
// /api/pilot/nutrition-information (the Long Road library text, #2886 and #2889). In the plan's order: the nutrition track's readings (each group's heading and source as stored, its
// text, bullet and subheading blocks word for word), then the Long Road supplement chart with the evidence note above it and all five columns with their source, then the
// anti-doping text once, with its source. SOURCE TEXT ONLY: nothing is calculated, compared, judged or stored, no athlete data is in the request or the response, and the part
// adds no warning or disclaimer of its own. Collapsed by default behind a "Learn more" button (aria-expanded); the read happens only when it is first opened. Each part fails
// on its own with one line (the chart with its own), never a reason code.

interface ReadingBlock { readonly kind: 'text' | 'bullet' | 'subheading'; readonly text: string }
interface ReadingSection { readonly heading: string; readonly source: string; readonly blocks: readonly ReadingBlock[] }
interface ChartTable { readonly columns: readonly string[]; readonly source: string; readonly rows: ReadonlyArray<readonly string[]> }
interface TextPart { readonly lines: readonly string[]; readonly source: string }

type Part<T> = { readonly ok: true; readonly value: T } | { readonly ok: false };
interface Info {
  readonly readings: Part<readonly ReadingSection[]>;
  readonly chart: Part<ChartTable>;
  readonly evidence: Part<TextPart>;
  readonly antiDoping: Part<TextPart>;
}
type ReadState = { readonly state: 'loading' } | { readonly state: 'failed' } | { readonly state: 'ready'; readonly info: Info };

const NO: Part<never> = { ok: false };
const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const isStrings = (value: unknown): value is string[] => Array.isArray(value) && value.every((item) => typeof item === 'string');
const CELLS = ['supplement', 'evidence', 'boxing_relevance', 'dosing', 'practical_notes'] as const;

function readingsOf(value: unknown): Part<readonly ReadingSection[]> {
  if (!isRecord(value) || value.available !== true || !Array.isArray(value.sections)) return NO;
  const sections: ReadingSection[] = [];
  for (const section of value.sections) {
    if (!isRecord(section) || typeof section.heading !== 'string' || typeof section.source !== 'string' || !Array.isArray(section.blocks)) return NO;
    const blocks: ReadingBlock[] = [];
    for (const block of section.blocks) {
      if (!isRecord(block) || typeof block.text !== 'string' || (block.kind !== 'text' && block.kind !== 'bullet' && block.kind !== 'subheading')) return NO;
      blocks.push({ kind: block.kind, text: block.text });
    }
    sections.push({ heading: section.heading, source: section.source, blocks });
  }
  return sections.length > 0 ? { ok: true, value: sections } : NO;
}

function chartOf(value: unknown): Part<ChartTable> {
  if (!isRecord(value) || value.available !== true || !isStrings(value.columns) || value.columns.length !== CELLS.length || !value.columns.every((heading, i) => heading === LONG_ROAD_CHART_COLUMNS[i]) || typeof value.source !== 'string' || !Array.isArray(value.rows)) return NO;
  const rows: string[][] = [];
  for (const row of value.rows) {
    if (!isRecord(row)) return NO;
    const cells = CELLS.map((key) => row[key]);
    if (!cells.every((cell): cell is string => typeof cell === 'string')) return NO;
    rows.push(cells);
  }
  return rows.length > 0 ? { ok: true, value: { columns: value.columns, source: value.source, rows } } : NO;
}

function textOf(value: unknown): Part<TextPart> {
  if (!isRecord(value) || value.available !== true || !isStrings(value.lines) || typeof value.source !== 'string' || value.lines.length === 0) return NO;
  return { ok: true, value: { lines: value.lines, source: value.source } };
}

function infoOf(payload: unknown): Info | null {
  if (!isRecord(payload)) return null;
  return {
    readings: readingsOf(payload.nutrition_readings),
    chart: chartOf(payload.supplement_table),
    evidence: textOf(payload.evidence_note),
    antiDoping: textOf(payload.anti_doping),
  };
}

const BODY = { fontSize: 'var(--t-md)' } as const;

function Readings({ sections }: { sections: readonly ReadingSection[] }) {
  return (
    <div className="space-y-[var(--s4)]" data-testid="learn-more-readings">
      {sections.map((section, at) => {
        // Consecutive bullets are one list; everything else is its own line, in the stored order.
        const parts: Array<{ bullets: string[] } | ReadingBlock> = [];
        for (const block of section.blocks) {
          const last = parts[parts.length - 1];
          if (block.kind === 'bullet' && last && 'bullets' in last) last.bullets.push(block.text);
          else if (block.kind === 'bullet') parts.push({ bullets: [block.text] });
          else parts.push(block);
        }
        return (
          <div key={`${at}-${section.heading}`} className="space-y-[var(--s2)]">
            <h5 className="t-label">{section.heading}</h5>
            {parts.map((part, i) => (
              'bullets' in part
                ? <ul key={i} className="list-disc space-y-[var(--s1)] pl-[var(--s5)]">{part.bullets.map((text, j) => <li key={j} className="t-data" style={BODY}>{text}</li>)}</ul>
                : part.kind === 'subheading'
                  ? <h6 key={i} className="t-label">{part.text}</h6>
                  : <p key={i} className="t-data" style={BODY}>{part.text}</p>
            ))}
            <p className="t-data" style={{ fontSize: 'var(--t-md)', color: 'var(--bone-400)' }}>{sourceLine(section.source)}</p>
          </div>
        );
      })}
    </div>
  );
}

function Chart({ info }: { info: Info }) {
  return (
    <div className="space-y-[var(--s3)]" data-testid="learn-more-chart">
      <h5 className="t-label">{CHART_HEADING}</h5>
      {info.evidence.ok
        ? info.evidence.value.lines.map((line, i) => <p key={i} className="t-data" style={BODY}>{line}</p>)
        : <p className="t-data" style={BODY}>{SECTION_UNAVAILABLE_LINE}</p>}
      {info.chart.ok ? (
        <Fragment>
          <ul className="space-y-[var(--s4)]">
            {info.chart.value.rows.map((cells, at) => (
              <li key={`${at}-${cells[0]}`} className="space-y-[var(--s1)]" data-testid="chart-row">
                {cells.map((cell, i) => <p key={i} className="t-data" style={BODY}>{info.chart.ok ? info.chart.value.columns[i] : ''}: {cell}</p>)}
              </li>
            ))}
          </ul>
          <p className="t-data" style={{ fontSize: 'var(--t-md)', color: 'var(--bone-400)' }}>{sourceLine(info.chart.value.source)}</p>
        </Fragment>
      ) : <p className="t-data" style={BODY}>{CHART_UNAVAILABLE_LINE}</p>}
    </div>
  );
}

function LearnMoreBody() {
  const [read, setRead] = useState<ReadState>({ state: 'loading' });
  const newest = useRef(0);
  const loadedOnce = useRef(false);

  const readAgain = useCallback(async (signal: AbortSignal) => {
    const mine = ++newest.current;
    const fail = () => {
      if (!signal.aborted && mine === newest.current && !loadedOnce.current) setRead({ state: 'failed' });
    };
    try {
      const response = await fetch(`${apiBase()}/api/pilot/nutrition-information`, { method: 'GET', credentials: 'include', signal });
      if (signal.aborted || mine !== newest.current) return;
      if (!response?.ok) return fail();
      const info = infoOf(await response.json());
      if (signal.aborted || mine !== newest.current) return;
      if (!info) return fail();
      loadedOnce.current = true;
      setRead({ state: 'ready', info });
    } catch {
      fail();
    }
  }, []);
  const readNow = useRereadOnReturn(readAgain);

  if (read.state === 'loading') return <p className="t-data" role="status" style={BODY}>{LEARN_MORE_LOADING_LINE}</p>;
  if (read.state === 'failed') {
    return (
      <div className="space-y-[var(--s3)]">
        <p className="t-data" role="status" style={BODY}>{SECTION_UNAVAILABLE_LINE}</p>
        <button type="button" className="btn btn--kiosk" aria-label={`${TRY_AGAIN_LABEL}: ${LEARN_MORE_LABEL}`} onClick={() => { setRead({ state: 'loading' }); readNow(); }}>
          {TRY_AGAIN_LABEL}
        </button>
      </div>
    );
  }
  const { info } = read;
  return (
    <div className="space-y-[var(--s5)]" data-testid="learn-more-body">
      {info.readings.ok ? <Readings sections={info.readings.value} /> : <p className="t-data" style={BODY}>{SECTION_UNAVAILABLE_LINE}</p>}
      <Chart info={info} />
      <div className="space-y-[var(--s2)]" data-testid="learn-more-anti-doping">
        <h5 className="t-label">{ANTI_DOPING_HEADING}</h5>
        {info.antiDoping.ok ? (
          <Fragment>
            {info.antiDoping.value.lines.map((line, i) => <p key={i} className="t-data" style={BODY}>{line}</p>)}
            <p className="t-data" style={{ fontSize: 'var(--t-md)', color: 'var(--bone-400)' }}>{sourceLine(info.antiDoping.value.source)}</p>
          </Fragment>
        ) : <p className="t-data" style={BODY}>{SECTION_UNAVAILABLE_LINE}</p>}
      </div>
    </div>
  );
}

export default function AthleteLearnMore() {
  const [open, setOpen] = useState(false);
  const bodyId = useId();
  return (
    <div className="space-y-[var(--s4)]" data-testid="learn-more-part">
      <button type="button" className="btn btn--kiosk btn--ghost" aria-expanded={open} aria-controls={open ? bodyId : undefined} onClick={() => setOpen((shown) => !shown)}>
        {open ? LEARN_MORE_HIDE_LABEL : LEARN_MORE_LABEL}
      </button>
      {/* The id is on the wrapper, so aria-controls points at something that exists in every state (loading, failed, ready). */}
      {open ? <div id={bodyId}><LearnMoreBody /></div> : null}
    </div>
  );
}
