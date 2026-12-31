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

/**
 * Reads one line with the terminal's echo off, so a secret is not left on the screen. Enter ends it,
 * Ctrl-C and Ctrl-D give no answer, and Backspace removes the last character.
 */
const askHidden = (question: string) =>
  new Promise<string | null>((resolve) => {
    const input = process.stdin;
    process.stderr.write(question);
    let typed = '';
    const done = (answer: string | null) => {
      input.off('data', onData);
      input.setRawMode(false);
      input.pause();
      process.stderr.write('\n');
      resolve(answer);
    };
    const onData = (chunk: Buffer) => {
      for (const character of chunk.toString('utf8')) {
        if (character === '\r' || character === '\n') return done(typed);
        if (character === '\u0003' || character === '\u0004') return done(null);
        if (character === '\u007f' || character === '\b')
          typed = Array.from(typed).slice(0, -1).join('');
        else typed += character;
      }
    };
    input.setRawMode(true);
    input.on('data', onData);
    input.resume();
  });

const ask: Ask = (question, hidden) =>
  hidden
    ? askHidden(question)
    : new Promise((resolve) => {
        // Questions go to stderr, so stdout holds only the result.
        const terminal = createInterface({ input: process.stdin, output: process.stderr });
        terminal.once('close', () => resolve(null));
        terminal.question(question, (answer) => {
          resolve(answer);
          terminal.close();
        });
      });

/** Claude Code's JSON for the status line: read when asked, at most 64 KiB, for at most 500 ms. */
const input = () =>
  new Promise<string>((resolve) => {
    if (process.stdin.isTTY) return resolve('');
    let text = '';
    const done = () => {
      clearTimeout(timer);
      process.stdin.pause();
      resolve(text);
    };
    const timer = setTimeout(done, 500);
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk: string) => {
      text += chunk;
      if (text.length > 65_536) done();
    });
    process.stdin.once('end', done);
    process.stdin.once('error', done);
  });

process.exitCode = await run(process.argv.slice(2), {
  env: process.env,
  cwd: process.cwd(),
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
  ask: process.stdin.isTTY && process.stderr.isTTY ? ask : null,
  input,
  // Output piped to a pager still meets the terminal, so stderr gives its width then.
  columns: process.stdout.isTTY
    ? process.stdout.columns
    : process.stderr.isTTY
      ? process.stderr.columns
      : undefined,
});
