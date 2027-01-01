import { useEffect, useRef } from 'react';

/**
 * A one-time code is shown once and can never be read back, so once it is on the page it is brought into sight, clear of
 * the app's bars: the panel it came in, as much of it as fits, and always the code itself. The list beside it is read
 * again for each code and changes the page's height, so this is done a second time when that press is settled.
 */
export function useCodeInSight(newLook: boolean, issued: object | null, busy: boolean) {
  const panel = useRef<HTMLDivElement>(null);
  const code = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (!newLook || !issued) return;
    panel.current?.scrollIntoView?.({ block: 'nearest' });
    code.current?.scrollIntoView?.({ block: 'nearest' });
  }, [newLook, issued, busy]);
  return [panel, code] as const;
}
