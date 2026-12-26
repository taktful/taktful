import { GraphicData } from '@taktful/core';
import type { ObjectSchema } from './form.ts';
import { cut, type Sent, type SentState } from './form/marks.ts';
import { jsonEqual } from './form/model.ts';

type Data = Record<string, unknown>;

/** An update sent to the graphic, and whether it succeeded once it answers. */
export interface Call {
  readonly patch: Data;
  ok?: boolean;
}

interface Held {
  held?: Data;
  data: Data;
  last: ReadonlyMap<string, Sent>;
  /** Whether `data` is more than what the mount began with. */
  stores: boolean;
}

const pick = (data: Data, keys: readonly string[]): Data =>
  Object.fromEntries(
    Object.entries(data).filter(([key]) => keys.includes(key))
  );

/**
 * What one mount of a graphic holds, as core's GraphicData predicts it from
 * the calls it answered, and what of it to store for the next load. The calls
 * are applied in the order they were sent, whatever order their answers come
 * in, and only those that succeeded.
 */
export class Sends {
  readonly #graphic: GraphicData<never>;
  readonly #defaults: Data;
  readonly #load: 'none' | 'failed' | 'data' | 'candidate';
  /** Before the first call without an answer. */
  #start: Held;
  #calls: Call[] = [];
  #now: Held;
  /** Of #now; none until it is asked for. */
  #state?: SentState;

  private constructor(
    schema: ObjectSchema,
    load: 'none' | 'failed' | 'data' | 'candidate',
    start: (graphic: GraphicData<never>, defaults: Data) => Held
  ) {
    this.#graphic = new GraphicData(schema as never);
    this.#defaults = this.#graphic.defaults as Data;
    this.#load = load;
    this.#start = this.#now = start(this.#graphic, this.#defaults);
  }

  /** No graphic to hold anything: it loads, or its load failed. */
  static none(schema: ObjectSchema, data: Data, { failed = false } = {}) {
    const start = { data, last: new Map(), stores: false };
    return new Sends(schema, failed ? 'failed' : 'none', () => start);
  }

  /**
   * Loaded with the data stored for it. What a schema edited since refuses of
   * it is left out of what later updates add to; not of what is stored, until
   * one succeeds.
   */
  static loaded(schema: ObjectSchema, data: Data) {
    return new Sends(schema, 'data', (graphic, defaults) => {
      const load = graphic.merge(defaults as never, data);
      return {
        held: load.data,
        data: pick(data, load.taken),
        last: verdicts(new Map(), pick(data, load.refused), () => 'refused'),
        stores: false,
      };
    });
  }

  /** Loaded with `send` over the data stored for it (non-real time). */
  static loadedWith(schema: ObjectSchema, data: Data, send: Data) {
    return new Sends(schema, 'candidate', (graphic, defaults) => {
      const load = graphic.merge(defaults as never, { ...data, ...send });
      return {
        held: load.data,
        last: verdicts(new Map(), send, (key) =>
          load.refused.includes(key) ? 'refused' : 'taken'
        ),
        ...proposed(graphic, defaults, data, pick(send, load.taken)),
      };
    });
  }

  send(patch: Data): Call {
    const call: Call = { patch };
    this.#calls.push(call);
    this.#recompute();
    return call;
  }

  settle(call: Call, ok: boolean): void {
    call.ok = ok;
    this.#recompute();
  }

  /** The data to store; none while what is stored is still what it is. */
  get toStore(): Data | undefined {
    return this.#now.stores ? this.#now.data : undefined;
  }

  /** The same object until a call is sent or answered: a form reads it often. */
  get state(): SentState {
    if (!this.#state) {
      const { held, data, last } = this.#now;
      this.#state = { held, data, last, note: this.#note() };
    }
    return this.#state;
  }

  #recompute(): void {
    this.#state = undefined;
    while (this.#calls[0]?.ok !== undefined) {
      this.#start = this.#apply(this.#start, this.#calls.shift()!);
    }
    this.#now = this.#calls.reduce(
      (held, call) => this.#apply(held, call),
      this.#start
    );
  }

  #apply(before: Held, { patch, ok }: Call): Held {
    if (!ok) {
      const verdict = ok === undefined ? 'in flight' : 'refused';
      return { ...before, last: verdicts(before.last, patch, () => verdict) };
    }
    const update = this.#graphic.merge(
      (before.held ?? this.#defaults) as never,
      patch
    );
    const next = proposed(
      this.#graphic,
      this.#defaults,
      before.data,
      pick(patch, update.taken)
    );
    return {
      // After a load that failed the rest is not known.
      held: before.held && update.data,
      last: verdicts(before.last, patch, (key) =>
        update.refused.includes(key) ? 'refused' : 'taken'
      ),
      data: next.data,
      stores: before.stores || next.stores,
    };
  }

  #note(): string | undefined {
    if (this.#load === 'failed') return 'The graphic is not loaded';
    const { held, data } = this.#now;
    if (!held) return undefined;
    const load = this.#graphic.merge(this.#defaults as never, data);
    if (jsonEqual(load.data, held)) return undefined;
    const loads = `What the graphic shows does not load on its own: Reload, or a page reload, shows ${cut(load.data, 120)}`;
    return this.#load === 'candidate'
      ? `${loads}. Reload with data shows this one again.`
      : loads;
  }
}

function verdicts(
  last: ReadonlyMap<string, Sent>,
  patch: Data,
  verdict: (key: string) => Sent['verdict']
): ReadonlyMap<string, Sent> {
  const next = new Map(last);
  for (const [key, value] of Object.entries(patch)) {
    next.set(key, { value, verdict: verdict(key) });
  }
  return next;
}

/**
 * The stored data with `taken` added, when a load takes all of that: else as
 * it was.
 */
function proposed(
  graphic: GraphicData<never>,
  defaults: Data,
  data: Data,
  taken: Data
): Pick<Held, 'data' | 'stores'> {
  const none = { data, stores: false };
  // Also with nothing taken: `data` may have less than what is stored.
  const proposal = { ...data, ...taken };
  const { kept, refused } = graphic.merge(defaults as never, proposal);
  return kept || refused.length > 0 ? none : { data: proposal, stores: true };
}
