'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState, type Ref } from 'react';

import BackHome from '@/components/BackHome';
import RoleSessionGate from '@/components/RoleSessionGate';
import { apiBase } from '@/lib/apiBase';
import { formatGymDate, formatGymDateShort } from '@/lib/gymTime';

import { Laid, Pulled, useBench } from '../bench';
import s from '../TapeBench.module.css';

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
  footage_withdrawn_since: boolean; no_longer_confirmed_adults_only: boolean; held_out_since_in_training: boolean;
}
interface HeldOut { boxer: string; held_out_at: string }
interface Boxer { boxer_group_id: string; label: string; last_filmed_at: string | null }
interface Message { text: string; failed: boolean; leftOut?: LeftOut; signIn?: boolean }

const EXPORTS_URL = '/api/pilot/teach-shadow/training-exports';
const HELD_OUT_URL = '/api/pilot/calibration/held-out-boxers';
const BOXERS_URL = '/api/pilot/teach-shadow/boxer-groups';
const FILE_NAME = 'training-export.json';

const PANEL = 'mat-leather mt-[var(--s5)] rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.14)] p-[var(--s5)]';
const BUTTON = 'btn min-h-[var(--tap)] text-[length:var(--t-md)] disabled:opacity-50';

type Body<T> = Partial<T> & { error?: string; left_out?: LeftOut };
interface Reply<T> { ok: boolean; status: number; body: Body<T> }

/** One request; a network failure is status 0, and a reply that is not JSON has no words: never a throw. */
async function call<T>(url: string, init?: RequestInit): Promise<Reply<T>> {
  try {
    const response = await fetch(`${apiBase()}${url}`, { credentials: 'include', cache: 'no-store', ...init });
    return { ok: response.ok, status: response.status, body: (await response.json().catch(() => ({}))) as Body<T> };
  } catch {
    return { ok: false, status: 0, body: {} };
  }
}

const WENT_WRONG = 'Something went wrong. Try again.';

/** A refusal in plain words. The 409s and 503s (and a 404) are already plain, so they keep the server's words;
 *  a reply with no words (not JSON, or no answer) says something went wrong. */
function refusal({ status, body }: Reply<unknown>): Message {
  if (status === 401) return { text: 'Your sign-in has ended. Sign in again.', failed: true, signIn: true };
  if (status === 403) return { text: 'This page is for organization admins.', failed: true };
  if (status >= 500 && status !== 503) return { text: WENT_WRONG, failed: true };
  return { text: body.error || WENT_WRONG, failed: true, leftOut: body.left_out };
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

/** Announced: a refusal as an alert, anything else as a status (as admin/data-deletion does). */
function Said({ message, focus }: { readonly message: Message | null; readonly focus?: Ref<HTMLDivElement> }) {
  if (!message) return null;
  const reasons = message.leftOut ? Object.entries(message.leftOut) : null;
  return (
    <div ref={focus} tabIndex={-1} role={message.failed ? 'alert' : 'status'}>
      <p className="t-body mt-[var(--s3)]">{message.text}</p>
      {message.signIn ? <Link href="/login" className="btn btn--ghost mt-[var(--s3)]">Back to sign in</Link> : null}
      {reasons && reasons.length === 0 ? <p className="t-body mt-[var(--s2)]">No take was left out.</p> : null}
      {reasons && reasons.length > 0 ? (
        <ul className="t-body mt-[var(--s2)]" aria-label="Takes left out">
          {reasons.map(([reason, count]) => (
            <li key={reason}>{`${count} ${count === 1 ? 'take' : 'takes'} left out: ${reason}`}</li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function ExportDesk() {
  // The page's own drawing in the new look: the wrapping bench (../bench.tsx). One page, two drawings.
  const { newLook, lay, sized } = useBench('trainingExport');
  const [exports, setExports] = useState<ExportRow[] | null>(null);
  const [heldOut, setHeldOut] = useState<HeldOut[] | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [boxers, setBoxers] = useState<Boxer[] | null>(null);
  const [listError, setListError] = useState<Message | null>(null);
  const [heldError, setHeldError] = useState<Message | null>(null);
  const [exported, setExported] = useState<Message | null>(null);
  const [held, setHeld] = useState<Message | null>(null);
  const [chosen, setChosen] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  // Where focus goes after a step, as coach/workout-templates does: each step replaces what had it.
  const [focusOn, setFocusOn] = useState<'confirm' | 'hold' | 'held' | null>(null);
  const confirmRef = useRef<HTMLParagraphElement>(null);
  const holdRef = useRef<HTMLButtonElement>(null);
  const heldRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (focusOn) ({ confirm: confirmRef, hold: holdRef, held: heldRef })[focusOn].current?.focus();
  }, [focusOn]);

  const load = useCallback(async () => {
    const [list, out, groups] = await Promise.all([
      call<{ exports: ExportRow[] }>(EXPORTS_URL),
      call<{ boxers: HeldOut[] }>(HELD_OUT_URL),
      call<{ boxers: Boxer[]; available: boolean }>(BOXERS_URL),
    ]);
    setExports(list.ok && Array.isArray(list.body.exports) ? list.body.exports : null);
    setListError(list.ok ? null : refusal(list));
    setHeldOut(out.ok && Array.isArray(out.body.boxers) ? out.body.boxers : null);
    setHeldError(out.ok ? null : refusal(out));
    setBoxers(groups.ok && groups.body.available === true && Array.isArray(groups.body.boxers) ? groups.body.boxers : null);
    setLoaded(true);
    // A confirm step opened on the lists before this read is closed, never left naming a stale choice.
    setConfirming(false);
  }, []);

  useEffect(() => {
    void (async () => { await load(); })();
  }, [load]);

  async function runExport() {
    setBusy(true);
    setExported(null);
    const reply = await call<{ manifest_json: string }>(EXPORTS_URL, { method: 'POST' });
    const { ok, body } = reply;
    if (ok && typeof body.manifest_json === 'string') {
      saveFile(body.manifest_json);
      setExported({ text: `Saved as ${FILE_NAME}.`, failed: false, leftOut: body.left_out ?? {} });
      await load();
    } else {
      setExported(refusal(reply));
    }
    setBusy(false);
  }

  // Until the held-out list is read, nobody is offered: a held-out boxer is never offered again.
  const heldLetters = new Set((heldOut ?? []).map((row) => row.boxer));
  const choices = heldOut && boxers ? boxers.filter((boxer) => !heldLetters.has(boxer.label)) : [];
  const chosenLabel = choices.find((boxer) => boxer.boxer_group_id === chosen)?.label ?? '';

  async function holdOut() {
    setBusy(true);
    setConfirming(false);
    const reply = await call<{ boxer: string }>(HELD_OUT_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ boxer_group_id: chosen }),
    });
    setFocusOn('held');
    if (reply.ok) {
      setChosen('');
      setHeld({ text: `${reply.body.boxer ?? chosenLabel} is held out.`, failed: false });
      await load();
    } else if (reply.status === 0 || reply.status >= 500) {
      // A LOST REPLY (11F-F2, Q3 B on #2746). A hold-out waits for a running export before it answers, so a
      // gateway timeout or a dropped connection says nothing about whether it went through: say it is not
      // known, read the held-out list again and say what it shows. Only a 4xx is a refusal. PROPOSED words.
      const label = chosenLabel;
      const again = await call<{ boxers: HeldOut[] }>(HELD_OUT_URL);
      const list = again.ok && Array.isArray(again.body.boxers) ? again.body.boxers : null;
      const notKnown = 'It is not known whether that hold-out went through.';
      if (!list) {
        setHeld({ text: `${notKnown} The held-out list could not be read again. Reload the page to see it.`, failed: true });
        // The list above stays as it was read before: it says so (Every lane, added).
        setHeldError({ text: 'The held-out list could not be read again. It may be out of date.', failed: true });
      } else if (list.some((row) => row.boxer === label)) {
        setChosen('');
        setHeld({ text: `${notKnown} The held-out list now shows ${label} held out.`, failed: false });
      } else {
        // Not a failure: the hold-out may still be waiting for an export, and lands when it ends.
        setHeld({ text: `${notKnown} The held-out list does not show ${label} held out yet. It may still go through: reload the page to check before you try again.`, failed: false });
      }
      if (list) await load();
    } else {
      setHeld(refusal(reply));
    }
    setBusy(false);
  }

  return (
    <main data-surface="kiosk" className="min-h-screen bg-[var(--hide-950)] text-[color:var(--bone-200)]">
      <div {...lay('mx-auto w-full max-w-3xl px-[var(--s5)] py-[var(--s6)]', s.room)}>
        <Laid on={newLook} className={s.bench}>
        <Laid on={newLook} className={s.wide}>
        <p {...lay('t-eyebrow', s.eyebrow)}>Teach Shadow</p>
        <Pulled on={newLook}>
        <h1 {...lay('t-command mt-[var(--s3)]', undefined)} style={sized('var(--t-xl)')}>Training Export</h1>
        </Pulled>
        </Laid>
        </Laid>

        <Laid on={newLook} className={s.counted}>

        <section {...lay(PANEL, s.sheet, true)} aria-labelledby="export">
          <h2 id="export" {...lay('t-command', s.name)} style={sized('var(--t-lg)')}>Export</h2>
          <button type="button" className={`${BUTTON} mt-[var(--s3)]`} disabled={busy} onClick={() => void runExport()}>
            Export
          </button>
          <Said message={exported} />
        </section>

        <section {...lay(PANEL, s.carton, true)} aria-labelledby="exports">
          <h2 id="exports" {...lay('t-command', s.name)} style={sized('var(--t-lg)')}>Exports</h2>
          {loaded ? <Said message={listError} /> : <p className="t-body mt-[var(--s3)]">Loading…</p>}
          {exports && exports.length === 0 ? <p className="t-body mt-[var(--s3)]">No export yet.</p> : null}
          {exports && exports.length > 0 ? (
            <ul {...lay('mt-[var(--s3)] space-y-[var(--s3)]', s.parcels)} aria-label="Exports">
              {exports.map((row) => (
                <li key={row.export_id} {...lay('t-body', s.take, true)}>
                  <p {...lay(undefined, s.tag)}><strong>{day(row.exported_at)}</strong></p>
                  <p>{`Label versions: ${row.ontology_versions.join(', ')}`}</p>
                  <p>{`Files: ${row.files_by_split.train} train, ${row.files_by_split.validation} validation, ${row.files_by_split.test} test`}</p>
                  <p>{`Footage withdrawn since: ${yesNo(row.footage_withdrawn_since)}`}</p>
                  <p>{`A take no longer confirmed adults-only: ${yesNo(row.no_longer_confirmed_adults_only)}`}</p>
                  <p>{`Trained on a boxer held out since: ${yesNo(row.held_out_since_in_training)}`}</p>
                  <p>{`export_id in its file: ${row.export_id}`}</p>
                </li>
              ))}
            </ul>
          ) : null}
        </section>

        <section {...lay(PANEL, s.sheet, true)} aria-labelledby="held-out">
          <h2 id="held-out" {...lay('t-command', s.name)} style={sized('var(--t-lg)')}>Held-out boxers</h2>
          {loaded ? <Said message={heldError} /> : <p className="t-body mt-[var(--s3)]">Loading…</p>}
          {heldOut && heldOut.length === 0 ? <p className="t-body mt-[var(--s3)]">No boxer is held out.</p> : null}
          {heldOut && heldOut.length > 0 ? (
            <ul className="t-body mt-[var(--s3)]" aria-label="Held-out boxers">
              {heldOut.map((row) => <li key={row.boxer}>{`${row.boxer}, held out ${day(row.held_out_at)}`}</li>)}
            </ul>
          ) : null}

          {boxers ? (
            <>
              <label {...lay('t-eyebrow mt-[var(--s4)] block', undefined)} htmlFor="boxer">Boxer</label>
              <select
                id="boxer"
                className="input input--kiosk"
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
                <div className="mt-[var(--s3)]" aria-live="polite">
                  <p ref={confirmRef} tabIndex={-1} className="t-body">
                    {`Hold out ${chosenLabel}? ${chosenLabel}'s takes then go to testing only, never to training, and a hold-out cannot be undone.`}
                  </p>
                  <div {...lay('mt-[var(--s3)] flex flex-wrap gap-[var(--s2)]', s.presses)}>
                    <button type="button" className={BUTTON} disabled={busy || !chosenLabel} onClick={() => void holdOut()}>
                      {`Yes, hold out ${chosenLabel}`}
                    </button>
                    <button type="button" className={BUTTON} disabled={busy} onClick={() => { setConfirming(false); setFocusOn('hold'); }}>
                      Cancel
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  ref={holdRef}
                  type="button"
                  className={`${BUTTON} mt-[var(--s3)] block`}
                  disabled={busy || !chosenLabel}
                  onClick={() => { setConfirming(true); setFocusOn('confirm'); }}
                >
                  Hold out this boxer
                </button>
              )}
            </>
          ) : loaded ? (
            <p className="t-body mt-[var(--s4)]">The boxer list could not be read. Try again.</p>
          ) : null}
          <Said message={held} focus={heldRef} />
        </section>
        </Laid>

        <div {...lay('mt-[var(--s6)]', s.doors)}>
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
