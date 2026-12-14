import { W } from './words';

/**
 * A gym notice pinned beside the plan; three paper pictures take turns.
 * `text: null` is a list that never loaded: "Notices could not be read"
 * (PACKAGE.md). With no press it is not a button.
 */
export function PinnedNotice({ text, index, onPress }: { text: string | null; index: number; onPress?: () => void }) {
  if (text != null && text.trim() === '') return null;
  const cls = `cb-notice cb-notice--${(index % 3) + 1}`;
  const words = <span>{text ?? W.noticesNotRead}</span>;
  return onPress && text != null ? (
    <button type="button" className={cls} onClick={onPress}>
      {words}
    </button>
  ) : (
    <div className={cls}>{words}</div>
  );
}
