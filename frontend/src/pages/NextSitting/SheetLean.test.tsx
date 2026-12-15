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

let origScroll: PropertyDescriptor | undefined;

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.unstubAllGlobals();
  if (origScroll) Object.defineProperty(Element.prototype, 'scrollHeight', origScroll);
  origScroll = undefined;
});

describe('lean sheet fields', () => {
  it('shows no safety bar; the ABORT chip opens a numbered popover and Escape closes it', () => {
    show(
      base({
        rules: ['Stand clear before Enter.'],
        abort: 'ABORT = Ctrl-C the goal > GUI hold IDLE > tell a Session.',
        steps: [step({ stop_if: 'Fault: ABORT.' })],
      }),
    );
    expect(screen.queryByTestId('safety-bar')).toBeNull();
    expect(screen.queryByText('Stand clear before Enter.')).toBeNull();
    expect(screen.queryByTestId('abort-popover')).toBeNull();
    fireEvent.click(screen.getByTestId('abort-chip'));
    const pop = screen.getByTestId('abort-popover');
    expect(within(pop).getAllByRole('listitem')).toHaveLength(3); // numbered, split on " > "
    expect(within(pop).getByText('GUI hold IDLE')).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByTestId('abort-popover')).toBeNull();
    fireEvent.click(screen.getByTestId('abort-chip'));
    expect(screen.getByTestId('abort-popover')).toBeInTheDocument();
    fireEvent.mouseDown(document.body); // a click outside closes it
    expect(screen.queryByTestId('abort-popover')).toBeNull();
  });

  it('renders a plain ABORT chip, no popover, when the sheet has no abort sequence', () => {
    show(base({ steps: [step({ stop_if: 'Fault: ABORT.' })] }));
    const chip = screen.getByTestId('abort-chip');
    expect(chip.tagName).toBe('SPAN');
    fireEvent.click(chip);
    expect(screen.queryByTestId('abort-popover')).toBeNull();
  });

  it('colours where chips by place and keeps row labels reachable by name', () => {
    show(
      base({
        steps: [
          step({
            actions: [
              { where: 'Terminal 1', command: 'a' },
              { where: 'Terminal 2', command: 'b' },
              { where: 'GUI', text: 'click' },
              { where: 'Hands', text: 'press' },
            ],
          }),
        ],
      }),
    );
    const chips = screen.getAllByTestId('where-chip');
    expect(chips.map((c) => c.className.match(/(violet|blue|teal|fuchsia)/)?.[1])).toEqual([
      'violet',
      'blue',
      'teal',
      'fuchsia',
    ]);
    expect(screen.getByRole('group', { name: 'see' })).toBeInTheDocument();
    expect(screen.getByTestId('step-kind')).toHaveAttribute('title', 'run');
  });

  it('puts passes-when on the Item ID tooltip and keeps the notes box one line when empty', () => {
    show(
      base({
        steps: [
          step({
            serves: [
              {
                item: 'BUG-9',
                do: [0],
                verdict: true,
                title: 'Nine',
                priority: 'high',
                is_open: true,
                stem: 'bug-nine',
                kind: 'bug',
                pass_text: 'it works',
                task_id: 't9',
              },
            ],
          }),
        ],
      }),
    );
    expect(screen.getByTestId('passes-when')).toHaveAttribute('title', 'passes when: it works');
    expect(screen.queryByText(/it works/)).toBeNull();
    const box = screen.getByLabelText('Notes for BUG-9') as HTMLTextAreaElement;
    expect(Number(box.rows)).toBe(1);
  });

  it('opens the comment box by default on a step with record or Item notes, closed otherwise', () => {
    show(
      base({
        steps: [
          step({ n: 1, record: 'How it ended' }),
          step({ n: 2 }),
          step({
            n: 3,
            serves: [
              {
                item: 'BUG-9',
                do: [0],
                verdict: true,
                title: 'Nine',
                priority: 'high',
                is_open: true,
                stem: 'bug-nine',
                kind: 'bug',
                pass_text: 'ok',
                task_id: 't9',
              },
            ],
          }),
        ],
      }),
    );
    expect(screen.getByLabelText('Comments for step 1')).toBeInTheDocument();
    expect(screen.queryByLabelText('Comments for step 2')).toBeNull();
    expect(screen.getByLabelText('Comments for step 3')).toBeInTheDocument();
    expect(document.activeElement).toBe(document.body);
    fireEvent.click(screen.getByRole('button', { name: 'Comment on step 1' }));
    expect(screen.queryByLabelText('Comments for step 1')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Comment on step 2' }));
    expect(screen.getByLabelText('Comments for step 2')).toBeInTheDocument();
  });

  it('auto-sizes a textarea to its content, capped at 40vh', () => {
    let sh = 80;
    origScroll = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollHeight');
    Object.defineProperty(Element.prototype, 'scrollHeight', { configurable: true, get: () => sh });
    vi.stubGlobal('innerHeight', 500);
    show(base({ steps: [step({ record: 'r' })] }));
    const box = screen.getByLabelText('Comments for step 1') as HTMLTextAreaElement;
    expect(box.style.height).toBe('80px');
    sh = 150;
    fireEvent.change(box, { target: { value: 'a\nb\nc\nd' } });
    expect(box.style.height).toBe('150px');
    expect(box.style.overflowY).toBe('hidden');
    sh = 900;
    fireEvent.change(box, { target: { value: 'a\nb\nc\nd\ne' } });
    expect(box.style.height).toBe('200px');
    expect(box.style.overflowY).toBe('auto');
  });

  it('renders no stop-if label when the step has none', () => {
    show(base({ rules: [], abort: null }));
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
    fireEvent.click(screen.getByRole('button', { name: 'terminal fallback' }));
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
    expect(within(after).getByText('After the Sitting, from the logs (2)')).toBeInTheDocument();
    expect(within(omitted).getByText('Left off this sheet (1)')).toBeInTheDocument();
    expect(
      within(after).getByText('Count the lost replies.', { exact: false }),
    ).toBeInTheDocument();
  });

  it('renders after and omitted Items as coloured, linked ID pills; unknown Items stay plain', () => {
    const onOpen = vi.fn();
    render(
      <SheetView
        sheet={base({
          after: [
            {
              item: 'BUG-221',
              do: [1],
              how: 'Count.',
              task_id: 't-221',
              kind: 'bug',
              stem: 'bug-x',
              title: 'Lost replies',
              is_open: true,
            },
          ],
          omitted: [
            {
              item: 'FEAT-9',
              reason: 'Later.',
              task_id: 't-9',
              kind: 'feature',
              stem: 'feature-y',
              title: 'Nine',
              is_open: true,
            },
            {
              item: 'BUG-1',
              reason: 'Gone.',
              task_id: null,
              kind: null,
              stem: null,
              title: '',
              is_open: false,
            },
          ],
        })}
        onOpen={onOpen}
        onSaveStep={() => Promise.resolve(true)}
      />,
    );
    const after = screen.getByTestId('after-lines');
    const omitted = screen.getByTestId('omitted-lines');
    expect(within(after).getByTestId('kind-pill')).toHaveTextContent('Bug');
    expect(within(omitted).getAllByTestId('kind-pill')).toHaveLength(1);
    fireEvent.click(within(after).getByRole('button', { name: /BUG-221/ }));
    expect(onOpen).toHaveBeenCalledWith('t-221');
    fireEvent.click(within(omitted).getByRole('button', { name: /FEAT-9/ }));
    expect(onOpen).toHaveBeenCalledWith('t-9');
    expect(within(omitted).getAllByRole('button')).toHaveLength(1);
    expect(within(omitted).getByText('BUG-1')).toBeInTheDocument();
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
    expect(screen.queryByRole('button', { name: 'terminal fallback' })).toBeNull();
  });
});
