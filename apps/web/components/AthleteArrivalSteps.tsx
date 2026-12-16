/**
 * THE ARRIVAL STEPS (ARRIVAL-1 PR c; owner, 2026-12-15, "Yes, as mocked").
 *
 * Under Report pain and the hold, on How I feel today: the three things an
 * athlete does at the door, in order, each marked "✓ Done" once today's record
 * of it is in hand. It is a progress strip, not three more buttons: the mock
 * draws it so, and a second "I'm here" beside the card's own would look like
 * it marks attendance.
 *
 * DONE ONLY FROM A RECORD IN HAND. The workspace works each mark out from a
 * read the page already makes (attendance, today's check-in, the session
 * read). A read still loading or failed leaves the step plain, the same as
 * not done: the strip never says "not done" when it does not know, and never
 * says "Done" without the record.
 *
 * Colour is never the only sign (Law 3): a finished step says "✓ Done". Its
 * underline is brass, not --cleared, which is the safety ladder's colour.
 */

export interface ArrivalStepsDone {
  /** Marked present for one of today's classes. */
  readonly here: boolean;
  /** Today's check-in is on record. */
  readonly feel: boolean;
  /** Training started today (open now, or ended today). */
  readonly training: boolean;
}

const STEPS = [
  { key: 'here', label: "I'm here" },
  { key: 'feel', label: 'How I feel' },
  { key: 'training', label: 'Training' },
] as const;

export default function AthleteArrivalSteps({ done }: { readonly done: ArrivalStepsDone }) {
  return (
    <ol
      /* role="list": Safari drops a list's semantics under list-style: none. */
      role="list"
      aria-label="Arrival steps"
      data-section="arrival-steps"
      /* Its own dark ground, as the cards beside it bring theirs: My Corner's
         canvas is light, and bone type straight on it read at 1.9:1. */
      className="mat-leather rounded-[var(--r-lg)] grid grid-cols-3 gap-[var(--s3)] list-none m-0 px-[var(--s3)] pt-[var(--s3)] pb-[var(--s2)]">
      {STEPS.map(({ key, label }) => (
        <li
          key={key}
          className="border-b-4 px-[var(--s1)] pb-[var(--s2)] text-center"
          style={{
            borderColor: done[key] ? 'var(--brass-400)' : 'var(--hide-600)',
            color: 'var(--bone-200)',
            fontSize: 'var(--t-md)',
            lineHeight: 1.15,
          }}
        >
          {label}
          {done[key] ? (
            <span className="block" style={{ color: 'var(--brass-300)' }}>
              <span aria-hidden="true">✓ </span>Done
            </span>
          ) : null}
        </li>
      ))}
    </ol>
  );
}
