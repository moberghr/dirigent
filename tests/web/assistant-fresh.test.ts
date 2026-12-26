// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({ mounts: 0, opened: 0, fresh: false }));
vi.mock('../../src/web/src/components/Terminal/LazyPtyView.js', () => ({
  // Each mount is a new attach (the real one connects on mount).
  PtyView: () => {
    useEffect(() => {
      h.mounts++;
    }, []);
    return createElement('div', { className: 'fake-term' });
  },
}));
vi.mock('../../src/web/src/api/client.js', async (orig) => ({
  ...(await orig<typeof import('../../src/web/src/api/client.js')>()),
  assistantOpened: async () => {
    h.opened++;
    return { fresh: h.fresh };
  },
}));
const { AssistantPanel } = await import('../../src/web/src/components/Dashboard/AssistantPanel.js');

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  Object.assign(h, { mounts: 0, opened: 0, fresh: false });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});
const render = (open: boolean) =>
  act(async () => {
    root.render(createElement(AssistantPanel, { open, onClose: () => {}, seeing: 'Inbox' }));
  });

describe('AssistantPanel: a conversation gone quiet', () => {
  it('each open tells the server; when it ended the old conversation the terminal attaches again, else it is kept', async () => {
    await render(true);
    expect(h.opened).toBe(1);
    expect(h.mounts).toBe(1);
    await render(false);
    await render(true); // still in use: the same terminal
    expect(h.opened).toBe(2);
    expect(h.mounts).toBe(1);
    await render(false);
    h.fresh = true;
    await render(true); // gone quiet: ended, attached again
    expect(h.opened).toBe(3);
    expect(h.mounts).toBe(2);
  });
});
