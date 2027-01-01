'use client';

import type { ComponentProps, ReactNode } from 'react';

import { BlockKindIcon, blockKindWord } from '@/components/blockKindIcons';
import type { SessionScriptBlockRow } from '@/src/server/pilot/sessionScripts';
import s from './ClassFloor.module.css';

/**
 * THE LIVE CLASS IN THE NEW LOOK (issue #3131, lane C): a ringside scoreboard across the top, the plan in chalk
 * beside the round clock and who is here, and one sheet for the rest. SessionScriptLiveDelivery draws every
 * part and hands them over; nothing here reads, writes or decides anything.
 */

export interface ClassFloorProps {
  readonly title: ReactNode;
  /** The session's time so far, as the old look writes it. */
  readonly elapsed: string;
  /** 'none': the server says this session is not live, so no lamp is lit. */
  readonly lamp: 'running' | 'paused' | 'none';
  /** Running or paused in words, or that it is not live with the way to close the screen. Outside the guard. */
  readonly runState: ReactNode;
  /** What stops every control once the session is not live. */
  readonly guard: ComponentProps<'div'>;
  readonly controls: ReactNode;
  readonly said: ReactNode;
  /** Null for a plain session, which has no plan. */
  readonly slate: ReactNode;
  readonly timer: ReactNode;
  readonly presence: ReactNode;
  readonly tiles: ReactNode;
  /** The TV switch and the class this session runs. */
  readonly desk: ReactNode;
  /** Logging an intervention, ending the session. */
  readonly sheets: readonly ReactNode[];
}

const LAMPS = [null, 'paused', 'running'] as const;

export default function ClassFloor({ title, elapsed, lamp, runState, guard, controls, said, slate, timer, presence, tiles, desk, sheets }: ClassFloorProps) {
  return (
    <section aria-label="Live session delivery" className={s.floor}>
      <div className={s.score}>
        <div className={s.what}>{title}</div>
        <div className={s.time}>
          <span className={s.lamps} aria-hidden="true">{LAMPS.map((one, i) => <i key={i} data-lit={(one !== null && one === lamp) || undefined} />)}</span>
          <div className={s.glass} data-own=""><p aria-label="Elapsed delivery time">{elapsed}</p></div>
          <div className={s.state}>{runState}</div>
        </div>
      </div>
      <div {...guard} className={s.rest}>
        <div className={s.plates}>{controls}</div>
        <div className={s.said}>{said}</div>
        {/* Beside what the server says to it: a refused switch is answered in the line above. */}
        <div className={`mat-paper ${s.sheet} ${s.desk}`}>{desk}</div>
        {/* The round clock first: on an upright tablet it stands above the plan, on a wide screen beside it. */}
        <div className={s.two} data-plain={slate ? undefined : ''}>
          <div className={s.timer}>{timer}</div>
          {slate}
          <div className={`mat-paper ${s.sheet} ${s.who}`}>{presence}</div>
        </div>
        <div className={s.tiles}>{tiles}</div>
        <div className={`mat-paper ${s.sheet}`}>{sheets.map((sheet, i) => <div key={i} className={s.part}>{sheet}</div>)}</div>
      </div>
    </section>
  );
}

export interface ClassSlateProps {
  /** Still loading, or could not be loaded: the old look's own words. */
  readonly trouble: ReactNode;
  /** Null until the plan has been read. */
  readonly blocks: readonly SessionScriptBlockRow[] | null;
  readonly currentId: string | null;
  readonly minutes: (block: SessionScriptBlockRow) => string;
  readonly notableKind: string | undefined;
  /** What the current block says to do, and its drill's instructions. */
  readonly coaching: ReactNode;
  readonly offPlan: ReactNode;
  readonly locked: boolean;
  readonly onGoTo: (block: SessionScriptBlockRow) => void;
}

/** The plan in chalk: the block the class is on, then every block in order. */
export function ClassSlate({ trouble, blocks, currentId, minutes, notableKind, coaching, offPlan, locked, onGoTo }: ClassSlateProps) {
  const at = blocks?.findIndex((block) => block.block_id === currentId) ?? -1;
  const current = blocks?.[at];
  return (
    <div className={s.slate}>
      {trouble}
      {blocks && !current && offPlan}
      {current && (
        <div className={s.now}>
          <p className={s.gold}>Current block</p>
          <div data-own="">
            <h3>{current.block_label}</h3>
            <p className={s.facts}>
              <span className={`plaque ${s.minutes}`}>{minutes(current)}</span>
              {notableKind && <span>{notableKind}</span>}
              {current.scale_level && <span>Scale {current.scale_level}</span>}
            </p>
          </div>
          {coaching}
        </div>
      )}
      {blocks && (
        <div data-own="" className={s.all}>
          <h3>All blocks, in running order</h3>
          <ol>
            {blocks.map((block, i) => (
              <li key={block.block_id} aria-current={i === at ? 'step' : undefined}>
                <b aria-hidden="true">{i + 1}</b>
                <span className={s.block}>
                  <span>{block.block_label}</span>
                  <small>
                    <span className={`plaque ${s.minutes}`}>{minutes(block)}</span>
                    {blockKindWord(block.block_kind) && <span className={s.kind}><BlockKindIcon kind={block.block_kind} /><span>{blockKindWord(block.block_kind)}</span></span>}
                    {i === at ? <span className={s.gold}>Current</span> : at >= 0 && <span>{i < at ? 'Earlier' : 'Upcoming'}</span>}
                  </small>
                </span>
                {i !== at && <button type="button" onClick={() => onGoTo(block)} disabled={locked}>Go to this block</button>}
              </li>
            ))}
          </ol>
        </div>
      )}
    </div>
  );
}
