/**
 * KC-225. Builds each hook entry into one JavaScript file, so Node loads one file and no type
 * stripper (issue #63, point 2).
 *
 * Purity: I/O. Reads the hook sources and the workspace's `package.json` files. Writes nothing.
 * Reads: files under `packages/`, found from this file's own folder.
 *
 * Types are removed with Node's own `stripTypeScriptTypes`. Every koalacode module is inlined in a
 * function scope of its own, in the order ESM would evaluate it. `node:` modules stay imports. The
 * output depends only on the sources, so building twice gives the same bytes.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { join, posix, sep } from 'node:path';

export interface HookBundle {
  /** Repository-relative, with `/`. */
  entry: string;
  output: string;
}

export const HOOK_BUNDLES: readonly HookBundle[] = [
  {
    entry: 'packages/adapter-claude-code/src/main.ts',
    output: 'packages/adapter-claude-code/plugin/hooks/koala-hook.mjs',
  },
  {
    entry: 'packages/adapter-codex/src/main.ts',
    output: 'packages/adapter-codex/bin/koalacode-codex-hook.mjs',
  },
];

export const REPO_ROOT = join(import.meta.dirname, '..', '..', '..');
export const BUILD_COMMAND = 'npm run build:hooks -w @koalacode/adapter-shared';

/** Names the bundle gives its own variables. No source may use them. */
const RESERVED = '__kc_';

export class BundleError extends Error {}

interface Specifier {
  imported: string;
  local: string;
}

type Statement =
  | { kind: 'import'; spec: string; names: Specifier[] }
  | { kind: 'importAll'; spec: string; local: string }
  | { kind: 'importBare'; spec: string }
  | { kind: 'exportFrom'; spec: string; names: Specifier[] }
  | { kind: 'exportAll'; spec: string }
  | { kind: 'exportList'; names: Specifier[] }
  | { kind: 'exportDecl'; name: string };

interface Module {
  file: string;
  /** The text with types removed and its import and export statements replaced. */
  parts: (string | Statement)[];
  deps: string[];
  /** Exported name to the expression that gives it, once known. */
  exports: Map<string, string>;
  variable: string;
}

const posixPath = (path: string) => path.split(sep).join('/');

function workspace(
  root: string,
): Map<string, { folder: string; exports: Record<string, unknown> }> {
  const packages = new Map<string, { folder: string; exports: Record<string, unknown> }>();
  for (const name of readdirSync(join(root, 'packages')).sort()) {
    let manifest: { name?: unknown; exports?: unknown };
    try {
      manifest = JSON.parse(readFileSync(join(root, 'packages', name, 'package.json'), 'utf8'));
    } catch {
      continue;
    }
    if (typeof manifest.name !== 'string') continue;
    const exports =
      typeof manifest.exports === 'string'
        ? { '.': manifest.exports }
        : ((manifest.exports ?? {}) as Record<string, unknown>);
    packages.set(manifest.name, { folder: `packages/${name}`, exports });
  }
  return packages;
}

/** A repository-relative path, or a `node:` specifier as it is. */
function resolveSpec(spec: string, from: string, packages: ReturnType<typeof workspace>): string {
  if (spec.startsWith('node:')) return spec;
  if (spec.startsWith('./') || spec.startsWith('../')) {
    const target = posix.normalize(posix.join(posix.dirname(from), spec));
    if (!target.endsWith('.ts')) throw new BundleError(`${from}: import ${spec} needs .ts`);
    return target;
  }
  for (const [name, { folder, exports }] of packages) {
    if (spec !== name && !spec.startsWith(`${name}/`)) continue;
    const key = spec === name ? '.' : `.${spec.slice(name.length)}`;
    const target = exports[key];
    if (typeof target !== 'string') throw new BundleError(`${from}: ${spec} is not exported`);
    return posix.normalize(posix.join(folder, target));
  }
  throw new BundleError(`${from}: ${spec} is not a koalacode or node: module`);
}

/**
 * Types removed. A line the stripper changed loses the spaces it left at its end, but keeps the
 * line's own, which may be part of a string. A line with nothing left but types goes: it cannot be
 * inside a string. Lines it did not change stay as they are.
 */
function strip(file: string, source: string): string {
  let stripped: string;
  try {
    stripped = stripTypeScriptTypes(source, { mode: 'strip' });
  } catch (error) {
    throw new BundleError(`${file}: ${(error as Error).message}`);
  }
  const before = source.split('\n');
  const after = stripped.split('\n');
  if (before.length !== after.length) throw new BundleError(`${file}: stripping moved lines`);
  const kept: string[] = [];
  after.forEach((line, index) => {
    if (line === before[index]) {
      kept.push(line);
      return;
    }
    const trimmed = line.trimEnd();
    const own = /\s*$/.exec(before[index] ?? '')?.[0] ?? '';
    if (trimmed !== '') kept.push(trimmed + own);
  });
  let text = kept.join('\n');
  if (text.startsWith('#!')) text = text.slice(text.indexOf('\n') + 1);
  return text;
}

/** Words after which a `/` starts a regular expression, not a division. */
const BEFORE_REGEX = new Set([
  'return',
  'typeof',
  'instanceof',
  'case',
  'do',
  'else',
  'in',
  'of',
  'new',
  'delete',
  'void',
  'throw',
  'yield',
  'await',
]);

/**
 * The text with comments, strings, template text and regular expressions blanked, keeping every
 * index and line break. What is left is code, so a statement can be told from text that only looks
 * like one. The braces of a template's `${…}` stay, so brackets still balance.
 */
function codeOnly(file: string, text: string): string {
  const out = text.split('');
  const n = text.length;
  const blank = (at: number) => {
    if (out[at] !== '\n') out[at] = ' ';
  };
  /** For each open `${`, the brace depth that its `}` closes. */
  const substitutions: number[] = [];
  let braces = 0;
  let previous = '';
  let i = 0;
  const unterminated = (what: string): never => {
    const line = text.slice(0, i).split('\n').length;
    throw new BundleError(`${file}:${line}: cannot read ${what}`);
  };
  /** From inside a template's text to its end, or to the next `${`. */
  const template = () => {
    while (i < n) {
      const c = text[i];
      if (c === '\\') {
        blank(i);
        blank(i + 1);
        i += 2;
      } else if (c === '`') {
        blank(i);
        i += 1;
        previous = ')';
        return;
      } else if (c === '$' && text[i + 1] === '{') {
        blank(i);
        i += 2;
        substitutions.push(braces);
        braces += 1;
        previous = '{';
        return;
      } else {
        blank(i);
        i += 1;
      }
    }
    unterminated('a template literal');
  };
  while (i < n) {
    const c = text[i] ?? '';
    const next = text[i + 1];
    if (c === '/' && next === '/') {
      while (i < n && text[i] !== '\n') blank(i++);
    } else if (c === '/' && next === '*') {
      const end = text.indexOf('*/', i + 2);
      if (end < 0) unterminated('a comment');
      while (i < end + 2) blank(i++);
    } else if (c === "'" || c === '"') {
      blank(i++);
      while (i < n && text[i] !== c) {
        if (text[i] === '\n') unterminated('a string');
        if (text[i] === '\\') blank(i++);
        blank(i++);
      }
      if (i >= n) unterminated('a string');
      blank(i++);
      previous = ')';
    } else if (c === '`') {
      blank(i++);
      template();
    } else if (
      c === '/' &&
      (previous === '' || /[(,=:[!&|?{};+\-*%<>~^]/.test(previous) || BEFORE_REGEX.has(previous))
    ) {
      blank(i++);
      let inClass = false;
      while (i < n && (text[i] !== '/' || inClass)) {
        if (text[i] === '\n') unterminated('a regular expression');
        if (text[i] === '\\') blank(i++);
        else if (text[i] === '[') inClass = true;
        else if (text[i] === ']') inClass = false;
        blank(i++);
      }
      if (i >= n) unterminated('a regular expression');
      blank(i++);
      previous = ')';
    } else if (/[\w$]/.test(c)) {
      const word = /[\w$]+/y;
      word.lastIndex = i;
      previous = word.exec(text)?.[0] ?? c;
      i += previous.length;
    } else {
      if (c === '{') braces += 1;
      if (c === '}') {
        braces -= 1;
        if (substitutions.at(-1) === braces) {
          substitutions.pop();
          i += 1;
          template();
          continue;
        }
      }
      if (!/\s/.test(c)) previous = c;
      i += 1;
    }
  }
  if (substitutions.length > 0) unterminated('a template literal');
  return out.join('');
}

/** The bracket depth before each index of code-only text. */
function depths(code: string): Int32Array {
  const depth = new Int32Array(code.length + 1);
  let level = 0;
  for (let i = 0; i < code.length; i += 1) {
    depth[i] = level;
    const c = code[i];
    if (c === '{' || c === '(' || c === '[') level += 1;
    if (c === '}' || c === ')' || c === ']') level -= 1;
  }
  depth[code.length] = level;
  return depth;
}

const escapeName = (name: string) => name.replaceAll('$', '\\$');

/**
 * The bundle copies each export once, after the module has run. That is the same as ESM only for
 * a binding that never changes, so every exported name must be an import, a `const`, or a
 * function or class that nothing assigns to. Anything else is refused, never guessed.
 */
function checkExported(file: string, code: string, parts: (string | Statement)[]) {
  const depth = depths(code);
  const imported = new Set<string>();
  const exported = new Set<string>();
  for (const part of parts) {
    if (typeof part === 'string') continue;
    if (part.kind === 'import') for (const n of part.names) imported.add(n.local);
    if (part.kind === 'importAll') imported.add(part.local);
    if (part.kind === 'exportDecl') exported.add(part.name);
    if (part.kind === 'exportList') for (const n of part.names) exported.add(n.imported);
  }
  for (const name of exported) {
    if (imported.has(name)) continue;
    const kinds = [
      ...code.matchAll(
        new RegExp(
          `(?<![\\w$.])(const|let|var|class|function)\\s*\\*?\\s*${escapeName(name)}(?![\\w$])`,
          'g',
        ),
      ),
    ]
      .filter((m) => depth[m.index] === 0)
      .map((m) => m[1]);
    if (kinds.length !== 1)
      throw new BundleError(`${file}: cannot find the one declaration of exported ${name}`);
    if (kinds[0] === 'const') continue;
    if (kinds[0] !== 'function' && kinds[0] !== 'class')
      throw new BundleError(`${file}: exported ${name} is not const, so it could change`);
    const assigned = new RegExp(
      `(?<![\\w$.])(?<!\\b(?:const|let|var)\\s+)${escapeName(name)}\\s*(?:=(?![=>])|(?:[-+*/%&|^]|\\*\\*|<<|>>>?|&&|\\|\\||\\?\\?)=|\\+\\+|--)|(?:\\+\\+|--)\\s*${escapeName(name)}(?![\\w$])`,
    );
    if (assigned.test(code))
      throw new BundleError(`${file}: exported ${name} is assigned to, so it could change`);
  }
}

/** `export const a = 1, b = 2` would lose `b`. Its statement must end before any top-level comma. */
function checkOneDeclarator(file: string, code: string, at: number) {
  let level = 0;
  for (let i = at; i < code.length; i += 1) {
    const c = code[i];
    if (c === '{' || c === '(' || c === '[') level += 1;
    if (c === '}' || c === ')' || c === ']') level -= 1;
    if (level === 0 && c === ';') return;
    if (level === 0 && c === ',')
      throw new BundleError(`${file}: an exported const declares more than one name`);
    if (level < 0) break;
  }
  throw new BundleError(`${file}: an exported const does not end with ;`);
}

function names(file: string, list: string): Specifier[] {
  return list
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const match = /^([\w$]+)(?:\s+as\s+([\w$]+))?$/.exec(part);
      if (!match?.[1]) throw new BundleError(`${file}: cannot read specifier "${part}"`);
      return { imported: match[1], local: match[2] ?? match[1] };
    });
}

type Reader = (m: RegExpExecArray, file: string) => Statement;

/** Each statement form this bundler understands, tried in order at the start of a line. */
const FORMS: [RegExp, Reader][] = [
  [
    /import\s*\{([^}]*)\}\s*from\s*'([^']+)';/y,
    (m, file) => ({ kind: 'import', spec: m[2] ?? '', names: names(file, m[1] ?? '') }),
  ],
  [
    /import\s*\*\s*as\s+([\w$]+)\s+from\s*'([^']+)';/y,
    (m) => ({ kind: 'importAll', spec: m[2] ?? '', local: m[1] ?? '' }),
  ],
  [/import\s*'([^']+)';/y, (m) => ({ kind: 'importBare', spec: m[1] ?? '' })],
  [
    /export\s*\{([^}]*)\}\s*from\s*'([^']+)';/y,
    (m, file) => ({ kind: 'exportFrom', spec: m[2] ?? '', names: names(file, m[1] ?? '') }),
  ],
  [/export\s*\*\s*from\s*'([^']+)';/y, (m) => ({ kind: 'exportAll', spec: m[1] ?? '' })],
  [/export\s*\{([^}]*)\};/y, (m, file) => ({ kind: 'exportList', names: names(file, m[1] ?? '') })],
  // Only `export ` goes. The declaration stays. `export let` is refused: its value could change.
  [
    /export\s+(?=(?:async\s+)?function\s*\*?\s*([\w$]+)|class\s+([\w$]+)|const\s+([\w$]+)\s*=)/y,
    (m) => ({ kind: 'exportDecl', name: m[1] ?? m[2] ?? m[3] ?? '' }),
  ],
];

/**
 * Splits the text into code and the import and export statements that start a line. Only code
 * counts: an `import` in a comment or a string is text. An `import` or `export` anywhere else in
 * the code is refused.
 */
function scan(file: string, text: string, code: string): (string | Statement)[] {
  const parts: (string | Statement)[] = [];
  let done = 0;
  for (const start of code.matchAll(/(?<![\w$.])(?:import|export)(?![\w$])/g)) {
    const at = start.index;
    if (at < done || /^import\s*[(]/.test(code.slice(at, at + 20))) continue;
    const line = text.slice(0, at).split('\n').length;
    const form =
      (at === 0 || text[at - 1] === '\n') &&
      FORMS.find(([pattern]) => {
        pattern.lastIndex = at;
        return pattern.test(text);
      });
    if (!form) throw new BundleError(`${file}:${line}: unsupported import or export`);
    const [pattern, read] = form;
    pattern.lastIndex = at;
    const match = pattern.exec(text);
    if (!match) throw new BundleError(`${file}: could not read a statement`);
    const statement = read(match, file);
    if (statement.kind === 'exportDecl' && /^export\s+const\b/.test(match.input.slice(at, at + 20)))
      checkOneDeclarator(file, code, at);
    parts.push(text.slice(done, at), statement);
    done = pattern.lastIndex;
  }
  parts.push(text.slice(done));
  const result = parts.filter((part) => part !== '');
  checkExported(file, code, result);
  return result;
}

function load(file: string, root: string, packages: ReturnType<typeof workspace>): Module {
  const text = strip(file, readFileSync(join(root, file), 'utf8'));
  if (text.includes(RESERVED)) throw new BundleError(`${file}: uses the reserved ${RESERVED}`);
  if (/\bimport\.meta\b/.test(text)) throw new BundleError(`${file}: uses import.meta`);
  for (const [, spec] of text.matchAll(/\bimport\s*\(\s*([^)]*)\)/g)) {
    if (!/^'node:[\w/]+'$/.test(spec?.trim() ?? ''))
      throw new BundleError(`${file}: dynamic import of ${spec} is not a node: module`);
  }
  const parts = scan(file, text, codeOnly(file, text)).map((part) =>
    typeof part === 'string' || !('spec' in part)
      ? part
      : { ...part, spec: resolveSpec(part.spec, file, packages) },
  );
  const deps: string[] = [];
  for (const part of parts) {
    if (typeof part !== 'string' && 'spec' in part && !deps.includes(part.spec))
      deps.push(part.spec);
  }
  return { file, parts, deps, exports: new Map(), variable: '' };
}

const nodeVariable = (spec: string) => `${RESERVED}${spec.replace(/[^\w]/g, '_')}`;

function exportsOf(module: Module, modules: Map<string, Module>) {
  const add = (name: string, expression: string) => {
    if (module.exports.has(name)) throw new BundleError(`${module.file}: exports ${name} twice`);
    module.exports.set(name, expression);
  };
  const target = (spec: string) => {
    const found = modules.get(spec);
    if (!found) throw new BundleError(`${module.file}: re-exports from ${spec}`);
    return found;
  };
  const stars: Module[] = [];
  for (const part of module.parts) {
    if (typeof part === 'string') continue;
    if (part.kind === 'exportDecl') add(part.name, part.name);
    if (part.kind === 'exportList') for (const n of part.names) add(n.local, n.imported);
    if (part.kind === 'exportFrom') {
      const from = target(part.spec);
      for (const n of part.names) {
        if (!from.exports.has(n.imported))
          throw new BundleError(`${module.file}: ${part.spec} has no export ${n.imported}`);
        add(n.local, `${from.variable}.${n.imported}`);
      }
    }
    if (part.kind === 'exportAll') stars.push(target(part.spec));
  }
  // As in ESM: a local name wins, and a name two stars give differently is left out.
  const starred = new Map<string, string>();
  const ambiguous = new Set<string>();
  for (const from of stars) {
    for (const [name, expression] of from.exports) {
      if (module.exports.has(name)) continue;
      const value = expression.startsWith(RESERVED) ? expression : `${from.variable}.${name}`;
      const seen = starred.get(name);
      if (seen !== undefined && seen !== value) ambiguous.add(name);
      else starred.set(name, value);
    }
  }
  for (const [name, value] of starred) if (!ambiguous.has(name)) add(name, value);
}

function render(module: Module, modules: Map<string, Module>): string {
  let out = '';
  for (const part of module.parts) {
    if (typeof part === 'string') {
      out += part;
      continue;
    }
    if (part.kind === 'exportDecl') continue;
    if (part.kind === 'exportFrom' || part.kind === 'exportAll' || part.kind === 'exportList') {
      out += '/* export */';
      continue;
    }
    if (part.kind === 'importBare') {
      out += '/* import */';
      continue;
    }
    const source = part.spec.startsWith('node:')
      ? nodeVariable(part.spec)
      : (modules.get(part.spec)?.variable ?? '');
    if (part.kind === 'importAll') {
      out += `const ${part.local} = ${source};`;
      continue;
    }
    if (!part.spec.startsWith('node:')) {
      const from = modules.get(part.spec);
      for (const n of part.names) {
        if (!from?.exports.has(n.imported))
          throw new BundleError(`${module.file}: ${part.spec} has no export ${n.imported}`);
      }
    }
    const list = part.names
      .map((n) => (n.imported === n.local ? n.local : `${n.imported}: ${n.local}`))
      .join(', ');
    out += `const { ${list} } = ${source};`;
  }
  return out;
}

/** The generated file for one entry, from the sources under `root`. */
export function buildHook(entry: string, root: string = REPO_ROOT): string {
  return bundle(entry, root, false);
}

/**
 * The same, for a module whose exports stay exports. Only the tests use it, to run the adapters'
 * own tests against inlined code. Nothing of it is committed.
 */
export function buildLibrary(entry: string, root: string = REPO_ROOT): string {
  return bundle(entry, root, true);
}

function bundle(entry: string, root: string, library: boolean): string {
  const packages = workspace(root);
  const modules = new Map<string, Module>();
  const order: Module[] = [];
  const nodeSpecs = new Set<string>();
  const visiting = new Set<string>();
  const visit = (file: string) => {
    if (file.startsWith('node:')) {
      nodeSpecs.add(file);
      return;
    }
    if (modules.has(file)) return;
    if (visiting.has(file)) throw new BundleError(`${file}: import cycle`);
    visiting.add(file);
    const module = load(file, root, packages);
    for (const dep of module.deps) visit(dep);
    visiting.delete(file);
    module.variable = `${RESERVED}m${order.length}`;
    modules.set(file, module);
    order.push(module);
  };
  visit(entry);
  for (const module of order) exportsOf(module, modules);
  const main = order.at(-1);
  if (!main || (!library && main.exports.size > 0))
    throw new BundleError(`${entry}: a hook entry exports nothing`);
  const lines = [
    '#!/usr/bin/env node',
    `// Generated from ${entry} by \`${BUILD_COMMAND}\`. Do not edit.`,
    '// The TypeScript sources are the source of truth. A test fails when this file is stale.',
    ...[...nodeSpecs].sort().map((spec) => `import * as ${nodeVariable(spec)} from '${spec}';`),
  ];
  for (const module of library ? order : order.slice(0, -1)) {
    const exported = [...module.exports]
      .map(([name, expression]) => {
        return expression === name ? `  ${name},` : `  ${name}: ${expression},`;
      })
      .join('\n');
    lines.push(
      '',
      `// ${module.file}`,
      `const ${module.variable} = (() => {`,
      render(module, modules).trim(),
      `return {\n${exported}\n};`,
      '})();',
    );
  }
  if (library) {
    lines.push(
      '',
      ...[...main.exports.keys()].map((name) => `export const ${name} = ${main.variable}.${name};`),
      '',
    );
  } else {
    lines.push('', `// ${main.file}`, render(main, modules).trim(), '');
  }
  const text = lines.join('\n');
  for (const absolute of [root, posixPath(root)]) {
    if (absolute.length > 1 && text.includes(absolute))
      throw new BundleError(`${entry}: the output names a local path`);
  }
  return text;
}

/** Each generated file that does not match a fresh build, by its repository path. */
export function staleHooks(
  root: string = REPO_ROOT,
  bundles: readonly HookBundle[] = HOOK_BUNDLES,
): string[] {
  return bundles
    .filter(({ entry, output }) => {
      let committed: string;
      try {
        committed = readFileSync(join(root, output), 'utf8');
      } catch {
        return true;
      }
      return committed !== buildHook(entry, root);
    })
    .map(({ output }) => output);
}
