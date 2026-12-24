import type { ChatAct, ChatLimit, ChatQuery, ChatQueryAnswer, ChatQueryAnswers } from '../../chat/chat-live.js';
import { stripAnsi } from '../../chat/chat-view.js';
import { isObj, isoOf, literal, num, objects, str, strings, words, type Obj } from './chat-json.js';

/**
 * What a page asks of a running Claude Code (`ChatQuery`) and has it do (`ChatAct`): the requests, and of each answer only
 * what is named here. The answers hold far more, some of it nobody's business: an MCP server's settings with its tokens, your
 * settings, your account. Measured on 2.1.358. Pure.
 */

export function askRequest(q: ChatQuery): Obj {
  switch (q.ask) {
    case 'context':
      return { subtype: 'get_context_usage', detail: 'summary' };
    case 'usage':
      return { subtype: 'get_usage', skip_behaviors: true };
    case 'files':
      return { subtype: 'file_suggestions', query: q.query };
    case 'output':
      return { subtype: 'get_task_output', task_id: q.taskId };
    case 'mcp':
      return { subtype: 'mcp_status' };
    case 'rules':
      return { subtype: 'list_permission_rules' };
    case 'rewind':
      return { subtype: 'rewind_files', user_message_id: q.messageId, dry_run: true };
  }
}

type Tell = { [A in ChatQuery['ask']]: (said: Obj) => ChatQueryAnswers[A] | null };

const TELL: Tell = {
  context(said) {
    const used = num(said.totalTokens);
    const window = num(said.maxTokens);
    if (used === undefined || !window) return null;
    const compactAt = said.isAutoCompactEnabled === true ? num(said.autoCompactThreshold) : undefined;
    const parts = objects(said.categories).flatMap((c) => {
      const kind = PART_KINDS.find((k) => k === c.kind);
      const tokens = num(c.tokens);
      return kind && tokens !== undefined ? [{ name: words(c.name, 60), tokens, kind }] : [];
    });
    return { used, window, ...(compactAt ? { compactAt } : {}), parts };
  },
  usage(said) {
    const session = isObj(said.session) ? said.session : {};
    const costUsd = num(session.total_cost_usd);
    const ms = num(session.total_duration_ms);
    const models = Object.entries(isObj(session.model_usage) ? session.model_usage : {}).flatMap(([name, u]) => {
      if (!isObj(u)) return [];
      const read = [u.inputTokens, u.cacheReadInputTokens, u.cacheCreationInputTokens].reduce<number>((sum, n) => sum + (num(n) ?? 0), 0);
      const cost = num(u.costUSD);
      return [{ name: words(name, 100), input: read, output: num(u.outputTokens) ?? 0, ...(cost !== undefined ? { costUsd: cost } : {}) }];
    });
    const limits = limitsOf(said.rate_limits, (w) => ({ used: percent(w.utilization), resetsAt: isoFrom(w.resets_at) }));
    return { limits, ...(costUsd !== undefined ? { costUsd } : {}), ...(ms !== undefined ? { ms } : {}), models };
  },
  files(said) {
    if (!Array.isArray(said.suggestions)) return null;
    const files = objects(said.suggestions).map((s) => str(s.path));
    return { files: files.filter((f) => f && f.length <= 1000).slice(0, FILES_MAX) };
  },
  output(said) {
    if (typeof said.output !== 'string') return null;
    return { text: printed(said.output), cut: said.truncated === true };
  },
  mcp(said) {
    if (!Array.isArray(said.mcpServers)) return null;
    const servers = objects(said.mcpServers).filter((s) => str(s.name));
    return {
      servers: servers.map((s) => ({
        name: str(s.name),
        is: words(s.status, 40) || 'unknown',
        ...(str(s.error) ? { error: words(withoutSecrets(str(s.error)), 500) } : {}),
        ...(Array.isArray(s.tools) ? { tools: s.tools.length } : {}),
      })),
    };
  },
  rules(said) {
    const state = isObj(said.state) ? said.state : {};
    if (!Array.isArray(state.rules)) return null;
    const rules = objects(state.rules).flatMap((r) => {
      const does = (['allow', 'ask', 'deny'] as const).find((d) => d === r.behavior);
      // Those your organization's settings switch off do nothing.
      if (!does || !str(r.rule) || r.notInEffect === true) return [];
      return [{ rule: literal(r.rule), does, where: RULE_SOURCES.get(r.source) ?? 'somewhere else' }];
    });
    return { rules };
  },
  rewind(said) {
    if (typeof said.canRewind !== 'boolean') return null;
    const why = said.canRewind ? '' : words(said.error, 300) || 'it did not say why';
    const stay = num(said.skippedForFailedBackup);
    return {
      can: said.canRewind,
      ...(why ? { why } : {}),
      files: strings(said.filesChanged),
      added: num(said.insertions) ?? 0,
      removed: num(said.deletions) ?? 0,
      ...(stay ? { stay } : {}),
    };
  },
};

export function askedOf<Q extends ChatQuery>(q: Q, said: unknown): ChatQueryAnswer<Q> | null {
  return isObj(said) ? (TELL[q.ask] as (said: Obj) => ChatQueryAnswer<Q> | null)(said) : null;
}

const PART_KINDS = ['used', 'free', 'buffer', 'deferred'] as const;
const FILES_MAX = 100;

/** Where a rule stands, in words. */
const RULE_SOURCES = new Map<unknown, string>([
  ['userSettings', 'your settings, for all your projects'],
  ['projectSettings', 'this project, for everyone (.claude/settings.json)'],
  ['localSettings', 'this project, for you alone (.claude/settings.local.json)'],
  ['policySettings', "your organization's settings"],
  ['flagSettings', 'Dirigent, as it started this session'],
  ['cliArg', 'Dirigent, as it started this session'],
  ['session', 'this session, until it ends'],
  ['command', 'the command that runs'],
  ['mcpServerPolicy', 'the MCP server'],
]);

/** What a program printed, as a terminal would leave it: without its codes, and of a line it wrote over only the last. */
const printed = (output: string): string =>
  stripAnsi(output)
    .replace(/\r+\n/g, '\n')
    .replace(/^.*\r(?=[^\n])/gm, '')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '');

/** An address in an error can carry a token: its sign-in and what stands after `?` go. */
export const withoutSecrets = (text: string): string =>
  text.replace(/\b([a-z][a-z\d+.-]*:\/\/)(?:[^\s/?#@]*@)?([^\s?#"']*)(?:[?#][^\s"']*)?/gi, '$1$2');

const percent = (v: unknown): number | undefined => {
  const n = num(v);
  return n === undefined ? undefined : n / 100;
};
const isoFrom = (v: unknown): string | null => isoOf(Date.parse(str(v))) ?? null;

/** The plan's two windows out of an answer or an event that says them each its own way. */
export function limitsOf(
  windows: unknown,
  read: (w: Obj) => { used: number | undefined; resetsAt: string | null; reached?: boolean },
): ChatLimit[] {
  if (!isObj(windows)) return [];
  return (['five_hour', 'seven_day'] as const).flatMap((window) => {
    const w = windows[window];
    const said = isObj(w) ? read(w) : null;
    if (said?.used === undefined) return [];
    const reached = said.reached || said.used >= 1;
    return [{ window, used: Math.min(1, said.used), resetsAt: said.resetsAt, ...(reached ? { reached: true as const } : {}) }];
  });
}

export function actRequest(a: ChatAct): Obj {
  switch (a.do) {
    case 'stop-task':
      return { subtype: 'stop_task', task_id: a.taskId };
    case 'background':
      return { subtype: 'background_tasks', tool_use_id: a.toolId };
    case 'take-back':
      return { subtype: 'cancel_async_message', message_uuid: a.messageId };
    case 'rewind':
      return { subtype: 'rewind_files', user_message_id: a.messageId, dry_run: false };
    case 'mcp-reconnect':
      return { subtype: 'mcp_reconnect', serverName: a.server };
    case 'mcp-toggle':
      return { subtype: 'mcp_toggle', serverName: a.server, enabled: a.on };
  }
}

/** Why it didn't do it, though it answered without an error; null: it did. */
export function undoneBecause(a: ChatAct, said: unknown): string | null {
  const s = isObj(said) ? said : {};
  switch (a.do) {
    case 'background':
      return s.backgrounded === true ? null : "that can't go on in the background: it has ended, or runs there already";
    case 'take-back':
      return s.cancelled === true ? null : 'too late to take it back: it was read already';
    case 'rewind':
      return s.canRewind === true ? null : words(s.error, 300) || 'the files could not be put back, and it did not say why';
    default:
      return null; // these say nothing but yes, or an error
  }
}

/** A rewind passes over a file that is a link, or whose earlier text wasn't kept. It says how many, not which. */
export function leftOf(a: ChatAct, said: unknown): string | null {
  const n = a.do === 'rewind' && isObj(said) ? num(said.skippedLinks) : undefined;
  if (!n) return null;
  return `${n === 1 ? '1 file was left as it is: it is a link, or what was' : `${n} files were left as they are: each is a link, or what was`} in it before wasn't kept`;
}
