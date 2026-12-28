/**
 * KC-111. KC-127. KC-128. Pure. Addresses and names: which are this machine, which belong together, which are expected.
 *
 * Reads: only its arguments.
 */
import { BlockList, isIP } from 'node:net';

const LOOPBACK = new BlockList();
LOOPBACK.addSubnet('127.0.0.0', 8);
LOOPBACK.addAddress('::1', 'ipv6');

/**
 * Whether an address, in whatever way it is written, or `localhost` is this computer. No other name is,
 * such as `127.0.0.1.evil.example`, and no address with a zone.
 */
export function isLoopback(address: string): boolean {
  if (address.toLowerCase() === 'localhost') return true;
  const version = isIP(address);
  if (version === 0 || address.includes('%')) return false;
  return LOOPBACK.check(address, version === 6 ? 'ipv6' : 'ipv4');
}

/** What requests are counted by: an IPv4 address, or the first half of an IPv6 one, as Node writes it. */
export function addressKey(address: string): string {
  const plain = address.replace(/^::ffff:(?=\d+\.)/i, '');
  if (!plain.includes(':')) return plain;
  const [head = '', tail = ''] = plain.split('::');
  const groups = (text: string) => (text === '' ? [] : text.split(':'));
  const [first, last] = [groups(head), groups(tail)];
  const zeros = Math.max(0, 8 - first.length - last.length);
  return [...first, ...Array<string>(zeros).fill('0'), ...last].slice(0, 4).join(':');
}

/** A host as a browser writes it in a URL, or `null` when it can't be in one. */
export function urlHost(host: string): string | null {
  try {
    const bare = host.includes(':') && !host.startsWith('[');
    return new URL(`http://${bare ? `[${host}]` : host}`).hostname;
  } catch {
    return null;
  }
}

const EVERY_ADDRESS: readonly (string | null)[] = [null, '0.0.0.0', '[::]', '[::ffff:0:0]'];

/** Whether listening on this host means listening on many addresses, so it is no name to expect. */
export const isEveryAddress = (host: string): boolean => EVERY_ADDRESS.includes(urlHost(host));

/** The names that a `Host` header may have. */
export function expectedNames(host: string, allowed: readonly string[]): ReadonlySet<string> {
  const own = isEveryAddress(host) ? [] : [host];
  const names = ['127.0.0.1', 'localhost', '::1', ...own, ...allowed].map(urlHost);
  return new Set(names.filter((name) => name !== null));
}

/**
 * Whether a request was sent to an expected name, and not by a web page from elsewhere. `scheme` is
 * the one that the request came with.
 */
export function isExpected(
  names: ReadonlySet<string>,
  { host = '', origin }: { host?: string | undefined; origin?: string | undefined },
  scheme: 'http' | 'https' = 'http',
): boolean {
  const name = /^(\[[\da-f:.]+\]|[\w.-]+)(?::\d+)?$/i.exec(host)?.[1];
  if (name === undefined || !names.has(name.toLowerCase())) return false;
  return origin === undefined || origin.toLowerCase() === `${scheme}://${host.toLowerCase()}`;
}
