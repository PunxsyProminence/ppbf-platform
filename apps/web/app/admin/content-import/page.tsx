"use client";

import { type RefObject, useEffect, useRef, useState } from 'react';

import RefusalStamp from '@/components/RefusalStamp';
import RoleSessionGate from '@/components/RoleSessionGate';
import { apiBase } from '@/lib/apiBase';
import { notUtf8Message, readUtf8 } from '@/src/server/pilot/contentImport/encoding';
import type { PlanUnitView, PlanView } from '@/src/server/pilot/contentImport/upload';
import BackHome from '@/components/BackHome';
import { useRoomLook } from '@/components/look/roomLook';

import s from './Crate.module.css';

/**
 * The screen over POST /api/pilot/admin/content-import (IMP-12; R1 "for
 * future work it will be 2"): the gym's reference content from CSV files,
 * through the same core the seed workflow runs.
 *
 * One rule shapes it, the roster screen's rule (app/admin/import/page.tsx):
 * you see exactly what will happen before anything happens. Choosing files
 * and pressing Check produces a plan -- new, new version, unchanged, absent,
 * blocking findings, warnings -- and nothing is written. Apply sends the plan's
 * hash back, so what is applied is what was shown; if the gym's content moved
 * in between, the server refuses and the screen says to check again.
 *
 * APPLY IS OFF WHILE ANYTHING BLOCKS. A blocking finding is something the
 * database would refuse or that would load wrong (validate.ts), so there is
 * nothing to apply until the files are fixed and checked again. Warnings
 * never block.
 *
 * The gate is 'admin' only, the client spelling of organization_admin and
 * admin, which is exactly the route's requireRole list; a coach and the
 * platform owner are refused there. The organization is never sent from here:
 * the route takes it from the session.
 *
 * Files are read in the browser as text. Only .csv files are read; anything
 * else is sent by name alone, so the core can refuse a video or a photo
 * (validate.ts 'media_file') without its bytes ever leaving the device.
 */

interface ChosenFile {
  readonly name: string;
  readonly text: string;
  readonly bytes: number;
}

interface WrittenDataset {
  inserted?: string[];
  updated?: string[];
  ledgerRows?: number;
  /** Per kind of record (datasets/index.ts DatasetWriteResult.counts); absent from an older answer. */
  counts?: Record<string, number>;
}

/** The names the page gives each kind of record an import writes. */
const KIND_LABELS: Record<string, string> = {
  drills_added: 'drills added',
  drills_revised: 'drills revised',
  label_sets: 'label sets',
  stage_links_added: 'stage links added',
  stage_links_ended: 'stage links ended',
};

function writtenSummary(written: WrittenDataset): string {
  const counts = written.counts ?? {};
  const kinds = Object.entries(counts).filter(([, count]) => count > 0);
  // Datasets that count only their label and stage-link rows still have their own
  // records in inserted / updated: show those as added / revised. A dataset that
  // counts its drills is shown by those counts alone (a revised drill once).
  const own = (rows?: string[]) => (rows ?? []).filter((row) => !row.startsWith('labels ') && !row.startsWith('stage link ')).length;
  const countsOwn = 'drills_added' in counts || 'drills_revised' in counts;
  const rest = countsOwn ? [] : [`${own(written.inserted)} added`, `${own(written.updated)} revised`];
  const parts = kinds.length > 0
    ? [...rest, ...kinds.map(([kind, count]) => `${count} ${KIND_LABELS[kind] ?? kind.replace(/_/g, ' ')}`)]
    : [`${written.inserted?.length ?? 0} added`, `${written.updated?.length ?? 0} revised`];
  return [...parts, `${written.ledgerRows ?? 0} history rows`].join(', ');
}

type Result =
  | { readonly kind: 'refused'; readonly during: 'check' | 'apply'; readonly httpStatus: number; readonly message: string }
  | { readonly kind: 'unknown'; readonly during: 'check' | 'apply' }
  | {
    readonly kind: 'applied';
    readonly importId: string | null;
    readonly auditId: string | null;
    readonly written: Record<string, WrittenDataset>;
    readonly auditMirror: string;
  };

/** A file name as the route keys it (upload.ts: trimmed, backslashes as /), so a rewrite finds its chosen file. */
function routeName(name: string): string {
  return name.trim().replace(/\\/g, '/');
}

/** Each new:<short-name> an import wrote and the id it now has, and the chosen files rewritten with them (27A-F6). */
interface HandBack {
  readonly minted: readonly MintedId[];
  readonly rewrittenFiles: readonly { readonly name: string; readonly text: string }[];
}

interface MintedId {
  readonly kind: string;
  readonly from: string;
  readonly to: string;
}

type PromptState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly text: string; readonly copied: boolean; readonly stale?: boolean }
  | { readonly kind: 'refused'; readonly httpStatus: number; readonly message: string }
  | { readonly kind: 'unreachable' };

const DATASET_LABEL: Record<string, string> = {
  disciplines: 'Disciplines',
  'competence-levels': 'Competence levels',
  'cohort-definitions': 'Cohorts',
  'drill-library': 'Drill library',
  'universal-stop-rules': 'Universal stop rules',
  'workout-templates': 'Workout templates',
  'session-scripts': 'Session plans',
  'transfer-claims': 'Transfer claims',
  'assessment-catalog': 'Assessment catalog',
};

/* Law 3 (docs/FRONTEND_STYLE_CONTRACT.md:43-45): every state is a .badge
   carrying one of the contract's four glyphs and an uppercase label, never
   colour alone. ✓ goes in or is already in, ◉ is worth a look (the warnings'
   mark below), ✕ cannot be loaded. None of these is a safety state or a
   queue outcome, so each takes the administrative rung, .badge--filed
   (design-system/legacy/ppbf-leather-brass.css:818-821), and nothing is
   painted (Law 2). */
const OUTCOME_MARK: Record<PlanUnitView['outcome'], { glyph: '✓' | '◉' | '✕'; label: string }> = {
  new: { glyph: '✓', label: 'NEW' },
  new_version: { glyph: '✓', label: 'NEW VERSION' },
  unchanged: { glyph: '✓', label: 'UNCHANGED' },
  absent: { glyph: '◉', label: 'ABSENT' },
  reject: { glyph: '✕', label: 'REJECT' },
  // A coach edited it in the app, so the files' version is not loaded (lane
  // IG). ◉: worth a look; it does not stop the rest, unlike ✕.
  held: { glyph: '◉', label: 'KEPT' },
};

/* A retirement is a new_version in the plan's counts, but it is not a revision:
   the files leave the item out and it is kept, marked inactive (the CLI prints
   the same). ◉, the mark of ABSENT: it leaves use, it does not go in. */
const RETIRE_MARK = { glyph: '◉', label: 'RETIRE' } as const;

/* Held only because it depends on an item a coach edited in the app (a step
   linking a held drill it would not fit, a track naming a held template that was
   never loaded; lane IG). Nobody edited this item, so it is not KEPT; it may
   not exist yet at all. */
const HELD_DRILL_MARK = { glyph: '◉', label: 'NOT LOADED' } as const;

function OutcomeBadge({ outcome, retires, heldBy }: {
  readonly outcome: PlanUnitView['outcome'];
  readonly retires?: true;
  readonly heldBy?: PlanUnitView['held_by'];
}) {
  const mark = retires ? RETIRE_MARK : heldBy === 'held_dependency' ? HELD_DRILL_MARK : OUTCOME_MARK[outcome];
  return (
    <span className="badge badge--filed">
      <i aria-hidden="true">{mark.glyph}</i>
      {mark.label}
    </span>
  );
}

function datasetLabel(name: string): string {
  return DATASET_LABEL[name] ?? name;
}

/** RefusalStamp appends `detail` and its own full stop (data-deletion/page.tsx, same helper). */
function trimTrailingPeriod(message: string): string {
  return message.endsWith('.') ? message.slice(0, -1) : message;
}

/* FileReader rather than File.text(): the same answer in every browser the
   gym has, and in the test DOM, which has no File.text(). Bytes, not readAsText,
   so a file that is not UTF-8 is seen and refused rather than loaded with "\uFFFD" (34A-F1). */
function readBytes(file: File): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result instanceof ArrayBuffer ? new Uint8Array(reader.result) : new Uint8Array());
    reader.onerror = () => reject(reader.error ?? new Error('unreadable'));
    reader.readAsArrayBuffer(file);
  });
}

function isCsv(name: string): boolean {
  return name.toLowerCase().endsWith('.csv');
}

function kilobytes(bytes: number): string {
  // Intl, not toLocaleString: gymTimeDrift.test.ts bans toLocale*String outside gymTime.ts.
  return `${new Intl.NumberFormat('en-US').format(Math.max(1, Math.round(bytes / 1024)))} KB`;
}

function where(finding: PlanView['blocking'][number]): string {
  const at = finding.line ? `${finding.file}:${finding.line}` : finding.file;
  return `${at}${finding.column ? ` ${finding.column}` : ''}${finding.key ? ` (${finding.key})` : ''}`;
}

function unitName(unit: PlanUnitView): string {
  const id = unit.package_key ? `${unit.key} (${unit.package_key})` : unit.key;
  return unit.label ? `${unit.label} · ${id}` : id;
}

async function errorText(response: Response): Promise<string> {
  const payload = (await response.json().catch(() => null)) as { error?: unknown } | null;
  return typeof payload?.error === 'string' && payload.error.trim() ? payload.error : `HTTP ${response.status}`;
}

function Change({ change, kind }: { readonly change: NonNullable<PlanUnitView['changes']>[number]; readonly kind: 'added' | 'removed' | 'changed' }) {
  const value = (text: string) => (text === '' ? <span className="t-muted">(blank)</span> : <span className="whitespace-pre-wrap">{text}</span>);
  return (
    <li className="break-words">
      <span className="t-data">{change.field}</span>:{' '}
      {kind === 'added' ? value(change.after) : kind === 'removed' ? value(change.before) : <>{value(change.before)} → {value(change.after)}</>}
    </li>
  );
}

/** What a revision changes (27A-F1). Drills and workout templates say; every other kind says only that it changed. */
function Changes({ unit }: { readonly unit: PlanUnitView }) {
  if (unit.outcome !== 'new_version' || unit.retires) return null;
  const fields = unit.changes ?? [];
  const rows = unit.row_changes ?? [];
  if (fields.length === 0 && rows.length === 0) return <span className="block t-muted">changed (details not shown)</span>;
  return (
    <ul className="t-body space-y-[var(--s1)] pl-[var(--s4)]" aria-label={`Changes to ${unitName(unit)}`}>
      {fields.map((change) => <Change key={change.field} change={change} kind="changed" />)}
      {rows.map((row, index) => (
        <li key={`${row.row}-${row.change}-${index}`}>
          {row.row}: {row.change}
          <ul className="space-y-[var(--s1)] pl-[var(--s4)]">
            {row.fields.map((change) => <Change key={change.field} change={change} kind={row.change} />)}
          </ul>
        </li>
      ))}
    </ul>
  );
}

function UnitList({ units, title, note }: { readonly units: PlanUnitView[]; readonly title: string; readonly note?: string }) {
  if (units.length === 0) return null;
  return (
    <section className="space-y-[var(--s2)]">
      <h3 className="t-command" style={{ fontSize: 'var(--t-md)' }}>{title} ({units.length})</h3>
      {note ? <p className="t-muted">{note}</p> : null}
      <ul className="t-body space-y-[var(--s2)]">
        {units.map((unit) => (
          <li key={`${unit.dataset}-${unit.key}`} className="border-l-2 border-[color:var(--brass-700)] pl-[var(--s3)]">
            <OutcomeBadge outcome={unit.outcome} retires={unit.retires} heldBy={unit.held_by} />{' '}
            {datasetLabel(unit.dataset)}: {unitName(unit)}
            {unit.retires ? ' ' : null}
            {unit.retires ? <span className="t-muted">left out of the file; kept, marked inactive</span> : null}
            {unit.outcome === 'new_version' && unit.from_version !== undefined && unit.to_version !== undefined
              ? <span className="t-data"> (history v{unit.from_version} → v{unit.to_version})</span>
              : null}
            {unit.reasons?.length ? <span className="block t-muted">{unit.reasons.join(' · ')}</span> : null}
            <Changes unit={unit} />
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * After an import that added new items (27A-F6): the id each new:<short-name>
 * now has, and the chosen files with those ids written in, to keep and to
 * check again -- the same files with new: would be refused, because the gym
 * now holds those items (validate.ts minted_id_exists).
 */
function NewIds({ minted, rewrittenFiles, inUse, onUse }: {
  readonly minted: readonly MintedId[];
  readonly rewrittenFiles: readonly { readonly name: string; readonly text: string }[];
  readonly inUse: boolean;
  readonly onUse: () => void;
}) {
  return (
    <section className="space-y-[var(--s2)]" aria-label="New ids">
      <p className="t-body">New ids: each new item now has its own id. Use it in place of the new: name from now on.</p>
      <ul className="t-body space-y-[var(--s1)]">
        {minted.map((entry) => (
          <li key={`${entry.kind}-${entry.from}`}>
            <span className="t-data">{entry.from}</span> → <span className="t-data">{entry.to}</span>
          </li>
        ))}
      </ul>
      {rewrittenFiles.length > 0 ? (
        <>
          <p className="t-body">
            Your files with these ids written in. Keep these: the same files with new: would be refused if checked again, because the gym now holds those items.
          </p>
          <ul className="t-body space-y-[var(--s1)]">
            {rewrittenFiles.map((rewrite) => (
              <li key={rewrite.name}>
                <a
                  className="t-data underline"
                  download={rewrite.name.split('/').pop()}
                  href={`data:text/csv;charset=utf-8,${encodeURIComponent(rewrite.text)}`}
                >
                  Download {rewrite.name}
                </a>
              </li>
            ))}
          </ul>
          {inUse ? (
            <p className="t-muted">The files above in &ldquo;Chosen files&rdquo; now carry these ids; Check them again to see every item unchanged.</p>
          ) : (
            <button type="button" onClick={onUse} className="btn btn--kiosk">
              Use these files here
            </button>
          )}
        </>
      ) : null}
    </section>
  );
}

function ContentImportScreen() {
  const [files, setFiles] = useState<ChosenFile[]>([]);
  const [reading, setReading] = useState(false);
  const [busy, setBusy] = useState<'check' | 'apply' | null>(null);
  const [plan, setPlan] = useState<PlanView | null>(null);
  const [applied, setApplied] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  // Kept apart from `result`, which a Check clears: a Check pressed after an
  // Apply (to see it went through) must not lose the new ids and files. Only
  // choosing new files, or another import, replaces it.
  const [handBack, setHandBack] = useState<HandBack | null>(null);
  const [prompt, setPrompt] = useState<PromptState>({ kind: 'idle' });
  /** Bumped when an apply may have changed the catalog; a prompt fetched before that is stale. */
  const promptEpoch = useRef(0);
  // In the new look this is a crate being unpacked and checked against its packing list (Crate.module.css): the same
  // words, controls and requests. The parts above draw themselves the same in both; the sheet finds them by where they stand.
  const newLook = useRoomLook('contentImport') === 'new';
  const hang = (old: string, made?: string, paper = false) =>
    newLook ? { className: made, ...(paper ? { 'data-paper': true } : {}) } : { className: old };
  const title = newLook ? {} : { className: 't-command', style: { fontSize: 'var(--t-lg)' } };

  // What the server said is brought into sight: a refused Apply takes a long plan away and answers up on the crate.
  const intoSight = (one: HTMLElement) => { window.requestAnimationFrame(() => one.scrollIntoView?.({ block: 'nearest' })); };
  const answer = useRef<HTMLElement>(null);
  const planTitle = useRef<HTMLHeadingElement>(null);
  const promptSaid = useRef<HTMLElement>(null);
  useEffect(() => {
    // A Check pressed after an Apply leaves "What was loaded" on the page until its answer is in: that is not news.
    if (!newLook || (applied && !result)) return;
    (answer.current ?? planTitle.current)?.scrollIntoView?.({ block: 'nearest' });
  }, [newLook, result, plan, applied]);
  useEffect(() => {
    if (newLook && !(prompt.kind === 'ready' && prompt.stale)) promptSaid.current?.scrollIntoView?.({ block: 'nearest' });
  }, [newLook, prompt]);

  async function choose(chosen: File[]) {
    // A new choice is a new package: the old plan describes files that are
    // no longer the ones on screen, so it goes, and Apply with it.
    setPlan(null);
    setApplied(false);
    setResult(null);
    setHandBack(null);
    setReading(true);
    try {
      const read = await Promise.all(chosen.map(async (file) => {
        if (!isCsv(file.name)) return { name: file.name, text: '', bytes: file.size, notUtf8: null };
        const { text, badLines } = readUtf8(await readBytes(file));
        return { name: file.name, text, bytes: file.size, notUtf8: badLines.length > 0 ? notUtf8Message(file.name, badLines) : null };
      }));
      const refused = read.filter((file) => file.notUtf8 !== null);
      if (refused.length > 0) {
        // Before anything is checked or written: the whole choice goes, so a half-loaded package cannot be sent.
        setFiles([]);
        setResult({ kind: 'refused', during: 'check', httpStatus: 400, message: refused.map((file) => file.notUtf8).join(' ') });
        return;
      }
      setFiles(read.map(({ name, text, bytes }) => ({ name, text, bytes })));
    } catch {
      setFiles([]);
      setResult({ kind: 'refused', during: 'check', httpStatus: 400, message: 'one of the files could not be read on this device' });
    } finally {
      setReading(false);
    }
  }

  async function send(commit: boolean) {
    const during = commit ? 'apply' : 'check';
    setBusy(during);
    setResult(null);
    try {
      const response = await fetch(`${apiBase()}/api/pilot/admin/content-import`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          files: files.map((file) => ({ name: file.name, text: file.text })),
          ...(commit && plan ? { commit: true, plan_hash: plan.plan_hash } : {}),
        }),
      });
      if (!response.ok) {
        // Any refusal clears the plan: a plan left on screen beside a refusal
        // invites pressing Apply against something that is no longer true.
        setPlan(null);
        setApplied(false);
        setResult({ kind: 'refused', during, httpStatus: response.status, message: await errorText(response) });
        return;
      }
      const payload = (await response.json()) as {
        committed?: boolean;
        plan?: PlanView;
        import_id?: string | null;
        audit_id?: string | null;
        written?: Record<string, WrittenDataset>;
        audit_mirror?: string;
        minted?: MintedId[];
        rewritten_files?: { name: string; text: string }[];
      };
      setPlan(payload.plan ?? null);
      // The plan on screen is what THIS answer describes: loaded after an
      // Apply, only proposed after a Check -- including a Check pressed after
      // an Apply to see whether it went through, whose plan was not applied
      // and must be appliable if it still has changes.
      setApplied(commit);
      if (commit) {
        // The prompt lists the drill catalog; an apply that wrote may have changed it.
        if (payload.import_id) markPromptStale();
        setResult({
          kind: 'applied',
          importId: payload.import_id ?? null,
          auditId: payload.audit_id ?? null,
          written: payload.written ?? {},
          auditMirror: payload.audit_mirror ?? 'not reported',
        });
        setHandBack(payload.minted?.length ? { minted: payload.minted, rewrittenFiles: payload.rewritten_files ?? [] } : null);
      }
    } catch {
      // The request may or may not have reached the server. Say so; never
      // claim that nothing happened.
      setPlan(null);
      setApplied(false);
      // The apply may have reached the server and committed.
      if (commit) markPromptStale();
      setResult({ kind: 'unknown', during });
    } finally {
      setBusy(null);
    }
  }

  /* The workout prompt is fetched when asked for, shown in full, and copied.
     It is SHOWN as well as copied because a gym tablet may refuse the
     clipboard (navigator.clipboard is undefined outside a secure context, and
     writeText can reject); the text on screen can always be selected by hand,
     and the screen says which of the two happened rather than "Copied" either
     way (the rule activation-codes/page.tsx follows). */
  async function copyText(text: string): Promise<boolean> {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  }

  function markPromptStale() {
    promptEpoch.current += 1;
    setPrompt((current) => (current.kind === 'ready' ? { ...current, stale: true, copied: false } : current));
  }

  async function workoutPrompt() {
    // Already fetched: copy straight away, inside the press. A tablet browser
    // may refuse a clipboard write that comes after a network round trip, so
    // the second press is the one that can succeed there -- and a failed
    // refetch can never take away text that is already on screen.
    if (prompt.kind === 'ready' && !prompt.stale) {
      const text = prompt.text;
      setPrompt({ kind: 'ready', text, copied: await copyText(text) });
      return;
    }
    // After an import applied, the shown text is out of date: fetch again,
    // and if that fails keep the old text on screen rather than lose it.
    const previous = prompt.kind === 'ready' ? prompt : null;
    const epoch = promptEpoch.current;
    setPrompt({ kind: 'loading' });
    try {
      const response = await fetch(`${apiBase()}/api/pilot/admin/content-import`, { method: 'GET', credentials: 'include' });
      if (!response.ok) {
        if (previous) setPrompt(previous);
        else setPrompt({ kind: 'refused', httpStatus: response.status, message: await errorText(response) });
        return;
      }
      const payload = (await response.json()) as { prompt?: unknown };
      if (typeof payload.prompt !== 'string' || payload.prompt.trim() === '') {
        setPrompt(previous ?? { kind: 'unreachable' });
        return;
      }
      // An apply that came back while this was in flight makes this text old too.
      setPrompt({ kind: 'ready', text: payload.prompt, copied: await copyText(payload.prompt), ...(epoch !== promptEpoch.current ? { stale: true } : {}) });
    } catch {
      setPrompt(previous ?? { kind: 'unreachable' });
    }
  }

  const blocking = plan?.blocking ?? [];
  const canApply = plan !== null && !applied && blocking.length === 0 && plan.changes > 0 && busy === null;
  const byOutcome = (outcome: PlanUnitView['outcome']) => (plan?.units ?? []).filter((unit) => unit.outcome === outcome && !unit.retires);
  const heldCount = (plan?.units ?? []).filter((unit) => unit.outcome === 'held').length;
  const retiring = (plan?.units ?? []).filter((unit) => unit.retires);

  return (
    /* data-surface="kiosk" -- Law 5, as on data-deletion/page.tsx: the 55px
       tap floor and 19.1px type floor, because this may be run from a gym
       tablet. No room class: rooms are retired as a visual concept. */
    <main data-surface="kiosk" className="min-h-screen bg-[var(--hide-950)] text-[color:var(--bone-200)]">
      <div {...hang('mx-auto w-full max-w-4xl px-[var(--s5)] py-[var(--s6)] lg:px-[var(--s6)]', s.room)}>
        <header {...hang('space-y-[var(--s3)] border-b-[3px] border-[color:var(--brass-700)] pb-[var(--s5)]', s.top)}>
          <p className="t-eyebrow">Office</p>
          <h1 className="t-command" style={newLook ? undefined : { fontSize: 'var(--t-2xl)' }}>Load Gym Content</h1>
          <p className="t-body max-w-3xl">
            Choose the content files &mdash; disciplines, competence levels, cohorts, drills, stop rules,
            workout templates, session plans &mdash; and check them. Nothing is written until you have
            seen what they would do and pressed Apply. A changed item gets a new version and the old one
            is kept; an item missing from your files is left alone; nothing is deleted.
          </p>
          <p className="t-muted max-w-3xl">
            Research, video and photos are not loaded here.
          </p>
        </header>

        <section {...hang('mt-[var(--s6)] space-y-[var(--s3)]', s.lid, true)} aria-labelledby="workout-prompt-heading">
          <h2 id="workout-prompt-heading" {...title}>
            A workout written in your own words
          </h2>
          <ol className="t-body max-w-3xl list-decimal space-y-[var(--s1)] pl-[var(--s5)]">
            <li>Copy the workout prompt and paste it into any AI assistant.</li>
            <li>Paste your workout under it. It answers with two files, or asks you for what is missing.</li>
            <li>Save the two files with the names it gives, then choose them below and check them.</li>
          </ol>
          <p className="t-muted max-w-3xl">
            The prompt lists your gym&apos;s current drills by name, id, skill code and most contact, so a step that clearly is one of
            them can be linked to it. That list goes to the AI you paste it into. Nothing about athletes is in it.
          </p>
          <p className="t-muted max-w-3xl">
            A workout that is already loaded is changed by its id, not by its name. Check the changed files: the
            finding names the id (it starts wtp_). Tell the assistant that id and ask for the files again; the
            change then loads as a new version and the old one is kept.
          </p>
          <button
            type="button"
            disabled={prompt.kind === 'loading'}
            onClick={() => {
              void workoutPrompt();
            }}
            className="btn btn--ghost btn--tap disabled:cursor-not-allowed disabled:opacity-50"
          >
            {prompt.kind === 'loading' ? 'Getting the prompt...' : 'Copy the workout prompt'}
          </button>

          {prompt.kind === 'ready' ? (
            <div className="field">
              <p ref={promptSaid as RefObject<HTMLParagraphElement>} className="t-body" role="status">
                {prompt.stale
                  ? 'An import was applied after this was fetched, or the new one could not be fetched, so this list of drills may be out of date. Press the button to get the current prompt.'
                  : prompt.copied
                  ? 'Copied. Paste it into the AI assistant, then paste your workout under it.'
                  : 'This device would not copy it. Press the button again, or tap the text below to select all of it and copy it yourself.'}
              </p>
              <label className="t-label" htmlFor="workout-prompt">Workout prompt</label>
              <textarea
                id="workout-prompt"
                readOnly
                rows={10}
                className="textarea w-full"
                value={prompt.text}
                onFocus={(event) => {
                  event.currentTarget.select();
                  if (newLook) intoSight(event.currentTarget);
                }}
              />
            </div>
          ) : null}

          {prompt.kind === 'refused' ? (
            prompt.httpStatus === 401 ? (
              <RefusalStamp kind="signed_out" detail="sign in again with Microsoft, then reload this page" />
            ) : prompt.httpStatus < 500 ? (
              <RefusalStamp kind="cannot_be_done" detail={trimTrailingPeriod(prompt.message)} />
            ) : (
              <p ref={promptSaid as RefObject<HTMLParagraphElement>} className="t-body" role="status">
                The server answered with an error (HTTP {prompt.httpStatus}). The prompt was not fetched.
              </p>
            )
          ) : null}

          {prompt.kind === 'unreachable' ? (
            <p ref={promptSaid as RefObject<HTMLParagraphElement>} className="t-body" role="status">The server could not be reached. The prompt was not fetched.</p>
          ) : null}
        </section>

        <section {...hang('frame mt-[var(--s6)]', s.crate)}>
          {newLook ? null : (
            <>
              <span className="rivet rivet--tl" />
              <span className="rivet rivet--tr" />
              <span className="rivet rivet--bl" />
              <span className="rivet rivet--br" />
            </>
          )}
          <div {...hang('frame-in mat-leather space-y-[var(--s4)] p-[var(--s5)]', s.label, true)}>
            <div className="field">
              <label className="t-label" htmlFor="content-files">Content files (CSV)</label>
              <input
                id="content-files"
                type="file"
                multiple
                accept=".csv,text/csv"
                className="input w-full"
                disabled={busy !== null || reading}
                onChange={(event) => {
                  // Take the files, THEN empty the input: a browser fires no
                  // change for the same path chosen again, so a CSV edited
                  // after a blocking finding and re-chosen would otherwise be
                  // ignored and the text read the first time sent again (the
                  // same reset as coach/video-analysis/capture/page.tsx:268-269).
                  const chosen = Array.from(event.target.files ?? []);
                  event.target.value = '';
                  void choose(chosen);
                }}
              />
            </div>

            {files.length > 0 ? (
              <ul className="t-body space-y-[var(--s1)]" aria-label="Chosen files">
                {files.map((file) => (
                  <li key={file.name} className="border-l-2 border-[color:var(--hide-600)] pl-[var(--s3)]">
                    <span className="t-data">{file.name}</span> <span className="t-muted">{kilobytes(file.bytes)}</span>
                    {isCsv(file.name) ? null : <span className="t-muted"> &mdash; not a CSV; sent by name only</span>}
                  </li>
                ))}
              </ul>
            ) : null}

            <button
              type="button"
              disabled={files.length === 0 || busy !== null || reading}
              onClick={() => {
                void send(false);
              }}
              className="btn btn--kiosk disabled:cursor-not-allowed disabled:opacity-50"
            >
              {busy === 'check' ? 'Checking...' : 'Check these files'}
            </button>

            {handBack ? (
              <NewIds
                minted={handBack.minted}
                rewrittenFiles={handBack.rewrittenFiles}
                inUse={handBack.rewrittenFiles.every((rewrite) => files.some((file) => routeName(file.name) === rewrite.name && file.text === rewrite.text))}
                onUse={() => {
                  // Same names, the new ids in place of new:. Check reads the files shown.
                  setFiles((current) => current.map((file) => {
                    const rewrite = handBack.rewrittenFiles.find((candidate) => candidate.name === routeName(file.name));
                    return rewrite ? { ...file, text: rewrite.text, bytes: new Blob([rewrite.text]).size } : file;
                  }));
                }}
              />
            ) : null}

            {result?.kind === 'refused' && result.httpStatus < 500 ? (
              <div ref={answer as RefObject<HTMLDivElement>} className={newLook ? s.said : undefined}>
                {result.httpStatus === 401 ? (
                  <RefusalStamp kind="signed_out" detail="sign in again with Microsoft, then reload this page" />
                ) : (
                  <RefusalStamp kind="cannot_be_done" detail={trimTrailingPeriod(result.message)} />
                )}
                <p className="t-body mt-[var(--s3)]">
                  Nothing was written.{result.httpStatus === 409 ? ' Check the files again to see the plan as it stands now.' : ''}
                </p>
              </div>
            ) : null}

            {result?.kind === 'refused' && result.httpStatus >= 500 ? (
              <p ref={answer as RefObject<HTMLParagraphElement>} {...hang('t-body', s.said)} role="status">
                {result.during === 'apply'
                  ? `The server answered with an error (HTTP ${result.httpStatus}: ${result.message}) and could not confirm whether the content was applied. Check the files again: anything that went through shows as unchanged.`
                  : `The server answered with an error (HTTP ${result.httpStatus}: ${result.message}). Nothing was checked.`}
              </p>
            ) : null}

            {result?.kind === 'unknown' ? (
              <p ref={answer as RefObject<HTMLParagraphElement>} {...hang('t-body', s.said)} role="status">
                {result.during === 'apply'
                  ? 'The screen could not tell whether the content was applied. Check the files again: anything that went through shows as unchanged.'
                  : 'The server could not be reached. Nothing was checked.'}
              </p>
            ) : null}
          </div>
        </section>

        {plan ? (
          /* Only a plan, or done: never the same paper. A plan is a dashed flimsy; what was loaded is a clean sheet under a
             green plate. */
          <section {...hang('mt-[var(--s6)] space-y-[var(--s5)]', `${s.list} ${applied ? s.done : s.plan}`, true)} aria-label="Plan">
            <h2 ref={planTitle} {...title}>
              {applied ? 'What was loaded' : 'What this would do'}
            </h2>
            {/* The gym is the session's (route.ts); shown so a person signed in
                to the wrong gym sees it before pressing Apply. */}
            <p className="t-body">
              Gym <span className="t-data">{plan.organization_id}</span>, as{' '}
              <span className="t-data">{plan.actor.account_id}</span> ({plan.actor.role})
            </p>

            <ul {...hang('t-body space-y-[var(--s2)]', s.counts)}>
              {plan.datasets.map((name) => {
                const counts = plan.counts[name];
                if (!counts) return null;
                return (
                  <li key={name} className="border-l-2 border-[color:var(--brass-700)] pl-[var(--s3)]">
                    <strong>{datasetLabel(name)}</strong>{' '}
                    <span className="t-data">
                      {counts.new} new · {counts.new_version} new version · {counts.unchanged} unchanged · {counts.absent} absent · {counts.reject} reject
                      {counts.held ? ` · ${counts.held} held` : null}
                    </span>
                  </li>
                );
              })}
            </ul>

            {blocking.length > 0 ? (
              <section {...hang('space-y-[var(--s2)]', s.blocked)} aria-label="Blocking findings">
                <h3 className="t-command" style={{ fontSize: 'var(--t-md)' }}>▲ BLOCKING ({blocking.length})</h3>
                <p className="t-body">
                  Apply stays off until every one of these is fixed in the files and they are checked again.
                </p>
                <ul className="t-body space-y-[var(--s2)]">
                  {blocking.map((finding, index) => (
                    <li key={`${finding.code}-${finding.file}-${finding.line ?? 0}-${index}`} className="border-l-2 border-[color:var(--brass-700)] pl-[var(--s3)]">
                      <span className="t-data">▲ {finding.code} · {where(finding)}</span>
                      <span className="block">{finding.message}</span>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}

            {plan.warnings.length > 0 ? (
              <section {...hang('space-y-[var(--s2)]', s.warned)} aria-label="Warnings">
                <h3 className="t-command" style={{ fontSize: 'var(--t-md)' }}>◉ WARNINGS ({plan.warnings.length})</h3>
                <p className="t-muted">Worth a second look. They never stop an apply.</p>
                <ul className="t-body space-y-[var(--s2)]">
                  {plan.warnings.map((warning, index) => (
                    <li key={`${warning.code}-${warning.file ?? ''}-${index}`} className="border-l-2 border-[color:var(--hide-600)] pl-[var(--s3)]">
                      <span className="t-data">◉ {warning.code}{warning.file ? ` · ${warning.file}` : ''}{warning.column ? ` ${warning.column}` : ''}</span>
                      <span className="block">{warning.message}</span>
                      {warning.samples?.length ? <span className="block t-muted">e.g. {warning.samples.join('; ')}</span> : null}
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}

            <UnitList units={byOutcome('reject')} title="Cannot be loaded" />
            <UnitList
              units={byOutcome('held').filter((unit) => unit.held_by !== 'held_dependency')}
              title="Kept: edited in the app"
              note="A coach edited these in the app, so the files' version is not loaded and the coach's stays in use. They stay held on every later check that would change them; a coach who wants the files' text enters it in the app. The rest still applies."
            />
            <UnitList
              units={byOutcome('held').filter((unit) => unit.held_by === 'held_dependency')}
              title="Not loaded: depends on an item kept from the app"
              note="Nobody edited these. Each depends on something held in this check (a drill a coach edited, or a template not loaded because of one) and cannot be written against it; each line says which. Nothing is written for these; the rest still applies."
            />
            <UnitList units={byOutcome('new')} title="New" />
            <UnitList
              units={byOutcome('new_version')}
              title="New version (the old one is kept)"
              note="Drills and workout templates list what changes, field by field, old then new. Every other kind says only that it changed."
            />
            <UnitList units={retiring} title="Retire (left out of the file; kept, marked inactive)" />
            <UnitList
              units={byOutcome('absent')}
              title="Absent"
              note="In the gym's content but not in these files. Left alone; nothing is removed."
            />
            {byOutcome('unchanged').length > 0 ? (
              <details className="t-body">
                <summary className="t-label">✓ UNCHANGED ({byOutcome('unchanged').length}): nothing is written for these</summary>
                <UnitList units={byOutcome('unchanged')} title="Unchanged" />
              </details>
            ) : null}

            {!applied ? (
              <div {...hang('space-y-[var(--s2)]', s.apply)}>
                <button
                  type="button"
                  disabled={!canApply}
                  onClick={() => {
                    void send(true);
                  }}
                  className="btn btn--kiosk disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {busy === 'apply' ? 'Applying...' : `Apply ${plan.changes} change${plan.changes === 1 ? '' : 's'}`}
                </button>
                {blocking.length > 0 ? (
                  <p className="t-muted">Apply is off: {blocking.length} blocking finding{blocking.length === 1 ? '' : 's'} above.</p>
                ) : plan.changes === 0 ? (
                  <p className="t-muted">
                    {heldCount > 0
                      ? `Nothing to apply: ${heldCount} item${heldCount === 1 ? ' is' : 's are'} held (listed above), and every other item is unchanged or absent. The held items are why nothing applies.`
                      : 'Nothing to apply: every item is unchanged or absent.'}
                  </p>
                ) : null}
              </div>
            ) : null}

            {result?.kind === 'applied' ? (
              <div ref={answer as RefObject<HTMLDivElement>} {...hang('mat-leather--raised space-y-[var(--s2)] rounded-[var(--r-md)] p-[var(--s4)]', s.receipt)} role="status">
                <p className="t-body">
                  {result.importId
                    ? `✓ Applied: ${plan.changes} item${plan.changes === 1 ? '' : 's'} written.`
                    : '✓ Nothing to write: every item was already unchanged or absent.'}
                </p>
                {Object.entries(result.written).map(([name, written]) => (
                  <p key={name} className="t-body">
                    {datasetLabel(name)}: <span className="t-data">
                      {writtenSummary(written)}
                    </span>
                  </p>
                ))}
                {result.importId ? (
                  <p className="t-body">
                    Import <span className="t-data">{result.importId}</span>, audit record <span className="t-data">{result.auditId ?? 'not reported'}</span>
                    {result.auditMirror === 'failed' ? '. The content is saved; only the SHADOW copy of the audit record failed.' : '.'}
                  </p>
                ) : null}
              </div>
            ) : null}
          </section>
        ) : null}

        <div {...hang('mt-[var(--s6)]')}>
          <BackHome />
        </div>
      </div>
    </main>
  );
}

export default function ContentImportPage() {
  // Matches the route: organization_admin and admin only; a coach and the
  // platform owner are refused there (route.ts requireRole).
  return (
    <RoleSessionGate allowedRoles={['admin']}>
      <ContentImportScreen />
    </RoleSessionGate>
  );
}
