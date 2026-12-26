import fs from 'node:fs';
import type { SessionConversation } from '../sessions/session-types.js';
import type { WorkConfig } from './config.js';

/** Resolved AI tool spec ready for spawning. */
export interface AiToolSpec {
  /** Executable name. */
  cmd: string;
  /** Arguments always prepended (from any extra tokens in `aiCommand`). */
  baseArgs: string[];
  /** Flag injected when resuming a prior session. Empty string disables. */
  resumeFlag: string;
  /**
   * Flag used to pass an initial prompt as a file (followed by the file path).
   * Empty string disables — prompt-file content will be inlined via `promptFlag`
   * instead, if available.
   */
  promptFileFlag: string;
  /**
   * Flag used to pass an inline prompt (followed by the prompt string).
   * Empty string means the prompt is appended as a positional argument
   * (Claude's behavior).
   */
  promptFlag: string;
}

export interface AiLaunchOpts {
  resume?: boolean;
  /** With `resume`: this conversation, by its id, instead of whichever the resume flag finds — for a tool that takes one
   *  (`AI_TOOL_PRESETS` `resumeId`). Not a UUID, or another tool: the resume flag, as without it. */
  resumeId?: string;
  promptFile?: string;
  /** Inline prompt (used by CLI `--prompt`). */
  initialPrompt?: string;
}

/**
 * Per-tool flag presets. Looked up by the binary in `aiCommand`. Users can
 * override any individual flag via `config.aiCommandFlags`.
 */
export const AI_TOOL_PRESETS: Record<
  string,
  {
    resume: string;
    promptFile: string;
    prompt: string;
    /** Flag that resumes one conversation by its id (followed by the id); absent: the tool has none work knows. */
    resumeId?: string;
  }
> = {
  claude: {
    resume: '--continue',
    resumeId: '--resume',
    promptFile: '--prompt-file',
    prompt: '', // positional
  },
  opencode: {
    resume: '--continue',
    promptFile: '', // no file flag — content gets inlined via promptFlag
    prompt: '--prompt',
  },
};

/** Display names for the init picker. */
export const KNOWN_TOOLS = [
  { name: 'Claude Code (claude)', value: 'claude' },
  { name: 'OpenCode (opencode)', value: 'opencode' },
] as const;

/**
 * Resolve the configured AI tool. Falls back to the `claude` preset so default
 * behavior is preserved when no `aiCommand` is set.
 */
export function getAiTool(config: Pick<WorkConfig, 'aiCommand' | 'aiCommandFlags'>): AiToolSpec {
  const command = (config.aiCommand ?? 'claude').trim();
  const parts = command.split(/\s+/).filter(Boolean);
  const cmd = parts[0] || 'claude';
  const baseArgs = parts.slice(1);
  const preset = AI_TOOL_PRESETS[cmd] ?? AI_TOOL_PRESETS.claude;
  const overrides = config.aiCommandFlags ?? {};
  return {
    cmd,
    baseArgs,
    resumeFlag: overrides.resume ?? preset.resume,
    promptFileFlag: overrides.promptFile ?? preset.promptFile,
    promptFlag: overrides.prompt ?? preset.prompt,
  };
}

const CONVERSATION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A conversation's id is a UUID: anything else never reaches a command line or a file's path. */
export const isConversationId = (x: unknown): x is string => typeof x === 'string' && CONVERSATION_ID.test(x);

/** A stored conversation (`WorktreeSession.conversation`) by its shape; undefined: nothing usable is there. */
export function storedConversation(x: unknown): SessionConversation | undefined {
  const c = x && typeof x === 'object' ? (x as { id?: unknown; chat?: unknown }) : {};
  return isConversationId(c.id) ? { id: c.id, ...(c.chat === true ? { chat: true as const } : {}) } : undefined;
}

/** Build the final `{ cmd, args }` to spawn for the given launch options. */
export function buildAiLaunchArgs(tool: AiToolSpec, opts: AiLaunchOpts = {}): { cmd: string; args: string[] } {
  const args = [...tool.baseArgs];
  if (opts.resume && tool.resumeFlag) {
    const byId = AI_TOOL_PRESETS[tool.cmd]?.resumeId;
    if (byId && isConversationId(opts.resumeId)) args.push(byId, opts.resumeId);
    else args.push(tool.resumeFlag);
  }

  let inlinePrompt = opts.initialPrompt;
  if (opts.promptFile) {
    if (tool.promptFileFlag) {
      args.push(tool.promptFileFlag, opts.promptFile);
    } else if (tool.promptFlag) {
      // Tool has no prompt-file flag — read the file and pass inline instead.
      try {
        inlinePrompt = fs.readFileSync(opts.promptFile, 'utf-8');
      } catch {
        /* leave inlinePrompt as-is */
      }
    }
  }
  if (inlinePrompt) {
    if (tool.promptFlag) args.push(tool.promptFlag, inlinePrompt);
    else args.push(inlinePrompt);
  }
  return { cmd: tool.cmd, args };
}
