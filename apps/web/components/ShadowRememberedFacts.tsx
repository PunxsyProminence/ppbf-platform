'use client';

import { useCallback, useEffect, useId, useRef, useState } from 'react';

import {
  correctRememberedFact,
  fetchOwnRememberedFacts,
  rememberedFactSupportWords,
  rememberedFactWords,
  ShadowMemoryRequestError,
  type RememberedFactView,
} from '@/client/shadowMemory';
import { apiBase } from '@/lib/apiBase';
import { NOT_SURE, refusalWords } from '@/src/lib/serverRefusalWords';

/**
 * MEM-1: what SHADOW learned about the signed-in person from their feedback,
 * with Forget and Replace (OVERWATCH GO on #2393). Only their own: the server
 * reads the session and nothing here names an account.
 *
 * WHAT THIS LIST IS, AND IS NOT. It is the profile's remembered facts, which
 * only the learning loop writes, and only from positive feedback
 * (shadowLearningLoop.ts factsFromSignal). SHADOW also keeps the person's last
 * ten chat topics on the same profile (shadowUserProfile.ts recent_topics);
 * those are not in this list and Forget cannot reach them. So the heading and
 * the empty state speak of what was learned from feedback, never of
 * everything SHADOW remembers.
 *
 * Three read states, not two. A list that could not be read must never say
 * "nothing learned"; a person told that has no reason to look again.
 *
 * A correction has three outcomes, not two. A refusal (4xx) changed nothing,
 * so the row stays and says why. An answer that never came, or a 5xx, may or
 * may not have landed, so the screen says it is not sure and reads the list
 * again rather than guess. The answer shown after a correction that landed is
 * the server's own sentence: it says what was actually done -- including that
 * a replaced value is kept with the request and not used in answers.
 */
export default function ShadowRememberedFacts() {
  const headingId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const replaceInputRef = useRef<HTMLInputElement>(null);
  const replaceButtons = useRef(new Map<string, HTMLButtonElement>());
  /** Where focus goes after the next render: the heading, the open box, or a row's Replace. */
  const pendingFocus = useRef<{ to: 'heading' } | { to: 'input' } | { to: 'replace'; key: string } | null>(null);

  const [readState, setReadState] = useState<'loading' | 'loaded' | 'unavailable'>('loading');
  const [readError, setReadError] = useState('');
  const [facts, setFacts] = useState<RememberedFactView[]>([]);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [replacingKey, setReplacingKey] = useState<string | null>(null);
  const [replaceDraft, setReplaceDraft] = useState('');
  const [notice, setNotice] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    const target = pendingFocus.current;
    if (!target) return;
    pendingFocus.current = null;
    if (target.to === 'heading') headingRef.current?.focus();
    else if (target.to === 'input') replaceInputRef.current?.focus();
    else replaceButtons.current.get(target.key)?.focus();
  });

  const load = useCallback(async (signal?: AbortSignal) => {
    setReadState('loading');
    setReadError('');
    try {
      const next = await fetchOwnRememberedFacts(apiBase(), signal);
      if (signal?.aborted) return;
      setFacts(next);
      setErrors({});
      setReadState('loaded');
    } catch (error) {
      if (signal?.aborted) return;
      // A refused read (a 4xx: signed out, not allowed) says why; anything
      // else is only that the list could not be read.
      setReadError(
        error instanceof ShadowMemoryRequestError && error.status >= 400 && error.status < 500
          ? refusalWords({ error: error.serverError, status: error.status })
          : '',
      );
      setReadState('unavailable');
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  function closeReplace(key: string) {
    setReplacingKey(null);
    setReplaceDraft('');
    pendingFocus.current = { to: 'replace', key };
  }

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
      if (replacingKey === fact.key) {
        setReplacingKey(null);
        setReplaceDraft('');
      }
      setNotice(result.message);
      pendingFocus.current = { to: 'heading' };
    } catch (error) {
      if (error instanceof ShadowMemoryRequestError && error.status >= 400 && error.status < 500) {
        // Refused before anything was written: the row stays and says why.
        setErrors((prev) => ({ ...prev, [fact.key]: refusalWords({ error: error.serverError, status: error.status }) }));
      } else {
        // No answer, or a server failure: it may or may not have landed. Read again.
        setNotice(NOT_SURE);
        void load();
      }
    } finally {
      setBusyKey(null);
    }
  }

  return (
    <section aria-labelledby={headingId} className="mat-leather mt-[var(--s4)] rounded-[var(--r-lg)] p-[var(--s5)]">
      <h2 id={headingId} ref={headingRef} tabIndex={-1} className="t-eyebrow">
        What SHADOW learned about you from your feedback
      </h2>

      {/* aria-live, not role="status": the page already has a status line of
          its own, and a second one would make "the status" ambiguous. */}
      <div aria-live="polite" data-testid="shadow-memory-notice">
        {notice ? <p className="t-body mt-[var(--s3)]">{notice}</p> : null}
      </div>

      {readState === 'loading' ? (
        <p className="t-muted mt-[var(--s3)]">Checking what SHADOW learned…</p>
      ) : readState === 'unavailable' ? (
        <div className="mt-[var(--s3)] flex flex-wrap items-center gap-[var(--s3)]">
          <p className="t-body">What SHADOW learned from your feedback could not be read.</p>
          {readError ? <p className="t-body">{readError}</p> : null}
          <button type="button" onClick={() => void load()} className="btn btn--ghost">
            Try again
          </button>
        </div>
      ) : facts.length === 0 ? (
        <p className="t-muted mt-[var(--s3)]">SHADOW has not learned anything about you from your feedback.</p>
      ) : (
        <ul className="mt-[var(--s3)] grid gap-[var(--s3)]">
          {facts.map((fact, index) => {
            const words = rememberedFactWords(fact);
            const busy = busyKey === fact.key;
            const replacing = replacingKey === fact.key;
            const inputId = `${headingId}-replace-${index}`;
            return (
              <li
                key={fact.key}
                className="rounded-[var(--r-md)] border border-[color:rgb(var(--brass-400-rgb)_/_.18)] p-[var(--s3)]"
              >
                <p className="t-body">{words}</p>
                <p className="t-muted mt-[var(--s1)]">{rememberedFactSupportWords(fact.support)}</p>

                {replacing ? (
                  <div className="mt-[var(--s2)] grid gap-[var(--s2)]">
                    <label htmlFor={inputId} className="t-label">What should SHADOW have instead?</label>
                    <input
                      id={inputId}
                      ref={replaceInputRef}
                      type="text"
                      value={replaceDraft}
                      maxLength={2000}
                      onChange={(event) => setReplaceDraft(event.target.value)}
                      disabled={busy}
                      className="input input--kiosk w-full"
                    />
                    <div className="flex flex-wrap gap-[var(--s2)]">
                      <button
                        type="button"
                        disabled={Boolean(busyKey) || !replaceDraft.trim()}
                        onClick={() => void correct(fact, replaceDraft.trim())}
                        className="btn btn--ghost disabled:cursor-not-allowed disabled:opacity-60"
                      >
                        {busy ? 'Saving…' : 'Save'}
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => closeReplace(fact.key)}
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
                      ref={(node) => {
                        if (node) replaceButtons.current.set(fact.key, node);
                        else replaceButtons.current.delete(fact.key);
                      }}
                      onClick={() => {
                        setReplacingKey(fact.key);
                        setReplaceDraft('');
                        pendingFocus.current = { to: 'input' };
                      }}
                      className="btn btn--ghost disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      Replace
                    </button>
                  </div>
                )}

                <div aria-live="polite">
                  {errors[fact.key] ? <p className="t-body mt-[var(--s2)]">{errors[fact.key]}</p> : null}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
