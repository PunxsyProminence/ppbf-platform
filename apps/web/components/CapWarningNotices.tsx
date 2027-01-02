// How one saved sparring entry compares with the coach-set cap, in the server's
// own sentences (athleteContactCaps.ts, entryCapWarnings). One block for the
// coach's Sparring Record and the Sparring Log, so both say the same words.
// The entry has already saved; nothing here blocks it (OD-2026-10-04-004).

export interface CapWarning { kind: string; message: string }

export function isCapWarningList(value: unknown): value is CapWarning[] {
  return Array.isArray(value)
    && value.every((w) => w && typeof w.kind === 'string' && typeof w.message === 'string');
}

/** Only these two mean the entry went OVER the cap; the rest mean it could not be fully checked. */
const OVER_KINDS: ReadonlySet<string> = new Set(['stage_above_cap', 'hard_open_days_over_cap']);

// Gym-floor size: the kiosk type floor does not reach the unlayered .alert-* sizes.
const TEXT = { fontSize: 'var(--t-md)' } as const;
const TITLE = { fontSize: 'var(--t-md)', lineHeight: 1.25 } as const;

/**
 * Titled by what the warnings ARE: "over" only for an actual overage; a stage
 * not recorded, a cap that could not be read or a count that failed is "not
 * checked", never "over". `uncheckedRole` announces that second block where the
 * page asks for it.
 */
export default function CapWarningNotices({ warnings, uncheckedRole }: {
  warnings: readonly CapWarning[];
  uncheckedRole?: 'status';
}) {
  const over = warnings.filter((w) => OVER_KINDS.has(w.kind));
  const unchecked = warnings.filter((w) => !OVER_KINDS.has(w.kind));
  const notice = (role: 'alert' | 'status' | undefined, testId: string, title: string, shown: readonly CapWarning[]) => (
    <div className="alert alert--warning" role={role} data-testid={testId}>
      <span className="alert-icon" aria-hidden="true">▲</span>
      <div className="alert-body">
        <p className="alert-title" style={TITLE}>{title}</p>
        {shown.map((warning) => (
          <p key={warning.kind} className="alert-msg" style={TEXT}>{warning.message}</p>
        ))}
      </div>
    </div>
  );
  return (
    <>
      {over.length > 0 && notice('alert', 'spar-cap-warnings', 'Over the coach-set cap', over)}
      {unchecked.length > 0 && notice(uncheckedRole, 'spar-cap-unchecked', 'Not fully checked against the cap', unchecked)}
    </>
  );
}
