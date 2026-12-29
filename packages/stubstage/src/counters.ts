import { createHash } from 'node:crypto';
import { createTabCounters as countersWith } from './tally';

/** The tab counters of the Node side: see `tally.ts`. */
export const createTabCounters = (now?: () => number) => countersWith((key) => createHash('sha256').update(key).digest('base64'), now);
