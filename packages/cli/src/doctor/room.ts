/**
 * KC-232. Token permissions, room health and failure policy.
 * Purity: I/O. Reads only koala's room record, file token and room API.
 */
import {
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
} from 'node:fs';
import type { Context } from '../cli.ts';
import { createClient } from '../client/index.ts';
import { loadRoom } from '../config/index.ts';
import { isToken } from '../config/keychain.ts';
import type { Check } from '../doctor.ts';
import { EXIT, localError, roomError } from '../errors.ts';

function tokenFile(path: string, fix: boolean): { check: Check; token?: string } {
  const step = 'permissions';
  const unsafe: Check = {
    step,
    result: 'failed',
    message: 'The room token file is missing or unsafe.',
    next: 'Revoke the token and join again.',
    exit: EXIT.notSetUp,
  };
  try {
    const file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = fstatSync(file);
      if (!stat.isFile() || stat.uid !== process.getuid?.() || stat.nlink !== 1)
        return { check: unsafe };
      const exposed = (stat.mode & 0o077) !== 0;
      if (exposed && !fix)
        return {
          check: {
            ...unsafe,
            message: 'Other users have access to the token file.',
            next: 'Run `koala doctor --fix` and rotate the token.',
          },
        };
      const token = readFileSync(file, 'utf8').replace(/\n$/, '');
      if (!isToken(token)) return { check: unsafe };
      if (exposed) fchmodSync(file, 0o600);
      return {
        token,
        check: {
          step,
          result: 'passed',
          message: exposed
            ? 'Token permissions were repaired to 0600.'
            : 'Only the owner can access the token file.',
          ...(exposed ? { next: 'Rotate the previously exposed token.' } : {}),
        },
      };
    } finally {
      closeSync(file);
    }
  } catch {
    return { check: unsafe };
  }
}

export async function checkRoom({ cwd, env, session, flags }: Context): Promise<Check[]> {
  const saved = loadRoom(cwd, { env, platform: process.platform });
  const skipped: Check = {
    step: 'failMode',
    result: 'not_run',
    message: 'Room failMode was not checked because the health check did not pass.',
    next: 'Check the room status with the owner.',
  };
  if (!saved.ok) {
    const { message, next, exit } = localError(saved.code);
    return [
      { step: 'permissions', result: 'not_run', message, next, exit },
      {
        step: 'health',
        result: 'not_run',
        message: 'There is no usable room address.',
        next: 'Join a room first.',
      },
      skipped,
    ];
  }
  const { record, place } = saved.value;
  const checks: Check[] = [];
  let token: string | undefined;
  if (record.tokenStore === 'file') {
    try {
      if (![place.dirs.base, place.dirs.tokens].every((dir) => lstatSync(dir).isDirectory()))
        throw new Error();
      const file = tokenFile(place.tokenFile, flags['fix'] === true);
      checks.push(file.check);
      token = file.token;
    } catch {
      checks.push({
        step: 'permissions',
        result: 'failed',
        message: 'The token folder is missing or unsafe.',
        next: 'Join again using a private config folder.',
        exit: EXIT.notSetUp,
      });
    }
  } else
    checks.push({
      step: 'permissions',
      result: 'not_applicable',
      message: 'This room uses the keychain instead of a token file.',
    });

  const options = {
    serverUrl: record.serverUrl,
    client: 'cli' as const,
    sessionId: session?.kind === 'agent' ? session.sessionId : undefined,
    timeoutMs: 800,
  };
  const health = await createClient({ ...options, token: '' }).call('GET /v1/health');
  const step = 'health';
  if (
    !health.ok ||
    health.value.status !== 'ok' ||
    typeof health.value.apiVersion !== 'string' ||
    !/^\d+\.\d+$/.test(health.value.apiVersion) ||
    typeof health.value.roomReady !== 'boolean'
  ) {
    return [
      ...checks,
      {
        step,
        result: 'failed',
        message: 'The room server did not return a valid health response within 800 ms.',
        next: 'Check the server address and network connection.',
        exit: EXIT.unreachable,
      },
      skipped,
    ];
  }
  const { apiVersion, roomReady } = health.value;
  if (!apiVersion.startsWith('1.'))
    return [
      ...checks,
      {
        step,
        result: 'failed',
        message: `The room uses incompatible API version ${apiVersion}.`,
        next: apiVersion.startsWith('0.') ? 'Update the room server.' : 'Update koala.',
        exit: EXIT.notSetUp,
      },
      skipped,
    ];
  if (!roomReady)
    return [
      ...checks,
      {
        step,
        result: 'failed',
        message: 'The server has no room yet.',
        next: 'Ask the owner to set up the room.',
        exit: EXIT.notSetUp,
      },
      skipped,
    ];
  checks.push({
    step,
    result: 'passed',
    value: apiVersion,
    message: `The room server is reachable on API ${apiVersion}.`,
  });
  if (!token) {
    skipped.message =
      record.tokenStore === 'file'
        ? 'Room failMode was not checked because no usable token file was available.'
        : 'Room failMode: Not checked, because doctor does not open the keychain.';
    return [...checks, skipped];
  }
  const status = await createClient({ ...options, token }).call('GET /v1/status');
  if (!status.ok) {
    const { message, next, exit } = roomError(status.error);
    return [...checks, { step: 'failMode', result: 'failed', message, next, exit }];
  }
  const mode = status.value.failMode;
  if (mode !== 'open' && mode !== 'open-reads' && mode !== 'closed')
    return [
      ...checks,
      {
        ...skipped,
        message: 'The room returned an invalid failMode.',
        result: 'failed',
        exit: EXIT.notSetUp,
      },
    ];
  return [
    ...checks,
    { step: 'failMode', result: 'passed', value: mode, message: `The room's failMode is ${mode}.` },
  ];
}
