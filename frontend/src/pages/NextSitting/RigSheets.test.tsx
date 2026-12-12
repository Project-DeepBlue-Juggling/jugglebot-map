import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { HttpResponse, http } from 'msw';
import { NextSittingRoute } from '../../features/drawer/routes';
import { renderApp } from '../../test/renderApp';
import { createState, makeServer } from '../../test/server';
import { defaultRig, newSheet, rigStates, sheetStatus, sheetSuffix, shortDate } from './rigs';

const API = 'http://localhost:8000/api/v1';
let server: ReturnType<typeof makeServer> | undefined;

const sum = (
  name: string,
  rig: string,
  saved: number,
  closed: string | null = null,
  steps = 4,
) => ({
  name,
  date: name.slice(0, 10),
  rig,
  steps,
  saved,
  closed_at: closed,
});
const rbRow = (hardware: string, id: string) => ({
  hardware,
  task_id: id,
  short_id: id.toUpperCase(),
  title: id,
  kind: 'bug',
  ticket_type: null,
  pathway_short_id: null,
  pathway_title: null,
  priority: 'high',
  setup: [],
  why: '',
  do: [],
  pass: '',
  record: '',
  minutes: 5,
  branch: null,
  score: 0,
  on_sheet: '',
  has_result: false,
  results: [],
});
const runbook = (counts: Record<string, number>) => ({
  rigs: Object.entries(counts).map(([hardware, n]) => ({
    hardware,
    label: hardware,
    minutes: 5,
    rows: Array.from({ length: n }, (_, i) => rbRow(hardware, `${hardware}-${i}`)),
  })),
  needs_section: [],
  questions: [],
  page: '',
});

const sheetBody = (name: string, rig: string) => ({
  name,
  date: name.slice(0, 10),
  rig,
  results: { steps: {}, verdicts: {} },
  check_errors: [],
  state_help: {},
  steps: [
    {
      n: 1,
      kind: 'setup',
      title: `Launch ${name}`,
      from_: [],
      to: [],
      actions: [{ where: 'Terminal 1', text: 'go', command: null }],
      see: '',
      stop_if: '',
      optional: false,
      serves: [],
    },
  ],
});

function serve(sheets: ReturnType<typeof sum>[], rb: ReturnType<typeof runbook>) {
  server = makeServer(createState());
  server.use(
    http.get(`${API}/runbook`, () => HttpResponse.json(rb)),
    http.get(`${API}/sheets`, () => HttpResponse.json({ sheets })),
    http.get(`${API}/sheets/:name`, ({ params }) => {
      const s = sheets.find((x) => x.name === params.name);
      return HttpResponse.json(sheetBody(String(params.name), s?.rig ?? 'robot'));
    }),
  );
  server.listen({ onUnhandledRequest: 'error' });
}

/** `xs[i]`, failing the test when it is missing (no non-null assertions in this repo). */
function at<T>(xs: T[], i: number): T {
  const x = xs[i];
  if (x === undefined) throw new Error(`no element ${i}`);
  return x;
}

beforeEach(() => window.localStorage.clear());
afterEach(() => {
  cleanup();
  server?.resetHandlers();
  server?.close();
  server = undefined;
  vi.restoreAllMocks();
});

describe('rig helpers', () => {
  const list = [
    sum('2026-11-13-bench-hand', 'bench-hand', 4, '2026-11-13 20:00'),
    sum('2026-11-13-robot', 'robot', 1),
    sum('2026-11-11-robot', 'robot', 0),
    sum('2026-11-10-robot-2', 'robot', 2),
    sum('2026-11-10-robot', 'robot', 4, '2026-11-10 21:00'),
  ];

  it("a rig's new Sitting is its newest sheet while the debrief has not closed it", () => {
    expect(newSheet(list, 'robot')?.name).toBe('2026-11-13-robot');
    expect(newSheet(list, 'bench-hand')).toBeNull(); // the newest is closed
    expect(newSheet(list, 'bench-leg')).toBeNull(); // no sheet
  });

  it('names where each sheet stands', () => {
    const st = (name: string) =>
      sheetStatus(
        at(
          list.filter((s) => s.name === name),
          0,
        ),
        list,
      );
    expect(st('2026-11-13-robot')).toBe('in-progress');
    expect(st('2026-11-11-robot')).toBe('never-flown');
    expect(st('2026-11-10-robot-2')).toBe('not-debriefed');
    expect(st('2026-11-10-robot')).toBe('debriefed');
    const one = sum('2026-11-13-robot', 'robot', 0);
    expect(sheetStatus(one, [one])).toBe('ready');
    const flown = sum('2026-11-13-robot', 'robot', 4);
    expect(sheetStatus(flown, [flown])).toBe('flown');
  });

  it('counts the waiting Items per rig, in rig order, and opens a Sitting in progress first', () => {
    const rb = runbook({ robot: 2, 'bench-leg': 3 });
    const rigs = rigStates(rb as never, list);
    expect(rigs.map((r) => [r.rig, r.current?.name ?? null, r.waiting])).toEqual([
      ['robot', '2026-11-13-robot', 2],
      ['bench-leg', null, 3],
      ['bench-hand', null, 0],
    ]);
    const hand = sum('2026-11-12-bench-hand', 'bench-hand', 1);
    const two = [sum('2026-11-14-robot', 'robot', 0), hand];
    expect(defaultRig(rigStates(undefined, two))).toBe('bench-hand'); // in progress wins
    hand.saved = 0;
    expect(defaultRig(rigStates(undefined, two))).toBe('robot'); // then the newest
    hand.saved = 4; // flown, awaiting debrief: not in progress
    expect(defaultRig(rigStates(undefined, two))).toBe('robot');
    expect(defaultRig(rigStates(undefined, [at(list, 0)]))).toBeNull();
  });

  it('formats dates and the -N suffix', () => {
    expect(shortDate('2026-12-12')).toBe('Sat 12 Dec');
    expect(shortDate('2026-12-11 19:18')).toBe('Fri 11 Dec');
    expect(shortDate('soon')).toBe('soon');
    expect(sheetSuffix(sum('2026-11-10-robot-2', 'robot', 0))).toBe(' #2');
    expect(sheetSuffix(sum('2026-11-10-bench-hand', 'bench-hand', 0))).toBe('');
  });
});

const tab = (rig: string) => screen.getByRole('button', { name: new RegExp(`^${rig}`) });

describe('Next Sitting rig tabs', () => {
  it('enables only a rig with a new Sitting and pills the waiting Items; a sheetless pill copies the command', async () => {
    serve(
      [
        sum('2026-11-13-robot', 'robot', 1),
        sum('2026-11-12-bench-hand', 'bench-hand', 4, '2026-11-12 20:00'),
        sum('2026-11-10-robot', 'robot', 4, '2026-11-10 21:00'),
      ],
      runbook({ robot: 2, 'bench-leg': 3, 'bench-hand': 1 }),
    );
    renderApp('/next-sitting', <NextSittingRoute />);
    expect(await screen.findByText('Launch 2026-11-13-robot')).toBeInTheDocument();
    expect(tab('Robot')).toBeEnabled();
    expect(tab('Robot')).toHaveAttribute('aria-pressed', 'true');
    expect(tab('Robot')).toHaveTextContent('Fri 13 Nov · 1/4');
    expect(tab('Bench leg')).toBeDisabled();
    expect(tab('Bench leg')).toHaveTextContent('no sheet');
    expect(tab('Bench hand')).toBeDisabled(); // its newest sheet is debriefed
    const pills = screen.getAllByTestId('rig-waiting').map((p) => p.textContent);
    expect(pills).toEqual(['2 Items waiting', '3 Items waiting ⧉', '1 Item waiting ⧉']);
    expect(screen.getByTestId('sheet-status')).toHaveTextContent('In progress 1/4');
    const exec = vi.fn(() => true);
    vi.stubGlobal('navigator', { ...navigator, clipboard: undefined });
    (document as unknown as { execCommand: unknown }).execCommand = exec;
    fireEvent.click(
      screen.getByRole('button', {
        name: '3 Items waiting on Bench leg, no sheet: copy /sitting-sheet bench-leg',
      }),
    );
    expect(await screen.findByText('Copied')).toBeInTheDocument();
    expect(exec).toHaveBeenCalledWith('copy');
    vi.unstubAllGlobals();
  });

  it('opens the Sitting in progress and a tab switches rig', async () => {
    serve(
      [sum('2026-11-13-robot', 'robot', 0), sum('2026-11-12-bench-hand', 'bench-hand', 2)],
      runbook({ robot: 1, 'bench-hand': 1 }),
    );
    renderApp('/next-sitting', <NextSittingRoute />);
    expect(await screen.findByText('Launch 2026-11-12-bench-hand')).toBeInTheDocument();
    expect(tab('Bench hand')).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(tab('Robot'));
    expect(await screen.findByText('Launch 2026-11-13-robot')).toBeInTheDocument();
    expect(tab('Robot')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('sheet-status')).toHaveTextContent('Ready');
  });

  it('Past Sittings lists every sheet, filters by rig, opens a past one under a banner, and Back returns', async () => {
    serve(
      [
        sum('2026-11-13-robot', 'robot', 0),
        sum('2026-11-12-bench-hand', 'bench-hand', 4, '2026-11-12 20:00'),
        sum('2026-11-10-robot-2', 'robot', 0),
        sum('2026-11-10-robot', 'robot', 4, '2026-11-11 09:00'),
      ],
      runbook({ robot: 1 }),
    );
    renderApp('/next-sitting', <NextSittingRoute />);
    await screen.findByText('Launch 2026-11-13-robot');
    fireEvent.click(screen.getByRole('button', { name: 'Past Sittings (4)' }));
    const dialog = screen.getByRole('dialog', { name: 'Past Sittings' });
    expect(within(dialog).getAllByTestId('past-sitting')).toHaveLength(4);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Bench hand (1)' }));
    expect(within(dialog).getAllByTestId('past-sitting')).toHaveLength(1);
    fireEvent.click(within(dialog).getByRole('button', { name: 'All (4)' }));
    const rows = within(dialog).getAllByTestId('past-sitting');
    expect(rows.map((r) => r.textContent)).toEqual([
      'Fri 13 NovRobot0/4Ready',
      'Thu 12 NovBench hand4/4Debriefed',
      'Tue 10 Nov #2Robot0/4Never flown',
      'Tue 10 NovRobot4/4Debriefed',
    ]);
    fireEvent.click(at(rows, 3));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(await screen.findByText('Launch 2026-11-10-robot')).toBeInTheDocument();
    const banner = screen.getByTestId('past-banner');
    expect(banner).toHaveTextContent('Past Sitting: Robot, Tue 10 Nov');
    expect(banner).toHaveTextContent('debriefed Wed 11 Nov');
    expect(tab('Robot')).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(within(banner).getByRole('button', { name: 'Back to the next Sitting' }));
    expect(await screen.findByText('Launch 2026-11-13-robot')).toBeInTheDocument();
    expect(screen.queryByTestId('past-banner')).toBeNull();
    // picking the new sheet from the list is not a past Sitting; Esc closes the dialog
    fireEvent.click(screen.getByRole('button', { name: 'Past Sittings (4)' }));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('with nothing new says so, keeps All Items and Past Sittings', async () => {
    serve([sum('2026-11-13-robot', 'robot', 4, '2026-11-13 20:00')], runbook({ robot: 1 }));
    renderApp('/next-sitting', <NextSittingRoute />);
    expect(await screen.findByText(/No new Sitting on any rig/)).toBeInTheDocument();
    expect(tab('Robot')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'All Items' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Past Sittings (1)' }));
    fireEvent.click(screen.getByTestId('past-sitting'));
    expect(await screen.findByText('Launch 2026-11-13-robot')).toBeInTheDocument();
    expect(screen.getByTestId('past-banner')).toBeInTheDocument();
  });
});
