import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { SheetView } from './SheetView';

type Sheet = ComponentProps<typeof SheetView>['sheet'];

const step = (over: Record<string, unknown>) => ({
  n: 1,
  kind: 'run',
  title: 'A step',
  from_: [],
  to: [],
  actions: [{ where: 'Terminal 1', command: 'ros2 param set /x y 1' }],
  see: 'a thing',
  stop_if: null,
  optional: false,
  serves: [],
  ...over,
});
const base = (over: Record<string, unknown>) =>
  ({
    name: '2026-12-16-robot',
    date: '2026-12-16',
    rig: 'robot',
    results: { steps: {}, verdicts: {} },
    check_errors: [],
    state_help: {},
    steps: [step({})],
    ...over,
  }) as unknown as Sheet;
const show = (sheet: Sheet) =>
  render(
    <SheetView sheet={sheet} onOpen={() => undefined} onSaveStep={() => Promise.resolve(true)} />,
  );

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('lean sheet fields', () => {
  it('renders the rules and the ABORT sequence once, and a folding toggle keeps the bar', () => {
    show(
      base({
        rules: ['Stand clear before Enter.', 'A second drop: ABORT.'],
        abort: 'ABORT = Ctrl-C the goal > GUI hold IDLE > tell a Session.',
        steps: [step({ stop_if: 'Fault: ABORT.' })],
      }),
    );
    const bar = screen.getByTestId('safety-bar');
    expect(within(bar).getByText('Stand clear before Enter.')).toBeInTheDocument();
    const seq = within(bar).getByTestId('abort-sequence');
    expect(within(seq).getAllByRole('listitem')).toHaveLength(4); // chip + 3 stand-down steps
    expect(within(seq).getByText('GUI hold IDLE')).toBeInTheDocument();
    // ABORT in a rule and in a step's stop_if is the same chip.
    expect(within(screen.getByTestId('sheet-step')).getByTestId('abort-chip')).toBeInTheDocument();
    fireEvent.click(within(bar).getByRole('button', { name: /Hide rules \(2\)/ }));
    expect(within(bar).queryByText('Stand clear before Enter.')).toBeNull();
    expect(within(bar).getByTestId('abort-line')).toBeInTheDocument();
  });

  it('renders no safety bar and no stop-if label when the sheet has neither', () => {
    show(base({ rules: [], abort: null }));
    expect(screen.queryByTestId('safety-bar')).toBeNull();
    expect(screen.queryByText('stop if')).toBeNull();
  });

  it('numbers labelled actions as sub-steps', () => {
    show(
      base({
        steps: [
          step({
            actions: [
              { where: 'Hands', label: 'Before', text: 'Platform down.' },
              { where: 'Terminal 2', label: 'Build', command: 'colcon build' },
            ],
          }),
        ],
      }),
    );
    const labels = screen.getAllByTestId('sub-step-label').map((e) => e.textContent);
    expect(labels).toEqual(['Before', 'Build']);
    expect(screen.getAllByTestId('sub-step').map((e) => e.textContent)).toEqual(['1a', '1b']);
  });

  it('copies the fallback terminal command and never shows it inline', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    show(
      base({
        steps: [
          step({
            actions: [
              {
                where: 'GUI',
                text: 'Hold Level.',
                fallback: 'ros2 service call /level std_srvs/srv/Trigger',
              },
            ],
          }),
        ],
      }),
    );
    expect(screen.getByText('Hold Level.')).toBeInTheDocument();
    expect(screen.queryByText(/ros2 service call/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Copy terminal command' }));
    expect(writeText).toHaveBeenCalledWith('ros2 service call /level std_srvs/srv/Trigger');
  });

  it('keeps the command prominent and copyable when an action has text and command', () => {
    const writeText = vi.fn(() => Promise.resolve());
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    show(
      base({
        steps: [
          step({
            actions: [{ where: 'Terminal 1', text: 'Stand clear.', command: 'ros2 launch x' }],
          }),
        ],
      }),
    );
    expect(screen.getByText('Stand clear.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    expect(writeText).toHaveBeenCalledWith('ros2 launch x');
  });

  it('shows after and omitted as collapsed one-line summaries', () => {
    show(
      base({
        after: [
          { item: 'BUG-221', do: [1], how: 'Count the lost replies.' },
          { item: 'BUG-178', do: [1], how: 'Read the bag.' },
        ],
        omitted: [{ item: 'BUG-213', reason: 'The command does not exist yet.' }],
      }),
    );
    const after = screen.getByTestId('after-lines') as HTMLDetailsElement;
    const omitted = screen.getByTestId('omitted-lines') as HTMLDetailsElement;
    expect(after.open).toBe(false);
    expect(omitted.open).toBe(false);
    expect(
      within(after).getByText('2 checks run from the logs after the Sitting'),
    ).toBeInTheDocument();
    expect(within(omitted).getByText('1 Item is not on this sheet')).toBeInTheDocument();
    expect(
      within(after).getByText('Count the lost replies.', { exact: false }),
    ).toBeInTheDocument();
  });

  it('renders an old-format sheet as before (stop if on every step, no new blocks)', () => {
    show(
      base({
        steps: [
          step({
            stop_if: 'smoke',
            actions: [{ where: 'Terminal 1', text: 'do it', command: 'ls' }],
          }),
        ],
      }),
    );
    expect(screen.getByText('stop if')).toBeInTheDocument();
    expect(screen.getByText('smoke')).toBeInTheDocument();
    expect(screen.queryByTestId('safety-bar')).toBeNull();
    expect(screen.queryByTestId('after-lines')).toBeNull();
    expect(screen.queryByTestId('omitted-lines')).toBeNull();
    expect(screen.queryByTestId('sub-step-label')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Copy terminal command' })).toBeNull();
  });
});
