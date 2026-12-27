/**
 * KC-211. koalacode's own entries in the OS keychain: macOS `security`, Linux `secret-tool`.
 *
 * Purity: I/O. Runs the keychain tool.
 * Reads: only the entry with service `koalacode` and the account it is given. Never lists entries.
 *
 * The account is a hex digest and the token has passed `isToken`, so neither can add a word or a
 * line to the command that `security -i` reads.
 */
import { findProgram, type Ran, runProgram, type System } from './tool.ts';

const SERVICE = 'koalacode';
/** `security` exits with this when there is no such item. */
const NOT_FOUND = 44;

export const isToken = (value: unknown): value is string =>
  typeof value === 'string' && /^kc_[A-Za-z0-9_-]{1,512}$/.test(value);

export type KeychainStore = 'keychain' | 'secret-service';

export interface Keychain {
  store: KeychainStore;
  /** True only when the token can be read back afterwards. */
  save: (account: string, token: string) => boolean;
  load: (
    account: string,
  ) => { ok: true; value: string } | { ok: false; code: 'tokenMissing' | 'keychainUnavailable' };
  /** True when no entry is left. */
  remove: (account: string) => boolean;
}

function found(ran: Ran, missing: boolean): ReturnType<Keychain['load']> {
  const token = ran.stdout.replace(/\n$/, '');
  if (ran.status === 0 && isToken(token)) return { ok: true, value: token };
  return { ok: false, code: missing ? 'tokenMissing' : 'keychainUnavailable' };
}

function macos(program: string, env: NodeJS.ProcessEnv, timeoutMs?: number): Keychain {
  const entry = (account: string) => ['-s', SERVICE, '-a', account];
  const load: Keychain['load'] = (account) => {
    const args = ['find-generic-password', ...entry(account), '-w'];
    const ran = runProgram(program, args, env, { timeoutMs });
    return found(ran, ran.status === NOT_FOUND);
  };
  return {
    store: 'keychain',
    load,
    save: (account, token) => {
      const line = ['add-generic-password', '-U', ...entry(account), '-w', token].join(' ');
      runProgram(program, ['-i'], env, { input: `${line}\n` });
      // The exit code of `security -i` is not relied on.
      const back = load(account);
      return back.ok && back.value === token;
    },
    remove: (account) => {
      const ran = runProgram(program, ['delete-generic-password', ...entry(account)], env);
      return ran.status === 0 || ran.status === NOT_FOUND;
    },
  };
}

function secretService(program: string, env: NodeJS.ProcessEnv, timeoutMs?: number): Keychain {
  const entry = (account: string) => ['service', SERVICE, 'account', account];
  const load: Keychain['load'] = (account) => {
    const ran = runProgram(program, ['lookup', ...entry(account)], env, { timeoutMs });
    // Exit 1 with nothing to say means no such item. A message means the service failed.
    return found(ran, ran.status === 1 && ran.stderr === '');
  };
  return {
    store: 'secret-service',
    load,
    save: (account, token) => {
      const args = ['store', `--label=${SERVICE}`, ...entry(account)];
      if (runProgram(program, args, env, { input: token }).status !== 0) return false;
      const back = load(account);
      return back.ok && back.value === token;
    },
    remove: (account) => {
      if (runProgram(program, ['clear', ...entry(account)], env).status === 0) return true;
      const back = load(account);
      return !back.ok && back.code === 'tokenMissing';
    },
  };
}

/** The keychain on this machine, or `undefined` when there is no tool for one. */
export function findKeychain({ env, platform, timeoutMs }: System): Keychain | undefined {
  const name =
    platform === 'darwin' ? 'security' : platform === 'linux' ? 'secret-tool' : undefined;
  const program = name && findProgram(name, env);
  if (!program) return undefined;
  return platform === 'darwin'
    ? macos(program, env, timeoutMs)
    : secretService(program, env, timeoutMs);
}
