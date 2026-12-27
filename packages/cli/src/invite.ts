/**
 * KC-231. Reads an invite link: `<server-url>/join#<code>` (api-v1, `POST /v1/join`).
 *
 * Purity: pure.
 * Reads: only its argument.
 */

export interface InviteLink {
  serverUrl: string;
  /** A secret. Never shown or logged. */
  code: string;
}

/** The code is made of `A-Z a-z 0-9 _ - . ~`, up to 256 of them. */
const SHAPE = /^([^#]+)\/join#([A-Za-z0-9_.~-]{1,256})$/;
const LOOPBACK = /^(localhost|\[::1\]|127\.\d+\.\d+\.\d+)$/;

/** `undefined` for anything else. Nothing is trimmed or repaired. */
export function parseInvite(link: string): InviteLink | undefined {
  const [, base = '', code = ''] = SHAPE.exec(link) ?? [];
  const serverUrl = parseServerUrl(base);
  return serverUrl ? { serverUrl, code } : undefined;
}

export function parseServerUrl(base: string): string | undefined {
  if (!/^https?:\/\/[^\s\\?#@]+$/.test(base) || !URL.canParse(base)) return undefined;
  const url = new URL(base);
  const safe = url.protocol === 'https:' || LOOPBACK.test(url.hostname);
  if (!safe || url.username !== '' || url.password !== '') return undefined;
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}
