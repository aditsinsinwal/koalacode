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
 * It prefers to remove too much. Each rule reads the text twice: as the rules before it left it, and as
 * it was. So a rule never hides a secret from another one by removing its name.
 *
 * Every pattern takes linear time: a failed attempt stops after a fixed number of characters, or can't
 * start again inside the text it has already scanned. A million characters take about 0.1 to 0.2 seconds.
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

// The patterns. The name before a secret is in a group (`name`, `header` or `line`), and it stays.

/** Up to its last line, or to the end of the text when that is missing. */
const PRIVATE_KEY =
  /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----|$)/g;

/** The name and password in `scheme://name:password@host`. */
const URL_LOGIN = /(?<=:\/\/)[^\s/"@:]*:[^\s/"]*(?=@)/g;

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

const SENDGRID = 'SG\\.[\\w-]{16,}\\.[\\w-]{16,}';
const MORE_TOKENS = [
  'glpat-[\\w-]{20,}',
  '[sr]k_(?:live|test)_[A-Za-z0-9]{16,}',
  'AIza[\\w-]{35,}',
  'hf_[A-Za-z0-9]{30,}',
  'xapp-[\\w-]{10,}',
  SENDGRID,
  'inv_[\\w-]{32,}',
  'setup_[\\w-]{32,}',
];
/** Also right after the `n` of an escaped line break. The older kinds run twice, before and after the names. */
const LATER_TOKEN = new RegExp(
  `(?:(?<![A-Za-z0-9])|(?<=\\\\[nrt]))(?:${[...TOKENS, ...MORE_TOKENS].join('|')})`,
  'g',
);
/** Its dots end every other kind of token, so its start can be the end of one. */
const SENDGRID_TOKEN = new RegExp(`(?<![A-Za-z0-9])${SENDGRID}`, 'g');
const LATER_JWT = new RegExp(`${WORD_START}${JWT_TEXT}`, 'g');

const BEARER = /(?<name>\bbearer[ \t]+)[\w.~+/=-]{20,}/gi;
/** Right after the `n` of an escaped line break. */
const LATER_BEARER = /(?<name>(?<=\\[nrt])bearer[ \t]+)[\w.~+/=-]{20,}/gi;

/** `Authorization: Basic …`. Without the header name, "basic" is an ordinary word. */
const BASIC = new RegExp(
  `(?<name>authorization(?:${QUOTE})?[ \\t]*[:=][ \\t]*(?:${QUOTE})?basic[ \\t]+)[\\w+/=-]{8,}`,
  'gi',
);

/** `'Cookie: …'` and `"Cookie": "…"`, up to the closing quote. */
const QUOTED_COOKIE = `(?<open>${QUOTE})(?:set-)?cookie(?:\\k<open>[ \\t]*:[ \\t]*\\k<open>|[ \\t]*:[ \\t]*)`;

/** `Cookie: …` and `Set-Cookie: …`, up to the end of the line. */
const COOKIE_LINE = `${WORD_START}(?:set-)?cookie(?:${QUOTE})?[ \\t]*:[ \\t]*(?=\\S)`;

/** In one pattern, so that a quoted header is not read again as a line. */
const COOKIE = new RegExp(
  `(?<header>${QUOTED_COOKIE})(?:${QUOTED})*|(?<line>${COOKIE_LINE})[^\\r\\n]+`,
  'gi',
);

/** `Set-Cookie": …` at the end of a quoted header, which hides it from the pattern above. */
const LATER_COOKIE = new RegExp(
  `(?<line>(?<!["'\`])${WORD_START}(?:set-)?cookie${QUOTE}[ \\t]*:[ \\t]*(?=\\S))[^\\r\\n]+`,
  'gi',
);

/**
 * `--password …` and `--password=…`. After a space, a word that starts with `-` is an option, and a lone
 * `=` or `:` is not the value.
 */
const OPTION = new RegExp(
  `(?<name>${OPTION_NAME}(?:=|[ \\t]+(?!-|[=:](?:\\s|$))))(?:(?<quote>(?<open>${QUOTE}))(?:${QUOTED})+|${UNQUOTED}+)`,
  'gi',
);

/** `"--password", "…"` in a list of arguments. */
const LISTED_OPTION = new RegExp(
  `(?<name>${OPTION_NAME}${QUOTE}[ \\t]*,\\s*(?<open>${QUOTE}))(?!-)(?:${QUOTED})+`,
  'gi',
);

/** `password="…"` and `"DB_PASSWORD": "…"`, of any length. */
const QUOTED_PASSWORD = new RegExp(
  `(?<name>passw(?:or)?d(?:${QUOTE})?[ \\t]*[:=][ \\t]*(?<open>${QUOTE}))(?:${QUOTED})+`,
  'gi',
);

/** `password=…` without spaces or quotes. A second `=` makes it a comparison in code. */
const PASSWORD = new RegExp(`(?<name>passw(?:or)?d(?:${QUOTE})?=)(?!=)${UNQUOTED}{4,}`, 'gi');

/** `password=…`, `"apiKey": "…"`, `AWS_SECRET_ACCESS_KEY: …`. */
const NAMED_VALUE =
  /(?<name>(?:password|passwd|secret|token|api[_-]?key)[\w-]{0,20}(?:\\?["'`])?\s{0,8}[=:]\s{0,8}(?:\\?["'`])?)(?<value>[^\s"'`]{12,})/gi;

/**
 * In this order. A new rule goes at the end, so that the ones above it work as before. The order of the last
 * three changes no secret that is removed, only how markers join.
 */
const RULES = [
  PRIVATE_KEY,
  URL_LOGIN,
  KNOWN_TOKEN,
  JWT,
  BEARER,
  NAMED_VALUE,
  LATER_TOKEN,
  LATER_JWT,
  BASIC,
  COOKIE,
  OPTION,
  LISTED_OPTION,
  QUOTED_PASSWORD,
  PASSWORD,
  LATER_BEARER,
  LATER_COOKIE,
  SENDGRID_TOKEN,
];

/** Longer than the part of any name that can be inside a value without quotes. */
const LONGEST_NAME = 40;

/** Part of a text, up to but not including `to`. */
type Span = { from: number; to: number };

/** Never throws. A text too large for the patterns, over some millions of characters, goes whole. */
export function redact(text: string): string {
  try {
    return removeSecrets(text);
  } catch {
    return MARK;
  }
}

function removeSecrets(text: string): string {
  // First, each rule reads what the rules before it left.
  let removed: Span[] = [];
  for (const rule of RULES) {
    const now = replaceSpans(text, removed, () => MARK);
    const found = [...now.matchAll(rule)].map(secretIn).filter(({ from, to }) => from < to);
    removed = addFound(removed, found);
  }
  // Then each rule reads the text as it was, and finds the secrets whose name was removed above.
  const { secrets, names } = findAll(text);
  // Only a letter or digit that is still there, and not in a name, makes one of them count. So a text
  // from which everything was removed above stays readable.
  const blank = ({ from, to }: Span) => ' '.repeat(to - from);
  const rest = replaceSpans(text, join([...removed, ...names]), blank);
  const missed = secrets.filter(({ from, to }) => /[\p{L}\p{N}]/u.test(rest.slice(from, to)));
  return replaceSpans(text, join(removed, missed), () => MARK);
}

/** Where the secret is in a match. Empty when it is none. */
function secretIn(match: RegExpExecArray): Span {
  const { name, header, line, quote, value } = match.groups ?? {};
  const from = match.index + (name ?? header ?? line ?? '').length + (quote ?? '').length;
  const to = match.index + match[0].length;
  if (value === undefined) return { from, to };
  // Words and plain numbers stay. Checked here, because in the pattern it would be slow.
  if (!/[a-z]/i.test(value) || !/\d/.test(value)) return { from, to: from };
  // Backslashes at the end belong to the quote after them. The lookbehind keeps this linear.
  return { from, to: to - (/(?<!\\)\\+$/.exec(value)?.[0].length ?? 0) };
}

/** What each rule finds in the text, also when a value holds the name of the next one. */
function findAll(text: string): { secrets: Span[]; names: Span[] } {
  const secrets: Span[] = [];
  const names: Span[] = [];
  for (const each of RULES) {
    // A copy, because its position must not stay when a pattern throws.
    const rule = new RegExp(each);
    for (let match = rule.exec(text); match !== null; match = rule.exec(text)) {
      const secret = secretIn(match);
      secrets.push(secret);
      names.push({ from: match.index, to: secret.from });
      // Look for the next name inside this value. One without quotes ends where the values inside it
      // end, so only a name at its end matters. Starting further back would take quadratic time.
      const { name, open } = match.groups ?? {};
      if (name === undefined) continue;
      const near = open === undefined ? rule.lastIndex - LONGEST_NAME : 0;
      rule.lastIndex = Math.max(secret.from, near);
    }
  }
  return { secrets, names };
}

/** Adds spans of the text in which each span of `removed` is a marker. Both are in order. */
function addFound(removed: Span[], found: Span[]): Span[] {
  const result: Span[] = [];
  let next = 0;
  let shift = 0;
  /** Passes the markers that start before `end`, and returns where that is in the original text. */
  const pass = (end: number, keep: boolean): number => {
    for (let span = removed[next]; span && span.from - shift < end; span = removed[++next]) {
      if (keep) result.push(span);
      shift += span.to - span.from - MARK.length;
    }
    return end + shift;
  };
  for (const { from, to } of found) result.push({ from: pass(from, true), to: pass(to, false) });
  pass(Number.POSITIVE_INFINITY, true);
  return result;
}

/** All spans in order. Those that overlap become one, and so do those that touch one of `more`. */
function join(spans: Span[], more: Span[] = []): Span[] {
  const touching = new Set(more);
  const result: Span[] = [];
  for (const span of [...spans, ...more].sort((a, b) => a.from - b.from)) {
    const last = result.at(-1);
    const touches = last !== undefined && (touching.has(last) || touching.has(span));
    if (last === undefined || span.from > last.to || (span.from === last.to && !touches)) {
      result.push(span);
      continue;
    }
    const both = { from: last.from, to: Math.max(last.to, span.to) };
    result[result.length - 1] = both;
  }
  return result;
}

/** The spans are in order and don't overlap. */
function replaceSpans(text: string, spans: Span[], put: (span: Span) => string): string {
  let result = '';
  let end = 0;
  for (const span of spans) {
    result += text.slice(end, span.from) + put(span);
    end = span.to;
  }
  return result + text.slice(end);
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
