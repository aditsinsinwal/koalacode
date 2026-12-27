/**
 * KC-220. What one hook process leaves for the next.
 *
 * Purity: I/O. Reads and writes only under the folder it is given.
 * Reads: its own files.
 *
 * Hooks run at the same time, so there is no shared document to update: each fact has its own file,
 * written whole and renamed into place. It holds no token, prompt or tool text.
 */
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** A safe file name for any text. */
export const fileName = (text: string) => createHash('sha256').update(text).digest('hex');

export interface Store {
  read(...path: string[]): Record<string, unknown> | undefined;
  write(value: object, ...path: string[]): void;
  remove(...path: string[]): void;
  list(folder: string): string[];
}

export function openStore(root: string): Store {
  const at = (path: string[]) => join(root, ...path);
  return {
    read: (...path) => {
      try {
        const value: unknown = JSON.parse(readFileSync(at(path), 'utf8'));
        return typeof value === 'object' && value !== null
          ? (value as Record<string, unknown>)
          : undefined;
      } catch {
        return undefined;
      }
    },
    write: (value, ...path) => {
      const file = at(path);
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      const temporary = `${file}.${randomUUID()}.tmp`;
      writeFileSync(temporary, JSON.stringify(value), { mode: 0o600, flag: 'wx' });
      renameSync(temporary, file);
    },
    remove: (...path) => rmSync(at(path), { force: true }),
    list: (folder) => {
      try {
        return readdirSync(at([folder])).filter((name) => !name.endsWith('.tmp'));
      } catch {
        return [];
      }
    },
  };
}
