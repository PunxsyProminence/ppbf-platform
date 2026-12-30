import s from './KeyWindow.module.css';

/** One cut for each digit a PIN has: where on the blade, and how deep. The same six on everybody's key. */
const CUTS = [[142, 14], [168, 9], [194, 17], [220, 7], [246, 15], [272, 11]] as const;

/** Down the bitted edge of the blade, with the first `cuts` cuts taken out of it. */
const edge = (cuts: number) => CUTS.slice(0, cuts).map(([at, deep]) => `V${at - 11}L${82 - deep} ${at - 4}V${at + 4}L82 ${at + 11}`).join('');

function Key({ cuts, old = false, tagged = false }: { readonly cuts: number; readonly old?: boolean; readonly tagged?: boolean }) {
  const metal = old ? 'key-iron' : 'key-brass';
  return (
    <svg className={old ? `${s.key} ${s.old}` : s.key} viewBox="0 0 128 330">
      <defs>
        <linearGradient id={metal} x1="0" x2="1" y2=".35">
          {old
            ? <><stop offset="0" stopColor="#8b8478" /><stop offset=".45" stopColor="#5d564c" /><stop offset="1" stopColor="#37312a" /></>
            : <><stop offset="0" stopColor="#ffe9a8" /><stop offset=".4" stopColor="#d9a441" /><stop offset="1" stopColor="#8a5c17" /></>}
        </linearGradient>
      </defs>
      <g fill={`url(#${metal})`} stroke="#17100b" strokeWidth="4" strokeLinejoin="round">
        <path d={`M46 112H82${edge(cuts)}V298L65 320L46 302Z`} />
        <path fillRule="evenodd" d="M64 6C94 6 116 28 116 58C116 84 102 102 86 108V118H42V108C26 102 12 84 12 58C12 28 34 6 64 6ZM64 20A12 12 0 1 0 64 44A12 12 0 1 0 64 20Z" />
      </g>
      <path d="M56 124V292" stroke="#17100b" strokeWidth="5" opacity=".45" />
      <path d="M30 74A38 38 0 0 0 98 74" fill="none" stroke="#17100b" strokeWidth="3" opacity=".4" />
      <path d="M24 50A42 42 0 0 1 44 22" fill="none" stroke="#fff8e6" strokeWidth="5" strokeLinecap="round" opacity={old ? .18 : .6} />
      {/* Where the wheel has just been, the brass is bright. */}
      {old ? null : CUTS.slice(0, cuts).map(([at, deep]) => <path key={at} className={s.cut} d={`M80 ${at - 10}L${80 - deep} ${at - 4}V${at + 4}L80 ${at + 10}`} />)}
      {tagged ? (
        <g className={s.ticket}>
          <path d="M64 32C40 60 24 90 22 132" fill="none" stroke="#efe6d2" strokeWidth="4" />
          <path d="M8 138L20 122H36L48 138V214H8Z" fill="#dec48e" stroke="#17100b" strokeWidth="4" strokeLinejoin="round" />
          <circle cx="28" cy="138" r="5" fill="#17100b" />
        </g>
      ) : null}
    </svg>
  );
}

/** The envelope the link came in: shut while the window is asked, then slit open. */
function Letter({ opened }: { readonly opened: boolean }) {
  return (
    <svg className={s.letter} viewBox="0 0 200 130">
      <path d="M5 26H195V125H5Z" fill="#ece2c6" stroke="#17100b" strokeWidth="5" strokeLinejoin="round" />
      {opened
        ? <path d="M5 26L100 4L195 26L100 84Z" fill="#c9b98f" stroke="#17100b" strokeWidth="5" strokeLinejoin="round" />
        : <path d="M5 26L100 88L195 26" fill="#e0d3b0" stroke="#17100b" strokeWidth="5" strokeLinejoin="round" />}
      <path d="M5 125L78 74M195 125L122 74" stroke="#17100b" strokeWidth="3" opacity=".45" />
    </svg>
  );
}

export interface KeyWindowProps {
  /** How many digits of the new PIN are in, and never which: it is all the window is told. A finished key has them all. */
  readonly cuts: number | 'all';
  /** The key that is on its way out, beside the new one. */
  readonly old?: boolean;
  /** The key is finished: it hangs on its hook with a tag. */
  readonly tagged?: boolean;
  /** Nobody comes in with what they brought: the shutter is down. */
  readonly shut?: boolean;
  readonly letter?: 'sealed' | 'opened';
}

/**
 * THE KEY WINDOW BY THE DOOR, where somebody gets in for the first time: the gym's keys on their board behind the bars,
 * and in front of them the key that is being cut. It reads nothing, sends nothing and says nothing: every word and every
 * state is on the page beside it, so a screen reader is not read this.
 */
export default function KeyWindow({ cuts, old = false, tagged = false, shut = false, letter }: KeyWindowProps) {
  return (
    <div className={shut ? `${s.window} ${s.shut}` : s.window} aria-hidden="true">
      <div className={s.hook}>
        {old ? <Key cuts={CUTS.length} old /> : null}
        {letter === 'sealed' ? null : <Key cuts={cuts === 'all' ? CUTS.length : cuts} tagged={tagged} />}
      </div>
      {letter ? <Letter opened={letter === 'opened'} /> : null}
      <div className={s.shutter} />
      <div className={s.ledge} />
    </div>
  );
}
