import { useMutation, useMutationState, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useMemo } from 'react';
import { useApi } from './useApi';
import { qk } from './queryKeys';
import { useActiveProjectId } from '../projects/useActiveProject';
import { useAuth } from '../auth/useAuth';
import type { Sheet, SheetStepBody, Verdict } from './schemas';
import type {
  CurrentUser,
  DependencyCreateBody,
  NightShiftQuestion,
  NightShiftSummary,
  Task,
  TaskCreateBody,
  TaskUpdateBody,
  User,
  UserPatchSelfBody,
} from './schemas';

/**
 * React-Query hooks for v1 + Phase 5.5 endpoints.
 *
 * Cache-update strategy is **response-driven** per ADR 0015: on success
 * we patch the cache from the server's response body via `setQueryData`
 * (never `invalidateQueries`, which would force a refetch and break
 * Phase 3's 500-task perf target). Incoming SSE events for the same
 * mutation are then idempotent — the response and the echo carry the
 * same row, so the second `setQueryData` is a no-op for stable references.
 *
 * Phase 5.5: every query is project-scoped via `useActiveProjectId()`.
 * Components inside a `/projects/:projectId/...` route don't pass the
 * project id explicitly; the hooks read it from context.
 */

// -- Project collection + instance ----------------------------------------

export function useProjects() {
  const api = useApi();
  const { user } = useAuth();
  return useQuery({
    queryKey: qk.projects,
    queryFn: () => api.listProjects(),
    enabled: user !== null,
  });
}

// -- Memberships ----------------------------------------------------------

export function useMemberships() {
  const api = useApi();
  const projectId = useActiveProjectId();
  return useQuery({
    queryKey: qk.memberships(projectId),
    queryFn: () => api.listMemberships(projectId),
  });
}

// -- Users ----------------------------------------------------------------

export function useUsers() {
  const api = useApi();
  return useQuery({ queryKey: qk.users, queryFn: () => api.getUsers() });
}

/**
 * The caller's own row — the source of the two availability nav bits
 * (ADR 0063 §6). `useUsers()` cannot answer `is_availability_member`:
 * that bit is computed and rides only `/users/me`, deliberately, to keep a
 * per-row membership subquery off the whole directory.
 *
 * `refetchOnWindowFocus` is the freshness mechanism: membership changes
 * emit no SSE (ADR 0063 §9), so a person removed while their tab is open
 * keeps the nav entry until they come back to the tab — at which point the
 * entry disappears and, had they clicked it, the server's 403 would have
 * produced the no-access panel anyway.
 */
export function useCurrentUser() {
  const api = useApi();
  const { user } = useAuth();
  return useQuery({
    queryKey: qk.me(user?.id ?? 'none'),
    queryFn: () => api.getMe(),
    enabled: user !== null,
    refetchOnWindowFocus: true,
  });
}

/**
 * Users who can be assigned to a task in the active project (ADR 0021
 * amended — Checkpoint 3 feedback). Intersects the workspace user list
 * with the active project's memberships, so the assignee picker only
 * shows project members. The role distinction (viewer vs editor) is
 * NOT applied here: both roles are valid assignees on the backend
 * (a viewer with a task assignment can still see the task; assignment
 * is orthogonal to edit access).
 *
 * Returns the same shape `useUsers()` does, just filtered. Loading
 * state is true while either source query is in flight.
 */
export function useProjectAssignees() {
  const users = useUsers();
  const memberships = useMemberships();
  const assignees =
    users.data === undefined || memberships.data === undefined
      ? undefined
      : (() => {
          const memberIds = new Set(memberships.data.map((m) => m.user_id));
          return users.data.filter((u) => memberIds.has(u.id));
        })();
  return {
    data: assignees,
    isLoading: users.isLoading || memberships.isLoading,
    error: users.error ?? memberships.error,
  };
}

export function usePatchSelf() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: UserPatchSelfBody) => api.patchSelf(body),
    onSuccess: (updated: CurrentUser) => {
      // Both caches, from one response: the directory row the theme
      // provider reads, and the `me` row the nav gates on. The endpoint
      // returns `CurrentUserRead` precisely so this write cannot drop the
      // availability bits and flicker the nav entry off.
      qc.setQueryData<CurrentUser>(qk.me(updated.id), updated);
      qc.setQueryData<User[]>(qk.users, (prev) => {
        if (prev === undefined) return [updated];
        const idx = prev.findIndex((u) => u.id === updated.id);
        if (idx === -1) return [...prev, updated];
        const next = prev.slice();
        next[idx] = updated;
        return next;
      });
    },
  });
}

// -- Tasks (project-scoped) -----------------------------------------------

export function useTasks() {
  const api = useApi();
  const projectId = useActiveProjectId();
  return useQuery({
    queryKey: qk.tasks.list(projectId),
    queryFn: () => api.getTasks(projectId),
  });
}

/** `enabled: false` defers the fetch (the header search loads it on first focus). */
export function useGlossary({ enabled = true }: { enabled?: boolean } = {}) {
  const api = useApi();
  const projectId = useActiveProjectId();
  return useQuery({
    queryKey: qk.glossary(projectId),
    queryFn: () => api.getGlossary(projectId),
    enabled,
  });
}

/** Git history of one item; fetched only while the drawer shows it. */
export function useItemHistory(taskId: string | null) {
  const api = useApi();
  const projectId = useActiveProjectId();
  return useQuery({
    queryKey: qk.history(projectId, taskId ?? 'none'),
    queryFn: () => {
      if (taskId === null) throw new Error('useItemHistory called with null id');
      return api.getItemHistory(projectId, taskId);
    },
    enabled: taskId !== null,
  });
}

/** The nightly run's status, polled once a minute (it changes once a day). */
export function useNightly() {
  const api = useApi();
  return useQuery({
    queryKey: qk.nightly,
    queryFn: () => api.getNightly(),
    refetchInterval: 60_000,
  });
}

/** The latest nightly report (Markdown); only fetched while the modal is open. */
export function useNightlyReport(enabled: boolean) {
  const api = useApi();
  return useQuery({
    queryKey: qk.nightlyLatest,
    queryFn: () => api.getNightlyLatest(),
    enabled,
    retry: false,
  });
}

// -- Night Shift ------------------------------------------------------------

export function useNightShiftReports() {
  const api = useApi();
  return useQuery({ queryKey: qk.nightShift.reports, queryFn: () => api.getNightShiftReports() });
}

export function useNightShiftRuns() {
  const api = useApi();
  return useQuery({ queryKey: qk.nightShift.runs, queryFn: () => api.getNightShiftRuns() });
}

export function useNightShiftReport(date: string | null) {
  const api = useApi();
  return useQuery({
    queryKey: qk.nightShift.report(date ?? ''),
    queryFn: () => api.getNightShiftReport(date ?? ''),
    enabled: date !== null,
  });
}

export function useNightShiftQuestions() {
  const api = useApi();
  return useQuery({
    queryKey: qk.nightShift.questions,
    queryFn: () => api.getNightShiftQuestions(),
  });
}

/** The nav badge: latest report date and the open-question count. */
export function useNightShiftSummary() {
  const api = useApi();
  return useQuery({ queryKey: qk.nightShift.summary, queryFn: () => api.getNightShiftSummary() });
}

/** Answer a question ticket; the card leaves the list and the badge recounts from the response. */
export function useAnswerQuestion() {
  const api = useApi();
  const qc = useQueryClient();
  const projectId = useActiveProjectId();
  return useMutation({
    mutationFn: ({ id, answer }: { id: string; answer: string }) => api.answerQuestion(id, answer),
    onSuccess: (task: Task) => {
      qc.setQueryData<NightShiftQuestion[]>(qk.nightShift.questions, (prev) =>
        prev?.filter((q) => q.id !== task.id),
      );
      qc.setQueryData<NightShiftSummary>(qk.nightShift.summary, (prev) =>
        prev === undefined
          ? prev
          : { ...prev, open_questions: Math.max(prev.open_questions - 1, 0) },
      );
      qc.setQueryData<Task[]>(qk.tasks.list(projectId), (prev) =>
        prev?.map((t) => (t.id === task.id ? task : t)),
      );
    },
  });
}

// -- Sitting index ---------------------------------------------------

export function useRunbook() {
  const api = useApi();
  return useQuery({ queryKey: qk.runbook, queryFn: () => api.getRunbook() });
}

/** Save one row's Sitting result; the runbook refetches so `has_result` and results update. */
export function useSaveSittingResult() {
  const api = useApi();
  const qc = useQueryClient();
  const projectId = useActiveProjectId();
  return useMutation({
    mutationFn: (v: { id: string; date: string; time?: string; verdict: Verdict; notes: string }) =>
      api.saveSittingResult(v.id, {
        date: v.date,
        time: v.time,
        verdict: v.verdict,
        notes: v.notes,
      }),
    onSuccess: (task: Task) => {
      qc.setQueryData<Task[]>(qk.tasks.list(projectId), (prev) =>
        prev?.map((t) => (t.id === task.id ? task : t)),
      );
      void qc.invalidateQueries({ queryKey: qk.runbook });
    },
  });
}

// -- Sitting sheets ----------------------------------------------------------

export function useSheets() {
  const api = useApi();
  return useQuery({ queryKey: qk.sheets, queryFn: () => api.getSheets() });
}

type SaveStepVars = { name: string; n: number; body: SheetStepBody };
const SAVE_STEP_KEY = ['saveSheetStep'] as const;

/**
 * One sheet: what the server last answered, with every step save still in flight laid on top, in
 * the order they were made (BUG-206).
 *
 * The saves are an overlay, never a cache write, so nothing that lands in the cache while a save
 * is pending can undo it: an earlier save's answer (which lacks the later step) and a refetch the
 * server read before the save was written both used to reopen a step the operator had just
 * closed, until the next answer closed it again. A save the server refuses leaves the overlay,
 * which is the rollback.
 */
export function useSheet(name: string | null) {
  const api = useApi();
  const query = useQuery({
    queryKey: qk.sheet(name ?? ''),
    queryFn: () => api.getSheet(name ?? ''),
    enabled: name !== null,
  });
  const pending = useMutationState({
    filters: { mutationKey: SAVE_STEP_KEY, status: 'pending' },
    select: (m) => m.state.variables as SaveStepVars | undefined,
  });
  const data = useMemo(() => {
    if (query.data === undefined) return undefined;
    let out = query.data;
    for (const v of pending)
      if (v !== undefined && v.name === name) out = optimisticSheet(out, v.n, v.body);
    return out;
  }, [query.data, pending, name]);
  // The overlay is defined exactly when the query's data is, so the query's own type still holds.
  return { ...query, data } as typeof query;
}

/**
 * Save one step's boxes. The step shows saved at once (the pending overlay in `useSheet`), then
 * the cache takes the results the POST answers with; no full-sheet refetch is waited on. Nothing
 * lands on an Item during a Sitting (the sheet records notes only; the debrief writes the Items'
 * results), so neither the Runbook nor the Items refetch.
 */
export function useSaveSheetStep() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationKey: SAVE_STEP_KEY,
    mutationFn: (v: SaveStepVars) => api.saveSheetStep(v.name, v.n, v.body),
    onMutate: async (v) => {
      // A sheet read already in flight was read before this save: drop it.
      await qc.cancelQueries({ queryKey: qk.sheet(v.name), exact: true });
    },
    onSuccess: async (results, v) => {
      const key = qk.sheet(v.name);
      // A sheet read in flight now may have been read before this save was written; it would
      // land after these results and reopen the step (BUG-206). Drop it and take the answer: a
      // read started from here on is read after the write (the server answers after writing).
      await qc.cancelQueries({ queryKey: key, exact: true });
      qc.setQueryData<Sheet>(key, (prev) => (prev === undefined ? prev : { ...prev, results }));
      void qc.invalidateQueries({ queryKey: qk.sheets, exact: true });
    },
  });
}

/** What the server will hold after saving step `n` (mirrors `apply_step_result`, whitespace aside). */
function optimisticSheet(sheet: Sheet, n: number, body: SheetStepBody): Sheet {
  const savedAt = body.time !== undefined ? `${body.date} ${body.time}` : body.date;
  const key = String(n);
  const results = { ...sheet.results };
  const comments = (body.comments ?? '').split(/\s+/).filter(Boolean).join(' ');
  if ((body.status !== undefined && body.status !== null) || comments !== '') {
    results.steps = {
      ...results.steps,
      [key]: { status: body.status ?? results.steps[key]?.status ?? null, comments, saved_at: savedAt },
    };
  }
  const vs = Object.entries(body.verdicts ?? {});
  if (vs.length > 0) {
    const merged = { ...(results.verdicts[key] ?? {}) };
    for (const [item, box] of vs) {
      merged[item] = {
        notes: box.notes.split(/\s+/).filter(Boolean).join(' '),
        saved_at: savedAt,
      };
    }
    results.verdicts = { ...results.verdicts, [key]: merged };
  }
  return { ...sheet, results };
}

export function useDependencies() {
  const api = useApi();
  const projectId = useActiveProjectId();
  return useQuery({
    queryKey: qk.dependencies(projectId),
    queryFn: () => api.getDependencies(projectId),
  });
}

export function useTask(id: string | null) {
  const api = useApi();
  const projectId = useActiveProjectId();
  return useQuery({
    queryKey:
      id === null ? ['projects', projectId, 'tasks', 'none'] : qk.tasks.detail(projectId, id),
    queryFn: () => {
      if (id === null) throw new Error('useTask called with null id');
      return api.getTask(projectId, id);
    },
    enabled: id !== null,
  });
}

export function useCreateTask() {
  const api = useApi();
  const qc = useQueryClient();
  const projectId = useActiveProjectId();
  return useMutation({
    mutationFn: (body: TaskCreateBody) => api.createTask(projectId, body),
    onSuccess: () => {
      void qc.invalidateQueries();
    },
  });
}

export function usePatchTask() {
  const api = useApi();
  const qc = useQueryClient();
  const projectId = useActiveProjectId();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: TaskUpdateBody }) =>
      api.patchTask(projectId, id, body),
    onSuccess: () => {
      void qc.invalidateQueries();
    },
  });
}

/**
 * Optimistically merge a `TaskUpdate` body into the cached task list and return
 * a rollback to the prior snapshot. `usePatchTask` only patches the cache from
 * the server response (one round-trip), so hand-driven edits — the list status
 * dropdown, the detail-panel save — feel laggy on anything that derives from
 * the cache, notably a section's progress bar (ADR 0048 amendment). Call this
 * before `patch.mutateAsync` for an instant update; roll back on error; the
 * server response reconciles on success (idempotent via `sameTask`). Mirrors
 * the manual optimistic writes the Board and Timeline already do.
 */
export function useOptimisticTaskPatch(): (taskId: string, body: TaskUpdateBody) => () => void {
  const qc = useQueryClient();
  const projectId = useActiveProjectId();
  return useCallback(
    (taskId: string, body: TaskUpdateBody) => {
      const key = qk.tasks.list(projectId);
      const snapshot = qc.getQueryData<Task[]>(key);
      qc.setQueryData<Task[]>(key, (prev) => {
        if (prev === undefined) return prev;
        const idx = prev.findIndex((t) => t.id === taskId);
        if (idx === -1) return prev;
        const existing = prev[idx];
        if (existing === undefined) return prev;
        const merged: Task = { ...existing };
        for (const [k, v] of Object.entries(body)) {
          // `if_unchanged_since` is a concurrency token, not a Task column.
          if (k === 'if_unchanged_since') continue;
          (merged as Record<string, unknown>)[k] = v;
        }
        const next = prev.slice();
        next[idx] = merged;
        return next;
      });
      return () => {
        if (snapshot !== undefined) qc.setQueryData(key, snapshot);
      };
    },
    [qc, projectId],
  );
}

export function useDeleteTask() {
  const api = useApi();
  const qc = useQueryClient();
  const projectId = useActiveProjectId();
  return useMutation({
    mutationFn: (id: string) => api.deleteTask(projectId, id),
    onSuccess: () => {
      void qc.invalidateQueries();
    },
  });
}

export function useCreateDependency() {
  const api = useApi();
  const qc = useQueryClient();
  const projectId = useActiveProjectId();
  return useMutation({
    mutationFn: (body: DependencyCreateBody) => api.createDependency(projectId, body),
    onSuccess: () => {
      void qc.invalidateQueries();
    },
  });
}

export function useDeleteDependency() {
  const api = useApi();
  const qc = useQueryClient();
  const projectId = useActiveProjectId();
  return useMutation({
    mutationFn: ({ id }: { id: string; blockerId: string; blockedId: string }) =>
      api.deleteDependency(projectId, id),
    onSuccess: () => {
      void qc.invalidateQueries();
    },
  });
}

/** Server health: polled every 15 s, and refetched on every `invalidate` event. */
export function useHealth() {
  const api = useApi();
  return useQuery({
    queryKey: qk.health,
    queryFn: () => api.getHealth(),
    refetchInterval: 15_000,
  });
}
