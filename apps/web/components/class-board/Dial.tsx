import { formatGymTimeOfDay } from '@/lib/gymTime';
import { dialAngle } from './clock';
import { W } from './words';

/**
 * A brass dial on the shelf: Here, Seats, Readings. It says its number in
 * words under the needle, so a screen reader gets it without the needle
 * (ruling 5). PACKAGE.md, failed-read table: a failed read is grey, has no
 * needle and says "Not read", never a number; an old reading (`at`) keeps a
 * grey needle, with the time it was read under the dial. `none` is a day with no class.
 */
export type DialReading =
  | { state: 'read'; value: number; of: number; at?: Date | string }
  | { state: 'notRead' }
  | { state: 'loading' }
  | { state: 'none' };

const MARKS = Array.from({ length: 9 }, (_, i) => i);

/** `note` is one short line under the dial, in its name too ("2 not validated", "Loading roster"). */
export function Dial({ label, reading, note, onPress }: { label: string; reading: DialReading; note?: string; onPress?: () => void }) {
  const angle = reading.state === 'read' ? dialAngle(reading.value, reading.of) : null;
  const shown = reading.state === 'read' && angle != null;
  /* An old reading stays old even when its time cannot be read: it never looks live. */
  const readAt = reading.state === 'read' ? reading.at : undefined;
  const old = readAt != null;
  const time = old ? formatGymTimeOfDay(readAt) : null;
  const at = old ? (time ? W.readAt(time) : W.lastReading) : null;
  const loading = reading.state === 'loading';
  const text = shown ? W.dialOf(reading.value, reading.of) : reading.state === 'none' ? W.dialNone : loading ? W.dialLoading : W.dialNotRead;
  const said = shown || reading.state === 'none' ? W.dialSr(label, at ? `${text}, ${at}` : text) : loading ? W.dialSrLoading(label) : W.dialSrNotRead(label);
  const name = note ? `${said} ${note}.` : said;
  const cls = `cb-dial${shown ? '' : ' cb-dial--nr'}${old ? ' cb-dial--old' : ''}`;
  const face = (
    <svg viewBox="0 0 400 370" aria-hidden="true">
      <path d="M45 199A154 154 0 0 1 353 199Z" className="cb-dial__well" />
      <path d="M61 198A138 138 0 0 1 337 198" className="cb-dial__arc" />
      {MARKS.map((i) => {
        const t = Math.PI * (1 - i / 8);
        const r2 = i % 4 ? 112 : 104;
        return <line key={i} x1={199 + Math.cos(t) * 126} y1={198 - Math.sin(t) * 126} x2={199 + Math.cos(t) * r2} y2={198 - Math.sin(t) * r2} className={i % 4 ? 'cb-dial__mark' : 'cb-dial__mark cb-dial__mark--big'} />;
      })}
      {shown ? (
        <g className="cb-dial__needle" style={{ transform: `rotate(${angle}deg)` }}>
          <path d="M189 198L196 74Q199 66 202 74L209 198Z" />
        </g>
      ) : null}
      <circle cx="199" cy="199" r="22" className="cb-dial__hub" />
      <text x="199" y="274" className="cb-dial__label">{label.toUpperCase()}</text>
      <text x="199" y="356" className="cb-dial__value">{text}</text>
    </svg>
  );
  const small = [at, note].filter(Boolean).join('. ');
  const under = small ? (
    <small className="cb-dial__at" aria-hidden="true">
      {small}
    </small>
  ) : null;
  return onPress ? (
    <button type="button" className={cls} aria-label={name} onClick={onPress}>
      {face}
      {under}
    </button>
  ) : (
    <div className={cls} role="img" aria-label={name}>
      {face}
      {under}
    </div>
  );
}
