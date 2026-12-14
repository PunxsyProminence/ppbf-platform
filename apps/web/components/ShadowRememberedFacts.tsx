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
 * MEM-1: SHADOW's remembered facts about the signed-in person, with Forget and
 * Replace (OVERWATCH GO on #2393). Only their own: the server reads the
 * session and nothing here names an account.
 *
 * THIS IS ONE LIST, AND IT IS NAMED AS ONE. It is the profile's
 * `remembered_facts`, which only the learning loop writes, from positive
 * feedback (shadowLearningLoop.ts factsFromSignal). The same profile also keeps
 * the last ten chat topics, the athletes a person discussed, and an answer
 * style taken from thumbs-ups (shadowUserProfile.ts; shadowLearningLoop.ts
 * maybeUpdateCommunicationStyle). None of those is in this list and Forget
 * cannot reach them, so the heading and the empty state speak of the list and
 * never claim to be everything SHADOW keeps about the person.
 *
 * Three read states, not two. A list that could not be read must never say it
 * is empty; a person told that has no reason to look again.
 *
 * A correction has three outcomes, not two. A refusal (4xx) changed nothing,
 * so the row stays and says why. An answer that never came, or a 5xx, may or
 * may not have landed, so the list is read again and the notice says what
 * that read found. The answer shown after a correction that landed is the
 * server's own sentence.
 *
 * Replace does not teach SHADOW the typed value: the server keeps it with the
 * request and never uses it in answers (shadowConversations.ts
 * submitMemoryCorrection, overwatch's ruling option A). The box says so
 * before Save, in the server's words, so nobody types believing otherwise.
 */
export default function ShadowRememberedFacts() {
  const headingId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const replaceInputRef = useRef<HTMLInputElement>(null);
  const replaceButtons = useRef(new Map<string, HTMLButtonElement>());
  /** Where focus goes after the next render: the heading, the open box, or a row's Replace. */
  const pendingFocus = useRef<{ to: 'heading' } | { to: 'input' } | { to: 'replace'; key: string } | null>(null);

  const [readState, setReadState] = useState<'unread' | 'loaded' | 'unavailable'>('unread');
  const [reading, setReading] = useState(true);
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

  /** Reads the list; the facts read, or null when it could not be read. The
   *  list already on screen stays there while a read is in flight. */
  const load = useCallback(async (signal?: AbortSignal): Promise<RememberedFactView[] | null> => {
    setReading(true);
    setReadError('');
    try {
      const next = await fetchOwnRememberedFacts(apiBase(), signal);
      if (signal?.aborted) return null;
      setFacts(next);
      setErrors({});
      setReadState('loaded');
      return next;
    } catch (error) {
      if (signal?.aborted) return null;
      // A refused read (a 4xx: signed out, not allowed) says why; anything
      // else is only that the list could not be read.
      setReadError(
        error instanceof ShadowMemoryRequestError && error.status >= 400 && error.status < 500
          ? refusalWords({ error: error.serverError, status: error.status })
          : '',
      );
      setReadState('unavailable');
      return null;
    } finally {
      if (!signal?.aborted) setReading(false);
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
    if (busyKey || reading) return;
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
        return;
      }
      // No answer, or a server failure: it may or may not have landed. Read
      // the list again and say what that read found, nothing more. PROPOSED.
      pendingFocus.current = { to: 'heading' };
      const after = await load();
      if (after === null) setNotice(NOT_SURE);
      else if (after.some((item) => item.key === fact.key)) {
        setNotice(`Checked again. Still in the list: ${rememberedFactWords(fact)}`);
      } else {
        if (replacingKey === fact.key) {
          setReplacingKey(null);
          setReplaceDraft('');
        }
        setNotice(`Checked again. No longer in the list: ${rememberedFactWords(fact)}`);
      }
    } finally {
      setBusyKey(null);
    }
  }

  const held = Boolean(busyKey) || reading;

  return (
    <section aria-labelledby={headingId} className="mat-leather mt-[var(--s4)] rounded-[var(--r-lg)] p-[var(--s5)]">
      <h2 id={headingId} ref={headingRef} tabIndex={-1} className="t-eyebrow">
        SHADOW&apos;s remembered facts about you
      </h2>

      {/* aria-live, not role="status": the page already has a status line of
          its own, and a second one would make "the status" ambiguous. */}
      <div aria-live="polite" data-testid="shadow-memory-notice">
        {notice ? <p className="t-body mt-[var(--s3)]">{notice}</p> : null}
      </div>

      {/* Checking replaces a failed read's words while Try again runs, so a
          second failure is a change a screen reader announces. */}
      <div aria-live="polite">
        {readState === 'unread' || (readState === 'unavailable' && reading) ? (
          <p className="t-muted mt-[var(--s3)]">Checking SHADOW&apos;s remembered facts…</p>
        ) : readState === 'unavailable' ? (
          <div className="mt-[var(--s3)] grid gap-[var(--s2)]">
            <p className="t-body">SHADOW&apos;s remembered facts could not be read.</p>
            {readError ? <p className="t-body">{readError}</p> : null}
          </div>
        ) : facts.length === 0 ? (
          <p className="t-muted mt-[var(--s3)]">This list is empty.</p>
        ) : null}
      </div>

      {readState === 'unavailable' ? (
        <button
          type="button"
          disabled={reading}
          onClick={() => {
            pendingFocus.current = { to: 'heading' };
            void load();
          }}
          className="btn btn--ghost mt-[var(--s3)] disabled:cursor-not-allowed disabled:opacity-60"
        >
          {reading ? 'Checking…' : 'Try again'}
        </button>
      ) : null}

      {readState === 'loaded' && facts.length > 0 ? (
        <ul className="mt-[var(--s3)] grid gap-[var(--s3)]">
          {facts.map((fact, index) => {
            const words = rememberedFactWords(fact);
            const busy = busyKey === fact.key;
            const replacing = replacingKey === fact.key;
            const inputId = `${headingId}-replace-${index}`;
            const hintId = `${inputId}-hint`;
            return (
              <li
                key={fact.key}
                className="rounded-[var(--r-md)] border border-[color:rgb(var(--brass-400-rgb)_/_.18)] p-[var(--s3)]"
              >
                <p className="t-body">{words}</p>
                <p className="t-muted mt-[var(--s1)]">{rememberedFactSupportWords(fact.support)}</p>

                {replacing ? (
                  <div className="mt-[var(--s2)] grid gap-[var(--s2)]">
                    <label htmlFor={inputId} className="t-label">What is right instead?</label>
                    <p id={hintId} className="t-muted">Saved with your request. SHADOW does not use it in answers.</p>
                    <input
                      id={inputId}
                      ref={replaceInputRef}
                      type="text"
                      value={replaceDraft}
                      maxLength={2000}
                      aria-describedby={hintId}
                      onChange={(event) => setReplaceDraft(event.target.value)}
                      disabled={busy}
                      className="input input--kiosk w-full"
                    />
                    <div className="flex flex-wrap gap-[var(--s2)]">
                      <button
                        type="button"
                        disabled={held || !replaceDraft.trim()}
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
                      disabled={held}
                      onClick={() => void correct(fact)}
                      className="btn btn--ghost disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      {busy ? 'Forgetting…' : 'Forget'}
                    </button>
                    <button
                      type="button"
                      aria-label={`Replace: ${words}`}
                      disabled={held}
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
      ) : null}
    </section>
  );
}
