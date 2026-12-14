'use client';

import { useCallback, useState } from 'react';

import { apiBase } from '@/lib/apiBase';
import { roleRoutes } from '@/components/roleRoutes';
import { formatGymCustom } from '@/src/lib/gymTime';
import { useRereadOnReturn } from './useRereadOnReturn';

// Mirrors the closed vocabularies in src/server/pilot/announcements.ts and the
// check constraints behind them. Declared here as well because this module is
// client-side and must not pull the database layer into the bundle;
// announcementBanner.test.tsx asserts the two lists stay identical.
export const ANNOUNCEMENT_PLACEMENTS = [
  'gym_notices',
  'athlete_workspace',
  'coach_workspace',
  'parent_hub',
  'everywhere',
] as const;

export type AnnouncementPlacement = (typeof ANNOUNCEMENT_PLACEMENTS)[number];

export const ANNOUNCEMENT_KINDS = ['notice', 'motivation'] as const;

export type AnnouncementKind = (typeof ANNOUNCEMENT_KINDS)[number];

export const PLACEMENT_LABELS: Record<AnnouncementPlacement, string> = {
  gym_notices: 'Gym Notices (sign-in page)',
  athlete_workspace: 'Athlete Workspace',
  coach_workspace: 'Coach Workspace',
  parent_hub: 'Parent Hub',
  everywhere: 'Everywhere',
};

export const KIND_LABELS: Record<AnnouncementKind, string> = {
  notice: 'Notice',
  motivation: 'Motivation',
};

export interface AnnouncementItem {
  announcement_id: string;
  message: string;
  author_name: string;
  author_role: string;
  created_at: string;
  placement: AnnouncementPlacement;
  kind: AnnouncementKind;
  active: boolean;
  starts_at: string | null;
  ends_at: string | null;
}

export type AnnouncementLifecycle = 'live' | 'scheduled' | 'expired' | 'retired';

export const LIFECYCLE_LABELS: Record<AnnouncementLifecycle, string> = {
  live: 'LIVE',
  scheduled: 'SCHEDULED',
  expired: 'EXPIRED',
  retired: 'RETIRED',
};

/**
 * Where a single record stands right now. A null bound is an unset bound, not
 * a closed one, so it never on its own keeps an item off a surface.
 */
export function announcementLifecycle(item: AnnouncementItem, now: number = Date.now()): AnnouncementLifecycle {
  if (!item.active) {
    return 'retired';
  }

  const startsAt = item.starts_at ? Date.parse(item.starts_at) : null;
  if (startsAt !== null && !Number.isNaN(startsAt) && startsAt > now) {
    return 'scheduled';
  }

  const endsAt = item.ends_at ? Date.parse(item.ends_at) : null;
  if (endsAt !== null && !Number.isNaN(endsAt) && endsAt <= now) {
    return 'expired';
  }

  return 'live';
}

export function announcementReachesPlacement(item: AnnouncementItem, placement: AnnouncementPlacement): boolean {
  return item.placement === placement || item.placement === 'everywhere';
}

/**
 * The byline's role in plain words (#1542, FC-07): the stored author_role is
 * 'coach', 'admin' or a board seat ('board-treasurer', ...), and a reader sees
 * "Coach", "Admin" or "Treasurer". Same vocabulary as /notices (roleRoutes),
 * so the two cannot drift; a value roleRoutes has no label for prints as
 * stored rather than as a blank.
 */
export function bylineRoleLabel(role: string): string {
  return roleRoutes.find((route) => route.role === role)?.label ?? role;
}

export function formatAnnouncementTime(value: string): string {
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) {
    return value;
  }

  try {
    return formatGymCustom(parsed, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }) ?? value;
  } catch {
    return value;
  }
}

interface AnnouncementBannerProps {
  readonly placement: AnnouncementPlacement;
  readonly kind?: AnnouncementKind;
  readonly limit?: number;
  /**
   * 'public' reads the signed-out feed, which serves only the default
   * organization's Gym Notices; every other surface is behind the session.
   */
  readonly source?: 'session' | 'public';
  readonly heading?: string;
  /** A line under the heading saying what this section is (FC-07). */
  readonly note?: string;
  readonly className?: string;
  readonly showByline?: boolean;
}

/**
 * Draws whatever an author has made live on one surface.
 *
 * Three rules hold whatever happens to the request: nothing is rendered when
 * there is nothing live, a failed read renders nothing rather than an error
 * that would sit on top of the page's real work, and an item outside its
 * schedule window or already retired is never drawn.
 */
export default function AnnouncementBanner({
  placement,
  kind = 'notice',
  limit = 3,
  source = 'session',
  heading,
  note,
  className,
  showByline,
}: Readonly<AnnouncementBannerProps>) {
  const [items, setItems] = useState<AnnouncementItem[]>([]);

  // Read on mount and again when the screen comes back into view, so a retired
  // or expired notice leaves an open screen (REREAD-1). The lifecycle filter
  // below runs on every read.
  const read = useCallback(async (signal: AbortSignal) => {
    try {
      const response = source === 'public'
        ? await fetch(`${apiBase()}/api/pilot/announcements/public?limit=${limit}`, {
          method: 'GET',
          credentials: 'include',
          signal,
        })
        : await fetch(`${apiBase()}/api/pilot/announcements/get`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ placement, kind, limit }),
          signal,
        });

      if (!response.ok) {
        if (!signal.aborted) setItems([]);
        return;
      }

      const payload = (await response.json()) as { ok?: boolean; announcements?: AnnouncementItem[] };
      if (signal.aborted) return;
      if (payload.ok !== true) {
        setItems([]);
        return;
      }

      setItems(
        (payload.announcements ?? []).filter(
          (item) => announcementReachesPlacement(item, placement)
            && item.kind === kind
            && announcementLifecycle(item) === 'live',
        ),
      );
    } catch {
      // A banner is decoration on top of whatever the page is really for.
      // It stays silent and empty rather than reporting its own failure.
      if (!signal.aborted) setItems([]);
    }
  }, [placement, kind, limit, source]);
  useRereadOnReturn(read);

  if (items.length === 0) {
    return null;
  }

  const withByline = showByline ?? kind === 'notice';

  return (
    <section
      aria-label={heading ?? KIND_LABELS[kind]}
      className={className ?? 'rounded-lg border border-[rgba(0,0,0,0.12)]  p-3'}
    >
      {heading ? <p className="mb-2 text-xs font-semibold">{heading}</p> : null}
      {note ? <p className="mb-2 text-xs opacity-75">{note}</p> : null}
      <div className="space-y-2">
        {items.map((item) => (
          <article
            key={item.announcement_id}
            className="rounded-2xl border border-[rgba(0,0,0,0.12)] px-4 py-3 shadow-[var(--shadow-sm)]"
          >
            <p className="text-sm leading-6">{item.message}</p>
            {withByline ? (
              <p className="mt-2 text-[11px] font-mono uppercase tracking-[0.08em] opacity-60">
                By {item.author_name} ({bylineRoleLabel(item.author_role)}) - {formatAnnouncementTime(item.created_at)}
              </p>
            ) : null}
          </article>
        ))}
      </div>
    </section>
  );
}
