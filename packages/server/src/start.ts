/**
 * KC-120. KC-128. The command that starts the room server: its options, its output and its exit code (D-118).
 *
 * Reads and writes: the files that the options name, the room's folder, the clock, and what
 * `startServer` does. It gets everything of the process as an argument.
 */
import { createPrivateKey, type KeyObject, X509Certificate } from 'node:crypto';
import { mkdirSync, readFileSync, statSync } from 'node:fs';
import { BlockList, isIP } from 'node:net';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { isEveryAddress } from './address.ts';
import { type LogEntry, type StartFailure, type StartOptions, startServer } from './server.ts';

export interface RunOptions {
  args: string[];
  env: Readonly<Record<string, string | undefined>>;
  /** The person's home folder, if they have one. */
  home: string | undefined;
  /** Whether a person reads what `print` gets. */
  isTerminal: boolean;
  print: (line: string) => void;
  printError: (line: string) => void;
  /** Gets what to call each time somebody asks the server to stop. */
  onSignal: (listener: () => void) => void;
}

/** What is wrong and what to do next, with the exit code: 1 can't start, 2 a wrong option. */
class Problem {
  readonly text: string;
  readonly exitCode: 1 | 2;

  constructor(text: string, exitCode: 1 | 2 = 1) {
    this.text = text;
    this.exitCode = exitCode;
  }
}

const DEFAULT_PORT = 5625;
const USAGE = `Options:
  --port <number>        the port, ${DEFAULT_PORT} if not given
  --file <path>          the room's file
  --show-setup-code      show the setup code, also outside a terminal
  --log                  print a line for each request
For other computers, all four together:
  --host <address>       this computer's address in the network
  --tls-cert <path>      the certificate, as a PEM file
  --tls-key <path>       its key, as a PEM file
  --name <name>          a name in the certificate, can be repeated`;

/** Runs the server until a signal stops it. Returns the exit code. */
export async function run(options: RunOptions): Promise<0 | 1 | 2> {
  const { print, printError, isTerminal, onSignal } = options;
  let signals = 0;
  let stop = () => {};
  let stopNow = () => {};
  const asked = new Promise<void>((done) => {
    stop = done;
  });
  const askedAgain = new Promise<void>((done) => {
    stopNow = done;
  });
  try {
    const wanted = readOptions(options.args);
    const { port, secure } = wanted;
    const tls = secure && readCertificate(secure);
    if (secure && isReadByOthers(secure.keyFile)) {
      printError(
        `Other users of this computer can read the key in ${secure.keyFile}. Allow only yourself, with chmod 600.`,
      );
    }
    const file = wanted.file === undefined ? usualFile(options) : resolve(wanted.file);
    makeFolder(file);
    onSignal(() => {
      signals += 1;
      if (signals === 1) stop();
      else stopNow();
    });
    const startOptions: StartOptions = {
      ...{ file, port },
      onPruneFailure: () => printError(PRUNE_FAILED),
    };
    if (secure && tls) {
      Object.assign(startOptions, { host: secure.host, allowedHosts: secure.names, tls });
    }
    if (wanted.log) startOptions.log = (entry) => print(logLine(entry));
    const started = await startServer(startOptions);
    if (!started.ok) {
      throw new Problem(FAILURES[started.code]({ file, port, host: secure?.host ?? '127.0.0.1' }));
    }

    const server = started.value;
    print('The room server is running. Press Ctrl+C to stop it.');
    print(`For koala init and other tools on this computer: ${server.url}`);
    print(
      server.privateUrl === null
        ? 'No other computer can reach it. packages/server/README.md says how to change that.'
        : `For the other members, on their computers: ${server.privateUrl}`,
    );
    print(`The room's file: ${file}`);
    if (server.setupCode !== null) {
      const isShown = isTerminal || wanted.showSetupCode;
      print(isShown ? `Setup code, to make the room: ${server.setupCode}` : HIDDEN_CODE);
    }

    await asked;
    print('Stopping after the requests in progress. Press Ctrl+C again to stop at once.');
    await Promise.race([server.close(), askedAgain]);
    return 0;
  } catch (error) {
    if (!(error instanceof Problem)) throw error;
    printError(error.text);
    return error.exitCode;
  }
}

const PRUNE_FAILED =
  "What is older than the room keeps couldn't be deleted. The server goes on, and tries again in 10 minutes.";

const HIDDEN_CODE =
  'There is no room yet. To see the setup code that makes it, start the server in a terminal, or with --show-setup-code.';

const logLine = ({ method, endpoint, status, durationMs }: LogEntry): string => {
  const what = endpoint ?? `${method} (no such endpoint)`;
  return `${new Date().toISOString()} ${what} ${status} ${Math.round(durationMs)} ms`;
};

// The options.

interface Secure {
  host: string;
  certFile: string;
  keyFile: string;
  names: string[];
}

interface Wanted {
  port: number;
  file: string | undefined;
  secure: Secure | undefined;
  log: boolean;
  showSetupCode: boolean;
}

const wrong = (text: string): Problem => new Problem(`${text}\n\n${USAGE}`, 2);

function readOptions(args: string[]): Wanted {
  const values = parse(args);
  for (const [option, given] of Object.entries(values)) {
    if (option !== 'name' && given.length > 1) {
      throw wrong(`--${option} is there more than once. Give it once.`);
    }
    if (given[0] === '' || (option === 'name' && values.name?.includes('')))
      throw wrong(`--${option} is empty. Give it a value, or leave it out.`);
  }
  const port = values.port?.[0] ?? String(DEFAULT_PORT);
  if (!/^\d{1,5}$/.test(port) || Number(port) > 65_535) {
    throw wrong('--port is not a port. Give a number from 0 to 65535. With 0, the system chooses.');
  }
  return {
    port: Number(port),
    file: values.file?.[0],
    secure: readSecure(values),
    log: values.log !== undefined,
    showSetupCode: values['show-setup-code'] !== undefined,
  };
}

function parse(args: string[]) {
  // Every option may repeat here, so that one that is there twice can be refused.
  const text = { type: 'string', multiple: true } as const;
  const flag = { type: 'boolean', multiple: true } as const;
  try {
    return parseArgs({
      args,
      options: {
        port: text,
        file: text,
        host: text,
        'tls-cert': text,
        'tls-key': text,
        name: text,
        log: flag,
        'show-setup-code': flag,
      },
    }).values;
  } catch {
    throw wrong('An option is unknown, lacks its value or has one too many. Check the options.');
  }
}

const OWN = new BlockList();
OWN.addSubnet('127.0.0.0', 8);
OWN.addAddress('::1', 'ipv6');
/** Whether an address is for this computer only, in whatever way it is written. */
const isOwn = (address: string) => OWN.check(address, isIP(address) === 6 ? 'ipv6' : 'ipv4');

function readSecure(values: ReturnType<typeof parse>): Secure | undefined {
  const [host, certFile, keyFile] = [values.host, values['tls-cert'], values['tls-key']].map(
    (given) => given?.[0],
  );
  const { name: names } = values;
  if (!host && !certFile && !keyFile && !names) return undefined;
  if (!host || !certFile || !keyFile || !names) {
    throw wrong(
      '--host, --tls-cert, --tls-key and --name only work together. Give all four, or none to stay on this computer.',
    );
  }
  if (host.includes('%')) {
    throw wrong(
      "--host can't be an address with % and the name of a network card. Give another address of this computer.",
    );
  }
  if (isIP(host) === 0 || isEveryAddress(host) || isOwn(host)) {
    throw wrong(
      "--host has to be this computer's address in one network, such as 192.0.2.7. It can't be a name, an address for all networks such as 0.0.0.0, or one for this computer only. Look it up in your network settings.",
    );
  }
  // OpenSSL would take `.den.example` for any name that ends with it.
  if (!names.every((name) => isIP(name) > 0 || /^[a-z\d-]+(\.[a-z\d-]+)*$/i.test(name))) {
    throw wrong('--name is not a name. Give one such as den.example, without https:// or a port.');
  }
  return { host, certFile, keyFile, names };
}

// The files.

function usualFile({ env, home }: RunOptions): string {
  const isFolder = (path: string | undefined) => path !== undefined && isAbsolute(path);
  const { XDG_DATA_HOME: data } = env;
  // The standard says to ignore a relative path.
  if (data && isFolder(data)) return join(data, 'koalacode', 'room.sqlite');
  if (home && isFolder(home)) return join(home, '.local', 'share', 'koalacode', 'room.sqlite');
  throw new Problem(
    "There is no home folder to keep the room's file in. Name a file with --file <path>.",
  );
}

function makeFolder(file: string): void {
  try {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  } catch {
    throw new Problem(
      `The folder ${dirname(file)} can't be made. Check who may write there, or name another file with --file.`,
    );
  }
}

/** Reads and checks both files, so that members don't find the problem first. */
function readCertificate({ certFile, keyFile, names }: Secure): { cert: string; key: string } {
  const cert = readText(certFile, '--tls-cert');
  const key = readText(keyFile, '--tls-key');
  let certificate: X509Certificate;
  let privateKey: KeyObject;
  try {
    certificate = new X509Certificate(cert);
  } catch {
    throw new Problem(
      `There is no certificate in ${certFile}. Name a PEM file with one in --tls-cert.`,
    );
  }
  try {
    privateKey = createPrivateKey(key);
  } catch {
    throw new Problem(
      `There is no key that can be used in ${keyFile}. Name a PEM file with a key and without a password in --tls-key.`,
    );
  }
  if (!certificate.checkPrivateKey(privateKey)) {
    throw new Problem(
      `The key in ${keyFile} belongs to another certificate. Name the two files that were made together.`,
    );
  }
  const now = Date.now();
  if (certificate.validToDate.getTime() <= now) {
    throw new Problem(`The certificate in ${certFile} has expired. Get a new one, then try again.`);
  }
  if (certificate.validFromDate.getTime() > now) {
    throw new Problem(
      `The certificate in ${certFile} isn't valid yet. Check this computer's clock, or get another one.`,
    );
  }
  for (const name of names) {
    const found = isIP(name) > 0 ? certificate.checkIP(name) : certificate.checkHost(name);
    if (found === undefined) {
      throw new Problem(
        `The certificate in ${certFile} isn't for ${name}. Give a --name that is in it, or get one for this name.`,
      );
    }
  }
  return { cert, key };
}

/** Windows has no such mode. */
const isReadByOthers = (file: string): boolean =>
  process.platform !== 'win32' && (statSync(file).mode & 0o077) !== 0;

function readText(file: string, option: string): string {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    throw new Problem(
      `The file ${file} can't be read. Check the path in ${option}, and that you may read it.`,
    );
  }
}

// Why the server didn't start.

type Place = { file: string; host: string; port: number };

const FAILURES: Readonly<Record<StartFailure['code'], (place: Place) => string>> = {
  storeNewer: ({ file }) =>
    `A newer version of koalacode made ${file}. Update koalacode, or name another file with --file.`,
  storeDamaged: ({ file }) =>
    `${file} is damaged, or isn't a room's file. Restore it from a backup, or name another file with --file.`,
  storeBusy: ({ file }) =>
    `Another program has locked ${file}. Stop that program, such as another room server, then try again.`,
  storeUnavailable: ({ file }) =>
    `${file} can't be opened or made. Check that it is a file and that you may write to it, or name another with --file.`,
  portInUse: ({ port }) =>
    `Another program already uses ${port === 0 ? 'the chosen port' : `port ${port}`}. Stop it if it is an old room server, or choose another port with --port.`,
  cannotListen: ({ host, port }) =>
    `The server can't listen on the address ${host}${port === 0 ? '' : ` with port ${port}`}. Check that --host is an address of this computer now, or try a --port above 1023.`,
  badCertificate: () =>
    "The certificate and key can't be used for HTTPS. Make new ones as PEM files, then try again.",
  notPrivate: () =>
    'Other computers need HTTPS to reach the room. Give --host, --tls-cert, --tls-key and --name.',
  noAllowedHosts: () =>
    'The name that members use is missing. Give it with --name, as it is in the certificate.',
};
