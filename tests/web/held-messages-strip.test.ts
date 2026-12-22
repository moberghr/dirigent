// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { MessageHoldsWire } from '../../src/core/api-types.js';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** The strip on a session's page while messages between it and another session are held. */

const api = vi.hoisted(() => ({
  failRead: null as string | null,
  sse: {} as Record<string, () => void>,
  holds: null as unknown,
  acted: [] as Array<[string, string, string]>,
  result: { done: 1, left: 0 } as { done: number; left: number; error?: string },
}));
vi.mock('../../src/web/src/api/client.js', () => ({
  fetchMessageHolds: vi.fn(async () => {
    if (api.failRead) throw new Error(api.failRead);
    return api.holds;
  }),
  actOnMessageHolds: vi.fn(async (kind: string, a: string, b: string) => {
    api.acted.push([kind, a, b]);
    return api.result;
  }),
}));
vi.mock('../../src/web/src/api/events.js', () => ({
  useSse: (_url: string, opts: { events: Record<string, () => void> }) => void (api.sse = opts.events),
}));

const { HeldMessagesStrip } = await import('../../src/web/src/components/Dashboard/HeldMessagesStrip.js');

const wire = (): MessageHoldsWire => ({
  holds: [
    {
      a: 's1',
      b: 's2',
      messages: [
        { id: 'm1', from: 's2', to: 's1', text: 'Done?\n<img src=x onerror=alert(1)>', at: '2026-12-22T10:05:00.000Z' },
        { id: 'm2', from: 's1', to: 's2', text: 'Not yet.', at: '2026-12-22T10:06:00.000Z' },
      ],
    },
    { a: 's8', b: 's9', messages: [{ id: 'm3', from: 's8', to: 's9', text: 'elsewhere', at: '2026-12-22T10:06:00.000Z' }] },
  ],
  labels: { s1: 'Checkout', s2: 'Payments' },
});

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  api.holds = wire();
  api.failRead = null;
  api.acted.length = 0;
  api.result = { done: 1, left: 0 };
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});
const flush = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
const show = async (sessionId: string) => {
  act(() => root.render(createElement(HeldMessagesStrip, { sessionId })));
  await flush();
};
const button = (label: string) => [...container.querySelectorAll('button')].find((b) => b.textContent === label);

describe('HeldMessagesStrip', () => {
  it("shows this session's pair only, naming the other session, each message as text", async () => {
    await show('s1');
    expect(container.querySelectorAll('.wd-held')).toHaveLength(1);
    expect(container.textContent).toContain('2 messages between this session and Payments');
    expect(container.textContent).toContain('Payments → this session');
    expect(container.textContent).not.toContain('elsewhere');
    // An agent's text: never markup.
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toContain('<img src=x onerror=alert(1)>');
  });

  it('the other session of the pair sees the same, named the other way', async () => {
    await show('s2');
    expect(container.textContent).toContain('between this session and Checkout');
  });

  it('nothing held for this session: nothing drawn', async () => {
    await show('s5');
    expect(container.innerHTML).toBe('');
  });

  it('Release and Drop act on the pair and read again; what stays held is said', async () => {
    await show('s1');
    act(() => button('Release')!.click());
    await flush();
    expect(api.acted).toEqual([['release', 's1', 's2']]);
    api.result = { done: 0, left: 2, error: 'host away' };
    act(() => button('Drop')!.click());
    await flush();
    expect(api.acted[1]).toEqual(['drop', 's1', 's2']);
    expect(container.textContent).toContain('2 still held: host away');
  });

  it("an action's error is said under its own pair only, and is gone when that pair is acted on again", async () => {
    const w = wire();
    w.holds[1] = { a: 's1', b: 's9', messages: [{ id: 'm3', from: 's9', to: 's1', text: 'third', at: '2026-12-22T10:06:00.000Z' }] };
    api.holds = w;
    await show('s1');
    const strips = () => [...container.querySelectorAll('.wd-held')];
    expect(strips()).toHaveLength(2);
    // Handed over, with something to say: its agent could not be started.
    api.result = { done: 1, left: 0, error: 'Payments: queued, but its Claude could not be started' };
    act(() => (strips()[0].querySelector('button') as HTMLButtonElement).click());
    await flush();
    expect(strips()[0].querySelector('.wd-held-error')?.textContent).toContain('could not be started');
    expect(strips()[1].querySelector('.wd-held-error')).toBeNull();
    api.result = { done: 1, left: 0 };
    act(() => (strips()[0].querySelector('button') as HTMLButtonElement).click());
    await flush();
    expect(container.querySelector('.wd-held-error')).toBeNull();
  });

  it('a read that failed is said, and no longer once a read works', async () => {
    api.failRead = 'offline';
    await show('s1');
    expect(container.textContent).toBe('Held messages could not be read: offline');
    api.failRead = null;
    act(() => api.sse['message-holds-changed']());
    await flush();
    expect(container.textContent).toContain('2 messages between this session and Payments');
    expect(container.textContent).not.toContain('could not be read');
  });
});
