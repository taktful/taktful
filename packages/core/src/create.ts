import type { GraphicDescriptor } from '@taktful/schema';
import {
  GraphicController,
  type ControllerOptions,
  type Graphic,
  type GraphicHooks,
} from './controller.ts';
import type { OgrafElement, OgrafElementConstructor } from './element.ts';
import type { AnimationHandle } from './queue.ts';

/**
 * A graphic is one `setup(graphic)` function: it builds the DOM in
 * `graphic.stage` and returns the hooks. The same setup serves two levels:
 *
 *   // The element written for you:
 *   export default ografElement(descriptor, { styles, url: import.meta.url, setup });
 *
 *   // Your own element (another base class, your own methods), owning the
 *   // controller and handing it the OGraf methods:
 *   class Logo extends HTMLElement implements OgrafGraphic<typeof descriptor> {
 *     #graphic = createGraphic(this, descriptor, { styles, url: import.meta.url, setup });
 *     load(params: LoadParams) { return this.#graphic.load(params); }
 *     ...
 *   }
 */

/**
 * Each key of `H` that is not a hook, typed `never`, so a misspelt hook in
 * what `setup()` returns fails to compile. (Inferring `prepare`'s result
 * type turns off TypeScript's own check for excess properties.)
 */
export type NoExtraHooks<H, Hooks> = {
  [K in Exclude<keyof H, keyof Hooks>]: never;
};

/** What `setup()` may return: `Hooks`, and nothing else. */
export type SetupResult<Hooks, H> = Hooks & H & NoExtraHooks<H, Hooks>;

/**
 * The options of a graphic made from a setup whose hooks are `Hooks`. `H` is
 * what the setup returns, inferred, so the hooks can be checked exactly.
 */
export interface SetupOptions<
  D extends GraphicDescriptor,
  R,
  Hooks,
  H,
> extends Omit<ControllerOptions<D, R>, 'setup' | 'animator'> {
  /** Build the DOM and return the hooks. Runs at the start of `load()`. */
  setup(graphic: Graphic<D>): SetupResult<Hooks, H>;
}

/** The options of a graphic whose hooks return AnimationHandles. */
export type GraphicOptions<
  D extends GraphicDescriptor,
  P = undefined,
  H = unknown,
> = SetupOptions<D, AnimationHandle, GraphicHooks<D, AnimationHandle, P>, H>;

/** The controller of a graphic whose hooks return AnimationHandles. */
export function createGraphic<
  D extends GraphicDescriptor,
  P = undefined,
  H = unknown,
>(
  host: HTMLElement,
  descriptor: D,
  options: GraphicOptions<D, P, H>
): GraphicController<D, AnimationHandle> {
  return new GraphicController(host, descriptor, options);
}

/**
 * A setup on its own, typed for `descriptor`, to share between an element
 * and a hand-written class, or to test.
 */
export function ografSetup<
  D extends GraphicDescriptor,
  P = undefined,
  H = unknown,
>(_descriptor: D, setup: GraphicOptions<D, P, H>['setup']): typeof setup {
  return setup;
}

/**
 * The element of a graphic whose hooks return AnimationHandles: Web
 * Animations, CSS transitions, timed animations (see `webAnimation()`,
 * `cssTransition()`, `timedAnimation()`). For GSAP, use `gsapElement()` from
 * `@taktful/gsap-adapter`.
 */
export function ografElement<
  D extends GraphicDescriptor,
  P = undefined,
  H = unknown,
>(descriptor: D, options: GraphicOptions<D, P, H>): OgrafElementConstructor<D> {
  return elementOf(descriptor, (host) =>
    createGraphic(host, descriptor, options)
  );
}

/** The OGraf methods an element hands to its controller. */
export type OgrafMethod =
  | 'load'
  | 'dispose'
  | 'playAction'
  | 'stopAction'
  | 'updateAction'
  | 'customAction'
  | 'goToTime'
  | 'setActionsSchedule';

const REAL_TIME_METHODS = [
  'load',
  'dispose',
  'playAction',
  'stopAction',
  'updateAction',
  'customAction',
] as const satisfies readonly OgrafMethod[];
const NON_REAL_TIME_METHODS = [
  'goToTime',
  'setActionsSchedule',
] as const satisfies readonly OgrafMethod[];

/**
 * What the OGraf methods are handed to: a `GraphicController`, or any
 * object with the eight methods.
 */
export type OgrafMethods = {
  [K in OgrafMethod]-?: NonNullable<OgrafElement[K]>;
};

/**
 * Give a class of your own the OGraf methods, each handing its params to
 * the controller `controllerOf(element)` returns and returning its result.
 * `goToTime` and `setActionsSchedule` come only when the descriptor supports
 * non-real time, as the spec's interface has them. A method the class
 * writes itself is kept. Call it from a static block, where the class's
 * private fields can be read, and declare the methods with an interface of
 * the class's name:
 *
 *   interface TextBox extends OgrafGraphic<typeof descriptor> {}
 *   class TextBox extends HTMLElement {
 *     readonly #graphic = createGraphic(this, descriptor, options);
 *     static {
 *       forwardOgrafMethods(this, descriptor, (box) => box.#graphic);
 *     }
 *   }
 */
export function forwardOgrafMethods<T extends HTMLElement>(
  Class: abstract new (...args: never[]) => T,
  descriptor: GraphicDescriptor,
  controllerOf: (element: T) => OgrafMethods
): void {
  const methods = descriptor.supportsNonRealTime
    ? [...REAL_TIME_METHODS, ...NON_REAL_TIME_METHODS]
    : REAL_TIME_METHODS;
  const prototype = Class.prototype as object;
  for (const name of methods) {
    if (Object.hasOwn(prototype, name)) continue;
    // A method, as the class would write it: not enumerable, named.
    const forward = {
      [name](this: T, params: never) {
        const controller = controllerOf(this);
        return (controller[name] as (params: never) => unknown).call(
          controller,
          params
        );
      },
    }[name];
    Object.defineProperty(prototype, name, {
      value: forward,
      writable: true,
      enumerable: false,
      configurable: true,
    });
  }
}

/**
 * The element class around a controller: a plain HTMLElement whose OGraf
 * methods hand over to the controller `create` makes for it. It has
 * `goToTime` and `setActionsSchedule` only when the descriptor supports
 * non-real time, as the spec's interface has them.
 */
export function elementOf<D extends GraphicDescriptor, R>(
  descriptor: D,
  create: (host: HTMLElement) => GraphicController<D, R>
): OgrafElementConstructor<D> {
  class Graphic extends HTMLElement {
    readonly #graphic = create(this);
    static {
      forwardOgrafMethods(this, descriptor, (graphic) => graphic.#graphic);
    }
  }
  return Graphic as unknown as OgrafElementConstructor<D>;
}
