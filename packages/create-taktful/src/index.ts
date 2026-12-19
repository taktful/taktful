#!/usr/bin/env node
import { createInterface } from 'node:readline/promises';
import { relative, resolve } from 'node:path';
import {
  cdCommand,
  createProject,
  nextSteps,
  packageManagerOf,
} from './create.ts';

const usage = `Usage: npm create taktful [folder]

Makes a taktful project in the folder: one graphic, a text box that slides
in, with a dev server, a build and Playwright tests. The folder must be
empty or not exist. Without one, asks for it.`;

async function main(args: string[]): Promise<number> {
  if (args.includes('-h') || args.includes('--help')) {
    console.log(usage);
    return 0;
  }
  const unknown = args.filter((a) => a.startsWith('-'));
  if (unknown.length > 0 || args.length > 1) {
    console.error(
      `${unknown.length ? `Unknown option ${unknown[0]}` : 'One folder only'}\n\n${usage}`
    );
    return 1;
  }
  let dir = args[0];
  if (!dir) {
    if (!process.stdin.isTTY) {
      console.error(`No folder given\n\n${usage}`);
      return 1;
    }
    const rl = createInterface({
      input: process.stdin,
      output: process.stdout,
    });
    try {
      dir =
        (await rl.question('Folder (my-graphics): ')).trim() || 'my-graphics';
    } catch (error) {
      // Ctrl+C or Ctrl+D at the question: readline rejects it.
      if ((error as Error).name !== 'AbortError') throw error;
      console.error('\nNo folder given');
      return 1;
    } finally {
      rl.close();
    }
  }
  const target = resolve(dir);
  try {
    createProject(target);
  } catch (error) {
    console.error((error as Error).message);
    return 1;
  }
  const shown = relative(process.cwd(), target) || '.';
  const steps = nextSteps(
    shown,
    packageManagerOf(process.env.npm_config_user_agent)
  );
  // No `cd` for a path a shell would read otherwise: run them in it.
  const where = shown === '.' || cdCommand(shown) ? '' : ', in that folder';
  console.log(
    `Made a taktful project in ${shown}. Next${where}:\n\n${steps.map((s) => `  ${s}`).join('\n')}\n`
  );
  return 0;
}

process.exitCode = await main(process.argv.slice(2));
