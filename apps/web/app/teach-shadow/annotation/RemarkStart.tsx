'use client';

/*
 * RE-MARK THIS CLIP BLIND (lane PUNCH-1, item 3; plan #2390 s4.5).
 *
 * The server already does all of it: POST /api/pilot/calibration/annotation-set
 * with `remark: true` opens the caller's next pass on a clip whose latest own
 * pass is submitted, empty (nothing is copied), and from then on the earlier
 * pass is no longer served to them (blinding.ts rule 1). This is the button,
 * and the sentence that says what it does before it is pressed.
 *
 * It is shown only under a submitted pass. It records nothing about the
 * screen, the lighting or the device: no ruling asks for that, and no column
 * holds it.
 */
export default function RemarkStart({
  passNumber,
  busy,
  onRemark,
}: {
  /** The submitted pass on screen: 1 for a first reading. */
  passNumber: number;
  busy: boolean;
  onRemark: () => void;
}) {
  return (
    <div data-testid="remark-start" className="mt-[var(--s3)]">
      <p className="t-body text-[color:var(--bone-300)]">
        To read this clip again yourself, re-mark it blind. Pass {passNumber + 1} opens empty, and
        from then on this screen shows you that pass, not pass {passNumber}: a repeat reading counts
        only if it is made without the first. Pass {passNumber} stays submitted as it is.
      </p>
      <button type="button" className="btn mt-[var(--s3)]" disabled={busy} onClick={onRemark}>
        Re-mark this clip blind
      </button>
    </div>
  );
}
