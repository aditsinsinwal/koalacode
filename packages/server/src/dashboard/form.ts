/**
 * KC-130. What a browser sends: the fields of a form, and the dashboard's cookie (D-124, 6 and 7).
 *
 * Reads: the request it is given.
 */
import type { IncomingMessage } from 'node:http';

import { readBytes } from '../http.ts';
import { refuseInput } from '../refusal.ts';

const FORM_BYTES = 4096;
const FORM_TYPE = /^application\/x-www-form-urlencoded\s*(?:;\s*charset="?utf-8"?\s*)?$/i;

/** Exactly these fields, each once. A refusal never repeats what was sent. */
export async function readForm<Name extends string>(
  request: IncomingMessage,
  names: readonly Name[],
): Promise<Record<Name, string>> {
  const type = request.headers['content-type'];
  if (!type) return refuseInput('Content-Type', 'missing');
  if (!FORM_TYPE.test(type)) return refuseInput('Content-Type', 'not-allowed');
  const text = (await readBytes(request, FORM_BYTES)).toString('latin1');

  const given = new Map<Name, string>();
  for (const pair of text === '' ? [] : text.split('&')) {
    const [sent = '', ...value] = pair.split('=');
    const name = names.find((each) => each === decoded(sent)) ?? refuseInput(null, 'unknown-field');
    if (given.has(name)) refuseInput(name, 'not-allowed');
    given.set(name, decoded(value.join('=')));
  }
  const fields = names.map((name) => [name, given.get(name) ?? refuseInput(name, 'missing')]);
  return Object.fromEntries(fields) as Record<Name, string>;
}

/** Stricter than `URLSearchParams`, which lets half an escape and broken UTF-8 through. */
function decoded(text: string): string {
  // Browsers escape everything else.
  if (/[^\x21-\x7e]/.test(text)) return refuseInput(null, 'bad-format');
  try {
    return decodeURIComponent(text.replaceAll('+', ' '));
  } catch {
    return refuseInput(null, 'bad-format');
  }
}

const COOKIE = 'koala_dashboard';

/** The secret in the cookie, or `null`. Two of them count as none, because one may be planted. */
export function readCookie({ headers }: IncomingMessage): string | null {
  const values = (headers.cookie ?? '')
    .split(';')
    .map((pair) => pair.trim())
    .filter((pair) => pair === COOKIE || pair.startsWith(`${COOKIE}=`))
    .map((pair) => pair.slice(COOKIE.length + 1));
  const [value = ''] = values;
  return values.length === 1 && /^[\w-]{43}$/.test(value) ? value : null;
}

/** `null` clears it. Only HTTPS gets `Secure`: over HTTP, some browsers would not keep the cookie. */
export function cookieHeader(secret: string | null, scheme: 'http' | 'https'): string {
  const parts = [`${COOKIE}=${secret ?? ''}`, 'HttpOnly', 'SameSite=Strict', 'Path=/dashboard'];
  if (scheme === 'https') parts.push('Secure');
  if (secret === null) parts.push('Max-Age=0');
  return parts.join('; ');
}
