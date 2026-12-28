/**
 * KC-224. Pure data. Reads only the literal changes below, one per fresh copy.
 */
import type { Mutant } from '../../scripts/kit/mutants.ts';

function change(
  id: string,
  gate: string,
  module: string,
  search: string,
  replacement: string,
  description: string,
  test: string,
): Mutant {
  return {
    id: `cli.${id}`,
    gate,
    file: `packages/cli/src/client/${module}.ts`,
    search,
    replacement,
    description,
    test: `packages/cli/test/${test}.test.ts`,
  };
}

export const cliMutants = [
  change(
    'send.size',
    'answer size limit',
    'http',
    'if (size > maxBytes) fail(new AnswerTooLarge());',
    'if (size < 0) fail(new AnswerTooLarge());',
    'Read an answer of any size.',
    'http',
  ),
  change(
    'send.timeout',
    'request timeout',
    'http',
    "init.signal.addEventListener('abort', onAbort, { once: true });",
    '',
    'Ignore the timeout once the request has started.',
    'http',
  ),
  change(
    'send.certificate',
    'certificate check',
    'http',
    'request(target, { method: init.method, headers })',
    'request(target, { method: init.method, headers, rejectUnauthorized: false })',
    'Accept any certificate.',
    'http',
  ),
  change(
    'send.extra-ca',
    'certificate check',
    'http',
    "await import('node:https')",
    "await Promise.all([import('node:https'), import('node:tls')]).then(([https, tls]) => ({ request: (url: URL, options: object) => https.request(url, { ...options, ca: tls.rootCertificates }) }))",
    'Trust only the bundled roots, ignoring NODE_EXTRA_CA_CERTS.',
    'http',
  ),
  change(
    'send.redirect',
    'no redirects',
    'http',
    'if (REDIRECTS.has(res.statusCode ?? 0) && res.headers.location !== undefined) {',
    'if (false) {',
    'Treat a redirect as an ordinary answer.',
    'http',
  ),
  change(
    'send.refused',
    'connection errors',
    'http',
    "req.on('error', fail);",
    "req.on('error', () => {});",
    'Ignore a refused connection or a TLS failure.',
    'http',
  ),
  change(
    'send.too-large-kind',
    'connection errors',
    'index',
    "error instanceof AnswerTooLarge ? 'server-error' : 'no-connection'",
    "'no-connection'",
    'Report a too-large answer as a failed connection.',
    'http',
  ),
  change(
    'plain-http',
    'plain http only to loopback',
    'index',
    "(url.protocol === 'http:' && (loopback || options.allowPlainHttp === true))",
    "url.protocol === 'http:'",
    'Send the token over plain http to any host.',
    'client',
  ),
];
