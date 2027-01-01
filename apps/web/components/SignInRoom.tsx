import type { ReactNode } from 'react';

import { DEFAULT_PIN_LENGTH } from '@/src/server/pilot/pinPolicy';

import s from './SignInRoom.module.css';

/** The parts of the page, made once in SignInPanel.tsx for both drawings of it, and what the pad of keys may do. */
export interface SignInRoomProps {
  readonly topRail: ReactNode;
  readonly masthead: ReactNode;
  readonly refusedHere: ReactNode;
  readonly emailForm: ReactNode;
  readonly pinWords: ReactNode;
  readonly accountField: ReactNode;
  readonly pinField: ReactNode;
  readonly pinRefusal: ReactNode;
  readonly pinSubmit: ReactNode;
  readonly microsoft: ReactNode;
  readonly recorded: ReactNode;
  readonly help: ReactNode;
  readonly foot: ReactNode;
  /** How many digits are in, and never which: it is all the lock is told. */
  readonly pinCount: number;
  readonly onPinSubmit: () => void;
  readonly onDigit: (digit: string) => void;
  readonly onTakeBack: () => void;
  readonly onClear: () => void;
}

/** A padlock on the locker. Its dial goes on by the same amount for any digit, so it says how many are in and nothing else. */
function Lock({ count }: { readonly count: number }) {
  const ticks = Array.from({ length: 40 }, (_, i) => i);
  return (
    <div className={s.lock} aria-hidden="true">
      <svg viewBox="0 0 200 262">
        <defs>
          <linearGradient id="lock-bar" x1="0" x2="1">
            <stop offset="0" stopColor="#5d5a54" /><stop offset=".35" stopColor="#f0ece2" /><stop offset=".6" stopColor="#98938a" /><stop offset="1" stopColor="#3b3833" />
          </linearGradient>
          <radialGradient id="lock-case" cx=".36" cy=".28" r=".85">
            <stop offset="0" stopColor="#d9d4c8" /><stop offset=".45" stopColor="#8e897f" /><stop offset="1" stopColor="#37342f" />
          </radialGradient>
          <radialGradient id="lock-dial" cx=".4" cy=".32" r=".8">
            <stop offset="0" stopColor="#3a3733" /><stop offset="1" stopColor="#0b0a09" />
          </radialGradient>
        </defs>
        <path d="M52 128V68a48 48 0 0 1 96 0v60" fill="none" stroke="#15120f" strokeWidth="27" />
        <path d="M52 128V68a48 48 0 0 1 96 0v60" fill="none" stroke="url(#lock-bar)" strokeWidth="21" />
        <circle cx="100" cy="168" r="91" fill="url(#lock-case)" stroke="#15120f" strokeWidth="4" />
        <path d="M34 122l21 13M151 226l-15-19M160 118l-9 13M46 214l9-6" stroke="#2c2925" strokeWidth="1.6" opacity=".7" />
        <path d="M100 82l-7 13h14Z" fill="#a3211a" stroke="#15120f" strokeWidth="1.5" />
        <g className={s.dial} style={{ transform: `rotate(${count * 50}deg)` }}>
          <circle cx="100" cy="168" r="69" fill="url(#lock-dial)" stroke="#15120f" strokeWidth="3" />
          {ticks.map((tick) => (
            <path key={tick} d={tick % 5 ? 'M100 103v7' : 'M100 103v12'} transform={`rotate(${tick * 9} 100 168)`} stroke="#efe6d2" strokeWidth={tick % 5 ? 1.5 : 3} />
          ))}
          <circle cx="100" cy="168" r="33" fill="url(#lock-case)" stroke="#0b0a09" strokeWidth="3" />
          <path d="M100 138v60M73 153l54 30M127 153l-54 30" stroke="#2c2925" strokeWidth="2" opacity=".55" />
        </g>
      </svg>
      <p className={s.lamps}>
        {Array.from({ length: DEFAULT_PIN_LENGTH }, (_, i) => <i key={i} className={i < count ? s.lit : undefined} />)}
      </p>
    </div>
  );
}

/** A key says its number and nothing after: none stays lit, and none is announced. */
function Keys({ onDigit, onTakeBack, onClear }: Pick<SignInRoomProps, 'onDigit' | 'onTakeBack' | 'onClear'>) {
  const digit = (n: string) => <button key={n} type="button" className={s.key} onClick={() => onDigit(n)}>{n}</button>;
  return (
    <div className={s.keys} role="group" aria-label="Number keys" data-own>
      {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map(digit)}
      <button type="button" className={s.key} aria-label="Clear all the numbers" onClick={onClear}>C</button>
      {digit('0')}
      <button type="button" className={s.key} aria-label="Take back one number" onClick={onTakeBack}>←</button>
    </div>
  );
}

/**
 * SIGN-IN IN THE NEW LOOK: a wall of steel lockers. The email way in is a sheet
 * taped to a door, the PIN is the lock on the next one, Microsoft is a card below.
 *
 * It reads nothing and sends nothing. The order is Jason's (OD-2026-11-23-007),
 * on the screen and for a screen reader: Email Link, Account ID & PIN, Microsoft.
 */
export default function SignInRoom(page: SignInRoomProps) {
  return (
    <div className={s.lockers}>
      <div className={s.head}>
        {page.topRail}
        {page.masthead}
        {page.refusedHere}
      </div>
      <div className={s.ways}>
        <div className={s.sheet} data-paper>{page.emailForm}</div>
        <p className={s.or} aria-hidden="true">Or</p>
        <form
          aria-labelledby="signin-pin-heading"
          data-surface="kiosk"
          className={s.door}
          onSubmit={(event) => {
            event.preventDefault();
            page.onPinSubmit();
          }}
        >
          <div className={s.label} data-paper>{page.pinWords}</div>
          <div className={s.side}>
            <div className={s.tape} data-own>{page.accountField}</div>
            <Lock count={page.pinCount} />
          </div>
          <div className={s.side}>
            {page.pinField}
            <Keys onDigit={page.onDigit} onTakeBack={page.onTakeBack} onClear={page.onClear} />
            {page.pinRefusal}
            {page.pinSubmit}
          </div>
        </form>
        <p className={`${s.or} ${s.last}`} aria-hidden="true">Or</p>
        <div className={s.card} data-paper>{page.microsoft}</div>
      </div>
      <div className={s.foot}>
        {page.recorded}
        {page.help}
        {page.foot}
      </div>
    </div>
  );
}
