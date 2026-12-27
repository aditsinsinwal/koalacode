/**
 * KC-110. Pure data. Reads only the literal changes below, one per fresh copy.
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
    id,
    gate,
    file: `packages/server/src/store/${module}.ts`,
    search,
    replacement,
    description,
    test: `packages/server/test/store-${test}.test.ts`,
  };
}

export const serverMutants = [
  change(
    'events.update',
    'UPDATE or DELETE on events',
    'migrations',
    "select raise(abort, 'events never change');",
    'select 1;',
    'Allow UPDATE on events.',
    'events',
  ),
  change(
    'events.delete',
    'UPDATE or DELETE on events',
    'migrations',
    "select raise(abort, 'events are never deleted');",
    'select 1;',
    'Allow DELETE on events.',
    'events',
  ),
  change(
    'events.replace',
    'UPDATE or DELETE on events',
    'migrations',
    'where exists (select 1 from events where event_id = new.event_id);',
    'where false;',
    'Allow INSERT OR REPLACE to swap an event.',
    'events',
  ),
  change(
    'events.chain',
    'hash chain',
    'migrations',
    'where not event_fits(new.body, (select last_hash from head));',
    'where false;',
    'Store an event that does not follow the last one.',
    'events',
  ),
  change(
    'events.time',
    'hash chain',
    'migrations',
    'where new.ts < (select last_ts from head);',
    'where false;',
    'Store an event older than the last one.',
    'events',
  ),
  change(
    'store.fence',
    'stale fence',
    'migrations',
    'when new.last_fence <= old.last_fence begin',
    'when false begin',
    'Let a fence be used again.',
    'leases',
  ),
  change(
    'store.live',
    'one live lease per glob',
    'migrations',
    'create unique index lease_globs_live',
    'create index lease_globs_live',
    'Allow two live leases for one glob.',
    'leases',
  ),
  change(
    'store.lock',
    'one writer at a time',
    'store',
    "this.#transaction('begin immediate',",
    "this.#transaction('begin',",
    'Write without taking the lock first.',
    'transactions',
  ),
  change(
    'store.clock',
    'time never goes back',
    'store',
    'return now > last ? now : last;',
    'return now;',
    'Let time go back with the clock.',
    'transactions',
  ),
];
