import { describe, expect, it } from 'vitest';
import { claudeChatProtocol as protocol } from '../../../../src/core/agents/claude/chat-protocol.js';
import type { HeldAsk } from '../../../../src/core/agents/types.js';
import type { ChatAnswer, ChatForm, ChatFormValues } from '../../../../src/core/chat/chat-live.js';

/** What an MCP server asks you for by way of Claude Code (agents/claude/chat-form.ts), in the shape recorded on 2.1.358 with a server of our own. */

const elicitation = (more: Record<string, unknown>) =>
  protocol.read({
    type: 'control_request',
    request_id: 'form-1',
    request: { subtype: 'elicitation', mcp_server_name: 'tiny', message: 'Where to?', ...more },
  });
const form = (properties: Record<string, unknown>, more: Record<string, unknown> = {}) =>
  elicitation({ mode: 'form', requested_schema: { type: 'object', properties, ...more } });

function asked(events: ReturnType<typeof elicitation>): HeldAsk {
  const [e] = events;
  if (e?.type !== 'ask') throw new Error(`not an ask: ${JSON.stringify(events)}`);
  return e.ask;
}
const shown = (events: ReturnType<typeof elicitation>): ChatForm => asked(events).ask.form!;
const fields = (properties: Record<string, unknown>, more?: Record<string, unknown>) => {
  const f = shown(form(properties, more));
  return 'fields' in f ? f.fields : [];
};
/** What is written back; null: the answer isn't one to it. */
const said = (events: ReturnType<typeof elicitation>, answer: Record<string, unknown>): unknown => {
  const line = protocol.answer(asked(events), { askId: 'form-1', ...answer } as ChatAnswer);
  return line && (line as { response: { response: unknown } }).response.response;
};

const trip = {
  city: { type: 'string', title: 'City', description: 'Any will do.', minLength: 2, maxLength: 20 },
  nights: { type: 'integer', minimum: 1, maximum: 30, default: 2 },
  budget: { type: 'number' },
  breakfast: { type: 'boolean', default: true },
  class: { type: 'string', enum: ['1', '2'], enumNames: ['First', 'Second'] },
  extras: { type: 'array', items: { type: 'string', enum: ['wifi', 'desk'] }, maxItems: 1 },
};
const required = { required: ['city', 'nights'] };

describe('a form', () => {
  it('who asks, for what, and its fields in the server’s order with what each takes', () => {
    const events = elicitation({
      mode: 'form',
      requested_schema: { type: 'object', properties: trip, ...required },
      property_order: ['nights', 'city', 'gone'],
    });
    expect(asked(events).ask).toEqual({ id: 'form-1', at: '', form: shown(events) });
    expect(shown(events)).toEqual({
      server: 'tiny',
      message: 'Where to?',
      fields: [
        { key: 'nights', label: 'nights', is: 'number', about: 'A whole number, from 1 to 30.', required: true, first: 2 },
        { key: 'city', label: 'City', is: 'text', about: 'Any will do.\nFrom 2 to 20 characters.', required: true },
        { key: 'budget', label: 'budget', is: 'number' },
        { key: 'breakfast', label: 'breakfast', is: 'yes-no', first: true },
        {
          key: 'class',
          label: 'class',
          is: 'pick',
          options: [
            { value: '1', label: 'First' },
            { value: '2', label: 'Second' },
          ],
        },
        {
          key: 'extras',
          label: 'extras',
          is: 'picks',
          about: 'At most 1 of them.',
          options: [
            { value: 'wifi', label: 'wifi' },
            { value: 'desk', label: 'desk' },
          ],
        },
      ],
    });
  });

  it('a list whose choices have titles of their own', () => {
    const options = [{ const: 'a', title: 'The first' }, { const: 'b' }];
    expect(fields({ one: { type: 'string', oneOf: options }, more: { type: 'array', items: { anyOf: options } } })).toMatchObject([
      {
        is: 'pick',
        options: [
          { value: 'a', label: 'The first' },
          { value: 'b', label: 'b' },
        ],
      },
      { is: 'picks', options: [{ value: 'a' }, { value: 'b' }] },
    ]);
  });

  it('what is filled in at first is only what would be taken', () => {
    const first = (schema: Record<string, unknown>) => fields({ x: schema })[0].first;
    expect(first({ type: 'integer', default: 1.5 })).toBeUndefined();
    expect(first({ type: 'string', enum: ['a'], default: 'b' })).toBeUndefined();
    expect(first({ type: 'string', default: { a: 1 } })).toBeUndefined();
    expect(first({ type: 'string', default: 'a' })).toBe('a');
  });

  it('its words are plain text, whatever the server put there', () => {
    const f = shown(
      elicitation({ mode: 'form', mcp_server_name: 'ti\u202eny', message: '\u001b[31mGive\u001b[0m me', requested_schema: {} }),
    );
    expect(f).toEqual({ server: 'ti\\u202eny', message: 'Give me', fields: [] });
  });

  it('one that can’t be shown whole isn’t asked: the server is told, and never waits', () => {
    for (const x of [
      { type: 'object', properties: {} },
      { type: 'array', items: { type: 'number' } },
      { type: 'null' },
      {},
      'text',
      null,
    ]) {
      const [e] = form({ ok: { type: 'string' }, x });
      // Not a decline: that would say that you said no.
      const error = "Dirigent can't show this form or link, so nobody can answer it";
      const response = { subtype: 'error', request_id: 'form-1', error };
      expect(e, JSON.stringify(x)).toEqual({ type: 'unknown', answer: { type: 'control_response', response }, why: error });
    }
  });
});

describe('its answer', () => {
  const answer = (values: ChatFormValues) => said(form(trip, required), { form: values });

  it('the values, each as the server takes it; what is left empty isn’t sent', () => {
    expect(answer({ city: 'Rijeka', nights: 3, budget: 99.5, breakfast: false, class: '2', extras: ['wifi'] })).toEqual({
      action: 'accept',
      content: { city: 'Rijeka', nights: 3, budget: 99.5, breakfast: false, class: '2', extras: ['wifi'] },
    });
    expect(answer({ city: 'Rijeka', nights: 3, class: '', extras: [] })).toEqual({
      action: 'accept',
      content: { city: 'Rijeka', nights: 3 },
    });
  });

  it.each<[string, ChatFormValues]>([
    ['one that is needed is missing', { city: 'Rijeka' }],
    ['one that is needed is empty', { city: '', nights: 1 }],
    ['a text for a number', { city: 'Rijeka', nights: '3' }],
    ['no whole number', { city: 'Rijeka', nights: 1.5 }],
    ['too many', { city: 'Rijeka', nights: 31 }],
    ['too short a text', { city: 'R', nights: 1 }],
    ['none of the choices', { city: 'Rijeka', nights: 1, class: '3' }],
    ['more than may be chosen', { city: 'Rijeka', nights: 1, extras: ['wifi', 'desk'] }],
    ['the same twice', { city: 'Rijeka', nights: 1, extras: ['wifi', 'wifi'] }],
    ['one it doesn’t have', { city: 'Rijeka', nights: 1, other: 'x' }],
    ['one named like a property of every object', { city: 'Rijeka', nights: 1, constructor: 'x' }],
  ])('refused, with nothing sent: %s', (_why, values) => {
    expect(answer(values)).toBeNull();
  });

  it('a text of a kind: an address, a date', () => {
    const takes = (format: string, text: string) => said(form({ x: { type: 'string', format } }), { form: { x: text } }) !== null;
    expect([takes('email', 'ana@example.com'), takes('email', 'ana')]).toEqual([true, false]);
    expect([takes('uri', 'https://example.com'), takes('uri', 'example')]).toEqual([true, false]);
    expect([takes('date', '2026-12-24'), takes('date', '2026-13-24'), takes('date', 'today')]).toEqual([true, false, false]);
    expect([takes('date-time', '2026-12-24T09:00:00Z'), takes('date-time', '2026-12-24')]).toEqual([true, false]);
  });

  it('declined', () => {
    expect(said(form(trip, required), { decline: true })).toEqual({ action: 'decline' });
  });

  it('only a form’s answer is one to a form, and to nothing else', () => {
    for (const other of [{ answer: 'allow' }, { answer: 'deny' }, { answers: [] }]) expect(said(form(trip), other)).toBeNull();
    const prompt = protocol.read({
      type: 'control_request',
      request_id: 'p-1',
      request: { subtype: 'can_use_tool', tool_name: 'Write', input: { file_path: '/w/a' } },
    });
    expect(said(prompt, { form: {} })).toBeNull();
    expect(said(prompt, { decline: true })).toBeNull();
  });
});

describe('a page to open', () => {
  it('its address, and that you opened it', () => {
    const events = elicitation({ mode: 'url', url: 'https://example.com/sign-in?for=tiny', elicitation_id: 'e-1' });
    expect(shown(events)).toEqual({ server: 'tiny', message: 'Where to?', url: 'https://example.com/sign-in?for=tiny' });
    expect(said(events, { form: {} })).toEqual({ action: 'accept' });
    expect(said(events, { form: { x: 'y' } })).toBeNull();
    expect(said(events, { decline: true })).toEqual({ action: 'decline' });
  });

  it('only a web page: any other address is refused, and never shown', () => {
    for (const url of ['javascript:alert(1)', 'file:///etc/passwd', 'data:text/html,x', 'claude://x', '//example.com', 'x', '', null, 7])
      expect(elicitation({ mode: 'url', url })[0], String(url)).toMatchObject({ type: 'unknown' });
  });
});
