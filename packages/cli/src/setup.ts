/**
 * KC-231. KC-291. KC-292. The parts of setting up a computer that `join` and, later, `init` share.
 *
 * Purity: I/O. Looks for programs on PATH. It starts no agent client and reads none of their files.
 * Reads: PATH from the environment it is given.
 */
import type { Store } from './config/index.ts';
import { findProgram } from './config/tool.ts';

export const SERVICE_NAME = 'koalacode';

/** Check results as in brief §12. */
export interface Step {
  step: string;
  result: 'passed' | 'failed' | 'not_run' | 'not_applicable';
  reason: string;
}

const CLIENTS = [
  { program: 'claude', name: 'Claude Code' },
  { program: 'codex', name: 'Codex' },
] as const;

export function detectClients(env: NodeJS.ProcessEnv) {
  return CLIENTS.map((c) => ({ ...c, found: findProgram(c.program, env) !== undefined }));
}

/** What `koala join` leaves to do. `koala connect` connects Claude Code and sets up Codex. */
export function remainingSteps(env: NodeJS.ProcessEnv): Step[] {
  const adapters: Step[] = detectClients(env).map(({ program, name, found }) =>
    found
      ? {
          step: `${program} adapter`,
          result: 'not_run',
          reason:
            program === 'claude'
              ? `${name} was found. Run \`koala connect claude-code\` to install the koalacode plugin in it. Nothing in it was changed.`
              : `${name} was found. Run \`koala connect codex\` to set it up for this project. Nothing in it was changed.`,
        }
      : {
          step: `${program} adapter`,
          result: 'not_applicable',
          reason: `${name} was not found on PATH.`,
        },
  );
  return [
    ...adapters,
    { step: 'koala doctor', result: 'not_run', reason: 'Run `koala doctor` to check this setup.' },
  ];
}

export function describeStore(store: Store): string[] {
  const entry = `service \`${SERVICE_NAME}\`, account ${store.account}`;
  const file = `${store.tokenFile} (mode 0600)`;
  return [
    store.keychain === null
      ? `The room token, in ${file}. This computer has no keychain tool.`
      : `The room token, in your ${store.keychain === 'keychain' ? 'macOS keychain' : 'secret service'} (${entry}). If that fails, in ${file}.`,
    `The room's name and address, in ${store.recordFile} (mode 0600).`,
  ];
}

export const bullets = (lines: readonly string[]) => lines.map((line) => `  - ${line}`).join('\n');
