import { randomUUID } from 'node:crypto';

/**
 * Process-wide registry for in-memory caches that must be cleared when the
 * data behind them changes.
 *
 * A cache registers a handler under a name (e.g. 'permissions'). Calling
 * invalidateCache(name) runs the local handlers at once and, when the
 * CacheBusService has connected Redis, tells the other server processes
 * (cluster workers or other instances) to clear the same cache. Without Redis
 * only this process is cleared and the others converge within their TTL.
 */

type Handler = () => void;

/** Identifies this process so it ignores its own broadcasts. */
export const CACHE_BUS_ORIGIN = `${process.pid}-${randomUUID()}`;

const handlers = new Map<string, Set<Handler>>();
const pending = new Set<string>();
let publisher: ((names: string[]) => void) | null = null;
let flushScheduled = false;

/** Register a handler that clears a local cache. */
export function onCacheInvalidation(name: string, handler: Handler): void {
  const set = handlers.get(name) ?? new Set<Handler>();
  set.add(handler);
  handlers.set(name, set);
}

function runLocal(name: string): void {
  for (const handler of handlers.get(name) ?? []) {
    try {
      handler();
    } catch {
      // A failing handler must never break the write that triggered it.
    }
  }
}

/** Clear a cache here and, if connected, in every other server process. */
export function invalidateCache(name: string): void {
  runLocal(name);
  if (!publisher) return;
  pending.add(name);
  if (flushScheduled) return;
  // Bulk writes fire many entity events; send one message per tick.
  flushScheduled = true;
  setImmediate(() => {
    flushScheduled = false;
    const names = [...pending];
    pending.clear();
    if (names.length && publisher) publisher(names);
  });
}

/** Apply an invalidation received from another process. */
export function applyRemoteInvalidation(names: string[]): void {
  for (const name of names) runLocal(name);
}

/** Called by CacheBusService once Redis pub/sub is set up (null to detach). */
export function registerCacheBusPublisher(
  fn: ((names: string[]) => void) | null,
): void {
  publisher = fn;
}
