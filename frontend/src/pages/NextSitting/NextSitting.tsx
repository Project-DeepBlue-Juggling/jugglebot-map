import { useEffect, useState, type ReactNode } from 'react';
import clsx from 'clsx';
import { ApiError } from '../../api/client';
import {
  useRunbook,
  useSaveSheetStep,
  useSaveSittingResult,
  useSheet,
  useSheets,
} from '../../api/hooks';
import type { SheetSummary } from '../../api/schemas';
import { RigChip } from '../../ui/RigChip';
import { useToast } from '../../ui/useToast';
import {
  defaultRig,
  newSheet,
  rigLabel,
  rigStates,
  sheetStatus,
  sheetSuffix,
  shortDate,
  type RigState,
  type SheetStatus,
} from './rigs';
import { copyText } from './copyText';
import { NextSittingView } from './NextSittingView';
import { SheetView } from './SheetView';
import { localTime, localTimeSeconds, localToday } from './today';

const noop = () => {};

export interface NextSittingProps {
  /** Opens the shared drawer for a task (the shell wires the drawer). */
  onOpen?: (taskId: string) => void;
}

/**
 * The Next Sitting route: one tab per rig, enabled while the rig has a new Sitting (its newest
 * sheet, until the debrief closes it), each with a pill counting the Items waiting on that rig.
 * Past sheets sit behind "Past Sittings"; "All Items" (the per-Item Runbook) behind a toggle.
 * With no sheet at all it says so and shows the Runbook.
 */
export default function NextSitting({ onOpen = noop }: NextSittingProps) {
  const sheets = useSheets();
  const runbookQuery = useRunbook();
  const [pickedRig, setPickedRig] = useState<string | null>(null);
  const [past, setPast] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [allItems, setAllItems] = useState(false);
  const list = sheets.data?.sheets ?? [];
  const rigs = rigStates(runbookQuery.data, list);
  const rig =
    pickedRig !== null && rigs.some((r) => r.rig === pickedRig && r.current !== null)
      ? pickedRig
      : defaultRig(rigs);
  const current = rigs.find((r) => r.rig === rig)?.current ?? null;
  const pastSheet = past === null ? null : (list.find((s) => s.name === past) ?? null);
  const name = pastSheet?.name ?? current?.name ?? null;
  const sheet = useSheet(name);
  const saveStep = useSaveSheetStep();
  const toast = useToast();
  if (sheets.error !== null) {
    return <div className="p-6 text-red-600 dark:text-red-400">Could not load Next Sitting.</div>;
  }
  if (sheets.data === undefined) {
    return <div className="p-6 text-slate-500 dark:text-slate-400">Loading Next Sitting…</div>;
  }
  if (list.length === 0) {
    return (
      <div className="h-full overflow-auto">
        <p className="px-6 pt-6 text-sm text-slate-500 dark:text-slate-400">
          No sheet yet: run /sitting-sheet &lt;rig&gt; in a Claude Session. The per-Item view is
          below.
        </p>
        <RunbookPage onOpen={onOpen} />
      </div>
    );
  }
  const toggleClass = 'shrink-0 text-sm text-slate-600 underline dark:text-slate-300';
  const allItemsLink = (
    <button
      type="button"
      aria-pressed={false}
      onClick={() => setAllItems(true)}
      className={toggleClass}
    >
      All Items
    </button>
  );
  if (allItems) {
    return (
      <div className="h-full overflow-auto">
        <RunbookPage
          onOpen={onOpen}
          toolbar={
            <button
              type="button"
              aria-pressed={true}
              onClick={() => setAllItems(false)}
              className={clsx(toggleClass, 'ml-auto')}
            >
              Back to the sheet
            </button>
          }
        />
      </div>
    );
  }
  const pick = (s: SheetSummary) => {
    if (newSheet(list, s.rig)?.name === s.name) {
      setPickedRig(s.rig);
      setPast(null);
    } else setPast(s.name);
    setHistoryOpen(false);
  };
  return (
    <div className="h-full overflow-auto">
      <div className="flex flex-wrap items-end gap-x-4 gap-y-2 px-6 pt-4">
        <h1 className="pb-1.5 text-xl font-semibold">Next Sitting</h1>
        <RigTabs
          rigs={rigs}
          selected={pastSheet === null ? rig : null}
          onPick={(r) => {
            setPickedRig(r);
            setPast(null);
          }}
        />
        {pastSheet === null && current !== null && (
          <span className="pb-2.5">
            <StatusChip status={sheetStatus(current, list)} sheet={current} />
          </span>
        )}
        <button
          type="button"
          onClick={() => setHistoryOpen(true)}
          className="ml-auto pb-2 text-xs text-slate-500 underline hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200"
        >
          Past Sittings ({list.length})
        </button>
      </div>
      {name === null ? (
        <div className="flex flex-wrap items-center gap-3 px-6 pt-8 text-slate-500 dark:text-slate-400">
          <span>
            No new Sitting on any rig: run /sitting-sheet &lt;rig&gt; in a Claude Session.
          </span>
          {allItemsLink}
        </div>
      ) : sheet.error !== null ? (
        <div className="p-6 text-red-600 dark:text-red-400">Could not load the sheet.</div>
      ) : sheet.data === undefined ? (
        <div className="p-6 text-slate-500 dark:text-slate-400">Loading the sheet…</div>
      ) : (
        <div className="p-2 sm:p-4">
          {pastSheet !== null && (
            <PastBanner
              sheet={pastSheet}
              status={sheetStatus(pastSheet, list)}
              onBack={() => setPast(null)}
            />
          )}
          <SheetView
            key={sheet.data.name}
            sheet={sheet.data}
            trailing={allItemsLink}
            onOpen={onOpen}
            onSaveStep={async (n, body) => {
              try {
                await saveStep.mutateAsync({
                  name: sheet.data.name,
                  n,
                  body: { ...body, date: localToday(), time: localTimeSeconds() },
                });
                toast.success(`Step ${n} saved`);
                return true;
              } catch (err) {
                toast.error('Could not save', err instanceof ApiError ? err.message : String(err));
                return false;
              }
            }}
          />
        </div>
      )}
      {historyOpen && (
        <PastSittingsDialog
          list={list}
          shown={name}
          onPick={pick}
          onClose={() => setHistoryOpen(false)}
        />
      )}
    </div>
  );
}

/** The per-Item Runbook: loads it and saves a row's result with the save date and time. */
function RunbookPage({
  onOpen,
  toolbar,
}: {
  onOpen: (taskId: string) => void;
  toolbar?: ReactNode;
}) {
  const runbook = useRunbook();
  const save = useSaveSittingResult();
  const toast = useToast();
  if (runbook.error !== null) {
    return <div className="p-6 text-red-600 dark:text-red-400">Could not load Next Sitting.</div>;
  }
  if (runbook.data === undefined) {
    return <div className="p-6 text-slate-500 dark:text-slate-400">Loading Next Sitting…</div>;
  }
  return (
    <NextSittingView
      runbook={runbook.data}
      onOpen={onOpen}
      toolbar={toolbar}
      onSave={async (id, verdict, notes) => {
        try {
          await save.mutateAsync({ id, date: localToday(), time: localTime(), verdict, notes });
          toast.success('Result saved');
          return true;
        } catch (err) {
          toast.error('Could not save', err instanceof ApiError ? err.message : String(err));
          return false;
        }
      }}
    />
  );
}

const STATUS: Record<SheetStatus, { label: string; cls: string }> = {
  ready: { label: 'Ready', cls: 'bg-sky-100 text-sky-800 dark:bg-sky-900/60 dark:text-sky-200' },
  'in-progress': {
    label: 'In progress',
    cls: 'bg-amber-100 text-amber-800 dark:bg-amber-900/60 dark:text-amber-200',
  },
  flown: {
    label: 'Flown, awaiting debrief',
    cls: 'bg-violet-100 text-violet-800 dark:bg-violet-900/60 dark:text-violet-200',
  },
  debriefed: {
    label: 'Debriefed',
    cls: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/60 dark:text-emerald-200',
  },
  'never-flown': {
    label: 'Never flown',
    cls: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300',
  },
  'not-debriefed': {
    label: 'Not debriefed',
    cls: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300',
  },
};

function StatusChip({ status, sheet }: { status: SheetStatus; sheet: SheetSummary }) {
  return (
    <span
      data-testid="sheet-status"
      className={clsx(
        'whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium',
        STATUS[status].cls,
      )}
    >
      {STATUS[status].label}
      {status === 'in-progress' && ` ${sheet.saved}/${sheet.steps}`}
    </span>
  );
}

const itemsWaiting = (n: number) => `${n} ${n === 1 ? 'Item' : 'Items'} waiting`;

/**
 * One tab per rig, enabled while the rig has a new Sitting, and above each a pill counting the
 * Items waiting on that rig. A rig with waiting Items and no sheet gets an amber pill that copies
 * the `/sitting-sheet <rig>` command to run in a Session.
 */
function RigTabs({
  rigs,
  selected,
  onPick,
}: {
  rigs: RigState[];
  selected: string | null;
  onPick: (rig: string) => void;
}) {
  const toast = useToast();
  return (
    <div role="group" aria-label="Rig" className="flex max-w-full gap-1 overflow-x-auto pt-0.5">
      {rigs.map((r) => {
        const enabled = r.current !== null;
        const on = enabled && r.rig === selected;
        const command = `/sitting-sheet ${r.rig}`;
        return (
          <div key={r.rig} className="flex shrink-0 flex-col items-center gap-1">
            {r.waiting === 0 ? (
              <span className="h-[18px]" aria-hidden="true" />
            ) : enabled ? (
              <span
                data-testid="rig-waiting"
                className="h-[18px] whitespace-nowrap rounded-full bg-slate-200 px-2 text-[11px] leading-[18px] text-slate-700 dark:bg-slate-700 dark:text-slate-200"
              >
                {itemsWaiting(r.waiting)}
              </span>
            ) : (
              <button
                type="button"
                data-testid="rig-waiting"
                aria-label={`${itemsWaiting(r.waiting)} on ${rigLabel(r.rig)}, no sheet: copy ${command}`}
                title={`No sheet yet. Click to copy ${command} for a Claude Session.`}
                onClick={async () => {
                  if (await copyText(command)) toast.success('Copied', command);
                  else toast.error('Could not copy', command);
                }}
                className="h-[18px] whitespace-nowrap rounded-full bg-amber-100 px-2 text-[11px] leading-[18px] text-amber-900 hover:bg-amber-200 dark:bg-amber-900/60 dark:text-amber-100 dark:hover:bg-amber-800/70"
              >
                {itemsWaiting(r.waiting)} ⧉
              </button>
            )}
            <button
              type="button"
              disabled={!enabled}
              aria-pressed={on}
              title={
                enabled
                  ? undefined
                  : r.waiting > 0
                    ? `No sheet yet: run ${command} in a Claude Session`
                    : 'Nothing new on this rig'
              }
              onClick={() => onPick(r.rig)}
              className={clsx(
                'flex min-w-[7.5rem] flex-col items-start rounded-lg border px-3 py-1 text-left text-sm leading-tight',
                on
                  ? 'border-sky-500 bg-white shadow-sm dark:border-sky-400 dark:bg-slate-950'
                  : 'border-slate-300 bg-slate-100 dark:border-slate-600 dark:bg-slate-800',
                enabled && !on && 'hover:bg-white dark:hover:bg-slate-700',
                !enabled && 'cursor-not-allowed opacity-50',
              )}
            >
              <span className="font-medium">{rigLabel(r.rig)}</span>
              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                {r.current !== null
                  ? `${shortDate(r.current.date)}${sheetSuffix(r.current)} · ${r.current.saved}/${r.current.steps}`
                  : r.waiting > 0
                    ? 'no sheet'
                    : 'nothing new'}
              </span>
            </button>
          </div>
        );
      })}
    </div>
  );
}

function PastBanner({
  sheet,
  status,
  onBack,
}: {
  sheet: SheetSummary;
  status: SheetStatus;
  onBack: () => void;
}) {
  return (
    <div
      data-testid="past-banner"
      className="mb-3 flex flex-wrap items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950/50 dark:text-amber-200"
    >
      <span className="font-medium">
        Past Sitting: {rigLabel(sheet.rig)}, {shortDate(sheet.date)}
        {sheetSuffix(sheet)}
      </span>
      <StatusChip status={status} sheet={sheet} />
      {sheet.closed_at !== null && (
        <span className="text-xs">debriefed {shortDate(sheet.closed_at)}</span>
      )}
      <button type="button" onClick={onBack} className="ml-auto underline">
        Back to the next Sitting
      </button>
    </div>
  );
}

/** Every sheet, newest first, filterable by rig. Esc, click-outside and × close it. */
function PastSittingsDialog({
  list,
  shown,
  onPick,
  onClose,
}: {
  list: SheetSummary[];
  shown: string | null;
  onPick: (s: SheetSummary) => void;
  onClose: () => void;
}) {
  const [filter, setFilter] = useState<string>('all');
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [onClose]);
  const rigs = ['all', ...rigStates(undefined, list).map((r) => r.rig)].filter(
    (r) => r === 'all' || list.some((s) => s.rig === r),
  );
  const rows = list.filter((s) => filter === 'all' || s.rig === filter);
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="past-sittings-heading"
      className="fixed inset-0 z-40 flex items-start justify-center bg-slate-900/40 p-4 pt-16"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[calc(80vh/var(--app-zoom,1))] w-full max-w-lg flex-col rounded-lg bg-white shadow-lg dark:bg-slate-800 dark:text-slate-100">
        <header className="flex items-center justify-between px-5 pb-3 pt-5">
          <h2 id="past-sittings-heading" className="text-lg font-semibold">
            Past Sittings
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Past Sittings"
            className="rounded px-2 text-lg text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-700 dark:hover:text-slate-100"
          >
            ×
          </button>
        </header>
        <div role="group" aria-label="Filter by rig" className="flex flex-wrap gap-1 px-5 pb-3">
          {rigs.map((r) => (
            <button
              key={r}
              type="button"
              aria-pressed={filter === r}
              onClick={() => setFilter(r)}
              className={clsx(
                'rounded-full border px-2.5 py-0.5 text-xs',
                filter === r
                  ? 'border-slate-800 bg-slate-800 text-white dark:border-slate-200 dark:bg-slate-200 dark:text-slate-900'
                  : 'border-slate-300 text-slate-600 hover:bg-slate-100 dark:border-slate-600 dark:text-slate-300 dark:hover:bg-slate-700',
              )}
            >
              {r === 'all' ? 'All' : rigLabel(r)} (
              {r === 'all' ? list.length : list.filter((s) => s.rig === r).length})
            </button>
          ))}
        </div>
        <ul className="overflow-auto px-3 pb-4">
          {rows.map((s) => (
            <li key={s.name}>
              <button
                type="button"
                data-testid="past-sitting"
                onClick={() => onPick(s)}
                className={clsx(
                  'flex w-full items-center gap-3 rounded px-2 py-1.5 text-left text-sm hover:bg-slate-100 dark:hover:bg-slate-700',
                  s.name === shown && 'bg-sky-50 dark:bg-sky-950/40',
                )}
              >
                <span className="w-24 shrink-0 whitespace-nowrap">
                  {shortDate(s.date)}
                  <span className="text-slate-400">{sheetSuffix(s)}</span>
                </span>
                <span className="w-24 shrink-0">
                  <RigChip hardware={s.rig} />
                </span>
                <span className="w-12 shrink-0 tabular-nums text-slate-500 dark:text-slate-400">
                  {s.saved}/{s.steps}
                </span>
                <StatusChip status={sheetStatus(s, list)} sheet={s} />
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
