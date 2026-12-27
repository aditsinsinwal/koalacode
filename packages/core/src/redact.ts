/**
 * KC-101. Removes the common forms of credentials. Used before every write (D-103).
 *
 * Purity: pure.
 * Reads: only its arguments.
 *
 * It knows tokens by their first characters, private keys, sign-ins in URLs and headers, cookies, and
 * values next to a name such as `password`. It can't know a secret with no telling name or shape: a
 * password in a sentence, a token of a kind not listed here, or one that is split or encoded.
 *
 * It prefers to remove too much. Every pattern takes linear time: a failed attempt stops after a
 * fixed number of characters, or can't start again inside the text it has already scanned.
 */
const MARK = '[redacted]';

// Parts of the patterns below

/** A quote, also as it looks inside a JSON string, or inside JSON in a JSON string. */
const QUOTE = '\\\\{0,3}["\'`]';

/**
 * One character or escape inside the quote called `open`. A run of these ends at the closing quote or
 * the end of the line, and reads in one way only, so it never has to go back.
 */
const QUOTED = '(?!\\k<open>)(?:\\\\{3}[^\\r\\n]|\\\\(?!\\\\{2})[^\\r\\n]|[^\\\\\\r\\n])';

/** One character of a value without quotes. It stops before a quote, also an escaped one. */
const UNQUOTED = '(?:[^\\s"\'`\\\\]|\\\\(?!["\'`]))';

/** Not inside a longer word. The `n` of an escaped line break is not part of the word after it. */
const WORD_START = '(?:(?<![\\w-])|(?<=\\\\[nrt]))';

const OPTION_NAME = `${WORD_START}--(?:(?:access|auth|client)-)?(?:password|passwd|token|secret|api[_-]key)`;

// The patterns

/** Up to its last line, or to the end of the text when that is missing. */
const PRIVATE_KEY =
  /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----|$)/g;

/** The name and password in `scheme://name:password@host`. */
const URL_LOGIN = /(?<=:\/\/)[^\s/"@:]*:[^\s/"]*@/g;

/** Credentials that their first characters give away. */
const TOKENS = [
  'sk-(?:ant|proj|svcacct|admin)-[\\w-]{16,}',
  'sk-[A-Za-z0-9]{20,}',
  'gh[pousr]_\\w{20,}',
  'github_pat_\\w{20,}',
  'npm_[A-Za-z0-9]{30,}',
  '(?:AKIA|ASIA)[A-Z0-9]{16,}',
  'xox[a-z]-[\\w-]{10,}',
  'kc_[\\w-]{32,}',
];
const KNOWN_TOKEN = new RegExp(`(?<![A-Za-z0-9])(?:${TOKENS.join('|')})`, 'g');

const JWT_TEXT = 'eyJ[\\w-]{10,}\\.[\\w-]*(?:\\.[\\w-]+){0,3}';
/** The lookbehind lets it start only once in a run of these characters. */
const JWT = new RegExp(`(?<![\\w-])${JWT_TEXT}`, 'g');

const MORE_TOKENS = [
  'glpat-[\\w-]{20,}',
  '[sr]k_(?:live|test)_[A-Za-z0-9]{16,}',
  'AIza[\\w-]{35,}',
  'hf_[A-Za-z0-9]{30,}',
  'xapp-[\\w-]{10,}',
  'SG\\.[\\w-]{16,}\\.[\\w-]{16,}',
  'inv_[\\w-]{32,}',
  'setup_[\\w-]{32,}',
];
/** Also right after the `n` of an escaped line break. The older kinds run twice, before and after the names. */
const LATER_TOKEN = new RegExp(
  `(?:(?<![A-Za-z0-9])|(?<=\\\\[nrt]))(?:${[...TOKENS, ...MORE_TOKENS].join('|')})`,
  'g',
);
const LATER_JWT = new RegExp(`${WORD_START}${JWT_TEXT}`, 'g');

const BEARER = /(\bbearer[ \t]+)[\w.~+/=-]{20,}/gi;

/** `Authorization: Basic …`. Without the header name, "basic" is an ordinary word. */
const BASIC = new RegExp(
  `(authorization(?:${QUOTE})?[ \\t]*[:=][ \\t]*(?:${QUOTE})?basic[ \\t]+)[\\w+/=-]{8,}`,
  'gi',
);

/** `'Cookie: …'` and `"Cookie": "…"`, up to the closing quote. */
const QUOTED_COOKIE = `(?<open>${QUOTE})(?:set-)?cookie(?:\\k<open>[ \\t]*:[ \\t]*\\k<open>|[ \\t]*:[ \\t]*)`;

/** `Cookie: …` and `Set-Cookie: …`, up to the end of the line. */
const COOKIE_LINE = `${WORD_START}(?:set-)?cookie(?:${QUOTE})?[ \\t]*:[ \\t]*(?=\\S)`;

/** In one pattern, so that a quoted header is not read again as a line. */
const COOKIE = new RegExp(
  `(?<quoted>${QUOTED_COOKIE})(?<value>(?:${QUOTED})*)|(?<line>${COOKIE_LINE})[^\\r\\n]+`,
  'gi',
);

/**
 * `--password …` and `--password=…`. After a space, a word that starts with `-` is an option, and a lone
 * `=` or `:` is not the value.
 */
const OPTION = new RegExp(
  `(${OPTION_NAME}(?:=|[ \\t]+(?!-|[=:](?:\\s|$))))(?:(?<open>${QUOTE})(?:${QUOTED})+|${UNQUOTED}+)`,
  'gi',
);

/** `"--password", "…"` in a list of arguments. */
const LISTED_OPTION = new RegExp(
  `(${OPTION_NAME}${QUOTE}[ \\t]*,\\s*(?<open>${QUOTE}))(?!-)(?:${QUOTED})+`,
  'gi',
);

/** `password="…"` and `"DB_PASSWORD": "…"`, of any length. */
const QUOTED_PASSWORD = new RegExp(
  `(passw(?:or)?d(?:${QUOTE})?[ \\t]*[:=][ \\t]*(?<open>${QUOTE}))(?:${QUOTED})+`,
  'gi',
);

/** `password=…` without spaces or quotes. A second `=` makes it a comparison in code. */
const PASSWORD = new RegExp(`(passw(?:or)?d(?:${QUOTE})?=)(?!=)${UNQUOTED}{4,}`, 'gi');

/** `password=…`, `"apiKey": "…"`, `AWS_SECRET_ACCESS_KEY: …`. */
const NAMED_VALUE =
  /((?:password|passwd|secret|token|api[_-]?key)[\w-]{0,20}(?:\\?["'`])?\s{0,8}[=:]\s{0,8}(?:\\?["'`])?)([^\s"'`]{12,})/gi;

/** Never throws. A text too large for the patterns, over some millions of characters, goes whole. */
export function redact(text: string): string {
  try {
    return removeSecrets(text);
  } catch {
    return MARK;
  }
}

function removeSecrets(text: string): string {
  // A rule can take the name that a rule after it needs. So a new rule goes below the ones that exist.
  return text
    .replace(PRIVATE_KEY, MARK)
    .replace(URL_LOGIN, `${MARK}@`)
    .replace(KNOWN_TOKEN, MARK)
    .replace(JWT, MARK)
    .replace(BEARER, `$1${MARK}`)
    .replace(NAMED_VALUE, redactNamed)
    .replace(LATER_TOKEN, MARK)
    .replace(LATER_JWT, MARK)
    .replace(BASIC, `$1${MARK}`)
    .replace(COOKIE, (all, ...rest) => {
      const { quoted, value, line } = rest.at(-1) as Record<string, string | undefined>;
      // A quoted header with nothing in it stays.
      return value === '' ? all : `${quoted ?? line}${MARK}`;
    })
    .replace(OPTION, `$1$<open>${MARK}`)
    .replace(LISTED_OPTION, `$1${MARK}`)
    .replace(QUOTED_PASSWORD, `$1${MARK}`)
    .replace(PASSWORD, `$1${MARK}`);
}

function redactNamed(all: string, name: string, value: string): string {
  // Words and plain numbers stay. Checked here, because in the pattern it would be slow.
  if (!/[a-z]/i.test(value) || !/\d/.test(value)) return all;
  // Backslashes at the end belong to the quote after them. The lookbehind keeps this linear.
  const ending = /(?<!\\)\\+$/.exec(value)?.[0] ?? '';
  return name + MARK + ending;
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
