import { bringIntoSight } from '@/components/look/bringIntoSight';

import s from './ProofEnvelopes.module.css';

/**
 * THE WORD OF A DECISION, in the new look of both portrait pages: a slip on the bench with whose portrait it is about.
 *
 * Each member has a word of their own. A refusal stays with its envelope until that portrait is decided or gone, whatever
 * else is decided meanwhile; of the ones that went through, the last is kept.
 *
 * A slip lies under its envelope while that is there, and where the envelope lay once it is gone: never over a picture,
 * nor between somebody else's envelope and their picture.
 */
export interface Word {
  readonly id: string;
  readonly whose: string;
  readonly how: 'approve' | 'reject' | 'release' | 'block' | 'failed';
  readonly what: string;
  /** Who waited ahead of them when it was decided: where the envelope lay. */
  readonly ahead: readonly string[];
}

export function withWord(words: readonly Word[], word: Word, listed: readonly string[]): Word[] {
  return [...words.filter((one) => one.id !== word.id && one.how === 'failed' && listed.includes(one.id)), word];
}

export const heard = (word: Word | undefined): string => (word ? `${word.whose ? `${word.whose}: ` : ''}${word.what}` : '');

const slipId = (account: string) => `word-of-${account}`;

export function Slip({ word }: { readonly word: Word }) {
  return (
    <div id={slipId(word.id)} className={`${s.word} ${s[word.how]}`} data-paper>
      {word.whose ? <b>{word.whose}:</b> : null}
      <p>{word.what}</p>
    </div>
  );
}

/** The slips that lie after `account`'s envelope, or before the first one: their own, or those of members who are gone. */
export function SlipRows({ words, listed, after, own = false }: {
  readonly words: readonly Word[];
  readonly listed: readonly string[];
  readonly after?: string;
  readonly own?: boolean;
}) {
  return words
    .filter((one) => (own
      ? one.id === after
      : !listed.includes(one.id) && listed.filter((id) => one.ahead.includes(id)).at(-1) === after))
    .map((one) => <tr key={one.id} role="row" className={own ? `${s.slip} ${s.own}` : s.slip}><td colSpan={3} role="cell"><Slip word={one} /></td></tr>);
}

/**
 * Keeps the page as long as it was while an envelope and its picture leave. A page that ends above the foot of the window
 * is pulled down by the browser, and the envelope before with it, to where the finger is. It is let go as soon as somebody
 * has moved to where that cannot happen.
 */
export function holdThePage(room: HTMLElement | null): void {
  if (!room || room.style.minHeight || room.offsetHeight === 0) return;
  room.style.minHeight = `${room.offsetHeight}px`;
  const letGo = () => {
    const end = room.lastElementChild?.getBoundingClientRect().bottom ?? 0;
    if (room.isConnected && window.scrollY > 0 && end < window.innerHeight) return;
    room.style.minHeight = '';
    window.removeEventListener('scroll', letGo);
  };
  window.addEventListener('scroll', letGo, { passive: true });
}

/** Once the list has been read again and nothing else is going to move. */
export const bringSlipIntoSight = (account: string): void => bringIntoSight(document.getElementById(slipId(account)));
