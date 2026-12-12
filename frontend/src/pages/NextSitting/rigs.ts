import type { Runbook, SheetSummary } from '../../api/schemas';
import { HARDWARE_LABELS } from '../../lib/metrics';

/** Rig display order: the Runbook's (mapkit.sitting.HARDWARE). */
export const RIG_ORDER = ['robot', 'bench-leg', 'bench-hand'] as const;

export const rigLabel = (rig: string): string => HARDWARE_LABELS[rig] ?? rig;

/**
 * Where a sheet stands. A rig's newest sheet, while the debrief has not closed it, is its new
 * Sitting: `ready` (nothing saved), `in-progress`, or `flown` (every step saved, debrief owed).
 * Any other sheet is past: `debriefed`, or never closed and superseded by a newer sheet of its
 * rig (`never-flown` with nothing saved, `not-debriefed` otherwise).
 */
export type SheetStatus =
  | 'ready'
  | 'in-progress'
  | 'flown'
  | 'debriefed'
  | 'never-flown'
  | 'not-debriefed';

/** The rig's new Sitting: its newest sheet if the debrief has not closed it, else null. */
export function newSheet(list: SheetSummary[], rig: string): SheetSummary | null {
  const newest = list.find((s) => s.rig === rig); // the list is newest first
  return newest !== undefined && newest.closed_at === null ? newest : null;
}

export function sheetStatus(s: SheetSummary, list: SheetSummary[]): SheetStatus {
  if (s.closed_at !== null) return 'debriefed';
  if (newSheet(list, s.rig)?.name === s.name)
    return s.saved === 0 ? 'ready' : s.saved < s.steps ? 'in-progress' : 'flown';
  return s.saved === 0 ? 'never-flown' : 'not-debriefed';
}

export interface RigState {
  rig: string;
  /** The rig's new Sitting, or null: the rig's tab is then disabled. */
  current: SheetSummary | null;
  /** Runbook rows waiting on this rig (Items with a `## Sitting` section). */
  waiting: number;
}

/** One entry per known rig in rig order, then any other rig a sheet names. */
export function rigStates(runbook: Runbook | undefined, list: SheetSummary[]): RigState[] {
  const waiting = new Map<string, number>();
  for (const g of runbook?.rigs ?? [])
    waiting.set(g.hardware, (waiting.get(g.hardware) ?? 0) + g.rows.length);
  const rigs = [
    ...new Set<string>([
      ...RIG_ORDER,
      ...list.map((s) => s.rig).filter((r) => !RIG_ORDER.includes(r as never)),
    ]),
  ];
  return rigs.map((rig) => ({
    rig,
    current: newSheet(list, rig),
    waiting: waiting.get(rig) ?? 0,
  }));
}

/** The rig to open: one with a Sitting in progress first, then the newest new Sitting. */
export function defaultRig(rigs: RigState[]): string | null {
  const live = rigs.filter((r) => r.current !== null);
  const started = live.find(
    (r) => r.current !== null && r.current.saved > 0 && r.current.saved < r.current.steps,
  );
  if (started !== undefined) return started.rig;
  let best: RigState | null = null;
  for (const r of live)
    if (best === null || (r.current?.date ?? '') > (best.current?.date ?? '')) best = r;
  return best?.rig ?? null;
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** `2026-12-12` (or a `2026-12-12 19:18` stamp) as `Sat 12 Dec`; anything else unchanged. */
export function shortDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (m === null) return iso;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return `${WEEKDAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}

/** ` #2` for a date and rig's second sheet (`2026-12-12-robot-2`), else empty. */
export function sheetSuffix(s: SheetSummary): string {
  const rest = s.name.slice(`${s.date}-${s.rig}`.length);
  const m = /^-(\d+)$/.exec(rest);
  return m === null ? '' : ` #${m[1]}`;
}
