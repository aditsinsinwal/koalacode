/**
 * KC-211. The stored form of a room connection, without its token.
 *
 * Purity: pure.
 * Reads: only its arguments.
 */

export type TokenStore = 'keychain' | 'secret-service' | 'file';

export interface RoomRecord {
  version: 1;
  /** The repository this belongs to. All its worktrees share it. */
  gitCommonDir: string;
  serverUrl: string;
  room: { id: string; name: string };
  member: { id: string; name: string };
  /** `null` when the token lasts until it is revoked. */
  expiresAt: string | null;
  tokenStore: TokenStore;
}

const KEYS = [
  'version',
  'gitCommonDir',
  'serverUrl',
  'room',
  'member',
  'expiresAt',
  'tokenStore',
] as const;

function object(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key))
  );
}

export const validName = (name: unknown) =>
  typeof name === 'string' && /^[^\p{C}\p{Zl}\p{Zp}]{1,120}$/u.test(name);

function named(value: unknown): value is { id: string; name: string } {
  if (!object(value, ['id', 'name'])) return false;
  const { id, name } = value;
  return typeof id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(id) && validName(name);
}

export function validServerUrl(value: unknown): boolean {
  if (typeof value !== 'string' || !/^https?:\/\/[^\s?#]+$/.test(value) || !URL.canParse(value)) {
    return false;
  }
  const url = new URL(value);
  return url.username === '' && url.password === '';
}

export const timestamp = (value: unknown) =>
  typeof value === 'string' &&
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) &&
  !Number.isNaN(Date.parse(value));

export function isRoomRecord(value: unknown): value is RoomRecord {
  return (
    object(value, KEYS) &&
    value['version'] === 1 &&
    typeof value['gitCommonDir'] === 'string' &&
    validServerUrl(value['serverUrl']) &&
    named(value['room']) &&
    named(value['member']) &&
    (value['expiresAt'] === null || timestamp(value['expiresAt'])) &&
    ['keychain', 'secret-service', 'file'].includes(value['tokenStore'] as string)
  );
}
