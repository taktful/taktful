// Forced garbage collection, for the tests that check what is let go of.
import { flush } from './clock.ts';

// The collector is Node's, reached without its types (this package has none).
const nodeModule = (name: string) => import(/* @vite-ignore */ `node:${name}`);
const { setFlagsFromString } = (await nodeModule('v8')) as {
  setFlagsFromString(flags: string): void;
};
const { runInNewContext } = (await nodeModule('vm')) as {
  runInNewContext(code: string): unknown;
};
setFlagsFromString('--expose-gc');
export const gc = runInNewContext('gc') as () => void;

/** How many of `refs` are still alive after a few collections. */
export const alive = async (refs: WeakRef<object>[]) => {
  for (let i = 0; i < 6; i++) {
    await flush();
    gc();
  }
  return refs.filter((r) => r.deref()).length;
};
