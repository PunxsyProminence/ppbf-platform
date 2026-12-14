import { W } from './words';

/**
 * A gym notice pinned beside the plan; three paper pictures take turns.
 * At most four lines show, inside the paper's torn edge; a longer notice ends
 * in "..." and the press shows it whole (the caller's).
 * `text: null` is a list that never loaded: "Notices could not be read"
 * (PACKAGE.md). With no press it is not a button.
 */
export function PinnedNotice({ text, index, onPress }: { text: string | null; index: number; onPress?: () => void }) {
  if (text != null && text.trim() === '') return null;
  const cls = `cb-notice cb-notice--${(index % 3) + 1}`;
  /* At most four lines show, cut with "..." by the stylesheet; the whole text stays in the press's name. */
  const words = (
    <span className="cb-notice__words">
      <span className="cb-notice__t">{text ?? W.noticesNotRead}</span>
    </span>
  );
  return onPress && text != null ? (
    <button type="button" className={cls} onClick={onPress}>
      {words}
    </button>
  ) : (
    <div className={cls}>{words}</div>
  );
}
