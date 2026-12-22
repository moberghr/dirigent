// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { TaskItem } from '../../src/web/src/api/panes.js';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const m = vi.hoisted(() => ({ updateTask: vi.fn() }));
vi.mock('../../src/web/src/api/panes.js', () => ({
  updateTask: (id: number, patch: unknown) => m.updateTask(id, patch),
}));

const { useTaskStart } = await import('../../src/web/src/hooks/use-task-start.js');

const task = (id: number, text: string): TaskItem => ({ id, text, done: false, createdAt: new Date().toISOString() });

let container: HTMLDivElement;
let root: Root;
const openNew = vi.fn();
const onError = vi.fn();
let api: ReturnType<typeof useTaskStart> | null = null;
const Harness = () => {
  api = useTaskStart(openNew, onError);
  return null;
};

beforeEach(async () => {
  vi.clearAllMocks();
  m.updateTask.mockResolvedValue({ task: task(7, 'x'), tasks: [] });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root.render(createElement(Harness)));
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('useTaskStart (DashboardApp’s Start a worktree)', () => {
  it('New worktree on todo/<slug>, the task linked once it is created', async () => {
    const t = task(7, 'Fix the Login page!');
    act(() => api!.start(t));
    expect(openNew).toHaveBeenCalledWith({ branch: 'todo/fix-the-login-page' });
    await act(async () => api!.created('s2'));
    expect(m.updateTask).toHaveBeenCalledWith(7, { session: 's2' });
    expect(onError).not.toHaveBeenCalled();

    // Closed without creating: forgotten, so the next worktree made links nothing.
    m.updateTask.mockClear();
    act(() => api!.start(t));
    act(() => api!.forget());
    await act(async () => api!.created('s1'));
    expect(m.updateTask).not.toHaveBeenCalled();
  });

  it('a link that fails is said: the worktree is made, the note is not linked', async () => {
    m.updateTask.mockRejectedValueOnce(new Error(JSON.stringify({ error: 'unknown session' })));
    act(() => api!.start(task(7, 'Fix it')));
    await act(async () => api!.created('s9'));
    expect(onError).toHaveBeenCalledWith('The worktree was created, but the note was not linked to it: unknown session');

    m.updateTask.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    act(() => api!.start(task(7, 'Fix it')));
    await act(async () => api!.created('s9'));
    expect(onError).toHaveBeenLastCalledWith('The worktree was created, but the note was not linked to it');
  });
});
