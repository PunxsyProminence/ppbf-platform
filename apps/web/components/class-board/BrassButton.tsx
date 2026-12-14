/**
 * The big brass plate (Start class, Next, Finish) and the wooden tabs beside
 * it (Pause, End). `armed` paints a tab red for a press that needs a second
 * press; the second-press rule itself stays with the caller (ArmedButton).
 */
export function BrassButton({
  label,
  onPress,
  variant = 'plate',
  long = false,
  armed = false,
  disabled = false,
}: {
  label: string;
  onPress?: () => void;
  variant?: 'plate' | 'tab';
  long?: boolean;
  armed?: boolean;
  disabled?: boolean;
}) {
  const cls = variant === 'plate' ? `cb-plate${long ? ' cb-plate--long' : ''}` : `cb-tab${armed ? ' cb-tab--armed' : ''}`;
  return (
    <button type="button" className={cls} onClick={onPress} disabled={disabled}>
      {label}
    </button>
  );
}
