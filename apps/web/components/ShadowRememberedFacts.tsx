'use client';

import { useCallback, useEffect, useId, useState } from 'react';

import {
  correctRememberedFact,
  fetchOwnRememberedFacts,
  rememberedFactSupportWords,
  rememberedFactWords,
  ShadowMemoryRequestError,
  type RememberedFactView,
} from '@/client/shadowMemory';
import { apiBase } from '@/lib/apiBase';
import { formatGymDateShort } from '@/src/lib/gymTime';
import { NOT_SURE, refusalWords } from '@/src/lib/serverRefusalWords';

/**
 * MEM-1: what SHADOW remembers about the signed-in person, with Forget and
 * Replace (OVERWATCH GO on #2393). Only their own: the server reads the
 * session and nothing here names an account.
 *
 * Three read states, not two. A list that could not be read must never say
 * "nothing remembered"; a person told that has no reason to look again.
 *
 * The answer shown after a correction is the server's own sentence. It says
 * what was actually done -- including that a replaced value is kept with the
 * request and not used in answers -- and a friendlier line of the screen's
 * own would claim more than the server did.
 */
export default function ShadowRememberedFacts() {
  const headingId = useId();
  const [readState, setReadState] = useState<'loading' | 'loaded' | 'unavailable'>('loading');
  const [facts, setFacts] = useState<RememberedFactView[]>([]);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [replacingKey, setReplacingKey] = useState<string | null>(null);
  const [replaceDraft, setReplaceDraft] = useState('');
  const [notice, setNotice] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});

  const load = useCallback(async (signal?: AbortSignal) => {
    setReadState('loading');
    try {
      const next = await fetchOwnRememberedFacts(apiBase(), signal);
      if (signal?.aborted) return;
      setFacts(next);
      setReadState('loaded');
    } catch {
      if (signal?.aborted) return;
      setReadState('unavailable');
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  async function correct(fact: RememberedFactView, correctedValue?: string) {
    if (busyKey) return;
    setBusyKey(fact.key);
    setNotice('');
    setErrors((prev) => ({ ...prev, [fact.key]: '' }));
    try {
      const result = await correctRememberedFact(
        apiBase(),
        correctedValue === undefined
          ? { factKey: fact.key, action: 'forget' }
          : { factKey: fact.key, action: 'replace', correctedValue },
      );
      setFacts((prev) => prev.filter((item) => item.key !== fact.key));
      setReplacingKey(null);
      setReplaceDraft('');
      setNotice(result.message);
    } catch (error) {
      // The row stays: nothing says it was forgotten.
      const words = error instanceof ShadowMemoryRequestError
        ? refusalWords({ error: error.serverError, status: error.status })
        : NOT_SURE;
      setErrors((prev) => ({ ...prev, [fact.key]: words }));
    } finally {
      setBusyKey(null);
    }
  }

  return (
    <section aria-labelledby={headingId} className="mat-leather mt-[var(--s4)] rounded-[var(--r-lg)] p-[var(--s5)]">
      <h2 id={headingId} className="t-eyebrow">What SHADOW remembers about you</h2>

      {notice ? <p role="status" className="t-body mt-[var(--s3)]">{notice}</p> : null}

      {readState === 'loading' ? (
        <p className="t-muted mt-[var(--s3)]">Checking what SHADOW remembers…</p>
      ) : readState === 'unavailable' ? (
        <div className="mt-[var(--s3)] flex flex-wrap items-center gap-[var(--s3)]">
          <p className="t-body">What SHADOW remembers could not be read.</p>
          <button type="button" onClick={() => void load()} className="btn btn--ghost">
            Try again
          </button>
        </div>
      ) : facts.length === 0 ? (
        <p className="t-muted mt-[var(--s3)]">SHADOW has not remembered anything about you.</p>
      ) : (
        <ul className="mt-[var(--s3)] grid gap-[var(--s3)]">
          {facts.map((fact, index) => {
            const words = rememberedFactWords(fact);
            const firstSeen = fact.firstObservedAt ? formatGymDateShort(fact.firstObservedAt) : null;
            const busy = busyKey === fact.key;
            const replacing = replacingKey === fact.key;
            const inputId = `${headingId}-replace-${index}`;
            return (
              <li
                key={fact.key}
                className="rounded-[var(--r-md)] border border-[color:rgb(var(--brass-400-rgb)_/_.18)] p-[var(--s3)]"
              >
                <p className="t-body">{words}</p>
                <p className="t-muted mt-[var(--s1)]">
                  {rememberedFactSupportWords(fact.support)}
                  {firstSeen ? `, first noticed ${firstSeen}` : ''}
                </p>

                {replacing ? (
                  <div className="mt-[var(--s2)] grid gap-[var(--s2)]">
                    <label htmlFor={inputId} className="t-label">What should SHADOW have instead?</label>
                    <input
                      id={inputId}
                      type="text"
                      value={replaceDraft}
                      maxLength={2000}
                      onChange={(event) => setReplaceDraft(event.target.value)}
                      disabled={busy}
                      className="input w-full"
                    />
                    <div className="flex flex-wrap gap-[var(--s2)]">
                      <button
                        type="button"
                        disabled={busy || !replaceDraft.trim()}
                        onClick={() => void correct(fact, replaceDraft.trim())}
                        className="btn btn--ghost disabled:cursor-not-allowed disabled:opacity-60"
                      >
                        {busy ? 'Saving…' : 'Save'}
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          setReplacingKey(null);
                          setReplaceDraft('');
                        }}
                        className="btn btn--ghost disabled:cursor-not-allowed disabled:opacity-60"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="mt-[var(--s2)] flex flex-wrap gap-[var(--s2)]">
                    <button
                      type="button"
                      aria-label={`Forget: ${words}`}
                      disabled={Boolean(busyKey)}
                      onClick={() => void correct(fact)}
                      className="btn btn--ghost disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      {busy ? 'Forgetting…' : 'Forget'}
                    </button>
                    <button
                      type="button"
                      aria-label={`Replace: ${words}`}
                      disabled={Boolean(busyKey)}
                      onClick={() => {
                        setReplacingKey(fact.key);
                        setReplaceDraft('');
                      }}
                      className="btn btn--ghost disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      Replace
                    </button>
                  </div>
                )}

                {errors[fact.key] ? (
                  <p className="t-body mt-[var(--s2)]">{errors[fact.key]}</p>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
