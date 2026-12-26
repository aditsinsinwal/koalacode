/**
 * KC-101. Canonical JSON (RFC 8785): the same value always gives the same text.
 *
 * Purity: pure.
 * Reads: only its arguments.
 */
import { type Checked, entryIn, fieldIn, guarded, type Path, refuse } from './refusal.ts';

/** Arrays and objects inside each other, the outermost included. */
const MAX_LEVELS = 64;

const HALF_CHARACTER = /\p{Cs}/u;

/** Refuses what JSON can't hold, instead of leaving it out or converting it. */
export function canonicalJson(value: unknown): Checked<string> {
  return guarded(() => write(value, '', 1));
}

function write(value: unknown, path: Path, level: number): Checked<string> {
  if (value === null || typeof value === 'boolean') return { ok: true, value: String(value) };
  if (typeof value === 'string') {
    if (HALF_CHARACTER.test(value)) return refuse(path, 'bad-format');
    return { ok: true, value: JSON.stringify(value) };
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return refuse(path, 'wrong-type');
    return { ok: true, value: JSON.stringify(value) };
  }
  if (typeof value !== 'object') return refuse(path, 'wrong-type');
  if (level > MAX_LEVELS) return refuse(null, 'too-large');
  return Array.isArray(value) ? writeArray(value, path, level) : writeObject(value, path, level);
}

function writeArray(array: readonly unknown[], path: Path, level: number): Checked<string> {
  const parts: string[] = [];
  // Not `map`, which would skip holes.
  for (let index = 0; index < array.length; index += 1) {
    const part = write(array[index], entryIn(path, index), level + 1);
    if (!part.ok) return part;
    parts.push(part.value);
  }
  return { ok: true, value: `[${parts.join(',')}]` };
}

function writeObject(object: object, path: Path, level: number): Checked<string> {
  const prototype: unknown = Object.getPrototypeOf(object);
  if (prototype !== Object.prototype && prototype !== null) return refuse(path, 'wrong-type');
  const values = new Map<string, unknown>(Object.entries(object));
  const parts: string[] = [];
  // The default sort compares UTF-16 units, as the RFC asks.
  for (const key of [...values.keys()].sort()) {
    const inside = fieldIn(path, key);
    if (HALF_CHARACTER.test(key)) return refuse(inside, 'bad-format');
    const part = write(values.get(key), inside, level + 1);
    if (!part.ok) return part;
    parts.push(`${JSON.stringify(key)}:${part.value}`);
  }
  return { ok: true, value: `{${parts.join(',')}}` };
}
