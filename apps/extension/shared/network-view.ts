import { isGranted, offSiteOf, planNetwork, sensitiveHeadersOf, type Access, type MockDef, type MockFile, type OffSite } from '@stubstage/core/format';
import { entryOf, heldIds } from './confirmations';
import type { NetStatus } from './net-sync';
import { text } from './text/text';

export interface WarnView {
  title: string;
  text: string;
  /** The destination, as the warning names it. */
  to: string;
  chip: string;
  /** What the confirmation is for: the destination key (origin or `unknown:`) and the header key (`headers:`), as the mock needs them now. */
  keys: string[];
  confirmed: boolean;
  confirm: { text: string; label: string };
  /** The editor's button for an unsaved draft (Amendment A2). */
  saveConfirm: { text: string; label: string };
}

/** A name or an address from a mock, for display in a sentence: a direction character shows as its code, so the words around it keep their order (#280). */
const visible = (s: string) => s.replace(/[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, (c) => `[U+${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}]`);

const destinationOf = (o: OffSite): string => o.origin ?? text.offsite.unknownSite;
function textOf(o: OffSite): string {
  if (o.origin === undefined) return text.offsite.unknownTo;
  if (o.local) return text.offsite.local({ to: o.origin });
  return o.unknown ? text.offsite.unknownSide({ to: o.origin }) : text.offsite.offSite({ to: o.origin });
}

/** The warning of a mock that may send requests to another site or changes sensitive headers, as plain data. Undefined for any other mock. */
export function warnView(m: MockDef, confirmed: readonly string[]): WarnView | undefined {
  const found = offSiteOf(m);
  const h = sensitiveHeadersOf(m);
  if (!found && !h) return undefined;
  // For display only: the keys below are made from the mock as it is.
  const o = found && (found.origin === undefined ? found : { ...found, origin: visible(found.origin) });
  const names = visible(h?.names.join(', ') ?? '');
  const dest = o ? destinationOf(o) : undefined;
  // What the buttons and the waiting line name: the site, the header changes, or both.
  const to = dest === undefined ? text.offsite.headersTo : h ? text.offsite.toAndHeaders({ to: dest }) : dest;
  const keys = [...(o ? [o.key] : []), ...(h ? [h.key] : [])];
  const name = typeof m.name === 'string' ? visible(m.name) : '';
  // In the JSON view the id can be anything, also a value that cannot become text (#253).
  const done = typeof m.id === 'string' && keys.every((k) => confirmed.includes(entryOf(m.id, k)));
  // A confirmed mock no longer waits, so its header part only names the headers (#284).
  const headers = h ? (done ? text.offsite.chipHeaders({ names }) : text.offsite.headersWarn({ names })) : undefined;
  const chip = [...(dest !== undefined ? [text.offsite.chip({ to: dest })] : []), ...(h ? [text.offsite.chipHeaders({ names })] : [])].join(' · ');
  return {
    title: text.offsite.title,
    text: [...(o ? [textOf(o)] : []), ...(headers !== undefined ? [headers] : [])].join(' '),
    to,
    chip,
    keys,
    confirmed: done,
    confirm: { text: text.offsite.confirm({ to }), label: text.offsite.confirmLabel({ to, name }) },
    saveConfirm: { text: text.offsite.saveConfirm({ to }), label: text.offsite.saveConfirmLabel({ to, name }) },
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
  /** The mock waits for a confirm of its destination or header changes (gh-55, 150c). */
  confirm?: { keys: string[]; text: string; label: string };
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
        ...(warn && m.reasons.length === 0 ? { confirm: { keys: warn.keys, ...warn.confirm } } : {}),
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
