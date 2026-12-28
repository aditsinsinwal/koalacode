/**
 * Issue #60. I/O. Reads the room connection and git markers under one lookup deadline.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { type Deps, findRoot } from '@koalacode/adapter-shared';
import { loadConnection } from 'koalacode/config';

export function roomLookup(now = Date.now, load = loadConnection): Deps['connect'] {
  const lookupEnd = now() + 2000;
  return async (root) => {
    const loaded = load(root, {
      env: process.env,
      platform: process.platform,
      get timeoutMs() {
        return Math.max(1, lookupEnd - now());
      },
    });
    if (loaded.ok) {
      const { serverUrl, token } = loaded.value;
      return { ok: true, value: { serverUrl, token } };
    }
    const outside = loaded.code === 'notARepository' && !existsSync(join(findRoot(root), '.git'));
    return { ok: false, code: outside ? 'notConnected' : loaded.code };
  };
}
