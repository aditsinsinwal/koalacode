/**
 * KC-211. Which room a repository belongs to, and the token for it.
 *
 * Purity: I/O. Runs local git and the OS keychain tool. No network.
 * Reads: the git common dir of the folder it is given, and koalacode's own files and keychain
 * entries.
 *
 * Nothing here returns or logs the text of a failed tool or file, so no error can carry a token.
 */
import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import {
  type ConfigDirs,
  locateConfig,
  readPrivateFile,
  removeFile,
  writePrivateFile,
} from './files.ts';
import { findKeychain, isToken } from './keychain.ts';
import { isRoomRecord, type RoomRecord, type TokenStore } from './record.ts';
import { findProgram, runProgram, type System } from './tool.ts';

export type { TokenStore } from './record.ts';
export type { System } from './tool.ts';

export interface Connection {
  serverUrl: string;
  token: string;
  room: { id: string; name: string };
  member: { id: string; name: string };
  expiresAt: string | null;
}

export type ConfigCode =
  | 'gitUnavailable'
  | 'notARepository'
  | 'configDirUnusable'
  | 'configInRepository'
  | 'notConnected'
  | 'configInvalid'
  | 'tokenMissing'
  | 'tokenFileExposed'
  | 'keychainUnavailable'
  | 'tokenStoreFailed'
  | 'invalidInput';

export type ConfigResult<T> = { ok: true; value: T } | { ok: false; code: ConfigCode };

const fail = (code: ConfigCode) => ({ ok: false, code }) as const;
const thisSystem = (): System => ({ env: process.env, platform: process.platform });

interface Place {
  dirs: ConfigDirs;
  commonDir: string;
  /** Names this repository's files and keychain entry. */
  account: string;
  record: string;
  tokenFile: string;
}

function commonDirectory(cwd: string, system: System): ConfigResult<string> {
  const { env, timeoutMs } = system;
  const git = findProgram('git', env);
  if (!git) return fail('gitUnavailable');
  const args = ['rev-parse', '--path-format=absolute', '--git-common-dir'];
  const ran = runProgram(git, args, env, { cwd, timeoutMs });
  if (ran.status !== 0) return fail('notARepository');
  return { ok: true, value: realpathSync(ran.stdout.replace(/\n$/, '')) };
}

function locate(cwd: string, system: System): ConfigResult<Place> {
  // First, so that a config directory inside a repository is refused before anything else.
  const config = locateConfig(system.env);
  if (!config.ok) return config;
  const commonDir = commonDirectory(cwd, system);
  if (!commonDir.ok) return commonDir;
  const account = createHash('sha256').update(commonDir.value).digest('hex');
  return {
    ok: true,
    value: {
      dirs: config.value,
      commonDir: commonDir.value,
      account,
      record: join(config.value.rooms, `${account}.json`),
      tokenFile: join(config.value.tokens, account),
    },
  };
}

/** `undefined` when the text is not a record for this repository. */
function parseRecord(text: string, commonDir: string): RoomRecord | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return isRoomRecord(value) && value.gitCommonDir === commonDir ? value : undefined;
  } catch {
    return undefined;
  }
}

function loadToken(place: Place, store: TokenStore, system: System): ConfigResult<string> {
  if (store === 'file') {
    const file = readPrivateFile(place.tokenFile);
    if (file.state === 'missing') return fail('tokenMissing');
    if (file.state === 'unsafe') return fail('tokenFileExposed');
    const token = file.text.replace(/\n$/, '');
    return isToken(token) ? { ok: true, value: token } : fail('configInvalid');
  }
  const keychain = findKeychain(system);
  if (keychain?.store !== store) return fail('keychainUnavailable');
  return keychain.load(place.account);
}

export function loadRoom(
  cwd: string,
  system: System,
): ConfigResult<{ record: RoomRecord; place: Place }> {
  try {
    const place = locate(cwd, system);
    if (!place.ok) return place;
    const file = readPrivateFile(place.value.record);
    if (file.state === 'missing') return fail('notConnected');
    const record =
      file.state === 'read' ? parseRecord(file.text, place.value.commonDir) : undefined;
    if (!record) return fail('configInvalid');
    return { ok: true, value: { record, place: place.value } };
  } catch {
    return fail('configDirUnusable');
  }
}

export function loadConnection(
  cwd: string,
  system: System = thisSystem(),
): ConfigResult<Connection & { tokenStore: TokenStore }> {
  try {
    const saved = loadRoom(cwd, system);
    if (!saved.ok) return saved;
    const { place, record } = saved.value;
    const token = loadToken(place, record.tokenStore, system);
    if (!token.ok) return token;
    const { serverUrl, room, member, expiresAt, tokenStore } = record;
    return {
      ok: true,
      value: { serverUrl, token: token.value, room, member, expiresAt, tokenStore },
    };
  } catch {
    return fail('configDirUnusable');
  }
}

export interface Store {
  /** `null` when this computer has no keychain tool, so the token goes in `tokenFile`. */
  keychain: 'keychain' | 'secret-service' | null;
  /** The keychain account for this repository. */
  account: string;
  recordFile: string;
  tokenFile: string;
}

/**
 * Where a connection for this folder would be saved. It fails if the config directory cannot be
 * written, so that nobody uses up a single-use code first.
 */
export function prepareConnection(cwd: string, system: System = thisSystem()): ConfigResult<Store> {
  try {
    const place = locate(cwd, system);
    if (!place.ok) return place;
    const { dirs, account, record, tokenFile } = place.value;
    for (const file of [record, tokenFile]) {
      writePrivateFile(dirs, `${file}.probe`, '');
      removeFile(`${file}.probe`);
    }
    const keychain = findKeychain(system)?.store ?? null;
    return { ok: true, value: { keychain, account, recordFile: record, tokenFile } };
  } catch {
    return fail('configDirUnusable');
  }
}

/** The result says where the token went, so the person can be told when it is a file. */
export function saveConnection(
  cwd: string,
  connection: Connection,
  system: System = thisSystem(),
): ConfigResult<{ tokenStore: TokenStore }> {
  try {
    const place = locate(cwd, system);
    if (!place.ok) return place;
    const { dirs, commonDir, account, tokenFile } = place.value;
    const { token, room, member } = connection;
    const record: RoomRecord = {
      version: 1,
      gitCommonDir: commonDir,
      serverUrl: connection.serverUrl,
      room: { id: room.id, name: room.name },
      member: { id: member.id, name: member.name },
      expiresAt: connection.expiresAt,
      tokenStore: 'file',
    };
    if (!isToken(token) || !isRoomRecord(record)) return fail('invalidInput');

    const keychain = findKeychain(system);
    if (keychain?.save(account, token)) record.tokenStore = keychain.store;
    // Do not leave an older or half-written entry behind when the file is used.
    else keychain?.remove(account);

    if (record.tokenStore === 'file') writePrivateFile(dirs, tokenFile, `${token}\n`);
    else removeFile(tokenFile);
    writePrivateFile(dirs, place.value.record, `${JSON.stringify(record, null, 2)}\n`);
    return { ok: true, value: { tokenStore: record.tokenStore } };
  } catch {
    return fail('tokenStoreFailed');
  }
}

/** Removes the token first. If that fails, the record stays so that it can be tried again. */
export function removeConnection(
  cwd: string,
  system: System = thisSystem(),
): ConfigResult<{ removed: boolean }> {
  try {
    const place = locate(cwd, system);
    if (!place.ok) return place;
    const { account, commonDir, tokenFile } = place.value;
    const file = readPrivateFile(place.value.record);
    if (file.state === 'missing') {
      const keychain = findKeychain(system);
      const orphan = keychain?.load(account);
      if (orphan?.ok && !keychain?.remove(account)) return fail('tokenStoreFailed');
      if (!orphan?.ok && readPrivateFile(tokenFile).state === 'missing')
        return { ok: true, value: { removed: false } };
      removeFile(tokenFile);
      return { ok: true, value: { removed: true } };
    }
    const record = file.state === 'read' ? parseRecord(file.text, commonDir) : undefined;
    const keychain = findKeychain(system);
    if (record && record.tokenStore !== 'file') {
      if (keychain?.store !== record.tokenStore || !keychain.remove(account)) {
        return fail('tokenStoreFailed');
      }
    } else if (!record) {
      // The record cannot say where the token is, so try everywhere.
      keychain?.remove(account);
    }
    removeFile(tokenFile);
    removeFile(place.value.record);
    return { ok: true, value: { removed: true } };
  } catch {
    return fail('tokenStoreFailed');
  }
}
