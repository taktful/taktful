import type { GraphicData } from '@taktful/core';
import { isRecord, jsonEqual } from './model.ts';

/** What the form knows about the graphic, to mark its fields by. */
export interface SentState {
  /**
   * What the graphic holds, as core's GraphicData predicts it. None while
   * no graphic is loaded: then no field is marked.
   */
  held?: Record<string, unknown>;
  /** What the next load of the page gives the graphic. */
  data: Record<string, unknown>;
  /** The last value sent for each top-level field, and what became of it. */
  last: ReadonlyMap<string, Sent>;
  /** A line for the end of the form, about the graphic. */
  note?: string;
}

export interface Sent {
  value: unknown;
  verdict: 'taken' | 'refused' | 'in flight';
}

export type Mark = 'not sent' | 'sending' | 'refused';

type Merger = Pick<GraphicData<never>, 'merge'>;

/**
 * How a top-level field stands against what the graphic holds. None when it
 * holds the value, or would hold the same after being sent it: a null it put
 * back to the default, an object it filled defaults in, a "5" it converted.
 * None either for a field the schema does not declare.
 */
export function markOf(
  { held, last }: SentState,
  merger: Merger,
  key: string,
  value: unknown
): Mark | undefined {
  if (!held) return undefined;
  // Also when the schema refuses it: a default that breaks its own schema.
  if (Object.hasOwn(held, key) && jsonEqual(held[key], value)) return undefined;
  const { data, refused, kept } = merger.merge(
    held as never,
    // From entries: a field named "__proto__" is a field.
    Object.fromEntries([[key, value]])
  );
  if (!kept && refused.length === 0 && jsonEqual(data, held)) return undefined;
  const sent = last.get(key);
  if (sent && jsonEqual(sent.value, value)) {
    if (sent.verdict === 'in flight') return 'sending';
    if (sent.verdict === 'refused') return 'refused';
  }
  return 'not sent';
}

/** Whether a field was sent, or the graphic is loaded with it. */
export const wasSent = ({ data, last }: SentState, key: string): boolean =>
  last.has(key) || Object.hasOwn(data, key);

/** The start of a value's JSON, on one line. */
export function cut(value: unknown, length = 60): string {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return cutText(text ?? '', length);
}

export const cutText = (text: string, length = 60): string =>
  text.length > length ? `${text.slice(0, length - 1)}…` : text;

export const asObject = (value: unknown): Record<string, unknown> =>
  isRecord(value) ? value : {};
