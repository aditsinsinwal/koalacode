/**
 * KC-250. Values that one step keeps for later ones, and checks of fields in an answer.
 *
 * Purity: pure. Never throws.
 * Reads: only its arguments.
 */
import type { Json } from './scenario.ts';

/** `{{name}}`, where a name may hold a colon, as `{{member:ana}}` does. */
const PLACEHOLDER = /\{\{([A-Za-z][A-Za-z0-9_:-]*)\}\}/g;

/** The names that a value refers to, in order, each once. */
export function placeholders(value: unknown): string[] {
  const found = new Set<string>();
  const visit = (v: unknown): void => {
    if (typeof v === 'string')
      for (const [, name] of v.matchAll(PLACEHOLDER)) found.add(name ?? '');
    else if (Array.isArray(v)) v.forEach(visit);
    else if (typeof v === 'object' && v !== null) Object.values(v).forEach(visit);
  };
  visit(value);
  return [...found];
}

/** A copy of `value` with every placeholder filled in, or the first name that has no value. */
export function fill<T>(
  value: T,
  saved: Readonly<Record<string, string>>,
): { ok: true; value: T } | { ok: false; missing: string } {
  const missing = placeholders(value).find((name) => !Object.hasOwn(saved, name));
  if (missing !== undefined) return { ok: false, missing };
  const visit = (v: unknown): unknown => {
    if (typeof v === 'string')
      return v.replace(PLACEHOLDER, (_, name: string) => saved[name] ?? '');
    if (Array.isArray(v)) return v.map(visit);
    if (typeof v === 'object' && v !== null) {
      return Object.fromEntries(Object.entries(v).map(([key, item]) => [key, visit(item)]));
    }
    return v;
  };
  return { ok: true, value: visit(value) as T };
}

/** The value at a JSON pointer (RFC 6901), or `undefined` when there is none. */
export function at(value: unknown, pointer: string): unknown {
  if (pointer === '') return value;
  if (!pointer.startsWith('/')) return undefined;
  let here: unknown = value;
  for (const raw of pointer.slice(1).split('/')) {
    const key = raw.replaceAll('~1', '/').replaceAll('~0', '~');
    if (Array.isArray(here)) {
      if (!/^(0|[1-9][0-9]*)$/.test(key)) return undefined;
      here = here[Number(key)];
    } else if (typeof here === 'object' && here !== null && Object.hasOwn(here, key)) {
      here = (here as Record<string, unknown>)[key];
    } else return undefined;
  }
  return here;
}

/** Deep equality of JSON values. Keys in any order. */
export function same(a: unknown, b: Json): boolean {
  if (b === null || typeof b !== 'object') return a === b;
  if (Array.isArray(b)) {
    return Array.isArray(a) && a.length === b.length && b.every((item, i) => same(a[i], item));
  }
  if (typeof a !== 'object' || a === null || Array.isArray(a)) return false;
  const keys = Object.keys(b);
  return (
    Object.keys(a).length === keys.length &&
    keys.every(
      (key) => Object.hasOwn(a, key) && same((a as Record<string, unknown>)[key], b[key] as Json),
    )
  );
}
