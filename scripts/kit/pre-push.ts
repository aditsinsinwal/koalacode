/**
 * KC-001. Git pre-push hook body. Exits 1 to stop the push.
 *
 * Purity: I/O shell around guard.ts. Reads stdin and local git state. No network.
 */
import { readFileSync } from 'node:fs';
import { git } from './git.ts';
import { checkPushedRefs, parsePrePush } from './guard.ts';

const verdict = checkPushedRefs(
  parsePrePush(readFileSync(0, 'utf8')),
  (remoteSha, localSha) =>
    git(['merge-base', '--is-ancestor', remoteSha, localSha], process.cwd()) !== undefined,
);
if (!verdict.ok) {
  process.stderr.write(`koalacode guard: ${verdict.reason} [${verdict.code}]\n`);
  process.exit(1);
}
