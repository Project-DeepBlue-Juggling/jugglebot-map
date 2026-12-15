import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { HttpResponse, delay, http } from 'msw';
import { NextSittingRoute } from '../../features/drawer/routes';
import { getLastClient, renderApp, settleQueries } from '../../test/renderApp';
import { SheetView } from './SheetView';
import { rowRenderProbe } from './rowRenderProbe';
import { createState, makeServer, type TestState } from '../../test/server';

const API = 'http://localhost:8000/api/v1';
let state: TestState;
let server: ReturnType<typeof makeServer>;

const serve = (over: Record<string, unknown>) => ({
  item: 'BUG-1',
  do: [0],
  verdict: false,
  title: 'Level one',
  priority: 'high',
  is_open: true,
  stem: 'bug-lvl',
  kind: 'bug',
  pass_text: null,
  task_id: 't1',
  ...over,
});
const step = (over: Record<string, unknown>) => ({
  n: 1,
  kind: 'run',
  title: 'A step',
  from_: [],
  to: [],
  actions: [{ where: 'Terminal 1', text: 'do it', command: 'ros2 param set /x y 1' }],
  see: 'a thing',
  stop_if: 'smoke',
  optional: false,
  serves: [],
  ...over,
});
let sheet: Record<string, unknown>;
const results = (over: Record<string, unknown> = {}) => ({ steps: {}, verdicts: {}, ...over });

beforeEach(() => {
  window.localStorage.clear();
  state = createState();
  sheet = {
    name: '2026-11-10-robot',
    date: '2026-11-10',
    rig: 'robot',
    results: results(),
    check_errors: [],
    state_help: { launched: 'The launch is up.', 'launch-down': 'No launch is running.' },
    steps: [
      step({ n: 1, kind: 'setup', title: 'Launch', new_launch: true, from_: [], to: ['launched'] }),
      step({
        n: 2,
        title: 'Fly it',
        from_: ['launched'],
        to: ['launched'],
        record: 'the bag',
        serves: [
          serve({ verdict: true, pass_text: 'it works' }),
          serve({
            item: 'BUG-2',
            task_id: 't2',
            title: 'Two',
            verdict: true,
            pass_text: 'it also works',
          }),
        ],
      }),
      step({ n: 3, kind: 'restore', title: 'Tidy', optional: true, from_: ['launched'] }),
    ],
  };
  server = makeServer(state);
  server.use(
    http.get(`${API}/sheets`, () =>
      HttpResponse.json({
        sheets: [
          {
            name: '2026-11-10-robot',
            date: '2026-11-10',
            rig: 'robot',
            steps: 3,
            saved: 0,
            closed_at: null,
          },
        ],
      }),
    ),
    http.get(`${API}/sheets/2026-11-10-robot`, () => HttpResponse.json(sheet)),
  );
  server.listen({ onUnhandledRequest: 'error' });
});

afterEach(() => {
  cleanup();
  server.resetHandlers();
  server.close();
  vi.restoreAllMocks();
});

describe('Sitting sheet page', () => {
  it('renders steps, the optional badge, the launch header and a verdict row per Item', async () => {
    renderApp('/next-sitting', <NextSittingRoute />);
    const cards = await screen.findAllByTestId('sheet-step');
    expect(cards).toHaveLength(3);
    const [launch, fly, tidy] = cards as [HTMLElement, HTMLElement, HTMLElement];
    expect(screen.getByTestId('launch-header')).toHaveTextContent('Launch 1');
    expect(screen.getByTestId('launch-progress')).toHaveTextContent('0/3');
    expect(within(launch).getByText('Launch down')).toBeInTheDocument();
    expect(within(tidy).getByText('optional')).toBeInTheDocument();
    expect(tidy).toHaveAttribute('data-optional', 'true');
    expect(within(fly).getAllByTestId('verdict-row')).toHaveLength(2);
    expect(within(fly).getByTitle(/it also works/)).toBeInTheDocument();
    expect(within(fly).getByText('record')).toBeInTheDocument();
    expect(within(launch).queryByText('record')).toBeNull();
    expect(within(fly).getByText('stop if')).toBeInTheDocument();
    expect(within(launch).getByRole('button', { name: 'Done' })).toBeInTheDocument();
    expect(launch).toHaveAttribute('data-current', 'true');
    expect(screen.getByRole('button', { name: 'Go to current step 1 of 3' })).toBeInTheDocument();
  });

  it('shows a stale-sheet banner listing the check errors', async () => {
    sheet = { ...sheet, check_errors: ['step 4: names can-bridge v42, but the tree expects v43'] };
    renderApp('/next-sitting', <NextSittingRoute />);
    const banner = await screen.findByTestId('sheet-stale');
    expect(within(banner).getByText(/no longer matches/)).toBeInTheDocument();
    expect(within(banner).getByText(/expects v43/)).toBeInTheDocument();
    expect(screen.getAllByTestId('sheet-step')).toHaveLength(3);
  });

  it('saves notes per Item with the date, no verdict control, comments behind the icon', async () => {
    let posted: Record<string, unknown> | null = null;
    server.use(
      http.post(`${API}/sheets/2026-11-10-robot/steps/2`, async ({ request }) => {
        posted = (await request.json()) as Record<string, unknown>;
        sheet = {
          ...sheet,
          results: results({
            schema: 2,
            verdicts: { '2': { 'BUG-1': { notes: 'clean', saved_at: '2026-11-10 10:30' } } },
          }),
        };
        return HttpResponse.json(sheet.results as Record<string, unknown>);
      }),
    );
    renderApp('/next-sitting', <NextSittingRoute />);
    await screen.findAllByTestId('sheet-step');
    // no pass/fail/pending control and no override anywhere
    expect(screen.queryByRole('button', { name: /^(Pass|Fail|Pending) BUG-1$/ })).toBeNull();
    // comments are not open by default; the Item's notes box is
    expect(screen.queryByLabelText('Comments for step 2')).toBeNull();
    const fly = screen.getAllByTestId('sheet-step')[1] as HTMLElement;
    const save = within(fly).getByRole('button', { name: 'Save feedback' });
    expect(save).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Notes for BUG-1'), { target: { value: 'clean' } });
    fireEvent.click(screen.getByRole('button', { name: 'Comment on step 2' }));
    fireEvent.change(screen.getByLabelText('Comments for step 2'), { target: { value: 'ok' } });
    fireEvent.click(save);
    await waitFor(() => expect(posted).not.toBeNull());
    const body = posted as unknown as Record<string, unknown>;
    expect(body.verdicts).toEqual({ 'BUG-1': { notes: 'clean' } });
    expect(body.comments).toBe('ok');
    expect(body.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(body.status).toBeUndefined();
    expect(await screen.findByText(/2026-11-10 10:30/)).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Go to current step 3 of 3' })).toBeInTheDocument(),
    );
  });

  it('a step with several boxes has one save button; Ctrl+Enter in any box saves all boxes once', async () => {
    const posts: Record<string, unknown>[] = [];
    server.use(
      http.post(`${API}/sheets/2026-11-10-robot/steps/2`, async ({ request }) => {
        posts.push((await request.json()) as Record<string, unknown>);
        sheet = {
          ...sheet,
          results: results({
            schema: 2,
            steps: { '2': { status: null, comments: 'gen', saved_at: '2026-11-10 10:30' } },
            verdicts: {
              '2': {
                'BUG-1': { notes: 'n1', saved_at: '2026-11-10 10:30' },
                'BUG-2': { notes: 'n2', saved_at: '2026-11-10 10:30' },
              },
            },
          }),
        };
        return HttpResponse.json(sheet.results as Record<string, unknown>);
      }),
    );
    renderApp('/next-sitting', <NextSittingRoute />);
    await screen.findAllByTestId('sheet-step');
    const fly = screen.getAllByTestId('sheet-step')[1] as HTMLElement;
    fireEvent.click(within(fly).getByRole('button', { name: 'Comment on step 2' }));
    fireEvent.change(screen.getByLabelText('Comments for step 2'), { target: { value: 'gen' } });
    fireEvent.change(screen.getByLabelText('Notes for BUG-1'), { target: { value: 'n1' } });
    fireEvent.change(screen.getByLabelText('Notes for BUG-2'), { target: { value: 'n2' } });
    // exactly one save control on the step, however many boxes it has
    const saveButtons = within(fly)
      .getAllByRole('button')
      .filter((b) => /^save/i.test(b.textContent ?? ''));
    expect(saveButtons).toHaveLength(1);
    expect(saveButtons[0]).toHaveTextContent('Save feedback');
    // Ctrl+Enter from the last Item's box saves the general comment and both Items' notes
    fireEvent.keyDown(screen.getByLabelText('Notes for BUG-2'), { key: 'Enter', ctrlKey: true });
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toMatchObject({
      comments: 'gen',
      verdicts: { 'BUG-1': { notes: 'n1' }, 'BUG-2': { notes: 'n2' } },
    });
    // the step collapses to its saved line
    await waitFor(() => expect(screen.getAllByTestId('sheet-step-done')).toHaveLength(1));
  });

  it('an expanded saved step collapses again when its feedback is saved', async () => {
    sheet = {
      ...sheet,
      results: results({
        schema: 2,
        verdicts: { '2': { 'BUG-1': { notes: 'old', saved_at: '2026-11-10 09:05' } } },
        steps: { '3': { status: 'done', comments: '', saved_at: '2026-11-10 09:06' } },
      }),
    };
    server.use(
      http.post(`${API}/sheets/2026-11-10-robot/steps/2`, async () => {
        return HttpResponse.json(sheet.results as Record<string, unknown>);
      }),
    );
    renderApp('/next-sitting', <NextSittingRoute />);
    fireEvent.click(await screen.findByRole('button', { name: 'Expand step 2' }));
    fireEvent.change(await screen.findByLabelText('Notes for BUG-1'), {
      target: { value: 'old, edited' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save feedback' }));
    await waitFor(() => expect(screen.queryByLabelText('Notes for BUG-1')).toBeNull());
    expect(screen.getByRole('button', { name: 'Expand step 2' })).toBeInTheDocument();
  });

  it('a failed save keeps the step open, says which boxes are unsaved and keeps every text', async () => {
    server.use(
      http.post(`${API}/sheets/2026-11-10-robot/steps/2`, () =>
        HttpResponse.json({ detail: 'nope' }, { status: 422 }),
      ),
    );
    renderApp('/next-sitting', <NextSittingRoute />);
    await screen.findAllByTestId('sheet-step');
    const fly = screen.getAllByTestId('sheet-step')[1] as HTMLElement;
    fireEvent.click(within(fly).getByRole('button', { name: 'Comment on step 2' }));
    fireEvent.change(screen.getByLabelText('Comments for step 2'), { target: { value: 'gen' } });
    fireEvent.change(screen.getByLabelText('Notes for BUG-2'), { target: { value: 'n2' } });
    fireEvent.keyDown(screen.getByLabelText('Comments for step 2'), {
      key: 'Enter',
      ctrlKey: true,
    });
    const msg = await screen.findByTestId('step-save-failed');
    expect(msg).toHaveTextContent('comments');
    expect(msg).toHaveTextContent('notes for BUG-2');
    expect(msg).not.toHaveTextContent('notes for BUG-1');
    expect(screen.queryByTestId('sheet-step-done')).toBeNull();
    expect(screen.getByLabelText('Comments for step 2')).toHaveValue('gen');
    expect(screen.getByLabelText('Notes for BUG-2')).toHaveValue('n2');
    // typing again clears the stale message
    fireEvent.change(screen.getByLabelText('Notes for BUG-2'), { target: { value: 'n2b' } });
    expect(screen.queryByTestId('step-save-failed')).toBeNull();
  });

  const savedBug1 = () => ({
    ...sheet,
    results: results({
      schema: 2,
      verdicts: { '2': { 'BUG-1': { notes: 'old', saved_at: '2026-11-10 09:05' } } },
      steps: { '3': { status: 'done', comments: '', saved_at: '2026-11-10 09:06' } },
    }),
  });

  it('a step collapsed while its save is in flight stays collapsed when the save lands', async () => {
    sheet = savedBug1();
    server.use(
      http.post(`${API}/sheets/2026-11-10-robot/steps/2`, async () => {
        await delay(150);
        return HttpResponse.json(sheet.results as Record<string, unknown>);
      }),
    );
    renderApp('/next-sitting', <NextSittingRoute />);
    fireEvent.click(await screen.findByRole('button', { name: 'Expand step 2' }));
    fireEvent.change(await screen.findByLabelText('Notes for BUG-1'), {
      target: { value: 'old, edited' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save feedback' }));
    fireEvent.click(screen.getByRole('button', { name: 'Collapse step 2' }));
    expect(screen.getByRole('button', { name: 'Expand step 2' })).toBeInTheDocument();
    await new Promise((r) => setTimeout(r, 400));
    expect(screen.getByRole('button', { name: 'Expand step 2' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Notes for BUG-1')).toBeNull();
  });

  it('a failed save names only the boxes that differ from the last saved text', async () => {
    sheet = savedBug1();
    server.use(
      http.post(`${API}/sheets/2026-11-10-robot/steps/2`, () =>
        HttpResponse.json({ detail: 'nope' }, { status: 422 }),
      ),
    );
    renderApp('/next-sitting', <NextSittingRoute />);
    fireEvent.click(await screen.findByRole('button', { name: 'Expand step 2' }));
    fireEvent.change(await screen.findByLabelText('Notes for BUG-2'), { target: { value: 'n2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save feedback' }));
    const msg = await screen.findByTestId('step-save-failed');
    expect(msg).toHaveTextContent('notes for BUG-2');
    expect(msg).not.toHaveTextContent('notes for BUG-1');
    expect(screen.getByLabelText('Notes for BUG-1')).toHaveValue('old');
  });

  it('a save that throws shows the same not-saved message and keeps the text', async () => {
    // The page wrapper turns every failure into `false`; drive SheetView with a save that rejects.
    const onSaveStep = vi.fn().mockRejectedValue(new Error('boom'));
    render(
      <SheetView
        sheet={sheet as unknown as ComponentProps<typeof SheetView>['sheet']}
        onOpen={() => undefined}
        onSaveStep={onSaveStep}
      />,
    );
    const fly = screen.getAllByTestId('sheet-step')[1] as HTMLElement;
    fireEvent.click(within(fly).getByRole('button', { name: 'Comment on step 2' }));
    fireEvent.change(screen.getByLabelText('Notes for BUG-2'), { target: { value: 'n2' } });
    fireEvent.click(within(fly).getByRole('button', { name: 'Save feedback' }));
    const msg = await screen.findByTestId('step-save-failed');
    expect(onSaveStep).toHaveBeenCalledTimes(1);
    expect(msg).toHaveTextContent('notes for BUG-2');
    expect(screen.getByLabelText('Notes for BUG-2')).toHaveValue('n2');
  });

  it('a verdict step is completed by its Done button with no notes, and saves status only', async () => {
    let posted: Record<string, unknown> | null = null;
    server.use(
      http.post(`${API}/sheets/2026-11-10-robot/steps/2`, async ({ request }) => {
        posted = (await request.json()) as Record<string, unknown>;
        sheet = {
          ...sheet,
          results: results({
            schema: 2,
            steps: { '2': { status: 'done', comments: '', saved_at: '2026-11-10 10:40' } },
          }),
        };
        return HttpResponse.json(sheet.results as Record<string, unknown>);
      }),
    );
    renderApp('/next-sitting', <NextSittingRoute />);
    await screen.findAllByTestId('sheet-step');
    const fly = screen.getAllByTestId('sheet-step')[1] as HTMLElement;
    fireEvent.click(within(fly).getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(posted).not.toBeNull());
    expect(posted).toMatchObject({ status: 'done' });
    expect((posted as unknown as Record<string, unknown>).verdicts).toBeUndefined();
    expect(await screen.findByText(/2026-11-10 10:40/)).toBeInTheDocument();
  });

  it('a schema 1 sheet shows its old verdict read-only, and its notes, instead of losing them', async () => {
    sheet = {
      ...sheet,
      results: results({
        schema: 1,
        verdicts: {
          '2': { 'BUG-1': { verdict: 'pass', notes: 'old note', saved_at: '2026-11-10 09:05' } },
        },
      }),
    };
    renderApp('/next-sitting', <NextSittingRoute />);
    await screen.findAllByTestId('sheet-step');
    // a step with saved notes is done, so it folds; expanding it shows what was saved
    fireEvent.click(await screen.findByRole('button', { name: 'Expand step 2' }));
    expect(await screen.findByTestId('legacy-verdict')).toHaveTextContent('saved verdict: pass');
    expect(screen.getByLabelText('Notes for BUG-1')).toHaveValue('old note');
    expect(screen.queryByRole('button', { name: /^(Pass|Fail|Pending) BUG-1$/ })).toBeNull();
  });

  it('one click on a simple step saves it done at once, with no Save button, then it collapses', async () => {
    let posted: unknown = null;
    server.use(
      http.post(`${API}/sheets/2026-11-10-robot/steps/1`, async ({ request }) => {
        posted = await request.json();
        sheet = {
          ...sheet,
          results: results({
            steps: { '1': { status: 'done', comments: '', saved_at: '2026-11-10 09:00' } },
          }),
        };
        return HttpResponse.json(sheet.results as Record<string, unknown>);
      }),
    );
    renderApp('/next-sitting', <NextSittingRoute />);
    await screen.findAllByTestId('sheet-step');
    const first = screen.getAllByTestId('sheet-step')[0] as HTMLElement;
    expect(within(first).queryByRole('button', { name: 'Save feedback' })).toBeNull();
    expect(screen.queryByLabelText('Comments for step 1')).toBeNull();
    fireEvent.click(within(first).getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(posted).toMatchObject({ status: 'done', comments: '' }));
    const folded = await screen.findByTestId('sheet-step-done');
    expect(folded).toHaveTextContent('Launch');
    expect(screen.getAllByTestId('sheet-step')).toHaveLength(2);
    expect(screen.getByTestId('launch-progress')).toHaveTextContent('1/3');
    fireEvent.click(screen.getByRole('button', { name: 'Expand step 1' }));
    expect(screen.getAllByTestId('sheet-step')).toHaveLength(3);
    fireEvent.click(screen.getByRole('button', { name: 'Collapse step 1' }));
    expect(screen.getAllByTestId('sheet-step')).toHaveLength(2);
  });

  it('Skipped is one click, folds the step with a dash and counts toward progress', async () => {
    let posted: unknown = null;
    server.use(
      http.post(`${API}/sheets/2026-11-10-robot/steps/1`, async ({ request }) => {
        posted = await request.json();
        sheet = {
          ...sheet,
          results: results({
            steps: { '1': { status: 'skipped', comments: '', saved_at: '2026-11-10 09:00' } },
          }),
        };
        return HttpResponse.json(sheet.results as Record<string, unknown>);
      }),
    );
    renderApp('/next-sitting', <NextSittingRoute />);
    await screen.findAllByTestId('sheet-step');
    const first = screen.getAllByTestId('sheet-step')[0] as HTMLElement;
    fireEvent.click(within(first).getByRole('button', { name: 'Skipped' }));
    await waitFor(() => expect(posted).toMatchObject({ status: 'skipped', comments: '' }));
    const folded = await screen.findByTestId('sheet-step-done');
    expect(folded.querySelector('[data-state="skipped"]')).not.toBeNull();
    expect(screen.getByTestId('launch-progress')).toHaveTextContent('1/3');
  });

  it('Problem is one click too; the comment pop-out saves a comment with a status', async () => {
    const posts: unknown[] = [];
    server.use(
      http.post(`${API}/sheets/2026-11-10-robot/steps/1`, async ({ request }) => {
        posts.push(await request.json());
        await delay(100);
        return HttpResponse.json(
          results({ steps: { '1': { status: 'problem', comments: 'x', saved_at: 'now' } } }),
        );
      }),
    );
    renderApp('/next-sitting', <NextSittingRoute />);
    await screen.findAllByTestId('sheet-step');
    const first = screen.getAllByTestId('sheet-step')[0] as HTMLElement;
    expect(within(first).queryByTestId('comment-dot')).toBeNull();
    fireEvent.click(within(first).getByRole('button', { name: 'Comment on step 1' }));
    const box = screen.getByLabelText('Comments for step 1') as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: 'x' } });
    expect(within(first).getByTestId('comment-dot')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save as problem' }));
    await waitFor(() => expect(box.readOnly).toBe(true));
    await waitFor(() => expect(box.readOnly).toBe(false));
    expect(posts[0]).toMatchObject({ status: 'problem', comments: 'x' });
  });

  it('a failed save keeps what was typed', async () => {
    server.use(
      http.post(`${API}/sheets/2026-11-10-robot/steps/1`, () =>
        HttpResponse.json({ detail: 'nope' }, { status: 422 }),
      ),
    );
    renderApp('/next-sitting', <NextSittingRoute />);
    await screen.findAllByTestId('sheet-step');
    const first = screen.getAllByTestId('sheet-step')[0] as HTMLElement;
    fireEvent.click(within(first).getByRole('button', { name: 'Comment on step 1' }));
    const box = screen.getByLabelText('Comments for step 1') as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: 'kept text' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save as done' }));
    expect(await screen.findByText('Could not save')).toBeInTheDocument();
    await waitFor(() => expect(box.readOnly).toBe(false));
    expect(box.value).toBe('kept text');
  });

  it('copies a command through the textarea fallback when navigator.clipboard is absent', async () => {
    vi.stubGlobal('navigator', { ...navigator, clipboard: undefined });
    const exec = vi.fn(() => true);
    (document as unknown as { execCommand: unknown }).execCommand = exec;
    renderApp('/next-sitting', <NextSittingRoute />);
    await screen.findAllByTestId('sheet-step');
    fireEvent.click(screen.getAllByRole('button', { name: 'Copy' })[0] as HTMLElement);
    expect(await screen.findByText('Copied')).toBeInTheDocument();
    expect(exec).toHaveBeenCalledWith('copy');
    vi.unstubAllGlobals();
  });

  it('All Items shows the per-Item view and back returns to the sheet', async () => {
    server.use(
      http.get(`${API}/runbook`, () =>
        HttpResponse.json({ rigs: [], needs_section: [], questions: [], page: '' }),
      ),
    );
    renderApp('/next-sitting', <NextSittingRoute />);
    await screen.findAllByTestId('sheet-step');
    fireEvent.click(screen.getByRole('button', { name: 'All Items' }));
    expect(await screen.findByText('No hardware checks waiting')).toBeInTheDocument();
    expect(screen.queryByTestId('sheet-step')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Back to the sheet' }));
    expect(await screen.findAllByTestId('sheet-step')).toHaveLength(3);
  });

  it('draws a progress rail: one segment per group, one strip per step coloured by its recorded state, a dot at the current step', async () => {
    sheet = {
      ...sheet,
      results: results({
        steps: {
          '1': { status: 'done', comments: '', saved_at: '2026-11-10 09:00' },
          '2': { status: 'done', comments: '', saved_at: '2026-11-10 09:00' },
          '3': { status: 'problem', comments: 'tripped', saved_at: '2026-11-10 09:00' },
          '4': { status: 'skipped', comments: '', saved_at: '2026-11-10 09:00' },
        },
      }),
      steps: [
        step({ n: 1, title: 'Prep' }),
        step({ n: 2, title: 'Launch 1 of 2 (main)', new_launch: true }),
        step({ n: 3, title: 'More' }),
        step({ n: 4, title: 'Launch 2 of 2 (cand)', new_launch: true }),
        step({ n: 5, title: 'Tail' }),
      ],
    };
    renderApp('/next-sitting', <NextSittingRoute />);
    const rail = await screen.findByTestId('sheet-rail');
    const segs = within(rail).getAllByTestId('sheet-rail-segment');
    expect(segs.map((g) => g.dataset.total)).toEqual(['1', '2', '2']);
    // a Problem Step counts as recorded: group 2 is done + problem (2), group 3 is skipped + untouched (1)
    expect(segs.map((g) => g.dataset.done)).toEqual(['1', '2', '1']);
    const strips = within(rail).getAllByTestId('sheet-rail-strip');
    expect(strips.map((s) => s.dataset.state)).toEqual([
      'done',
      'done',
      'problem',
      'skipped',
      'untouched',
    ]);
    expect(strips[2]).toHaveClass('bg-red-500');
    expect(strips[2]).toHaveAttribute('aria-label', 'Step 3: More, Problem');
    expect(strips[1]).toHaveClass('bg-emerald-500');
    expect(segs[2]).toHaveAttribute('data-current', 'true');
    expect(within(rail).getAllByTestId('sheet-rail-marker')).toHaveLength(1);
  });

  it('colours a strip by the recorded state, not by whether its card is folded', async () => {
    sheet = {
      ...sheet,
      results: results({
        steps: {
          '1': { status: 'done', comments: '', saved_at: '2026-11-10 09:00' },
          '2': { status: 'problem', comments: '', saved_at: '2026-11-10 09:00' },
        },
      }),
      steps: [
        step({ n: 1, title: 'Prep' }),
        step({ n: 2, title: 'Go' }),
        step({ n: 3, title: 'End' }),
      ],
    };
    renderApp('/next-sitting', <NextSittingRoute />);
    const before = (await screen.findAllByTestId('sheet-rail-strip')).map((s) => s.dataset.state);
    // Open the folded done step: the strip must not change.
    const folded = screen.getAllByTestId('sheet-step-done');
    fireEvent.click(within(folded[0] as HTMLElement).getByRole('button'));
    // the card really unfolded: one folded line fewer
    expect(screen.queryAllByTestId('sheet-step-done')).toHaveLength(folded.length - 1);
    const after = screen.getAllByTestId('sheet-rail-strip').map((s) => s.dataset.state);
    expect(before).toEqual(['done', 'problem', 'untouched']);
    expect(after).toEqual(before);
  });

  it('the rail counter counts every recorded Step: done, problem and skipped, not untouched', async () => {
    sheet = {
      ...sheet,
      results: results({
        steps: {
          '1': { status: 'done', comments: '', saved_at: '2026-11-10 09:00' },
          '2': { status: 'problem', comments: '', saved_at: '2026-11-10 09:00' },
          '3': { status: 'skipped', comments: '', saved_at: '2026-11-10 09:00' },
        },
      }),
      steps: [
        step({ n: 1, title: 'A' }),
        step({ n: 2, title: 'B' }),
        step({ n: 3, title: 'C' }),
        step({ n: 4, title: 'D' }),
      ],
    };
    renderApp('/next-sitting', <NextSittingRoute />);
    const segs = await screen.findAllByTestId('sheet-rail-segment');
    expect(segs).toHaveLength(1);
    expect(segs[0]).toHaveAttribute('data-done', '3');
    expect(segs[0]).toHaveAttribute('data-total', '4');
    // the header progress count agrees: a Problem Step with no notes counts
    expect(screen.getByTestId('launch-progress')).toHaveTextContent('3/4');
  });

  it('a schema 1 saved fail verdict gives a red strip', async () => {
    sheet = {
      ...sheet,
      results: results({
        schema: 1,
        verdicts: {
          '2': { 'BUG-1': { verdict: 'fail', notes: 'bad', saved_at: '2026-11-10 09:05' } },
        },
      }),
    };
    renderApp('/next-sitting', <NextSittingRoute />);
    const strips = await screen.findAllByTestId('sheet-rail-strip');
    expect(strips.map((s) => s.dataset.state)).toEqual(['untouched', 'problem', 'untouched']);
    expect(strips[1]).toHaveClass('bg-red-500');
  });

  it('a saved fail verdict wins over a Done status: the strip is red', async () => {
    sheet = {
      ...sheet,
      results: results({
        schema: 1,
        steps: { '2': { status: 'done', comments: '', saved_at: '2026-11-10 09:00' } },
        verdicts: {
          '2': { 'BUG-1': { verdict: 'fail', notes: 'bad', saved_at: '2026-11-10 09:05' } },
        },
      }),
    };
    renderApp('/next-sitting', <NextSittingRoute />);
    const strips = await screen.findAllByTestId('sheet-rail-strip');
    expect(strips[1]).toHaveAttribute('data-state', 'problem');
  });

  it('saved notes on a status-less Step give a green strip', async () => {
    sheet = {
      ...sheet,
      results: results({
        verdicts: { '2': { 'BUG-1': { notes: 'clean', saved_at: '2026-11-10 09:05' } } },
      }),
    };
    renderApp('/next-sitting', <NextSittingRoute />);
    const strips = await screen.findAllByTestId('sheet-rail-strip');
    expect(strips.map((s) => s.dataset.state)).toEqual(['untouched', 'done', 'untouched']);
    expect(strips[1]).toHaveClass('bg-emerald-500');
  });

  it('groups steps by launch', async () => {
    sheet = {
      ...sheet,
      steps: [
        step({ n: 1, title: 'Prep' }),
        step({ n: 2, title: 'Launch 1 of 2 (main)', new_launch: true, serves: [serve({})] }),
        step({ n: 3, title: 'More', serves: [serve({}), serve({ item: 'BUG-2', task_id: 't2' })] }),
        step({ n: 4, title: 'Launch 2 of 2 (cand)', new_launch: true }),
      ],
    };
    renderApp('/next-sitting', <NextSittingRoute />);
    await screen.findAllByTestId('sheet-step');
    const heads = screen.getAllByTestId('launch-header');
    expect(heads.map((h) => h.textContent)).toEqual([
      'Before launch0/1',
      'Launch 1main0/2',
      'Launch 2cand0/1',
    ]);
    // The per-Item sub-headers were removed: the Item IDs are in each title row.
    expect(screen.queryAllByTestId('item-subheader')).toHaveLength(0);
  });

  it('deselecting Items folds the steps that serve only them, and survives throwing localStorage', async () => {
    sheet = {
      ...sheet,
      steps: [
        step({ n: 1, title: 'Setup step', new_launch: true }),
        step({ n: 2, title: 'Only one', serves: [serve({})] }),
        step({
          n: 3,
          title: 'Shared',
          serves: [serve({}), serve({ item: 'BUG-2', task_id: 't2' })],
        }),
        step({ n: 4, title: 'Only two', serves: [serve({ item: 'BUG-2', task_id: 't2' })] }),
      ],
    };
    const set = vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => {
      throw new Error('quota');
    });
    vi.spyOn(window.localStorage, 'getItem').mockImplementation(() => {
      throw new Error('denied');
    });
    renderApp('/next-sitting', <NextSittingRoute />);
    await screen.findAllByTestId('sheet-step');
    expect(screen.queryAllByTestId('sheet-step-dim')).toHaveLength(0);
    fireEvent.click(
      within(screen.getByTestId('item-picker')).getByRole('button', { name: /^BUG-1/ }),
    );
    const dim = screen.getAllByTestId('sheet-step-dim');
    expect(dim).toHaveLength(1);
    expect(dim[0]).toHaveTextContent('Only one');
    expect(dim[0]).toHaveTextContent('BUG-1');
    // setup and shared steps stay full
    expect(screen.getAllByTestId('sheet-step')).toHaveLength(3);
    expect(set).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Expand step 2' }));
    expect(screen.queryAllByTestId('sheet-step-dim')).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'None' }));
    // step 2 stays open: the operator expanded it
    expect(screen.getAllByTestId('sheet-step-dim')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'All' }));
    expect(screen.queryAllByTestId('sheet-step-dim')).toHaveLength(0);
  });

  it('remembers the deselection per sheet in localStorage', async () => {
    window.localStorage.setItem('sheet-items:2026-11-10-robot', JSON.stringify(['BUG-1', 'BUG-2']));
    renderApp('/next-sitting', <NextSittingRoute />);
    await screen.findAllByTestId('sheet-step');
    expect(screen.getAllByTestId('sheet-step-dim')).toHaveLength(1);
    expect(screen.getByTestId('item-picker')).toBeInTheDocument();
  });

  it('shows the state description on hover and keyboard focus', async () => {
    // A step that does not start where the previous one ended shows its from chips.
    sheet = {
      ...sheet,
      steps: (sheet.steps as Record<string, unknown>[]).map((s) =>
        s.n === 3 ? { ...s, from_: ['launched', 'level'] } : s,
      ),
    };
    renderApp('/next-sitting', <NextSittingRoute />);
    await screen.findAllByTestId('sheet-step');
    const chip = screen.getAllByText('launched')[0] as HTMLElement;
    expect(chip).toHaveAttribute('title', 'The launch is up.');
    expect(screen.queryByRole('tooltip')).toBeNull();
    fireEvent.mouseEnter(chip);
    expect(screen.getByRole('tooltip')).toHaveTextContent('The launch is up.');
    fireEvent.mouseLeave(chip);
    expect(screen.queryByRole('tooltip')).toBeNull();
    fireEvent.focus(chip);
    expect(chip).toHaveAttribute('aria-describedby', screen.getByRole('tooltip').id);
  });

  it('typing in one row renders only that row', async () => {
    renderApp('/next-sitting', <NextSittingRoute />);
    await screen.findAllByTestId('sheet-step');
    fireEvent.click(screen.getByRole('button', { name: 'Comment on step 2' }));
    const box = screen.getByLabelText('Comments for step 2');
    const seen: number[] = [];
    rowRenderProbe.hook = (n) => seen.push(n);
    try {
      fireEvent.change(box, { target: { value: 'a' } });
      fireEvent.change(box, { target: { value: 'ab' } });
    } finally {
      rowRenderProbe.hook = null;
    }
    expect(box).toHaveValue('ab');
    expect(seen.length).toBeGreaterThan(0);
    expect(new Set(seen)).toEqual(new Set([2]));
  });

  it('a status click shows at once, before the POST resolves', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((res) => (release = res));
    server.use(
      http.post(`${API}/sheets/2026-11-10-robot/steps/1`, async () => {
        await gate;
        return HttpResponse.json(
          results({
            steps: { '1': { status: 'done', comments: '', saved_at: '2026-11-10 09:00' } },
          }),
        );
      }),
    );
    renderApp('/next-sitting', <NextSittingRoute />);
    await screen.findAllByTestId('sheet-step');
    fireEvent.click(
      within(screen.getAllByTestId('sheet-step')[0] as HTMLElement).getByRole('button', {
        name: 'Done',
      }),
    );
    expect(await screen.findByTestId('sheet-step-done')).toBeInTheDocument();
    expect(screen.getByTestId('launch-progress')).toHaveTextContent('1/3');
    release();
    await waitFor(() => expect(screen.getByTestId('launch-progress')).toHaveTextContent('1/3'));
  });

  // BUG-206: a step the operator closed must never reopen while its save is in flight or after
  // it lands. Each case below reopened it for the seconds a loaded Jetson took to answer.
  const done = (at: string) => ({ status: 'done', comments: '', saved_at: at });
  const gated = () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((res) => (release = res));
    return { gate, release: () => release() };
  };
  const clickDone = (n: number) =>
    fireEvent.click(
      within(document.getElementById(`sheet-step-${n}`) as HTMLElement).getByRole('button', {
        name: 'Done',
      }),
    );
  const folded = () =>
    screen.queryAllByTestId('sheet-step-done').map((el) => el.id.replace('sheet-step-', ''));

  it('an earlier save that lands after a later click does not reopen the later step (BUG-206)', async () => {
    const one = gated();
    const two = gated();
    server.use(
      http.post(`${API}/sheets/2026-11-10-robot/steps/1`, async () => {
        await one.gate;
        return HttpResponse.json(results({ steps: { '1': done('2026-11-10 09:00') } }));
      }),
      http.post(`${API}/sheets/2026-11-10-robot/steps/2`, async () => {
        await two.gate;
        return HttpResponse.json(
          results({
            steps: { '1': done('2026-11-10 09:00'), '2': done('2026-11-10 09:01') },
          }),
        );
      }),
    );
    renderApp('/next-sitting', <NextSittingRoute />);
    await screen.findAllByTestId('sheet-step');
    clickDone(1);
    await waitFor(() => expect(folded()).toEqual(['1']));
    clickDone(2);
    await waitFor(() => expect(folded()).toEqual(['1', '2']));
    one.release(); // step 1's answer knows nothing of step 2
    await settleQueries();
    await new Promise((r) => setTimeout(r, 50));
    expect(folded()).toEqual(['1', '2']);
    two.release();
    await settleQueries();
    await new Promise((r) => setTimeout(r, 50));
    expect(folded()).toEqual(['1', '2']);
  });

  it('a sheet read the server answered before the save was written does not reopen the step (BUG-206)', async () => {
    const post = gated();
    let staleRead: ReturnType<typeof gated> | null = null;
    const stale = { ...sheet }; // the server's sheet before the save
    server.use(
      http.post(`${API}/sheets/2026-11-10-robot/steps/1`, async () => {
        await post.gate;
        sheet = { ...sheet, results: results({ steps: { '1': done('2026-11-10 09:00') } }) };
        return HttpResponse.json(sheet.results as Record<string, unknown>);
      }),
      http.get(`${API}/sheets/2026-11-10-robot`, async () => {
        if (staleRead !== null) await staleRead.gate;
        return HttpResponse.json(stale);
      }),
    );
    renderApp('/next-sitting', <NextSittingRoute />);
    await screen.findAllByTestId('sheet-step');
    clickDone(1);
    await waitFor(() => expect(folded()).toEqual(['1']));
    const qc = getLastClient();
    if (qc === null) throw new Error('no client');
    // (a) a refetch (an SSE invalidate, a tab coming back) answered while the save is in flight
    void qc.invalidateQueries();
    await settleQueries();
    expect(folded()).toEqual(['1']);
    // (b) a refetch still in flight when the save lands, answered from before the write
    staleRead = gated();
    void qc.invalidateQueries();
    await new Promise((r) => setTimeout(r, 20));
    post.release();
    await waitFor(() => expect(qc.isMutating()).toBe(0));
    staleRead.release();
    await settleQueries();
    await new Promise((r) => setTimeout(r, 50));
    expect(folded()).toEqual(['1']);
  });

  it('an optimistic status rolls back when the server refuses (422)', async () => {
    // The refusal is held until the test has seen the optimistic state: a fixed
    // delay left a window a loaded box could poll straight past (BUG-128).
    let release: () => void = () => {};
    const gate = new Promise<void>((res) => (release = res));
    server.use(
      http.post(`${API}/sheets/2026-11-10-robot/steps/1`, async () => {
        await gate;
        return HttpResponse.json({ detail: 'nope' }, { status: 422 });
      }),
    );
    renderApp('/next-sitting', <NextSittingRoute />);
    await screen.findAllByTestId('sheet-step');
    fireEvent.click(
      within(screen.getAllByTestId('sheet-step')[0] as HTMLElement).getByRole('button', {
        name: 'Done',
      }),
    );
    expect(await screen.findByTestId('sheet-step-done')).toBeInTheDocument();
    release();
    await waitFor(() => expect(screen.queryByTestId('sheet-step-done')).toBeNull());
    expect(screen.getAllByTestId('sheet-step')).toHaveLength(3);
    expect(screen.getByTestId('launch-progress')).toHaveTextContent('0/3');
  });

  it('marks each field group, warns on stop if, lists multi-line fields and numbers sub-steps', async () => {
    const steps = sheet.steps as Record<string, unknown>[];
    steps[0] = step({
      n: 1,
      kind: 'setup',
      title: 'Launch',
      actions: [
        { where: 'Terminal 1', text: 'first', command: null },
        { where: 'Terminal 2', text: 'second', command: null },
      ],
      see: 'line one\nline two',
      stop_if: 'smoke\nburning smell',
      record: 'the bag',
    });
    renderApp('/next-sitting', <NextSittingRoute />);
    const cards = await screen.findAllByTestId('sheet-step');
    const first = cards[0] as HTMLElement;
    const doGroup = within(first).getByRole('group', { name: 'do' });
    expect(
      within(doGroup)
        .getAllByTestId('sub-step')
        .map((e) => e.textContent),
    ).toEqual(['1a', '1b']);
    const see = within(first).getByRole('group', { name: 'see' });
    expect(
      within(see)
        .getAllByRole('listitem')
        .map((e) => e.textContent),
    ).toEqual(['line one', 'line two']);
    const stop = within(first).getByRole('group', { name: 'stop if' });
    expect(stop).toHaveAttribute('data-warning', 'true');
    expect(within(stop).getAllByRole('listitem')).toHaveLength(2);
    expect(see).not.toHaveAttribute('data-warning');
    expect(within(first).getByRole('group', { name: 'record' })).toBeInTheDocument();
    const fly = cards[1] as HTMLElement;
    expect(within(fly).getByRole('group', { name: 'pass BUG-1' })).toBeInTheDocument();
    expect(within(fly).queryByTestId('sub-step')).toBeNull();
  });
});
