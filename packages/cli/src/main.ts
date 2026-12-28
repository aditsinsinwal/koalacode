#!/usr/bin/env node
/**
 * KC-211. The `koala` and `koalacode` executable.
 *
 * Purity: I/O. Connects the framework to this process.
 * Reads: the arguments, the environment, and answers typed at a terminal.
 */
import { createInterface } from 'node:readline';
import { run } from './cli.ts';
import type { Ask } from './prompt.ts';

const ask: Ask = (question) =>
  new Promise((resolve) => {
    // Questions go to stderr, so stdout holds only the result.
    const terminal = createInterface({ input: process.stdin, output: process.stderr });
    terminal.once('close', () => resolve(null));
    terminal.question(question, (answer) => {
      resolve(answer);
      terminal.close();
    });
  });

process.exitCode = await run(process.argv.slice(2), {
  env: process.env,
  cwd: process.cwd(),
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
  ask: process.stdin.isTTY && process.stderr.isTTY ? ask : null,
  // Output piped to a pager still meets the terminal, so stderr gives its width then.
  columns: process.stdout.isTTY
    ? process.stdout.columns
    : process.stderr.isTTY
      ? process.stderr.columns
      : undefined,
});
