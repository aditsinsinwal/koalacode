/**
 * KC-128. What `npm run server` runs (D-118). Connects `run` to the process, and nothing else.
 *
 * Reads and writes: the process's arguments, environment, output, signals and exit code.
 */
import { run } from './start.ts';

/** On Ctrl+C, npm passes on the signal that the terminal has already sent. That is one, not two. */
const REPEAT_MS = 100;

function onSignal(listener: () => void): void {
  for (const signal of ['SIGINT', 'SIGTERM']) {
    let last = Number.NEGATIVE_INFINITY;
    process.on(signal, () => {
      const now = performance.now();
      if (now - last > REPEAT_MS) listener();
      last = now;
    });
  }
}

const code = await run({
  args: process.argv.slice(2),
  env: process.env,
  home: process.env['HOME'],
  isTerminal: process.stdout.isTTY === true,
  print: (line) => console.log(line),
  printError: (line) => console.error(line),
  onSignal,
});
process.exit(code);
