'use client';

import { useCallback, useEffect, useState } from 'react';

import BackHome from '@/components/BackHome';
import RoleSessionGate from '@/components/RoleSessionGate';
import { apiBase } from '@/lib/apiBase';
import { formatGymDate, formatGymDateShort } from '@/lib/gymTime';

/*
 * TRAINING EXPORT (PUNCH-1 8c; item 8 design comment 7412497158 on #2390, 8-Q3 A,
 * GO 7412772776). The organization admin's page: Export saves the manifest
 * file, the list shows each export with its two flags, and the held-out boxers
 * are listed by letter and date with "Hold out this boxer" (7b-2's route).
 *
 * THE FILE IS THE SERVER'S TEXT. manifest_json is saved exactly as returned,
 * never parsed and re-written: its sha256 is what the export log keeps.
 *
 * export_id is the one id shown: the manifest carries no date, so it is what
 * ties a listed export to a saved file (training-exports route header).
 * Every field is picked by name; no row is drawn whole.
 *
 * "Keep the floor sizes" (8-Q3 A): a kiosk surface, with every control at
 * --tap and --t-md (CLOUD_LANE_RULES.md, design-system/README.md Law 5).
 */

type Split = 'train' | 'validation' | 'test';
type LeftOut = Record<string, number>;
interface ExportRow {
  export_id: string; exported_at: string; ontology_versions: string[]; files_by_split: Record<Split, number>;
  footage_withdrawn_since: boolean; no_longer_confirmed_adults_only: boolean;
}
interface HeldOut { boxer: string; held_out_at: string }
interface Boxer { boxer_group_id: string; label: string; last_filmed_at: string | null }
interface Message { text: string; failed: boolean; leftOut?: LeftOut }

const EXPORTS_URL = '/api/pilot/teach-shadow/training-exports';
const HELD_OUT_URL = '/api/pilot/calibration/held-out-boxers';
const BOXERS_URL = '/api/pilot/teach-shadow/boxer-groups';
const FILE_NAME = 'training-export.json';

const PANEL = 'mat-leather mt-[var(--s5)] rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.14)] p-[var(--s5)]';
const BUTTON = 'btn min-h-[var(--tap)] text-[length:var(--t-md)] disabled:opacity-50';

type Body<T> = Partial<T> & { error?: string; left_out?: LeftOut };

/** One request; a network failure reads as a refusal with no words, never a throw. */
async function call<T>(url: string, init?: RequestInit): Promise<{ ok: boolean; body: Body<T> }> {
  try {
    const response = await fetch(`${apiBase()}${url}`, { credentials: 'include', cache: 'no-store', ...init });
    return { ok: response.ok, body: (await response.json().catch(() => ({}))) as Body<T> };
  } catch {
    return { ok: false, body: {} };
  }
}

const day = (iso: string) => formatGymDate(iso) ?? iso;
const yesNo = (flag: boolean) => (flag ? 'yes' : 'no');

function saveFile(text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = FILE_NAME;
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Released after the click has handed the file over, as the attendance report does.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function Said({ message }: { readonly message: Message | null }) {
  if (!message) return null;
  const reasons = message.leftOut ? Object.entries(message.leftOut) : null;
  return (
    <>
      <p className="t-body mt-[var(--s3)]" role={message.failed ? 'alert' : undefined}>{message.text}</p>
      {reasons && reasons.length === 0 ? <p className="t-body mt-[var(--s2)]">No take was left out.</p> : null}
      {reasons && reasons.length > 0 ? (
        <ul className="t-body mt-[var(--s2)]" aria-label="Takes left out">
          {reasons.map(([reason, count]) => (
            <li key={reason}>{`${count} ${count === 1 ? 'take' : 'takes'} left out: ${reason}`}</li>
          ))}
        </ul>
      ) : null}
    </>
  );
}

function ExportDesk() {
  const [exports, setExports] = useState<ExportRow[] | null>(null);
  const [heldOut, setHeldOut] = useState<HeldOut[] | null>(null);
  const [boxers, setBoxers] = useState<Boxer[]>([]);
  const [listError, setListError] = useState<Message | null>(null);
  const [heldError, setHeldError] = useState<Message | null>(null);
  const [exported, setExported] = useState<Message | null>(null);
  const [held, setHeld] = useState<Message | null>(null);
  const [chosen, setChosen] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const [list, out, groups] = await Promise.all([
      call<{ exports: ExportRow[] }>(EXPORTS_URL),
      call<{ boxers: HeldOut[] }>(HELD_OUT_URL),
      call<{ boxers: Boxer[] }>(BOXERS_URL),
    ]);
    setExports(list.ok && Array.isArray(list.body.exports) ? list.body.exports : null);
    setListError(list.ok ? null : { text: list.body.error || 'The exports could not be read.', failed: true });
    setHeldOut(out.ok && Array.isArray(out.body.boxers) ? out.body.boxers : null);
    setHeldError(out.ok ? null : { text: out.body.error || 'The held-out boxers could not be read.', failed: true });
    setBoxers(groups.ok && Array.isArray(groups.body.boxers) ? groups.body.boxers : []);
  }, []);

  useEffect(() => {
    void (async () => { await load(); })();
  }, [load]);

  async function runExport() {
    setBusy(true);
    setExported(null);
    const { ok, body } = await call<{ manifest_json: string }>(EXPORTS_URL, { method: 'POST' });
    if (ok && typeof body.manifest_json === 'string') {
      saveFile(body.manifest_json);
      setExported({ text: `Saved as ${FILE_NAME}.`, failed: false, leftOut: body.left_out ?? {} });
      await load();
    } else {
      setExported({ text: body.error || 'The export could not be made.', failed: true, leftOut: body.left_out });
    }
    setBusy(false);
  }

  // Until the held-out list is read, nobody is offered: a held-out boxer is never offered again.
  const heldLetters = new Set((heldOut ?? []).map((row) => row.boxer));
  const choices = heldOut ? boxers.filter((boxer) => !heldLetters.has(boxer.label)) : [];
  const chosenLabel = choices.find((boxer) => boxer.boxer_group_id === chosen)?.label ?? '';

  async function holdOut() {
    setBusy(true);
    setConfirming(false);
    const { ok, body } = await call<{ boxer: string }>(HELD_OUT_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ boxer_group_id: chosen }),
    });
    if (ok) {
      setChosen('');
      setHeld({ text: `${body.boxer ?? chosenLabel} is held out.`, failed: false });
      await load();
    } else {
      setHeld({ text: body.error || 'The boxer could not be held out.', failed: true });
    }
    setBusy(false);
  }

  return (
    <main data-surface="kiosk" className="min-h-screen bg-[var(--hide-950)] text-[color:var(--bone-200)]">
      <div className="mx-auto w-full max-w-3xl px-[var(--s5)] py-[var(--s6)]">
        <p className="t-eyebrow">Teach Shadow</p>
        <h1 className="t-command mt-[var(--s3)]" style={{ fontSize: 'var(--t-xl)' }}>Training Export</h1>

        <section className={PANEL} aria-labelledby="export">
          <h2 id="export" className="t-command" style={{ fontSize: 'var(--t-lg)' }}>Export</h2>
          <button type="button" className={`${BUTTON} mt-[var(--s3)]`} disabled={busy} onClick={() => void runExport()}>
            Export
          </button>
          <Said message={exported} />
        </section>

        <section className={PANEL} aria-labelledby="exports">
          <h2 id="exports" className="t-command" style={{ fontSize: 'var(--t-lg)' }}>Exports</h2>
          <Said message={listError} />
          {exports && exports.length === 0 ? <p className="t-body mt-[var(--s3)]">No export yet.</p> : null}
          {exports && exports.length > 0 ? (
            <ul className="mt-[var(--s3)] space-y-[var(--s3)]" aria-label="Exports">
              {exports.map((row) => (
                <li key={row.export_id} className="t-body">
                  <p><strong>{day(row.exported_at)}</strong></p>
                  <p>{`Label versions: ${row.ontology_versions.join(', ')}`}</p>
                  <p>{`Files: ${row.files_by_split.train} train, ${row.files_by_split.validation} validation, ${row.files_by_split.test} test`}</p>
                  <p>{`Footage withdrawn since: ${yesNo(row.footage_withdrawn_since)}`}</p>
                  <p>{`A take no longer confirmed adults-only: ${yesNo(row.no_longer_confirmed_adults_only)}`}</p>
                  <p>{`export_id in its file: ${row.export_id}`}</p>
                </li>
              ))}
            </ul>
          ) : null}
        </section>

        <section className={PANEL} aria-labelledby="held-out">
          <h2 id="held-out" className="t-command" style={{ fontSize: 'var(--t-lg)' }}>Held-out boxers</h2>
          <Said message={heldError} />
          {heldOut && heldOut.length === 0 ? <p className="t-body mt-[var(--s3)]">No boxer is held out.</p> : null}
          {heldOut && heldOut.length > 0 ? (
            <ul className="t-body mt-[var(--s3)]" aria-label="Held-out boxers">
              {heldOut.map((row) => <li key={row.boxer}>{`${row.boxer}, held out ${day(row.held_out_at)}`}</li>)}
            </ul>
          ) : null}

          <label className="t-eyebrow mt-[var(--s4)] block" htmlFor="boxer">Boxer</label>
          <select
            id="boxer"
            className="input min-h-[var(--tap)] text-[length:var(--t-md)]"
            value={chosen}
            disabled={busy}
            onChange={(event) => { setChosen(event.target.value); setConfirming(false); setHeld(null); }}
          >
            <option value="">Choose a boxer&hellip;</option>
            {choices.map((boxer) => {
              const filmed = boxer.last_filmed_at ? formatGymDateShort(boxer.last_filmed_at) : null;
              return (
                <option key={boxer.boxer_group_id} value={boxer.boxer_group_id}>
                  {filmed ? `${boxer.label} · last filmed ${filmed}` : `${boxer.label} · not filmed yet`}
                </option>
              );
            })}
          </select>
          {confirming ? (
            <div className="mt-[var(--s3)]">
              <p className="t-body">
                {`Hold out ${chosenLabel}? ${chosenLabel}'s takes then go to testing only, never to training, and a hold-out cannot be undone.`}
              </p>
              <div className="mt-[var(--s3)] flex flex-wrap gap-[var(--s2)]">
                <button type="button" className={BUTTON} disabled={busy} onClick={() => void holdOut()}>
                  {`Yes, hold out ${chosenLabel}`}
                </button>
                <button type="button" className={BUTTON} disabled={busy} onClick={() => setConfirming(false)}>Cancel</button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              className={`${BUTTON} mt-[var(--s3)] block`}
              disabled={busy || !chosenLabel}
              onClick={() => setConfirming(true)}
            >
              Hold out this boxer
            </button>
          )}
          <Said message={held} />
        </section>

        <div className="mt-[var(--s6)]">
          <BackHome />
        </div>
      </div>
    </main>
  );
}

export default function TrainingExportPage() {
  return (
    <RoleSessionGate allowedRoles={['admin']}>
      <ExportDesk />
    </RoleSessionGate>
  );
}
