import { isGranted, offSiteOf, planNetwork, type Access, type MockDef, type MockFile, type OffSite } from '@stubstage/core/format';
import { entryOf, heldIds } from './confirmations';
import type { NetStatus } from './net-sync';
import { text } from './text/text';

export interface WarnView {
  title: string;
  text: string;
  /** The destination, as the warning names it. */
  to: string;
  chip: string;
  /** What a confirmation is for (origin or `unknown`). */
  key: string;
  confirmed: boolean;
  confirm: { text: string; label: string };
  /** The editor's button for an unsaved draft (Amendment A2). */
  saveConfirm: { text: string; label: string };
}

const destinationOf = (o: OffSite): string => o.origin ?? text.offsite.unknownSite;
function textOf(o: OffSite): string {
  if (o.origin === undefined) return text.offsite.unknownTo;
  if (o.local) return text.offsite.local({ to: o.origin });
  return o.unknown ? text.offsite.unknownSide({ to: o.origin }) : text.offsite.offSite({ to: o.origin });
}

/** The warning of a mock that may send requests to another site, as plain data. Undefined for any other mock. */
export function warnView(m: MockDef, confirmed: readonly string[]): WarnView | undefined {
  const o = offSiteOf(m);
  if (!o) return undefined;
  const to = destinationOf(o);
  return {
    title: text.offsite.title,
    text: textOf(o),
    to,
    chip: text.offsite.chip({ to }),
    key: o.key,
    confirmed: confirmed.includes(entryOf(m.id, o.key)),
    confirm: { text: text.offsite.confirm({ to }), label: text.offsite.confirmLabel({ to, name: typeof m.name === 'string' ? m.name : '' }) },
    saveConfirm: { text: text.offsite.saveConfirm({ to }), label: text.offsite.saveConfirmLabel({ to, name: typeof m.name === 'string' ? m.name : '' }) },
  };
}

export interface NetRow {
  id: string;
  name: string;
  /** Why the mock has no rule, clashes, and the like. Empty: nothing to say. */
  lines: string[];
  clashes: string[];
  /** Sites the rule needs and does not have. */
  needs: { pattern: string; host: string; text: string; label: string }[];
  /** The mock waits for a confirm of its destination (gh-55). */
  confirm?: { key: string; text: string; label: string };
}
export interface NetView {
  error?: string;
  rows: NetRow[];
}
const isRecord = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

/** The worker's report; anything else counts as "nothing to report". */
export function parseStatus(x: unknown): NetStatus {
  const refused = isRecord(x) && isRecord(x.refused) ? Object.entries(x.refused).filter((e): e is [string, string] => typeof e[1] === 'string') : [];
  return { refused: Object.fromEntries(refused), ...(isRecord(x) && typeof x.error === 'string' ? { error: x.error } : {}) };
}

/** What the panel says about network changes, as plain data (no DOM). */
export function networkView(file: MockFile, access: Access, status: NetStatus, confirmed: readonly string[] = []): NetView {
  const held = heldIds(file, confirmed);
  const plan = planNetwork(file, access, new Set([...Object.keys(status.refused), ...held]));
  return {
    ...(status.error === undefined ? {} : { error: status.error }),
    rows: plan.mocks.map((m): NetRow => {
      const refused = status.refused[m.id];
      const lines = m.reasons.map((r) => text.network.skipped({ reason: r }));
      const mock = file.mocks.find((x) => x.id === m.id);
      const warn = held.has(m.id) && mock ? warnView(mock, confirmed) : undefined;
      if (lines.length === 0 && warn) lines.push(text.offsite.waiting({ to: warn.to }));
      else if (lines.length === 0 && refused !== undefined) lines.push(text.network.noRule({ reason: refused }));
      else if (lines.length === 0 && m.hosts.length === 0) lines.push(text.network.noSite);
      return {
        id: m.id,
        name: m.name,
        lines,
        clashes: m.clashes.map((c) => c.message),
        needs: m.targets
          .filter((t) => !isGranted(t, access.origins))
          .map((pattern) => {
            const host = new URL(pattern.slice(0, -1)).hostname;
            return { pattern, host, text: text.network.needs({ host }), label: text.network.allow({ host }) };
          }),
        ...(warn && m.reasons.length === 0 ? { confirm: { key: warn.key, ...warn.confirm } } : {}),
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
