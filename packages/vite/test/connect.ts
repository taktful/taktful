import { setDefaultAutoSelectFamilyAttemptTimeout } from 'node:net';

/**
 * `localhost` has two addresses, and Node gives each 250 ms to connect. The
 * tests run the dev server in their own process, so while Vite holds it for
 * longer than that, as on a loaded machine, the connection is made but not
 * seen in time, and `fetch` fails with ETIMEDOUT (issue 1, item 301). An
 * address nothing listens on is still refused at once.
 */
setDefaultAutoSelectFamilyAttemptTimeout(60_000);
