import { GLYPH, W } from './words';

/**
 * The "Needs you" bag. Red while a safety item (a pain report, an
 * escalation) is open, yellow for anything else, plain when nothing is
 * waiting. Red also carries the ▲ glyph, so colour is never the only
 * channel. `count: null` is a failed read: "Not checked", never 0
 * (PACKAGE.md, failed-read table).
 */
export function Bag({ count: given, urgent = false, onPress }: { count: number | null; urgent?: boolean; onPress?: () => void }) {
  /* A count that is not a whole number of things is not a reading. */
  const count = given != null && Number.isInteger(given) && given >= 0 ? given : null;
  const tone = count == null || count === 0 ? 'plain' : urgent ? 'red' : 'yellow';
  const name = count == null ? W.needsYouNotChecked : `${W.needsYouSr(count)}${tone === 'red' ? ` ${W.needsYouUrgent}` : ''}`;
  const inner = (
    <>
      <span className={`cb-bag__pic cb-bag__pic--${tone}`}>
        <span className="cb-bag__n" aria-hidden="true">
          {count == null ? GLYPH.unknown : tone === 'red' ? `${GLYPH.stop}${count}` : count}
        </span>
      </span>
      <small aria-hidden="true">{count == null ? W.notChecked : W.needsYou}</small>
    </>
  );
  return onPress ? (
    <button type="button" className="cb-bag" aria-label={name} onClick={onPress}>
      {inner}
    </button>
  ) : (
    <div className="cb-bag" role="img" aria-label={name}>
      {inner}
    </div>
  );
}
