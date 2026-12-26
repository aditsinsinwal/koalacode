/**
 * KC-101. Removes everything shaped like a credential. Used before every write (D-103).
 *
 * Purity: pure.
 * Reads: only its arguments.
 *
 * It prefers to remove too much. Every pattern takes linear time: a failed attempt stops after a
 * fixed number of characters, or can't start again inside the text it has already scanned.
 */
const MARK = '[redacted]';

/** Up to its last line, or to the end of the text when that is missing. */
const PRIVATE_KEY =
  /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----|$)/g;

/** The name and password in `scheme://name:password@host`. */
const URL_LOGIN = /(?<=:\/\/)[^\s/"@:]*:[^\s/"]*@/g;

/** Credentials that their first characters give away. */
const KNOWN_TOKEN = new RegExp(
  `(?<![A-Za-z0-9])(?:${[
    'sk-(?:ant|proj|svcacct|admin)-[\\w-]{16,}',
    'sk-[A-Za-z0-9]{20,}',
    'gh[pousr]_\\w{20,}',
    'github_pat_\\w{20,}',
    'npm_[A-Za-z0-9]{30,}',
    '(?:AKIA|ASIA)[A-Z0-9]{16,}',
    'xox[a-z]-[\\w-]{10,}',
    'kc_[\\w-]{32,}',
  ].join('|')})`,
  'g',
);

/** The lookbehind lets it start only once in a run of these characters. */
const JWT = /(?<![\w-])eyJ[\w-]{10,}\.[\w-]*(?:\.[\w-]+){0,3}/g;

const BEARER = /(\bbearer[ \t]+)[\w.~+/=-]{20,}/gi;

/** `password=…`, `"apiKey": "…"`, `AWS_SECRET_ACCESS_KEY: …`. */
const NAMED_VALUE =
  /((?:password|passwd|secret|token|api[_-]?key)[\w-]{0,20}(?:\\?["'`])?\s{0,8}[=:]\s{0,8}(?:\\?["'`])?)([^\s"'`]{12,})/gi;

export function redact(text: string): string {
  return text
    .replace(PRIVATE_KEY, MARK)
    .replace(URL_LOGIN, `${MARK}@`)
    .replace(KNOWN_TOKEN, MARK)
    .replace(JWT, MARK)
    .replace(BEARER, `$1${MARK}`)
    .replace(NAMED_VALUE, (all, name: string, value: string) =>
      // Words and plain numbers stay. Checked here, because in the pattern it would be slow.
      /[a-z]/i.test(value) && /\d/.test(value) ? name + MARK : all,
    );
}

/**
 * A copy of a JSON value with every string redacted. Keys stay. An object that JSON can't hold or
 * that can't be read becomes `undefined`, so that `canonicalJson` refuses it and nothing leaks.
 */
export function redactValue<T>(value: T): T {
  // A list of work instead of recursion, so that deep values and cycles are safe.
  const copies = new Map<object, object | undefined>();
  const waiting: { entries: [string, unknown][]; to: object }[] = [];
  const copy = (item: unknown): unknown => {
    if (typeof item === 'string') return redact(item);
    if (typeof item !== 'object' || item === null) return item;
    if (!copies.has(item)) {
      const work = startCopy(item);
      copies.set(item, work?.to);
      if (work !== undefined) waiting.push(work);
    }
    return copies.get(item);
  };
  const result = copy(value);
  for (let next = waiting.pop(); next !== undefined; next = waiting.pop()) {
    for (const [key, item] of next.entries) {
      // Plain assignment to `__proto__` would change the prototype.
      Object.defineProperty(next.to, key, {
        value: copy(item),
        configurable: true,
        enumerable: true,
        writable: true,
      });
    }
  }
  return result as T;
}

function startCopy(from: object): { entries: [string, unknown][]; to: object } | undefined {
  try {
    if (Array.isArray(from)) {
      const to: unknown[] = [];
      to.length = from.length;
      return { entries: Object.entries(from), to };
    }
    const prototype: unknown = Object.getPrototypeOf(from);
    if (prototype !== Object.prototype && prototype !== null) return undefined;
    return { entries: Object.entries(from), to: {} };
  } catch {
    return undefined;
  }
}
