import type { ChatForm, ChatFormField, ChatFormValues } from '../../chat/chat-live.js';
import { stripAnsi } from '../../chat/chat-view.js';
import { isObj, literal, num, objects, str, strings, words, type Obj } from './chat-json.js';

/**
 * What an MCP server asks you for by way of Claude Code (`elicitation`: MCP's own word for it): a form, or a page to open.
 * Measured on 2.1.358 with a server of our own. Pure.
 *
 * The form is a flat JSON Schema: texts, numbers, yes or no, one or several of a list. Each field is read into one of
 * `ChatFormField`'s kinds, and an answer is checked against the schema here: Claude Code passes on whatever it is given.
 */

type Value = ChatFormValues[string];
interface Field {
  shown: ChatFormField;
  /** The value fits what the server said of it. */
  fits: (v: Value) => boolean;
}
export interface HeldForm {
  form: ChatForm;
  fields: Field[];
}

/** What is asked, for the page and to check its answer by; null: it can't be shown whole (a link that is no web page, a field of a kind not known). */
export function formOf(r: Obj): HeldForm | null {
  const about = { server: words(literal(r.mcp_server_name), 100) || 'an MCP server', message: stripAnsi(str(r.message)).trim() };
  if (r.mode === 'url' || r.url !== undefined) {
    const url = webAddress(r.url);
    return url ? { form: { ...about, url }, fields: [] } : null;
  }
  const schema = isObj(r.requested_schema) ? r.requested_schema : {};
  const properties = isObj(schema.properties) ? schema.properties : {};
  const required = strings(schema.required);
  // Its own order, where it says one: an object's may not have come through.
  const inOrder = [...new Set([...strings(r.property_order), ...Object.keys(properties)])].filter((k) => Object.hasOwn(properties, k));
  const fields = inOrder.map((key) => fieldOf(key, properties[key], required.includes(key)));
  return fields.every((f) => f !== null) ? { form: { ...about, fields: fields.map((f) => f.shown) }, fields } : null;
}

/** An http or https address, as a browser would write it; null: anything else, which is never shown as a link. */
function webAddress(v: unknown): string | null {
  try {
    const url = new URL(str(v));
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
  } catch {
    return null;
  }
}

function fieldOf(key: string, schema: unknown, required: boolean): Field | null {
  if (!isObj(schema)) return null;
  const { type } = schema;
  const field = (is: ChatFormField['is'], more: Partial<ChatFormField>, limits: string, fits: Field['fits']): Field => {
    // Each on its own line: a description often ends without a full stop.
    const about = [stripAnsi(str(schema.description)).trim(), limits].filter(Boolean).join('\n');
    const shown = {
      key,
      label: words(schema.title) || words(key),
      is,
      ...(about ? { about } : {}),
      ...(required ? { required } : {}),
      ...more,
    };
    // What is filled in at first is only that: one that wouldn't be taken is left out.
    return { shown: { ...shown, ...(isValue(schema.default) && fits(schema.default) ? { first: schema.default } : {}) }, fits };
  };
  const options = optionsOf(schema);
  if (type === 'string' && options) return field('pick', { options }, '', (v) => options.some((o) => o.value === v));
  if (type === 'string') return field('text', {}, textLimits(schema), (v) => typeof v === 'string' && fitsText(schema, v));
  if (type === 'number' || type === 'integer')
    return field('number', {}, numberLimits(schema), (v) => typeof v === 'number' && fitsNumber(schema, v));
  if (type === 'boolean') return field('yes-no', {}, '', (v) => typeof v === 'boolean');
  const several = type === 'array' && isObj(schema.items) ? optionsOf(schema.items) : null;
  if (!several) return null;
  return field('picks', { options: several }, picksLimits(schema), (v) => {
    if (!Array.isArray(v) || new Set(v).size !== v.length) return false;
    return within(v.length, schema.minItems, schema.maxItems) && v.every((x) => several.some((o) => o.value === x));
  });
}

/** What may be chosen: `enum` with names or without, or a list of values each with its title. Null: it is not a choice. */
function optionsOf(schema: Obj): NonNullable<ChatFormField['options']> | null {
  const titled = [...objects(schema.oneOf), ...objects(schema.anyOf)].filter((o) => typeof o.const === 'string');
  if (titled.length) return titled.map((o) => ({ value: str(o.const), label: words(o.title) || words(o.const) || '(empty)' }));
  if (!Array.isArray(schema.enum) || !schema.enum.length || !schema.enum.every((v) => typeof v === 'string')) return null;
  const names = Array.isArray(schema.enumNames) ? schema.enumNames : [];
  return (schema.enum as string[]).map((value, i) => ({ value, label: words(names[i]) || words(value) || '(empty)' }));
}

const isValue = (v: unknown): v is Value =>
  typeof v === 'string' ||
  typeof v === 'boolean' ||
  (typeof v === 'number' && Number.isFinite(v)) ||
  (Array.isArray(v) && v.every((x) => typeof x === 'string'));

const within = (n: number, least: unknown, most: unknown): boolean =>
  !(typeof least === 'number' && n < least) && !(typeof most === 'number' && n > most);

const FORMATS = new Map<unknown, { words: string; fits: (text: string) => boolean }>([
  ['email', { words: 'An email address.', fits: (t) => /^[^\s@]+@[^\s@]+$/.test(t) }],
  ['uri', { words: 'A web address.', fits: (t) => URL.canParse(t) }],
  ['date', { words: 'A date, as 2026-01-31.', fits: (t) => /^\d{4}-\d\d-\d\d$/.test(t) && !Number.isNaN(Date.parse(t)) }],
  ['date-time', { words: 'A date and time, as 2026-01-31T09:00:00Z.', fits: (t) => /T/i.test(t) && !Number.isNaN(Date.parse(t)) }],
]);

const fitsText = (s: Obj, text: string): boolean =>
  within([...text].length, s.minLength, s.maxLength) && (FORMATS.get(s.format)?.fits(text) ?? true);

const fitsNumber = (s: Obj, n: number): boolean =>
  Number.isFinite(n) && (s.type !== 'integer' || Number.isInteger(n)) && within(n, s.minimum, s.maximum);

const textLimits = (s: Obj): string => {
  const length = between(num(s.minLength) || undefined, num(s.maxLength), 'characters');
  return [FORMATS.get(s.format)?.words, length && `${length}.`].filter(Boolean).join(' ');
};
const numberLimits = (s: Obj): string => {
  const bound = (v: unknown) => (typeof v === 'number' ? v : undefined);
  const range = between(bound(s.minimum), bound(s.maximum));
  return s.type === 'integer' ? `A whole number${range ? `, ${range.toLowerCase()}` : ''}.` : range && `${range}.`;
};
const picksLimits = (s: Obj): string => {
  const range = between(num(s.minItems) || undefined, num(s.maxItems), 'of them');
  return range && `${range}.`;
};

/** "From 1 to 9 characters", "At least 2 of them"; '': no limit. */
function between(least: number | undefined, most: number | undefined, of = ''): string {
  const range =
    least !== undefined && most !== undefined
      ? `From ${least} to ${most}`
      : least !== undefined
        ? `At least ${least}`
        : most !== undefined
          ? `At most ${most}`
          : '';
  return range && of ? `${range} ${of}` : range;
}

/**
 * The values as the server takes them; null: they don't fit the form (a field it doesn't have, one that is missing, a value it
 * wouldn't take). A field left empty that needn't be filled in isn't sent. A page to open takes no values.
 */
export function formContent({ fields }: HeldForm, values: ChatFormValues): Obj | null {
  if (!Object.keys(values).every((key) => fields.some((f) => f.shown.key === key))) return null;
  const content: Array<[string, Value]> = [];
  for (const { shown, fits } of fields) {
    const value = Object.hasOwn(values, shown.key) ? values[shown.key] : undefined;
    const empty = value === undefined || value === '' || (Array.isArray(value) && !value.length);
    if (empty && !shown.required) continue;
    if (value === undefined || value === '' || !isValue(value) || !fits(value)) return null;
    content.push([shown.key, value]);
  }
  return Object.fromEntries(content);
}
