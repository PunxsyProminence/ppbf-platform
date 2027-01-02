import { GLYPH, W } from './words';

/**
 * A name tag on the rack. The side it shows is the side the server saved
 * (ruling 3): `saved` true is Here, false is Not here yet. A tap in flight
 * never flips it; `pending` only changes the words on the saved side:
 * "Saving" while the request is out, "Kept, not saved yet" while it waits for
 * wifi, "Refused: look again" when the server said no (PACKAGE.md: a refused
 * tap goes back and says so).
 *
 * `flag` is a restriction or a training hold, and optional (ruling 7).
 * `flagsRead: false` means holds could not be read: a flagged name keeps its
 * glyph as "Last known", an unflagged one says "? hold"; it never looks
 * clear. The accessible name says it all in words, glyphs aside. `fresh`
 * outlines a tag that has just flipped. With no press it is not a button.
 *
 * `away` is what the other side says, from a fixed list (W.away): the coach
 * home's tags list the whole roster, so "Not here yet" is only for someone
 * registered for the class shown. `lastKnown` marks a side kept from the last
 * good read of the register. `toggles: false` is a press that opens the
 * athlete rather than marking them, so it carries no pressed state. `notes`
 * are lines under the side, in words: the coach home says a hold and a
 * restriction there, both when there are both, and the side stays as it is.
 */
export type Pending = 'saving' | 'kept' | 'refused';
export type Away = keyof typeof W.away;

export function NameTag({
  name,
  saved,
  pending,
  flag = null,
  flagsRead = true,
  fresh = false,
  away = 'notHereYet',
  lastKnown = false,
  toggles = true,
  notes = [],
  onPress,
}: {
  name: string;
  saved: boolean;
  pending?: Pending;
  flag?: 'restriction' | 'hold' | null;
  flagsRead?: boolean;
  fresh?: boolean;
  away?: Away;
  lastKnown?: boolean;
  toggles?: boolean;
  notes?: readonly { readonly glyph: string; readonly word: string }[];
  onPress?: () => void;
}) {
  const awayWord = W.away[away] ?? W.notHereYet;
  const glyph = flag === 'restriction' ? GLYPH.stop : flag === 'hold' ? GLYPH.hold : GLYPH.here;
  const flagWord = flag === 'restriction' ? W.noSparring : flag === 'hold' ? W.holdYourCall : null;
  const pendingWord = pending === 'saving' ? W.saving : pending === 'kept' ? W.kept : pending === 'refused' ? W.refused : null;
  /* A flag or unread holds always keep their words; a tap in flight adds its own line, never replacing them. */
  const marked = flag != null || !flagsRead;
  const front = !flagsRead ? (flag ? `${glyph} ${W.lastKnownShort}` : `${GLYPH.here} ${W.hereHoldUnknown}`) : `${glyph} ${flag === 'restriction' ? W.noSparring : flag === 'hold' ? W.holdShort : W.here}`;
  const back = flag ? `${glyph} ${awayWord}` : flagsRead ? awayWord : away === 'notHereYet' ? W.notHereHoldUnknown : `${awayWord}, ${GLYPH.unknown} hold`;
  const extra = [lastKnown ? W.lastKnownShort : null, pendingWord].filter(Boolean).join('. ') || null;
  const line = (status: string) =>
    extra && !marked && !lastKnown ? (
      <em className="cb-tag__wait">{extra}</em>
    ) : (
      <>
        <span>{status}</span>
        {extra ? <em className="cb-tag__wait">{extra}</em> : null}
      </>
    );
  const label = [
    name,
    saved ? W.here : awayWord,
    lastKnown ? W.lastKnownShort : null,
    ...notes.map(({ word }) => word),
    flagWord ? (flagsRead ? flagWord : `${flagWord}, ${W.lastKnownShort.toLowerCase()}`) : flagsRead ? null : W.holdsNotRead,
    pendingWord,
  ]
    .filter(Boolean)
    .join(', ');
  const under = notes.map(({ glyph: mark, word }) => <em key={word} className="cb-tag__wait">{`${mark}\u00a0${word}`}</em>);
  const cls = `cb-tag${flag ? ` cb-tag--${flag}` : ''}${saved ? ' cb-tag--here' : ''}${pending ? ' cb-tag--wait' : ''}${fresh ? ' cb-tag--fresh' : ''}`;
  const card = (
    <span className="cb-tag__card" aria-hidden="true">
      <span className="cb-tag__front">
        <b>{name}</b>
        {line(front)}
        {under}
      </span>
      <span className="cb-tag__back">
        <b>{name}</b>
        {line(back)}
        {under}
      </span>
    </span>
  );
  return onPress ? (
    <button type="button" className={cls} aria-label={label} aria-pressed={toggles ? saved : undefined} aria-busy={pending === 'saving' || undefined} onClick={onPress}>
      {card}
    </button>
  ) : (
    <div className={cls} role="group" aria-label={label}>
      {card}
    </div>
  );
}
