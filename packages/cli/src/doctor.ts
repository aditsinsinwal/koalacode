/**
 * KC-232. KC-291. koala doctor.
 * Purity: I/O. Reads the local installation, repository, koala config and room, and asks Claude
 * Code which plugins it loads.
 */
import type { Command } from './cli.ts';
import { checkHooks } from './doctor/hooks.ts';
import { checkInstall } from './doctor/install.ts';
import { checkPlugin } from './doctor/plugin.ts';
import { checkRoom } from './doctor/room.ts';
import { checkTracked } from './doctor/tracked.ts';
import { EXIT, printable, usageError } from './errors.ts';

export interface Check {
  step: string;
  result: 'passed' | 'failed' | 'not_run' | 'not_applicable';
  message: string;
  next?: string;
  exit?: number;
  value?: string;
}

export const doctorCommand: Command = {
  name: 'doctor',
  summary: 'Check the installation, hooks, repository and room.',
  talksToRoom: true,
  flags: {
    fix: {
      type: 'boolean',
      description: 'Repair token permissions and ask before reinstalling adapters.',
    },
    reinstall: {
      type: 'boolean',
      description: 'Consent to reinstalling missing adapters with --fix.',
    },
  },
  async run(context) {
    if (context.flags['reinstall'] && !context.flags['fix'])
      return { ok: false, error: usageError('Use --reinstall with --fix.') };
    const checks = [
      ...(await checkInstall(context)),
      ...(await checkHooks(context)),
      ...checkPlugin(context),
      ...(await checkRoom(context)),
      checkTracked(context),
    ];
    const exit = checks.reduce<number>(
      (code, check) =>
        Math.max(code, check.exit ?? (check.result === 'failed' ? EXIT.refused : EXIT.ok)),
      EXIT.ok,
    );
    const text = checks
      .map(({ message, next }) =>
        next ? `${printable(message)} ${printable(next)}` : printable(message),
      )
      .join('\n');
    return { ok: true, value: { checks }, text, exit };
  },
};
