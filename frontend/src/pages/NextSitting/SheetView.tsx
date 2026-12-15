import {
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
  type TextareaHTMLAttributes,
  type ReactNode,
} from 'react';
import clsx from 'clsx';
import {
  type Sheet,
  type SheetServe,
  type SheetAfter,
  type SheetOmitted,
  type SheetStep,
  type SheetStepResult,
  type SheetVerdictResult,
  type SheetStepBody,
} from '../../api/schemas';
import { IdPill } from '../../ui/ShortId';
import { copyText } from './copyText';
import { rowRenderProbe } from './rowRenderProbe';
import {
  STEP_RAIL_STATES,
  STEP_KIND_HUES,
  WHERE_HUES,
  whereKey,
  type StepRailState,
} from '../../theme/palette';
import {
  BangIcon,
  CheckIcon,
  CopyIcon,
  DashIcon,
  EyeIcon,
  PencilIcon,
  PlayIcon,
  TerminalIcon,
  UndoIcon,
  WarnIcon,
  WhereIcon,
  WrenchIcon,
} from './sheetIcons';
import { VERDICT_COLOUR } from './verdictLabels';

export interface SheetViewProps {
  sheet: Sheet;
  onOpen: (taskId: string) => void;
  /** Saves one step; resolves true when the server took it (false keeps the typed boxes). */
  onSaveStep: (n: number, body: Omit<SheetStepBody, 'date' | 'time'>) => Promise<boolean>;
  /** Rendered at the right end of the frozen Items banner (the All Items button). */
  trailing?: ReactNode;
}

/** What the operator has typed on one step and not saved yet. */
interface Draft {
  comments: string;
  /** Notes per Item. The sheet records notes only; the debrief derives the verdict from the logs. */
  verdicts: Record<string, { notes: string }>;
}

type SavedVerdicts = Record<string, SheetVerdictResult>;
type StepStatus = 'done' | 'problem' | 'skipped';
const STATUS_LABEL: Record<StepStatus, string> = {
  done: 'Done',
  problem: 'Problem',
  skipped: 'Skipped',
};

const muted = 'text-slate-500 dark:text-slate-400';
const lbl = clsx('mr-1 text-[11px] lowercase', muted);
const tiny =
  'rounded border border-slate-300 px-1.5 text-[11px] leading-5 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-600 dark:hover:bg-slate-700';
const textarea =
  'w-full rounded border border-slate-300 bg-white p-1 text-xs dark:border-slate-600 dark:bg-slate-900';

/** A textarea that grows with its content (no inner scrollbar) up to 40vh, then scrolls. */
function AutoTextarea(props: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const value = props.value;
  useLayoutEffect(() => {
    const el = ref.current;
    if (el == null) return;
    el.style.height = 'auto';
    const max = Math.round(window.innerHeight * 0.4);
    const h = el.scrollHeight;
    el.style.height = `${Math.min(h, max)}px`;
    el.style.overflowY = h > max ? 'auto' : 'hidden';
  }, [value]);
  return <textarea ref={ref} {...props} />;
}

const sectionBox = 'flex border-l-2 pl-1';
const ROW_ICON: Record<string, ReactNode> = {
  do: <PlayIcon size={14} />,
  see: <EyeIcon size={14} />,
  'stop if': <WarnIcon size={14} />,
  record: <PencilIcon size={14} />,
};
const ROW_ICON_HUE: Record<string, string> = {
  do: 'text-slate-600 dark:text-slate-300',
  see: 'text-sky-600 dark:text-sky-400',
  record: 'text-slate-500 dark:text-slate-400',
};
/** 0 -> a, 1 -> b, ... for the numbered sub-steps of a Step with several actions. */
const subLetter = (i: number) => String.fromCharCode(97 + (i % 26));

/** One labelled field group; newline-separated text renders one line per entry. */
function Field({
  label,
  text,
  tint,
  warning,
}: {
  label: string;
  text: string;
  tint: string;
  warning?: boolean;
}) {
  const lines = text.split('\n').filter((l) => l.trim() !== '');
  return (
    <div
      role="group"
      aria-label={label}
      data-warning={warning === true ? 'true' : undefined}
      className={clsx(sectionBox, tint)}
    >
      <span
        title={label}
        className={clsx(
          'flex w-6 shrink-0 justify-center pt-0.5',
          warning === true ? 'text-amber-700 dark:text-amber-400' : ROW_ICON_HUE[label],
        )}
      >
        {ROW_ICON[label]}
        <span className="sr-only">{label}</span>
      </span>
      <div className="min-w-0 flex-1">
        {lines.length <= 1 ? (
          <div>
            <WithAbort text={lines[0] ?? text} />
          </div>
        ) : (
          <ul className="list-none">
            {lines.map((l, i) => (
              <li key={i}>
                <WithAbort text={l} />
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

type CopyVariant = 'small' | 'command' | 'link';

function CopyButton({
  text,
  label = 'Copy',
  title,
  variant = 'small',
}: {
  text: string;
  label?: string;
  title?: string;
  variant?: CopyVariant;
}) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [everCopied, setEverCopied] = useState(false);
  const cls =
    variant === 'command'
      ? clsx(
          'h-8 shrink-0 rounded border px-3 text-xs font-semibold',
          state === 'copied'
            ? 'border-emerald-600 bg-emerald-600 text-white'
            : 'border-slate-300 hover:bg-slate-100 dark:border-slate-600 dark:hover:bg-slate-700',
        )
      : variant === 'link'
        ? clsx(
            'shrink-0 text-[11px] underline decoration-dotted',
            state === 'copied'
              ? 'font-semibold text-emerald-700 dark:text-emerald-400'
              : 'text-slate-500 dark:text-slate-400',
          )
        : clsx(tiny, 'shrink-0');
  return (
    <>
      <button
        type="button"
        onClick={() =>
          void copyText(text).then((ok) => {
            setState(ok ? 'copied' : 'failed');
            if (ok) setEverCopied(true);
            window.setTimeout(() => setState('idle'), 2000);
          })
        }
        title={title}
        className={cls}
      >
        <span className="inline-flex items-center gap-1">
          {variant === 'command' && (state === 'copied' ? <CheckIcon /> : <CopyIcon />)}
          {variant === 'link' && state !== 'copied' && <TerminalIcon size={11} />}
          {state === 'copied' ? 'Copied' : state === 'failed' ? 'Copy failed' : label}
        </span>
      </button>
      {variant === 'command' && everCopied && state !== 'copied' && (
        <span data-testid="copied-tick" className={clsx('text-[11px]', muted)}>
          ✓ copied
        </span>
      )}
    </>
  );
}

/** Set by SheetView: the sheet's ABORT sequence ("ABORT = a > b > c"); null when it has none. */
const AbortCtx = createContext<string | null>(null);

/** The stand-down steps as a numbered list. */
function AbortSteps({ seq }: { seq: string[] }) {
  return (
    <ol className="flex list-none flex-col gap-1">
      {seq.map((st, i) => (
        <li key={i} className="flex items-start gap-1.5 text-xs font-semibold">
          <span
            aria-hidden="true"
            className="mt-px flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-red-700 text-[10px] font-bold text-white"
          >
            {i + 1}
          </span>
          <span>{st}</span>
        </li>
      ))}
    </ol>
  );
}

/**
 * The word ABORT in prose is one red chip. With an ABORT sequence on the sheet, clicking (or
 * hovering) it opens a small popover with the numbered steps; Escape or a click outside closes it.
 */
function AbortChip() {
  const abort = useContext(AbortCtx);
  const [open, setOpen] = useState(false);
  const [pinned, setPinned] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = () => {
      setOpen(false);
      setPinned(false);
    };
    const onDown = (e: MouseEvent) => {
      if (ref.current !== null && !ref.current.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);
  const cls = 'rounded bg-red-700 px-1 text-[10px] font-bold tracking-wide text-white';
  if (abort === null)
    return (
      <span data-testid="abort-chip" className={cls}>
        ABORT
      </span>
    );
  const seq = abort.replace(/^\s*ABORT\s*=\s*/, '').split(/\s>\s/);
  return (
    <span
      ref={ref}
      className="relative inline-block"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => {
        if (!pinned) setOpen(false);
      }}
    >
      <button
        type="button"
        data-testid="abort-chip"
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => {
          setPinned(!(open && pinned));
          setOpen(!(open && pinned));
        }}
        className={clsx(cls, 'hover:bg-red-600')}
      >
        ABORT
      </button>
      {open && (
        <span
          data-testid="abort-popover"
          role="dialog"
          aria-label="ABORT sequence"
          className="absolute left-0 top-full z-40 mt-0.5 block w-max max-w-[min(20rem,80vw)] rounded border-2 border-red-700 bg-white p-2 text-slate-900 shadow-lg dark:bg-slate-900 dark:text-slate-100"
        >
          <AbortSteps seq={seq} />
        </span>
      )}
    </span>
  );
}
function WithAbort({ text }: { text: string }) {
  const parts = text.split(/\b(ABORT)\b/);
  return (
    <>{parts.map((p, i) => (p === 'ABORT' ? <AbortChip key={i} /> : <span key={i}>{p}</span>))}</>
  );
}

/** Two quiet collapsed lines at the foot of the page: logs-only checks, and Items left off. */
function FooterItem({
  entry,
  onOpen,
}: {
  entry: SheetAfter | SheetOmitted;
  onOpen: (taskId: string) => void;
}) {
  const pill = <IdPill shortId={entry.item} kind={entry.kind} />;
  return entry.task_id ? (
    <button
      type="button"
      title={entry.title || undefined}
      onClick={() => onOpen(entry.task_id as string)}
      className="mr-1 inline-flex items-baseline hover:underline"
    >
      {pill}
    </button>
  ) : (
    <span title={entry.title || undefined} className="mr-1">
      {pill}
    </span>
  );
}

function SheetFooter({
  after,
  omitted,
  onOpen,
}: {
  after: SheetAfter[];
  omitted: SheetOmitted[];
  onOpen: (taskId: string) => void;
}) {
  const summary = 'cursor-pointer select-none text-slate-500 dark:text-slate-400';
  return (
    <div className="mt-3 flex flex-col gap-1 border-t border-slate-200 pt-2 text-[11px] dark:border-slate-700">
      {after.length > 0 && (
        <details data-testid="after-lines">
          <summary className={summary}>After the Sitting, from the logs ({after.length})</summary>
          <ul className="mt-1 list-none">
            {after.map((a) => (
              <li key={a.item}>
                <FooterItem entry={a} onOpen={onOpen} /> {a.how}
              </li>
            ))}
          </ul>
        </details>
      )}
      {omitted.length > 0 && (
        <details data-testid="omitted-lines">
          <summary className={summary}>Left off this sheet ({omitted.length})</summary>
          <ul className="mt-1 list-none">
            {omitted.map((o) => (
              <li key={o.item}>
                <FooterItem entry={o} onOpen={onOpen} /> {o.reason}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

/** A state word; hover, keyboard focus or a tap shows its one-sentence description. */
function StateChip({ word, help }: { word: string; help: string | undefined }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <span className="relative inline-block">
      <span
        tabIndex={0}
        title={help}
        aria-describedby={open && help ? id : undefined}
        onMouseEnter={() => setOpen(true)}
        onMouseLeave={() => setOpen(false)}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onClick={() => setOpen((o) => !o)}
        className="cursor-help rounded bg-slate-100 px-1 text-[11px] leading-4 dark:bg-slate-700"
      >
        {word}
      </span>
      {open && help ? (
        <span
          role="tooltip"
          id={id}
          className="absolute left-0 top-full z-50 mt-0.5 w-56 max-w-[70vw] rounded border border-slate-300 bg-white p-1.5 text-[11px] font-normal leading-snug text-slate-800 shadow dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
        >
          {help}
        </span>
      ) : null}
    </span>
  );
}

function ItemLinks({
  serves,
  onOpen,
  showPriority,
}: {
  serves: {
    item: string;
    task_id: string | null;
    priority?: string;
    title?: string;
    kind?: string | null;
    is_open?: boolean;
  }[];
  onOpen: (taskId: string) => void;
  showPriority?: boolean;
}) {
  return (
    <>
      {serves.map((sv) => {
        const pill = (
          <span className={clsx('inline-flex items-baseline', sv.is_open === false && 'opacity-50')}>
            <IdPill shortId={sv.item} kind={sv.kind} />
            {showPriority === true && sv.priority ? (
              <span className={clsx('ml-0.5 font-sans text-[11px]', muted)}>{sv.priority}</span>
            ) : null}
          </span>
        );
        return sv.task_id !== null ? (
          <button
            key={sv.item}
            type="button"
            title={sv.title || undefined}
            onClick={() => onOpen(sv.task_id as string)}
            className="inline-flex items-baseline hover:underline"
          >
            {pill}
          </button>
        ) : (
          <span key={sv.item} title={sv.title || undefined} className="inline-flex items-baseline">
            {pill}
          </span>
        );
      })}
    </>
  );
}

function CommentIcon() {
  return (
    <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" aria-hidden>
      <path d="M2 3h12v8H7l-3 2.5V11H2z" strokeWidth="1.3" strokeLinejoin="round" />
    </svg>
  );
}

function savedDraft(
  saved: SheetStepResult | undefined,
  verdicts: SavedVerdicts | undefined,
  step: SheetStep,
): Draft {
  const out: Draft = { comments: saved?.comments ?? '', verdicts: {} };
  for (const sv of step.serves) {
    if (!sv.verdict) continue;
    const v = verdicts?.[sv.item];
    out.verdicts[sv.item] = { notes: v?.notes ?? '' };
  }
  return out;
}

const verdictItems = (step: SheetStep) => step.serves.filter((s) => s.verdict);
/**
 * Done = a step ticked done or skipped, or a verdict step whose notes were saved. A verdict step
 * is completable either way, so no step waits on a verdict the operator no longer chooses.
 */
function isDone(
  saved: SheetStepResult | undefined,
  verdicts: SavedVerdicts | undefined,
  step: SheetStep,
): boolean {
  const s = saved?.status;
  if (s === 'done' || s === 'skipped') return true;
  return verdictItems(step).some((sv) => verdicts?.[sv.item] !== undefined);
}
/**
 * The rail's state for a Step, from what was recorded only. A Problem status, or a schema 1 file's
 * saved `fail` verdict, is Problem; Done or saved notes is Done; Skipped is Skipped. A saved `fail`
 * verdict wins over any status, so a Step ticked Done with a failed Item still shows red, as its card does.
 */
function railState(
  saved: SheetStepResult | undefined,
  verdicts: SavedVerdicts | undefined,
  step: SheetStep,
): StepRailState {
  if (
    saved?.status === 'problem' ||
    Object.values(verdicts ?? {}).some((v) => v.verdict === 'fail')
  )
    return 'problem';
  if (saved?.status === 'skipped') return 'skipped';
  return isDone(saved, verdicts, step) ? 'done' : 'untouched';
}
const savedAtOf = (
  saved: SheetStepResult | undefined,
  verdicts: SavedVerdicts | undefined,
): string | undefined =>
  [saved?.saved_at, ...Object.values(verdicts ?? {}).map((v) => v.saved_at)]
    .filter((s): s is string => s !== undefined)
    .sort()
    .pop();

interface RowProps {
  step: SheetStep;
  stateHelp: Record<string, string>;
  saved: SheetStepResult | undefined;
  savedVerdicts: SavedVerdicts | undefined;
  current: boolean;
  /** True when this step starts where the previous one ended: the from chips are redundant. */
  hideFrom: boolean;
  /** What the operator typed and has not saved, by step number; outlives a fold or a rollback. */
  draftsRef: MutableRefObject<Map<number, Draft>>;
  /** Resolves true when the server took the save (false keeps the typed boxes). */
  onSaveStep: (n: number, body: Omit<SheetStepBody, 'date' | 'time'>) => Promise<boolean>;
  onOpen: (taskId: string) => void;
  /** True for a folded step the operator expanded: the number collapses it again. */
  open: boolean;
  onToggle: (n: number) => void;
  /** Sets the step closed (never toggles), so a collapse during a save is not undone. */
  onClose: (n: number) => void;
}

const StepRow = memo(function StepRow({
  step,
  stateHelp,
  saved,
  savedVerdicts,
  current,
  hideFrom,
  draftsRef,
  onSaveStep,
  onOpen,
  open,
  onToggle,
  onClose,
}: RowProps) {
  rowRenderProbe.hook?.(step.n);
  // A step that wants feedback (a record line or an Item's notes) opens its comment box up front.
  const [commentOpen, setCommentOpen] = useState(
    (step.record != null && step.record !== '') || verdictItems(step).length > 0,
  );
  const anyLabel = step.actions.some((a) => a.label != null && a.label !== '');
  const [saving, setSaving] = useState(false);
  /** Which boxes a failed save left unsaved (their text is kept); null when nothing failed. */
  const [failed, setFailed] = useState<string[] | null>(null);
  // The typed draft is local to the row, so a keystroke renders this row and no other.
  const [typed, setTyped] = useState<Draft | null>(() => draftsRef.current.get(step.n) ?? null);
  const draft = useMemo(
    () => typed ?? savedDraft(saved, savedVerdicts, step),
    [typed, saved, savedVerdicts, step],
  );
  const onDraft = (d: Draft) => {
    draftsRef.current.set(step.n, d);
    setTyped(d);
    setFailed(null);
  };
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const onSave = async (s?: StepStatus) => {
    const body: Omit<SheetStepBody, 'date' | 'time'> = { comments: draft.comments };
    if (verdictItems(step).length > 0) {
      const verdicts: Record<string, { notes: string }> = {};
      for (const [item, v] of Object.entries(draft.verdicts))
        if (v.notes.trim() !== '') verdicts[item] = { notes: v.notes };
      if (Object.keys(verdicts).length > 0) body.verdicts = verdicts;
    }
    if (s !== undefined) body.status = s;
    // One request carries every box; the server takes all of it or none. On failure we name only
    // the boxes whose text differs from the last saved text (the typed text is kept either way).
    const base = savedDraft(saved, savedVerdicts, step);
    const unsaved: string[] = [];
    if (draft.comments.trim() !== '' && draft.comments !== base.comments) unsaved.push('comments');
    for (const [item, v] of Object.entries(draft.verdicts))
      if (v.notes.trim() !== '' && v.notes !== (base.verdicts[item]?.notes ?? ''))
        unsaved.push(`notes for ${item}`);
    setSaving(true);
    try {
      const ok = await onSaveStep(step.n, body);
      if (ok) {
        draftsRef.current.delete(step.n);
        if (mounted.current) {
          setTyped(null);
          setFailed(null);
        }
        // A step the operator expanded stays open until told otherwise: a save closes it.
        // Close, never toggle: the operator may have collapsed it while the save was in flight.
        onClose(step.n);
      } else if (mounted.current) {
        setFailed(unsaved);
      }
    } catch {
      if (mounted.current) setFailed(unsaved);
    } finally {
      if (mounted.current) setSaving(false);
    }
  };
  const onCollapse = open ? () => onToggle(step.n) : null;
  const verdictRows = verdictItems(step);
  const isVerdict = verdictRows.length > 0;
  const status = saved?.status ?? null;
  const priorVerdicts = savedVerdicts ?? {};
  const savedAt = savedAtOf(saved, savedVerdicts);
  const hasNotes = Object.values(draft.verdicts).some((v) => v.notes.trim() !== '');
  const ready = draft.comments.trim() !== '' || hasNotes;
  const hasComment = ready;
  const setNotes = (item: string, notes: string) =>
    onDraft({ ...draft, verdicts: { ...draft.verdicts, [item]: { notes } } });
  const statusBtn = (s: StepStatus, text: ReactNode, tip: string, on: string) => (
    <button
      type="button"
      disabled={saving}
      aria-pressed={status === s}
      aria-label={STATUS_LABEL[s]}
      title={tip}
      onClick={() => void onSave(s)}
      className={clsx(
        'flex h-6 w-6 items-center justify-center rounded border disabled:opacity-60',
        status === s
          ? on
          : 'border-slate-300 text-slate-400 hover:bg-slate-100 dark:border-slate-600 dark:hover:bg-slate-700',
      )}
    >
      {text}
    </button>
  );
  const STATUS_EDGE: Record<StepStatus, string> = {
    done: 'border-l-4 border-l-emerald-500 dark:border-l-emerald-400',
    problem: 'border-l-4 border-l-red-500 bg-red-50/50 dark:border-l-red-400 dark:bg-red-950/20',
    skipped: 'border-l-4 border-l-slate-400 dark:border-l-slate-500',
  };
  return (
    <li
      id={`sheet-step-${step.n}`}
      data-testid="sheet-step"
      data-current={current ? 'true' : undefined}
      data-optional={step.optional ? 'true' : undefined}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !saving) {
          e.preventDefault();
          if (isVerdict && ready) void onSave();
          else if (status === 'done' || status === 'problem' || status === 'skipped')
            void onSave(status);
        }
      }}
      className={clsx(
        'border-b border-slate-200 py-1 pl-1 text-[13px] leading-snug dark:border-slate-700',
        current && 'border-l-4 border-l-sky-600 bg-sky-50/50 dark:bg-sky-950/30',
        status !== null && STATUS_EDGE[status as StepStatus],
        step.optional && 'opacity-70',
      )}
    >
      <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
        {onCollapse !== null ? (
          <button
            type="button"
            aria-label={`Collapse step ${step.n}`}
            onClick={onCollapse}
            className="w-6 text-right font-mono text-[11px] text-slate-500 hover:underline"
          >
            {step.n}
          </button>
        ) : (
          <span className="w-6 text-right font-mono text-[11px] text-slate-500">{step.n}</span>
        )}
        <span
          data-testid="step-kind"
          title={step.kind}
          className={clsx('inline-flex', STEP_KIND_HUES[step.kind] ?? STEP_KIND_HUES.setup)}
        >
          {step.kind === 'run' ? (
            <PlayIcon size={14} />
          ) : step.kind === 'restore' ? (
            <UndoIcon size={14} />
          ) : (
            <WrenchIcon size={14} />
          )}
          <span className="sr-only">{step.kind}</span>
        </span>
        {statusBtn(
          'done',
          <CheckIcon size={14} />,
          'Done',
          'border-emerald-600 bg-emerald-600 text-white',
        )}
        {statusBtn(
          'problem',
          <BangIcon size={14} />,
          'Problem',
          'border-red-600 bg-red-600 text-white',
        )}
        {statusBtn(
          'skipped',
          <DashIcon size={14} />,
          'Skipped (not flown this Sitting)',
          'border-slate-500 bg-slate-500 text-white',
        )}
        <button
          type="button"
          aria-label={`Comment on step ${step.n}`}
          aria-expanded={commentOpen}
          title="Comments"
          onClick={() => setCommentOpen((o) => !o)}
          className="relative h-5 w-5 rounded border border-slate-300 p-0.5 text-slate-500 hover:bg-slate-100 dark:border-slate-600 dark:hover:bg-slate-700"
        >
          <CommentIcon />
          {hasComment && (
            <span
              data-testid="comment-dot"
              className="absolute -right-0.5 -top-0.5 h-1.5 w-1.5 rounded-full bg-sky-500"
            />
          )}
        </button>
        <span
          className={clsx(
            'min-w-0 text-[15px]',
            step.kind === 'run' ? 'font-bold' : 'font-semibold',
          )}
        >
          {step.title}
        </span>
        {step.optional && (
          <span className="rounded border border-slate-400 px-1 text-[10px] text-slate-600 dark:text-slate-300">
            optional
          </span>
        )}
        {current && (
          <span className="rounded bg-sky-600 px-1.5 text-[11px] font-semibold text-white">
            current
          </span>
        )}
        {!hideFrom && (
          <span className="inline-flex flex-wrap items-center gap-0.5">
            <span className={lbl}>from</span>
            {step.from_.length === 0 ? (
              <StateChip word="Launch down" help="No launch is running; Terminal 1 is free." />
            ) : (
              step.from_.map((w) => <StateChip key={w} word={w} help={stateHelp[w]} />)
            )}
          </span>
        )}
        {step.serves.length > 0 && (
          <span className="inline-flex flex-wrap items-center gap-x-1.5">
            <ItemLinks serves={step.serves} onOpen={onOpen} />
          </span>
        )}
        {status === 'problem' && (
          <span className="text-[11px] font-semibold text-red-700 dark:text-red-400">problem</span>
        )}
        {status === 'skipped' && (
          <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
            skipped
          </span>
        )}
        {savedAt !== undefined && (
          <span
            data-testid="saved-at"
            className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-400"
          >
            Saved {savedAt}
          </span>
        )}
      </div>
      <div className="pl-7">
        {step.actions.length > 0 && (
          <div role="group" aria-label="do" className={clsx(sectionBox, 'border-l-slate-400')}>
            <span
              title="do"
              className={clsx('flex w-6 shrink-0 justify-center pt-0.5', ROW_ICON_HUE.do)}
            >
              {ROW_ICON.do}
              <span className="sr-only">do</span>
            </span>
            <div className="min-w-0 flex-1">
              {step.actions.map((a, i) => {
                const showIds = anyLabel || step.actions.length > 1;
                const wk = whereKey(a.where);
                const hasText = a.text != null && a.text !== '';
                const hasCmd = a.command != null && a.command !== '';
                const labelled = a.label != null && a.label !== '';
                const idTag = (
                  <>
                    <span data-testid="sub-step" className="font-mono text-[11px] text-slate-500">
                      {step.n}
                      {subLetter(i)}
                    </span>
                    {labelled && (
                      <span
                        data-testid="sub-step-label"
                        className="text-xs font-bold uppercase tracking-wide text-slate-700 dark:text-slate-200"
                      >
                        {a.label}
                      </span>
                    )}
                  </>
                );
                const stack = (
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <div>
                      <span
                        data-testid="where-chip"
                        className={clsx(
                          'mr-1.5 inline-flex items-center gap-1 rounded px-1 align-baseline text-[10px] font-semibold',
                          WHERE_HUES[wk].chip,
                        )}
                      >
                        <WhereIcon k={wk} size={11} />
                        {a.where}
                      </span>
                      {hasText && <span className="font-medium">{a.text}</span>}
                      {hasText && !hasCmd && a.fallback != null && a.fallback !== '' && (
                        <span className="ml-1.5">
                          <CopyButton
                            text={a.fallback}
                            label="terminal fallback"
                            title={a.fallback}
                            variant="link"
                          />
                        </span>
                      )}
                    </div>
                    {hasCmd && (
                      <span className="flex w-full items-start gap-1.5">
                        <code
                          className={clsx(
                            'min-w-0 flex-1 whitespace-pre-wrap rounded border border-l-4 border-slate-300 bg-slate-100 px-1.5 py-1 font-mono text-xs font-medium [overflow-wrap:anywhere] dark:border-slate-600 dark:bg-slate-900',
                            WHERE_HUES[wk].edge,
                          )}
                        >
                          {a.command}
                        </code>
                        <CopyButton text={a.command ?? ''} variant="command" />
                      </span>
                    )}
                  </div>
                );
                return showIds ? (
                  <div
                    key={i}
                    data-testid="sheet-action"
                    className={clsx(
                      'grid gap-x-2 py-0.5',
                      anyLabel ? 'grid-cols-[6.5rem_1fr]' : 'grid-cols-[2rem_1fr]',
                    )}
                  >
                    <div className="flex flex-col items-start">{idTag}</div>
                    {stack}
                  </div>
                ) : (
                  <div key={i} data-testid="sheet-action" className="py-0.5">
                    {stack}
                  </div>
                );
              })}
            </div>
          </div>
        )}
        <Field label="see" text={step.see} tint="border-l-sky-400 dark:border-l-sky-600" />
        {step.stop_if != null && step.stop_if !== '' && (
          <Field
            label="stop if"
            text={step.stop_if}
            warning
            tint="border-l-amber-500 bg-amber-100 dark:border-l-amber-500 dark:bg-amber-900/40"
          />
        )}
        {step.record != null && step.record !== '' && (
          <Field label="record" text={step.record} tint="border-l-slate-400" />
        )}
        {isVerdict &&
          verdictRows.map((sv) => {
            const prior = priorVerdicts[sv.item];
            return (
              <div
                key={sv.item}
                data-testid="verdict-row"
                role="group"
                aria-label={`pass ${sv.item}`}
                className={clsx(sectionBox, 'flex-col gap-0.5 border-l-emerald-500')}
              >
                <div className="flex items-start gap-1.5">
                  <span
                    data-testid="passes-when"
                    title={`passes when: ${sv.pass_text ?? '(the Item is gone)'}`}
                    className="w-28 shrink-0 cursor-help pt-1"
                  >
                    <IdPill shortId={sv.item} kind={sv.kind} />
                  </span>
                  {prior?.verdict !== undefined && (
                    <span
                      data-testid="legacy-verdict"
                      title="Chosen at the robot before the sheet recorded notes only"
                      className={clsx(
                        'shrink-0 pt-1 text-[11px] font-semibold',
                        VERDICT_COLOUR[prior.verdict],
                      )}
                    >
                      saved verdict: {prior.verdict}
                    </span>
                  )}
                  <AutoTextarea
                    aria-label={`Notes for ${sv.item}`}
                    placeholder={`Notes for ${sv.item}`}
                    value={draft.verdicts[sv.item]?.notes ?? ''}
                    readOnly={saving}
                    onChange={(e) => setNotes(sv.item, e.target.value)}
                    rows={1}
                    className={clsx(textarea, 'min-w-0 flex-1 resize-none')}
                  />
                </div>
              </div>
            );
          })}
        {commentOpen && (
          <div data-testid="comment-panel" className="mt-1 flex flex-col gap-1">
            <AutoTextarea
              aria-label={`Comments for step ${step.n}`}
              placeholder="Comments"
              value={draft.comments}
              readOnly={saving}
              onChange={(e) => onDraft({ ...draft, comments: e.target.value })}
              rows={2}
              className={clsx(textarea, 'resize-none')}
            />
            <div className="flex flex-wrap gap-1">
              {isVerdict ? null : status === null ? (
                (['done', 'problem', 'skipped'] as const).map((s) => (
                  <button
                    key={s}
                    type="button"
                    disabled={saving}
                    onClick={() => void onSave(s)}
                    className={tiny}
                  >
                    {`Save as ${s}`}
                  </button>
                ))
              ) : (
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void onSave(status as StepStatus)}
                  className={tiny}
                >
                  {saving ? 'Saving…' : 'Save feedback'}
                </button>
              )}
            </div>
          </div>
        )}
        {isVerdict && (
          <div className="mt-0.5">
            <button
              type="button"
              disabled={!ready || saving}
              onClick={() => void onSave()}
              className="rounded bg-slate-900 px-2 text-[11px] leading-5 font-medium text-white hover:bg-slate-700 disabled:opacity-40 dark:bg-slate-100 dark:text-slate-900"
            >
              {saving ? 'Saving…' : 'Save feedback'}
            </button>
            <span className={clsx('ml-2 text-[11px]', muted)}>
              Ctrl+Enter saves the comments and every Item&apos;s notes
            </span>
          </div>
        )}
        {failed !== null && (
          <div
            role="alert"
            data-testid="step-save-failed"
            className="mt-0.5 text-[11px] font-semibold text-red-700 dark:text-red-400"
          >
            Not saved{failed.length > 0 ? `: ${failed.join(', ')}` : ''} (your text is kept).
          </div>
        )}
      </div>
    </li>
  );
});

/** A step folded to one line: saved as done, or all its Items deselected in the picker. */
const FoldedRow = memo(function FoldedRow({
  step,
  kind,
  status,
  savedAt,
  onToggle,
  onOpen,
}: {
  step: SheetStep;
  kind: 'done' | 'dim';
  status: string | null;
  savedAt: string | undefined;
  onToggle: (n: number) => void;
  onOpen: (taskId: string) => void;
}) {
  return (
    <li
      id={`sheet-step-${step.n}`}
      data-testid={kind === 'done' ? 'sheet-step-done' : 'sheet-step-dim'}
      className={clsx(
        'flex items-center gap-1.5 border-b border-slate-200 py-0.5 pl-1 text-[12px] dark:border-slate-700',
        kind === 'dim' && 'bg-slate-100 text-slate-400 dark:bg-slate-800/60 dark:text-slate-500',
      )}
    >
      <button
        type="button"
        aria-label={`Expand step ${step.n}`}
        onClick={() => onToggle(step.n)}
        className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
      >
        <span className="w-6 shrink-0 text-right font-mono text-[11px]">{step.n}</span>
        {kind === 'done' && (
          <span
            data-state={status === 'skipped' ? 'skipped' : 'done'}
            className={
              status === 'skipped'
                ? 'text-slate-500 dark:text-slate-400'
                : 'text-emerald-600 dark:text-emerald-400'
            }
            aria-hidden
          >
            {status === 'skipped' ? <DashIcon size={13} /> : <CheckIcon size={13} />}
          </span>
        )}
        <span className={clsx('truncate', kind === 'done' && muted)}>{step.title}</span>
        {kind === 'done' && savedAt !== undefined && (
          <span className="shrink-0 text-[11px] text-emerald-700 dark:text-emerald-400">
            {savedAt}
          </span>
        )}
      </button>
      {kind === 'dim' && (
        <span className="shrink-0 font-mono text-[11px]">
          {step.serves.map((s) => s.item).join(' · ')}
        </span>
      )}
      {kind === 'done' && step.serves.length > 0 && (
        <span className="inline-flex shrink-0 gap-1">
          <ItemLinks serves={step.serves} onOpen={onOpen} />
        </span>
      )}
    </li>
  );
});

// -- grouping and the Item picker -------------------------------------------------------

interface Group {
  key: string;
  title: string;
  label: string;
  steps: SheetStep[];
}

/** One group per `new_launch` step; the steps before the first belong to "Before launch". */
function groupSteps(steps: SheetStep[]): Group[] {
  const groups: Group[] = [];
  let launches = 0;
  for (const step of steps) {
    if (step.new_launch === true) {
      launches += 1;
      const m = /\(([^)]*)\)/.exec(step.title);
      groups.push({
        key: `l${launches}`,
        title: `Launch ${launches}`,
        label: m?.[1] ?? step.title,
        steps: [],
      });
    } else if (groups.length === 0) {
      groups.push({ key: 'pre', title: 'Before launch', label: '', steps: [] });
    }
    (groups[groups.length - 1] as Group).steps.push(step);
  }
  return groups;
}

const storeKey = (name: string) => `sheet-items:${name}`;
function loadDeselected(name: string): string[] {
  try {
    const raw = window.localStorage.getItem(storeKey(name));
    const v: unknown = raw === null ? [] : JSON.parse(raw);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}
function storeDeselected(name: string, list: string[]) {
  try {
    window.localStorage.setItem(storeKey(name), JSON.stringify(list));
  } catch {
    /* the picker still works for this visit without storage */
  }
}

/**
 * A thin index down the left edge: one segment per group, one strip per Step, each coloured by the
 * Step's recorded state (done green, problem red, skipped amber, untouched grey; see the palette),
 * with a dot at the current step. Folding or opening a card never changes a strip.
 */
function SheetRail({
  sheet,
  groups,
  current,
}: {
  sheet: Sheet;
  groups: Group[];
  current: number | null;
}) {
  return (
    <div className="w-1 shrink-0">
      <div
        data-testid="sheet-rail"
        role="list"
        aria-label="Step progress"
        className="sticky top-0 flex h-[calc(100vh-3.5rem)] flex-col gap-1.5 py-1"
      >
        {groups.map((g) => {
          const states = g.steps.map((s) =>
            railState(sheet.results.steps[String(s.n)], sheet.results.verdicts[String(s.n)], s),
          );
          // Every recorded Step counts: done, Problem and skipped (owner, TKT-90).
          const done = states.filter((st) => st !== 'untouched').length;
          const at = g.steps.findIndex((s) => s.n === current);
          return (
            <div
              key={g.key}
              data-testid="sheet-rail-segment"
              data-done={done}
              data-total={g.steps.length}
              data-current={at >= 0 ? 'true' : undefined}
              style={{ flexGrow: g.steps.length, flexBasis: 0 }}
              className="relative flex min-h-1 w-full flex-col gap-px overflow-visible"
            >
              {g.steps.map((s, i) => {
                const st = STEP_RAIL_STATES[states[i] ?? 'untouched'];
                const name = `Step ${s.n}: ${s.title}, ${st.label}`;
                return (
                  <div
                    key={s.n}
                    role="listitem"
                    data-testid="sheet-rail-strip"
                    data-step={s.n}
                    data-state={states[i]}
                    title={name}
                    aria-label={name}
                    style={{ flex: '1 1 0' }}
                    className={clsx(
                      'min-h-px w-full first:rounded-t-full last:rounded-b-full',
                      st.fill,
                    )}
                  />
                );
              })}
              {at >= 0 && (
                <div
                  data-testid="sheet-rail-marker"
                  style={{ top: `${(100 * at) / g.steps.length}%` }}
                  className="absolute left-1/2 size-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-sky-500 ring-2 ring-white dark:ring-slate-900"
                />
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** One Sitting sheet: its steps in order, grouped by launch; drafts keyed by step number. */
export function SheetView({ sheet, onOpen, onSaveStep, trailing }: SheetViewProps) {
  const draftsRef = useRef<Map<number, Draft>>(new Map());
  const [deselected, setDeselected] = useState<string[]>(() => loadDeselected(sheet.name));
  /** Folded steps the operator opened (done ones and dimmed ones). */
  const [opened, setOpened] = useState<number[]>([]);
  const changeDeselected = (next: string[]) => {
    setDeselected(next);
    storeDeselected(sheet.name, next);
  };
  const lastSaved = useMemo(() => {
    const ns = [...Object.keys(sheet.results.steps), ...Object.keys(sheet.results.verdicts)].map(
      Number,
    );
    return ns.length === 0 ? 0 : Math.max(...ns);
  }, [sheet.results]);
  const current = sheet.steps.find((s) => s.n > lastSaved)?.n ?? null;
  const groups = useMemo(() => groupSteps(sheet.steps), [sheet.steps]);
  const items = useMemo(() => {
    const seen = new Map<string, SheetServe>();
    for (const st of sheet.steps)
      for (const sv of st.serves) if (!seen.has(sv.item)) seen.set(sv.item, sv);
    return [...seen.values()];
  }, [sheet.steps]);
  // Stable callbacks (the latest props behind a ref) so memoised rows skip re-rendering.
  const latest = useRef({ onOpen, onSaveStep });
  useEffect(() => {
    latest.current = { onOpen, onSaveStep };
  });
  const stableOpen = useCallback((id: string) => latest.current.onOpen(id), []);
  const stableSave = useCallback(async (n: number, body: Omit<SheetStepBody, 'date' | 'time'>) => {
    return latest.current.onSaveStep(n, body);
  }, []);
  const goCurrent = () => {
    const el = document.getElementById(`sheet-step-${current ?? ''}`);
    if (el !== null && typeof el.scrollIntoView === 'function')
      el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  };
  const toggleOpened = useCallback(
    (n: number) => setOpened((o) => (o.includes(n) ? o.filter((x) => x !== n) : [...o, n])),
    [],
  );
  const closeOpened = useCallback(
    (n: number) => setOpened((o) => (o.includes(n) ? o.filter((x) => x !== n) : o)),
    [],
  );
  const hideFrom = (step: SheetStep) => {
    const i = sheet.steps.indexOf(step);
    const prev = i > 0 ? sheet.steps[i - 1] : undefined;
    return prev !== undefined && prev.to.join('\u0000') === step.from_.join('\u0000');
  };
  const dimmed = (step: SheetStep) =>
    step.serves.length > 0 && step.serves.every((s) => deselected.includes(s.item));
  return (
    <div className="flex gap-2">
      <SheetRail sheet={sheet} groups={groups} current={current} />
      <div className="min-w-0 flex-1">
        {sheet.check_errors.length > 0 && (
          <div
            role="alert"
            data-testid="sheet-stale"
            className="mb-2 rounded border border-red-500 bg-red-50 p-2 text-sm text-red-900 dark:bg-red-950 dark:text-red-200"
          >
            <p className="font-semibold">
              This sheet no longer matches the Items or the firmware. Ask a Session to fix it, or
              run /sitting-sheet again, before you fly from it.
            </p>
            <ul className="mt-1 list-disc pl-5">
              {sheet.check_errors.map((e) => (
                <li key={e}>{e}</li>
              ))}
            </ul>
          </div>
        )}
        <div
          data-testid="item-picker"
          className="flex h-8 items-center gap-1 overflow-x-auto whitespace-nowrap border-b border-slate-300 bg-white px-1 text-[11px] dark:border-slate-600 dark:bg-slate-900"
        >
          <span className={muted}>Items</span>
          {items.map((sv) => {
            const on = !deselected.includes(sv.item);
            const low = sv.priority === 'low';
            return (
              <button
                key={sv.item}
                type="button"
                aria-pressed={on}
                title={`${sv.title}${low ? ' (optional, low priority)' : ''}`}
                onClick={() =>
                  changeDeselected(
                    on ? [...deselected, sv.item] : deselected.filter((x) => x !== sv.item),
                  )
                }
                className={clsx(
                  'shrink-0 rounded border px-1.5 font-mono leading-5',
                  low && 'border-dashed italic',
                  on
                    ? 'border-slate-400 bg-white text-slate-700 dark:border-slate-500 dark:bg-slate-900 dark:text-slate-200'
                    : 'border-slate-300 text-slate-400 line-through dark:border-slate-600',
                )}
              >
                {sv.item}
                {low ? ' (opt)' : ''}
              </button>
            );
          })}
          <button
            type="button"
            className={clsx(tiny, 'shrink-0')}
            onClick={() => changeDeselected([])}
          >
            All
          </button>
          <button
            type="button"
            className={clsx(tiny, 'shrink-0')}
            onClick={() => changeDeselected(items.map((i) => i.item))}
          >
            None
          </button>
          {trailing !== undefined && <span className="ml-auto shrink-0 pl-2">{trailing}</span>}
        </div>
        <AbortCtx.Provider value={sheet.abort ?? null}>
          {groups.map((g) => {
            // Same rule as the rail: every recorded Step counts, a Problem Step included.
            const done = g.steps.filter(
              (s) =>
                railState(
                  sheet.results.steps[String(s.n)],
                  sheet.results.verdicts[String(s.n)],
                  s,
                ) !== 'untouched',
            ).length;
            return (
              <section key={g.key} data-testid="launch-group">
                <div
                  data-testid="launch-header"
                  className="sticky top-0 z-20 flex h-6 items-center gap-2 border-b border-slate-300 bg-slate-100 px-1 text-xs dark:border-slate-600 dark:bg-slate-800"
                >
                  <span className="font-semibold">{g.title}</span>
                  <span className={clsx('min-w-0 flex-1 truncate', muted)}>{g.label}</span>
                  <span data-testid="launch-progress" className="font-mono text-[11px]">
                    {done}/{g.steps.length}
                  </span>
                </div>
                <ol>
                  {g.steps.flatMap((step) => {
                    const out = [];
                    const open = opened.includes(step.n);
                    const isCur = step.n === current;
                    const saved = sheet.results.steps[String(step.n)];
                    const savedVerdicts = sheet.results.verdicts[String(step.n)];
                    if (dimmed(step) && !open)
                      out.push(
                        <FoldedRow
                          key={step.n}
                          step={step}
                          kind="dim"
                          status={saved?.status ?? null}
                          savedAt={savedAtOf(saved, savedVerdicts)}
                          onToggle={toggleOpened}
                          onOpen={stableOpen}
                        />,
                      );
                    else if (isDone(saved, savedVerdicts, step) && !open && !isCur)
                      out.push(
                        <FoldedRow
                          key={step.n}
                          step={step}
                          kind="done"
                          status={saved?.status ?? null}
                          savedAt={savedAtOf(saved, savedVerdicts)}
                          onToggle={toggleOpened}
                          onOpen={stableOpen}
                        />,
                      );
                    else
                      out.push(
                        <StepRow
                          key={step.n}
                          step={step}
                          stateHelp={sheet.state_help}
                          saved={saved}
                          savedVerdicts={savedVerdicts}
                          current={isCur}
                          hideFrom={hideFrom(step)}
                          draftsRef={draftsRef}
                          onSaveStep={stableSave}
                          onOpen={stableOpen}
                          open={open}
                          onToggle={toggleOpened}
                          onClose={closeOpened}
                        />,
                      );
                    return out;
                  })}
                </ol>
              </section>
            );
          })}
        </AbortCtx.Provider>
        <SheetFooter after={sheet.after ?? []} omitted={sheet.omitted ?? []} onOpen={stableOpen} />
        <div className="sticky bottom-0 mt-2 flex justify-center bg-gradient-to-t from-white to-transparent py-1 dark:from-slate-900">
          {current !== null ? (
            <button
              type="button"
              onClick={goCurrent}
              className="rounded-full bg-sky-700 px-3 py-1 text-xs font-medium text-white shadow hover:bg-sky-600"
            >
              Go to current step {current} of {sheet.steps.length}
            </button>
          ) : (
            <span className="text-xs font-semibold text-emerald-700 dark:text-emerald-400">
              All {sheet.steps.length} steps saved
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
