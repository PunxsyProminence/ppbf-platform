/**
 * A link to the athlete's own Pain/Soreness Report, for a page other than their
 * home. The mark opens the report once: AthleteWorkspace takes it out of the
 * address as it uses it, so a refresh, Back, or the next child on a shared
 * tablet does not land there again. It carries nothing anybody typed.
 */
export const PAIN_REPORT_MARK = 'report';
export const PAIN_REPORT_HREF = `/athlete/dashboard?tab=my-dashboard&${PAIN_REPORT_MARK}=pain`;
