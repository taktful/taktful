/// <reference types="vite/client" />
import { run } from './vitest-shim.ts';

// Runs one of the page-writing vitest files in Chromium (§6.18). `vitest`
// resolves to the shim (vite.config.ts), so the file runs unchanged.
const files = import.meta.glob([
  '../../test/dom.test.ts',
  '../../test/host.test.ts',
]);

const name = new URLSearchParams(location.search).get('file');
const load = files[`../../test/${name}.test.ts`];
if (!load) throw new Error(`runner: unknown test file ${name}`);
await load();
Object.assign(window, { results: await run() });
