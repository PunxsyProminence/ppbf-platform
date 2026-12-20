'use client';

import { useCallback, useRef, useState } from 'react';

import { apiBase } from '@/lib/apiBase';
import { TARGET_UNIT_WORDS, type TargetKind } from '@/src/shared/ownPlanLines';

import { useRereadOnReturn } from './useRereadOnReturn';

// The athlete's read of their OWN coach-set plan (GET /api/pilot/athlete/nutrition-plan, NUTRI-2 N2-11a): the parts this card shows are the targets in force per kind and the supervision words.
// Strict: a target or the supervision that is not exactly what the route promises fails the read, never shown in part. The reading is `loading`, `failed` (said in words by the caller, never
// silence) or `ready`.

export interface OwnTarget {
  readonly value_min: number | null;
  readonly value_max: number | null;
}

export interface OwnPlan {
  readonly targets: Readonly<Record<TargetKind, OwnTarget | null>>;
  readonly supervision: { readonly text: string } | null;
}

export type OwnPlanRead = { readonly state: 'loading' } | { readonly state: 'failed' } | { readonly state: 'ready'; readonly plan: OwnPlan };

const KINDS = Object.keys(TARGET_UNIT_WORDS) as TargetKind[];
const isNumberOrNull = (value: unknown): value is number | null => value === null || (typeof value === 'number' && Number.isFinite(value));

export function asOwnPlan(payload: unknown): OwnPlan | null {
  if (payload === null || typeof payload !== 'object') return null;
  const body = payload as Record<string, unknown>;
  const rawTargets = body.targets;
  if (rawTargets === null || typeof rawTargets !== 'object') return null;
  const targets = {} as Record<TargetKind, OwnTarget | null>;
  for (const kind of KINDS) {
    const raw = (rawTargets as Record<string, unknown>)[kind];
    if (raw === null) { targets[kind] = null; continue; }
    if (raw === undefined || typeof raw !== 'object') return null;
    const { value_min: valueMin, value_max: valueMax } = raw as Record<string, unknown>;
    if (!isNumberOrNull(valueMin) || !isNumberOrNull(valueMax)) return null;
    targets[kind] = { value_min: valueMin, value_max: valueMax };
  }
  // The route always sends the key: a response without it is not the plan, so the whole read fails rather than reading as "no supervision set".
  if (!('supervision' in body)) return null;
  const rawSupervision = body.supervision;
  let supervision: OwnPlan['supervision'] = null;
  if (rawSupervision !== null && rawSupervision !== undefined) {
    const text = (rawSupervision as Record<string, unknown>)?.text;
    if (typeof rawSupervision !== 'object' || typeof text !== 'string' || text.trim() === '') return null;
    supervision = { text };
  }
  return { targets, supervision };
}

/** One read of the athlete's own plan, re-read when the screen comes back into view. */
export function useOwnNutritionPlan(): OwnPlanRead {
  const [read, setRead] = useState<OwnPlanRead>({ state: 'loading' });
  const newest = useRef(0);
  const loadedOnce = useRef(false);
  const readAgain = useCallback(async (signal: AbortSignal) => {
    const mine = ++newest.current;
    const fail = () => {
      if (!signal.aborted && mine === newest.current && !loadedOnce.current) setRead({ state: 'failed' });
    };
    try {
      const response = await fetch(`${apiBase()}/api/pilot/athlete/nutrition-plan`, { method: 'GET', credentials: 'include', signal });
      if (signal.aborted || mine !== newest.current) return;
      if (!response?.ok) return fail();
      const plan = asOwnPlan(await response.json());
      if (signal.aborted || mine !== newest.current) return;
      if (!plan) return fail();
      loadedOnce.current = true;
      setRead({ state: 'ready', plan });
    } catch {
      fail();
    }
  }, []);
  useRereadOnReturn(readAgain);
  return read;
}
