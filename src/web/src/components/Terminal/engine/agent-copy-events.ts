import { AgentCopy } from '../../../state/agent-copy.js';

/**
 * What the agent copied when you dragged over it (agent-copy.ts), followed on an engine's element: a plain drag over
 * Claude Code selects in Claude Code (it takes the mouse), which copies plain text and says it with OSC 52. The engine
 * gives `copy.received` that text, and your copy takes `copy.current`.
 */
export function followAgentCopy(element: HTMLElement, textarea: HTMLElement): { copy: AgentCopy; dispose(): void } {
  const copy = new AgentCopy();
  const onMouseDown = (e: MouseEvent) => {
    if (e.button === 0) copy.mouseDown();
  };
  const onMouseUp = (e: MouseEvent) => {
    if (e.button === 0) copy.mouseUp(Date.now());
  };
  const onTyped = (e: KeyboardEvent) => {
    if (!e.metaKey) copy.forget();
  };
  element.addEventListener('mousedown', onMouseDown, true);
  element.addEventListener('mouseup', onMouseUp, true);
  textarea.addEventListener('keydown', onTyped, true);
  return {
    copy,
    dispose() {
      element.removeEventListener('mousedown', onMouseDown, true);
      element.removeEventListener('mouseup', onMouseUp, true);
      textarea.removeEventListener('keydown', onTyped, true);
    },
  };
}
