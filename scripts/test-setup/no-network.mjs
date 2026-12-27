/**
 * KC-001. Preloaded into every test process. Refuses connections and DNS lookups that leave this
 * machine, so tests cannot reach the network. Child Node processes inherit it.
 *
 * Purity: patches node:net, node:dns and NODE_OPTIONS at load.
 */
import dns from 'node:dns';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';

const isLoopback = (host) =>
  host === undefined ||
  host === '' ||
  host === 'localhost' ||
  host === '::1' ||
  /^127\.\d+\.\d+\.\d+$/.test(host);

const refuse = (host) =>
  Object.assign(new Error(`Tests may not use the network (tried ${host}).`), {
    code: 'NETWORK_BLOCKED',
  });

const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  // Node passes either (options), (port, host), (path), or one already normalised array.
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  const isOptions = typeof first === 'object' && first !== null;
  // `String` throws on options without a prototype, which an agent of node:http passes.
  const isPort = !isOptions && /^\d+$/.test(String(first));
  let host;
  if (isOptions) host = first.path ? undefined : first.host;
  else if (isPort && typeof args[1] === 'string') host = args[1];
  if (!isLoopback(host)) {
    process.nextTick(() => this.destroy(refuse(host)));
    return this;
  }
  return connect.apply(this, args);
};

const lookup = dns.lookup;
dns.lookup = (host, options, callback) => {
  const done = typeof options === 'function' ? options : callback;
  if (!isLoopback(host)) return process.nextTick(done, refuse(host));
  return typeof options === 'function' ? lookup(host, options) : lookup(host, options, callback);
};
const lookupPromise = dns.promises.lookup;
dns.promises.lookup = async (host, options) => {
  if (!isLoopback(host)) throw refuse(host);
  return lookupPromise(host, options);
};
syncBuiltinESMExports();

const preload = `--import=${import.meta.url}`;
const inherited = process.env.NODE_OPTIONS ?? '';
if (!inherited.includes(preload)) process.env.NODE_OPTIONS = `${inherited} ${preload}`.trim();
