/**
 * KC-101. Shared by the validation, redaction and hash chain tests.
 *
 * Fake secrets are assembled from parts, because the repository scan exempts no file.
 */
import type { InputProblem } from '../src/index.ts';

export const refused = (field: string | null, problem: InputProblem) => ({
  ok: false,
  code: 'invalidInput',
  params: { field, problem },
});

type Tree = Record<string, unknown>;
export const isTree = (value: unknown): value is Tree =>
  typeof value === 'object' && value !== null;

export interface Node {
  /** As in `field`: `events[0].data.callId`. Empty for the root. */
  path: string;
  value: unknown;
}

/** The value and everything inside it, outermost first. */
export function nodes(value: unknown, path = ''): Node[] {
  if (!isTree(value)) return [{ path, value }];
  const inside = Object.entries(value).flatMap(([key, child]) =>
    nodes(child, Array.isArray(value) ? `${path}[${key}]` : path === '' ? key : `${path}.${key}`),
  );
  return [{ path, value }, ...inside];
}

function parentOf(root: unknown, path: string): [Tree, string] {
  const keys = path.match(/[^.[\]]+/g) ?? [];
  const last = keys.pop();
  let parent = root;
  for (const key of keys) parent = isTree(parent) ? parent[key] : undefined;
  if (last === undefined || !isTree(parent)) throw new Error(`the test has no ${path}`);
  return [parent, last];
}

/** A copy of `root` with one field set. */
export function withField(root: unknown, path: string, value: unknown): unknown {
  const copy = structuredClone(root);
  const [parent, key] = parentOf(copy, path);
  parent[key] = value;
  return copy;
}

/** A copy of `root` without one field. */
export function withoutField(root: unknown, path: string): unknown {
  const copy = structuredClone(root);
  const [parent, key] = parentOf(copy, path);
  delete parent[key];
  return copy;
}

/** Makes any later write to `value` throw. */
export function deepFreeze<T>(value: T): T {
  for (const node of nodes(value)) if (isTree(node.value)) Object.freeze(node.value);
  return value;
}

/** `length` characters with letters and digits. */
const filler = (length: number) => 'a1B2c3D4e5F6g7H8'.repeat(20).slice(0, length);
const pem = (kind: string) => `-----${'BEGIN'} ${kind}${'PRIVATE'} KEY-----`;

export const pemBody = `${filler(64)}\n${filler(40)}`;
export const pemCut = (kind = '') => `${pem(kind)}\n${pemBody}`;
export const pemBlock = (kind = '') => `${pemCut(kind)}\n${pem(kind).replace('BEGIN', 'END')}`;
export const roomToken = (length = 43) => `${'kc'}_${filler(length)}`;
export const jwt = [`${'ey'}J${filler(20)}`, `${'ey'}J${filler(40)}`, filler(43)].join('.');

/** Each is one whole secret, replaced by `[redacted]` and nothing else. */
export const SECRETS: Record<string, string> = {
  'Anthropic key': `${'sk'}-${'ant'}-api03-${filler(80)}`,
  'OpenAI project key': `${'sk'}-proj-${filler(60)}`,
  'OpenAI key': `${'sk'}-${filler(48)}`,
  ...Object.fromEntries(
    ['p', 'o', 'u', 's', 'r'].map((type) => [`GitHub gh${type}`, `gh${type}_${filler(36)}`]),
  ),
  'GitHub fine-grained token': `${'github'}_pat_${filler(22)}_${filler(59)}`,
  'npm token': `${'npm'}_${filler(36)}`,
  'AWS key id': `${'AK'}IA${filler(16).toUpperCase()}`,
  'AWS temporary key id': `${'AS'}IA${filler(16).toUpperCase()}`,
  'Slack bot token': `${'xox'}b-${'1234567890'}-${filler(24)}`,
  'Slack user token': `${'xox'}p-${'1234567890'}-${filler(24)}`,
  'Slack app token': `${'xa'}pp-1-${filler(24)}`,
  'shortest Slack app token': `${'xa'}pp-${filler(10)}`,
  'GitLab token': `${'gl'}pat-${filler(9)}_-${filler(9)}`,
  ...Object.fromEntries(
    ['sk_live', 'sk_test', 'rk_live', 'rk_test'].map((kind) => [
      `Stripe ${kind}`,
      `${kind}_${filler(16)}`,
    ]),
  ),
  'Google key': `${'AI'}za${filler(33)}_-`,
  'Hugging Face token': `${'h'}f_${filler(30)}`,
  'SendGrid key': `${'S'}G.${filler(20)}_-.${filler(41)}-_`,
  'shortest SendGrid key': `${'S'}G.${filler(16)}.${filler(16)}`,
  JWT: jwt,
  'room token': roomToken(),
  'shortest room token': roomToken(32),
  'private key': pemBlock(),
  'RSA private key': pemBlock('RSA '),
  'OpenSSH private key': pemBlock('OPENSSH '),
  'private key that is cut off': pemCut('EC '),
};

/** Letters in both cases and digits, as a synthetic token has. */
export const mixed = (length: number) => 'a1B2c3D4'.repeat(20).slice(0, length);

/** Known token prefixes, each with the length of what follows. */
export const PREFIXES: [string, number][] = [
  ['glpat-', 20],
  ['sk_live_', 16],
  ['sk_test_', 16],
  ['rk_live_', 16],
  ['rk_test_', 16],
  ['AIza', 35],
  ['hf_', 30],
  ['xapp-', 10],
];
