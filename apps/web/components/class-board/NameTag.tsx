import { GLYPH, W } from './words';

/**
 * A name tag on the rack. It shows Here only when the server has saved the
 * check-in (ruling 3): `saving` while the request is out, `kept` while it
 * waits for wifi ("Kept, not saved yet"), `refused` when the server said no
 * (the tag stays as last saved and says so), `here` after the answer.
 *
 * `flag` is a restriction or a training hold, and optional (ruling 7).
 * `flagsRead: false` means holds could not be read, so the tag says "Last
 * known" or "? hold" instead of looking clear. `fresh` outlines a tag that
 * has just flipped. With no press it is not a button.
 */
export type Presence = 'here' | 'away' | 'saving' | 'kept' | 'refused';

export function NameTag({
  name,
  presence,
  flag = null,
  flagsRead = true,
  fresh = false,
  onPress,
}: {
  name: string;
  presence: Presence;
  flag?: 'restriction' | 'hold' | null;
  flagsRead?: boolean;
  fresh?: boolean;
  onPress?: () => void;
}) {
  const glyph = flag === 'restriction' ? GLYPH.stop : flag === 'hold' ? GLYPH.hold : GLYPH.here;
  const here = presence === 'here';
  const front = !flagsRead
    ? flag
      ? `${glyph} ${W.lastKnownShort}`
      : `${GLYPH.here} ${W.hereHoldUnknown}`
    : `${glyph} ${flag === 'restriction' ? W.noSparring : flag === 'hold' ? W.holdShort : W.here}`;
  const waiting = presence === 'saving' || presence === 'kept';
  const back = presence === 'saving' ? W.saving : presence === 'kept' ? W.kept : presence === 'refused' ? W.refused : `${flag && flagsRead ? `${glyph} ` : ''}${W.notHereYet}`;
  const cls = `cb-tag${flag ? ` cb-tag--${flag}` : ''}${here ? ' cb-tag--here' : ''}${waiting || presence === 'refused' ? ' cb-tag--wait' : ''}${fresh ? ' cb-tag--fresh' : ''}`;
  const card = (
    <span className="cb-tag__card">
      <span className="cb-tag__front" aria-hidden={!here}>
        <b>{name}</b>
        <span>{front}</span>
      </span>
      <span className="cb-tag__back" aria-hidden={here}>
        <b>{name}</b>
        <span>{back}</span>
      </span>
    </span>
  );
  return onPress ? (
    <button type="button" className={cls} aria-pressed={here} aria-busy={presence === 'saving' || undefined} onClick={onPress}>
      {card}
    </button>
  ) : (
    <div className={cls} role="listitem">
      {card}
    </div>
  );
}
