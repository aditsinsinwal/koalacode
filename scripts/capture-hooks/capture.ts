/**
 * KC-202. A hook the owner installs by hand to record the shape of hook input, for Claude Code and
 * Codex. See README.md beside this file. It always exits 0 and prints nothing, because a hook's
 * output can change what the client does.
 *
 * Usage: node capture.ts <client> <EventName> <output-dir>
 *
 * Purity: I/O. Reads stdin, its arguments, the CLAUDE_CODE_SESSION_ID variable, the clock,
 * randomness, the salt file in the output directory, and directory entries above that directory to
 * detect a git repository. Writes only inside the output directory. No network.
 */
import { createHmac, randomBytes } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { parseArguments, shapeRecord } from './shape.ts';

const MAX_INPUT_BYTES = 1024 * 1024;
const STDIN_DEADLINE_MS = 10_000;

/** Undefined when the input is over the limit. The rest is still drained. */
async function readInput(): Promise<string | undefined> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size <= MAX_INPUT_BYTES) chunks.push(chunk);
    else chunks.length = 0;
  }
  return size <= MAX_INPUT_BYTES ? Buffer.concat(chunks).toString('utf8') : undefined;
}

function insideRepository(path: string): boolean {
  const has = (name: string) => existsSync(join(path, name));
  if (has('.git') || (has('HEAD') && has('objects') && has('refs'))) return true;
  return dirname(path) !== path && insideRepository(dirname(path));
}

/** The real path of a private directory outside any git repository, or undefined. */
function prepare(requested: string): string | undefined {
  const wanted = resolve(requested);
  let existing = wanted;
  while (!existsSync(existing)) existing = dirname(existing);
  const target = join(realpathSync(existing), relative(existing, wanted));
  if (insideRepository(target)) return undefined;
  const created = mkdirSync(target, { recursive: true, mode: 0o700 });
  if (created !== undefined) chmodSync(target, 0o700);
  const stat = lstatSync(target);
  // A directory that was already there is never changed, only refused.
  const mine = stat.isDirectory() && stat.uid === process.getuid?.();
  return mine && (stat.mode & 0o777) === 0o700 ? target : undefined;
}

function writePrivate(path: string, data: string | Buffer): void {
  writeFileSync(path, data, { flag: 'wx', mode: 0o600 });
  chmodSync(path, 0o600);
}

/** One salt per output directory. Linking a complete file means no hook reads half of one. */
function salt(dir: string): Buffer | undefined {
  const path = join(dir, 'salt');
  if (!existsSync(path)) {
    const draft = join(dir, `salt.${randomBytes(8).toString('hex')}.tmp`);
    writePrivate(draft, randomBytes(32));
    try {
      linkSync(draft, path);
    } catch {
      // Another hook made it first.
    }
    unlinkSync(draft);
  }
  const bytes = readFileSync(path);
  return bytes.length === 32 ? bytes : undefined;
}

async function main(): Promise<void> {
  const args = parseArguments(process.argv.slice(2));
  const input = await readInput();
  if (!args.ok) return;
  const { client, event, outputDir } = args.value;
  const dir = prepare(outputDir);
  if (dir === undefined) return;

  const header = { capture: 1, client, event };
  let record: object;
  if (input === undefined) {
    record = { ...header, skipped: 'too_large' };
  } else {
    let payload: unknown;
    try {
      payload = JSON.parse(input);
    } catch {
      payload = undefined;
    }
    const key = salt(dir);
    record =
      payload === undefined
        ? { ...header, skipped: 'not_json' }
        : {
            ...header,
            ...shapeRecord(client, event, payload, {
              tag: (value) =>
                key && createHmac('sha256', key).update(value).digest('hex').slice(0, 12),
              envSessionId: process.env['CLAUDE_CODE_SESSION_ID'],
            }),
          };
  }
  const time = new Date().toISOString().replaceAll(':', '-');
  const name = `${time}-${client}-${event}-${randomBytes(4).toString('hex')}.json`;
  writePrivate(join(dir, name), `${JSON.stringify(record, null, 2)}\n`);
}

// Every failure is silent: an error message could repeat the input.
const quit = () => process.exit(0);
process.on('uncaughtException', quit);
process.on('unhandledRejection', quit);
setTimeout(quit, STDIN_DEADLINE_MS).unref();
await main().catch(() => {});
