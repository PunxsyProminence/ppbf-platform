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
 */
export type Pending = 'saving' | 'kept' | 'refused';

export function NameTag({
  name,
  saved,
  pending,
  flag = null,
  flagsRead = true,
  fresh = false,
  onPress,
}: {
  name: string;
  saved: boolean;
  pending?: Pending;
  flag?: 'restriction' | 'hold' | null;
  flagsRead?: boolean;
  fresh?: boolean;
  onPress?: () => void;
}) {
  const glyph = flag === 'restriction' ? GLYPH.stop : flag === 'hold' ? GLYPH.hold : GLYPH.here;
  const flagWord = flag === 'restriction' ? W.noSparring : flag === 'hold' ? W.holdYourCall : null;
  const pendingWord = pending === 'saving' ? W.saving : pending === 'kept' ? W.kept : pending === 'refused' ? W.refused : null;
  /* A flag or unread holds always keep their words; a tap in flight adds its own line, never replacing them. */
  const marked = flag != null || !flagsRead;
  const front = !flagsRead ? (flag ? `${glyph} ${W.lastKnownShort}` : `${GLYPH.here} ${W.hereHoldUnknown}`) : `${glyph} ${flag === 'restriction' ? W.noSparring : flag === 'hold' ? W.holdShort : W.here}`;
  const back = flag ? `${glyph} ${W.notHereYet}` : flagsRead ? W.notHereYet : W.notHereHoldUnknown;
  const line = (status: string) =>
    pendingWord && !marked ? (
      <em className="cb-tag__wait">{pendingWord}</em>
    ) : (
      <>
        <span>{status}</span>
        {pendingWord ? <em className="cb-tag__wait">{pendingWord}</em> : null}
      </>
    );
  const label = [
    name,
    saved ? W.here : W.notHereYet,
    flagWord ? (flagsRead ? flagWord : `${flagWord}, ${W.lastKnownShort.toLowerCase()}`) : flagsRead ? null : W.holdsNotRead,
    pendingWord,
  ]
    .filter(Boolean)
    .join(', ');
  const cls = `cb-tag${flag ? ` cb-tag--${flag}` : ''}${saved ? ' cb-tag--here' : ''}${pending ? ' cb-tag--wait' : ''}${fresh ? ' cb-tag--fresh' : ''}`;
  const card = (
    <span className="cb-tag__card" aria-hidden="true">
      <span className="cb-tag__front">
        <b>{name}</b>
        {line(front)}
      </span>
      <span className="cb-tag__back">
        <b>{name}</b>
        {line(back)}
      </span>
    </span>
  );
  return onPress ? (
    <button type="button" className={cls} aria-label={label} aria-pressed={saved} aria-busy={pending === 'saving' || undefined} onClick={onPress}>
      {card}
    </button>
  ) : (
    <div className={cls} role="group" aria-label={label}>
      {card}
    </div>
  );
}
