import { isGranted, planNetwork, type Access, type MockFile } from '@stubstage/core/format';
import type { NetStatus } from './net-sync';

export interface NetRow {
  id: string;
  name: string;
  /** Why the mock has no rule, clashes, and the like. Empty: nothing to say. */
  lines: string[];
  clashes: string[];
  /** Sites the rule needs and does not have. */
  needs: { pattern: string; host: string; text: string; label: string }[];
}
export interface NetView {
  error?: string;
  rows: NetRow[];
}
/** Shown above the list: Chrome rules cannot be kept to the page's own fetch and XHR (spec amendment C2). */
export const NETWORK_WARNING =
  'Redirects and header changes can also affect requests from workers, live event streams and server redirects. A login header may then reach another site you allowed.';
export const NO_SITE = 'No rule: no allowed site fits this mock (its page URL, or the sites that are on).';
const isRecord = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

/** The worker's report; anything else counts as "nothing to report". */
export function parseStatus(x: unknown): NetStatus {
  const refused = isRecord(x) && isRecord(x.refused) ? Object.entries(x.refused).filter((e): e is [string, string] => typeof e[1] === 'string') : [];
  return { refused: Object.fromEntries(refused), ...(isRecord(x) && typeof x.error === 'string' ? { error: x.error } : {}) };
}

/** What the panel says about network changes, as plain data (no DOM). */
export function networkView(file: MockFile, access: Access, status: NetStatus): NetView {
  const plan = planNetwork(file, access, new Set(Object.keys(status.refused)));
  return {
    ...(status.error === undefined ? {} : { error: status.error }),
    rows: plan.mocks.map((m): NetRow => {
      const refused = status.refused[m.id];
      const lines = m.reasons.map((r) => `Skipped: ${r}`);
      if (lines.length === 0 && refused !== undefined) lines.push(`No rule: ${refused}`);
      else if (lines.length === 0 && m.hosts.length === 0) lines.push(NO_SITE);
      return {
        id: m.id,
        name: m.name,
        lines,
        clashes: m.clashes.map((c) => c.message),
        needs: m.targets
          .filter((t) => !isGranted(t, access.origins))
          .map((pattern) => {
            const host = new URL(pattern.slice(0, -1)).hostname;
            return { pattern, host, text: `This rule needs access to ${host}: Chrome changes a request only when Stubstage may use the site it goes to.`, label: `Allow ${host}` };
          }),
      };
    }),
  };
}

export type AllowResult = 'granted' | 'refused' | 'failed';
/** The Allow click. Nothing is awaited before `permissions.request` (Chrome wants it straight from the click). Refusing changes nothing. */
export function allowTarget(api: { permissions: { request(p: { origins: string[] }): Promise<boolean> } }, pattern: string): Promise<AllowResult> {
  let asked: Promise<boolean>;
  try {
    asked = api.permissions.request({ origins: [pattern] });
  } catch (e) {
    asked = Promise.reject(e);
  }
  return asked.then((ok): AllowResult => (ok ? 'granted' : 'refused'), (): AllowResult => 'failed');
}
