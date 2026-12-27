/**
 * KC-232. Check the CLI and adapter packages without starting any client.
 * Purity: I/O. Reads PATH and local package metadata. With consent, restores a workspace link.
 */
import { lstatSync, readFileSync, realpathSync, statSync, symlinkSync } from 'node:fs';
import { findPackageJSON } from 'node:module';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { Context } from '../cli.ts';
import { findProgram } from '../config/tool.ts';
import type { Check } from '../doctor.ts';
import { EXIT } from '../errors.ts';
import { detectClients } from '../setup.ts';

const cli = fileURLToPath(new URL('../../', import.meta.url));

export interface Adapter {
  name: string;
  entry: string;
  version: string;
}

function version(file: string, name: string) {
  const data = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
  const value = data['version'];
  if (
    data['name'] !== name ||
    typeof value !== 'string' ||
    !/^\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/.test(value)
  )
    return undefined;
  return value;
}

function adapter(name: string, root: string): Adapter | null | undefined {
  try {
    const id = `@koalacode/adapter-${name}`;
    const manifest = findPackageJSON(id, pathToFileURL(join(root, 'src/main.ts')));
    if (!manifest) return;
    try {
      const current = version(manifest, id);
      const entry = new URL('src/index.ts', pathToFileURL(manifest));
      if (current && statSync(entry).isFile()) return { name, entry: entry.href, version: current };
    } catch {}
    return null;
  } catch {
    return undefined;
  }
}

export function installedAdapters(root = cli): Adapter[] {
  return ['claude-code', 'codex'].flatMap((name) => adapter(name, root) ?? []);
}

async function restore(context: Context, root: string, name: string, current: string) {
  const bundle = join(root, '..', `adapter-${name}`);
  const scope = join(root, '../../node_modules/@koalacode');
  try {
    if (
      resolve(root) !== join(root, '../../packages/cli') ||
      realpathSync(scope) !== scope ||
      lstatSync(join(scope, `adapter-${name}`), { throwIfNoEntry: false }) ||
      realpathSync(join(bundle, 'src')) !== join(bundle, 'src') ||
      !lstatSync(join(bundle, 'package.json')).isFile() ||
      realpathSync(bundle) !== bundle ||
      version(join(bundle, 'package.json'), `@koalacode/adapter-${name}`) !== current ||
      !lstatSync(join(bundle, 'src/index.ts')).isFile()
    )
      return;
    const answer = await context.prompt.confirm(
      'reinstall',
      `Restore the ${name} adapter link from the local workspace?`,
    );
    if (answer.ok && answer.value) symlinkSync(bundle, join(scope, `adapter-${name}`), 'dir');
  } catch {}
}

export async function checkInstall(context: Context, root = cli): Promise<Check[]> {
  const checks: Check[] = [];
  let current: string | undefined;
  let linked = false;
  try {
    current = version(join(root, 'package.json'), 'koalacode');
    const bin = findProgram('koala', context.env);
    linked = !!bin && realpathSync(bin) === realpathSync(join(root, 'src/main.ts'));
  } catch {}
  checks.push(
    current && linked
      ? {
          step: 'koala',
          result: 'passed',
          value: current,
          message: `koala ${current} is installed.`,
        }
      : {
          step: 'koala',
          result: 'failed',
          message: current
            ? `The koala command on PATH is missing or does not point to this installation (${current}).`
            : 'The koala package version is invalid.',
          next: 'Reinstall koalacode and check PATH.',
          exit: EXIT.notSetUp,
        },
  );
  for (const client of detectClients(context.env)) {
    const name = client.program === 'claude' ? 'claude-code' : 'codex';
    const step = `${name} adapter`;
    if (name === 'codex') {
      checks.push({
        step,
        result: 'not_run',
        message: 'koalacode has no Codex adapter yet.',
        next: 'Check the release notes for Codex support.',
      });
      continue;
    }
    let found = adapter(name, root);
    if (found === undefined && !client.found) {
      checks.push({
        step,
        result: 'not_applicable',
        message: `${client.name} and its adapter were not found.`,
      });
      continue;
    }
    if (found === undefined && current && context.flags['fix']) {
      await restore(context, root, name, current);
      found = adapter(name, root);
    }
    if (!found || !current || found.version.split('.')[0] !== current.split('.')[0]) {
      checks.push({
        step,
        result: 'failed',
        message: found
          ? `The ${client.name} adapter version ${found.version} does not match koala ${current ?? '(unknown version)'}.`
          : `The ${client.name} adapter is missing or damaged.`,
        next: `Install a compatible ${client.name} adapter for this version of koala.`,
        exit: EXIT.notSetUp,
      });
    } else {
      checks.push({
        step,
        result: 'passed',
        value: found.version,
        message: `The ${client.name} adapter package is present (version ${found.version}).`,
      });
    }
  }
  return checks;
}
