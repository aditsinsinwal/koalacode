/** KC-128. What starting refuses before it reads or listens, and what it shows outside a terminal. */
import assert from 'node:assert/strict';
import { createPrivateKey } from 'node:crypto';
import { existsSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';

import { startServer } from '../src/index.ts';
import { run } from '../src/start.ts';
import { folderFor } from './http-helpers.ts';
import { certificate, PRIVATE } from './start-helpers.ts';

/** Starts, and asks to stop as soon as it listens. */
async function runOnce(args: string[], home: string) {
  let said = '';
  const print = (line: string) => {
    said += `${line}\n`;
  };
  const code = await run({
    args: ['--port', '0', ...args],
    env: {},
    home,
    isTerminal: false,
    print,
    printError: print,
    onSignal: (listener) => listener(),
  });
  return { code, said };
}

/** The files don't exist, so a start that gets as far as reading them ends with 1. */
const secureArgs = (host: string, ...names: string[]) => [
  ...['--host', host, '--tls-cert', '/missing/den.crt', '--tls-key', '/missing/den.key'],
  ...names.flatMap((name) => ['--name', name]),
];

const homeFor = (t: TestContext) => join(folderFor(t), 'home');

test('a host has to be an address in one network', async (t) => {
  const home = homeFor(t);
  assert.equal((await runOnce(secureArgs(PRIVATE, 'den.example'), home)).code, 1);
  assert.equal((await runOnce(secureArgs('2001:db8::1', 'den.example'), home)).code, 1);
  const everywhere = ['0.0.0.0', '::', '::ffff:0.0.0.0'];
  for (const host of [...everywhere, '127.0.0.1', '::1', 'localhost', 'den.example']) {
    assert.equal((await runOnce(secureArgs(host, 'den.example'), home)).code, 2, host);
  }
  assert.equal(existsSync(home), false);
});

test('a name is only a name', async (t) => {
  const home = homeFor(t);
  // OpenSSL accepts the first two for a certificate with other names.
  const wrong = ['.den.example', '*.den.example', 'https://den.example', 'den.example:80', 'a b'];
  for (const name of wrong) {
    const { code } = await runOnce(secureArgs(PRIVATE, 'den.example', name), home);
    assert.equal(code, 2, name);
  }
});

test('outside a terminal, the setup code stays hidden', async (t) => {
  const { code, said } = await runOnce([], homeFor(t));
  assert.equal(code, 0);
  assert.doesNotMatch(said, /setup_/);
  assert.match(said, /--show-setup-code/);
});

test('a new folder is for this user only', async (t) => {
  const home = homeFor(t);
  assert.equal((await runOnce([], home)).code, 0);
  assert.equal(statSync(join(home, '.local', 'share', 'koalacode')).mode & 0o777, 0o700);
});

test('startServer needs a certificate that works, and its names', async (t) => {
  const folder = folderFor(t);
  const { cert, key } = certificate(folder, 'den', ['den.example']);
  const file = join(folder, 'room.sqlite');
  const codeFor = async (tls: { cert: string; key: string }, allowedHosts: string[]) => {
    const result = await startServer({ file, host: PRIVATE, allowedHosts, tls });
    if (result.ok) await result.value.close();
    return result.ok ? 'it started' : result.code;
  };
  assert.equal(await codeFor({ cert, key: 'wombat' }, ['den.example']), 'badCertificate');
  assert.equal(await codeFor({ cert, key }, []), 'noAllowedHosts');
  assert.equal(existsSync(file), false);
});

test('a key with a password is refused', async (t) => {
  const folder = folderFor(t);
  const den = certificate(folder, 'den', ['den.example']);
  const locked = join(folder, 'locked.key');
  writeFileSync(
    locked,
    createPrivateKey(den.key).export({
      type: 'pkcs8',
      format: 'pem',
      cipher: 'aes-256-cbc',
      passphrase: 'wombat',
    }),
  );
  const args = ['--host', PRIVATE, '--tls-cert', den.certFile, '--tls-key', locked];
  const { code, said } = await runOnce([...args, '--name', 'den.example'], join(folder, 'home'));
  assert.equal(code, 1);
  assert.match(said, /without a password/);
});
