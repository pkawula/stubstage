/** The tail of each lock name's queue, used only without Web Locks. It never rejects, so one failed change cannot stall the next. */
const queues = new Map<string, Promise<unknown>>();

/**
 * Runs `fn` alone under the lock `name`: through Web Locks when there are any, else in a per-name queue in this context
 * (e.g. Node), one at a time in call order. The result or error of `fn` is passed on as it is.
 */
export function withLock<T>(name: string, fn: () => Promise<T>): Promise<T> {
  if (typeof navigator !== 'undefined' && navigator.locks) return navigator.locks.request(name, fn);
  const run = (queues.get(name) ?? Promise.resolve()).then(() => fn()); // the stored tail never rejects (see next line)
  queues.set(name, run.catch(() => {}));
  return run;
}
