import { isGranted, offSiteOf, planNetwork, type Access, type MockDef, type MockFile, type OffSite } from '@stubstage/core/format';
import { entryOf, heldIds } from './confirmations';
import type { NetStatus } from './net-sync';

/** The words about mocks that may send requests to another site (gh-55), all in one place. `to` is the destination. */
export const OFFSITE_TEXT = {
  title: 'Warning',
  unknownSite: 'an unknown site',
  carry: (to: string) => `They may carry their body and login headers (cookies, Authorization) to ${to}.`,
  offSite: (to: string) => `Requests this mock changes go to ${to}, a different site. ${OFFSITE_TEXT.carry(to)}`,
  unknownSide: (to: string) => `Requests this mock changes go to ${to}. Stubstage cannot know whether that is the site of the original request and the page. ${OFFSITE_TEXT.carry(to)}`,
  unknownTo: 'Stubstage cannot know where requests this mock changes go. They may carry their body and login headers (cookies, Authorization) to another site.',
  local: (to: string) => `Requests this mock changes go to ${to}, on this computer.`,
  chip: (to: string) => `Goes to ${to}`,
  waiting: (to: string) => `Waiting for you to confirm ${to}`,
  confirm: (to: string) => `Confirm ${to}`,
  confirmLabel: (to: string, name: string) => `Confirm ${to} for mock ${name}`,
  saveConfirm: (to: string) => `Save and confirm ${to}`,
  saveConfirmLabel: (to: string, name: string) => `Save and confirm ${to} for mock ${name}`,
  fixFirst: 'Save and confirm needs these fixed first:',
  confirmed: 'Confirmed',
  importButton: (n: number) => `Confirm import${n === 0 ? '' : ` (${n} ${n === 1 ? 'mock' : 'mocks'} will wait for your confirm, switched off)`}`,
};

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

const destinationOf = (o: OffSite): string => o.origin ?? OFFSITE_TEXT.unknownSite;
function textOf(o: OffSite): string {
  if (o.origin === undefined) return OFFSITE_TEXT.unknownTo;
  if (o.local) return OFFSITE_TEXT.local(o.origin);
  return o.unknown ? OFFSITE_TEXT.unknownSide(o.origin) : OFFSITE_TEXT.offSite(o.origin);
}

/** The warning of a mock that may send requests to another site, as plain data. Undefined for any other mock. */
export function warnView(m: MockDef, confirmed: readonly string[]): WarnView | undefined {
  const o = offSiteOf(m);
  if (!o) return undefined;
  const to = destinationOf(o);
  return {
    title: OFFSITE_TEXT.title,
    text: textOf(o),
    to,
    chip: OFFSITE_TEXT.chip(to),
    key: o.key,
    confirmed: confirmed.includes(entryOf(m.id, o.key)),
    confirm: { text: OFFSITE_TEXT.confirm(to), label: OFFSITE_TEXT.confirmLabel(to, typeof m.name === 'string' ? m.name : '') },
    saveConfirm: { text: OFFSITE_TEXT.saveConfirm(to), label: OFFSITE_TEXT.saveConfirmLabel(to, typeof m.name === 'string' ? m.name : '') },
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
export function networkView(file: MockFile, access: Access, status: NetStatus, confirmed: readonly string[] = []): NetView {
  const held = heldIds(file, confirmed);
  const plan = planNetwork(file, access, new Set([...Object.keys(status.refused), ...held]));
  return {
    ...(status.error === undefined ? {} : { error: status.error }),
    rows: plan.mocks.map((m): NetRow => {
      const refused = status.refused[m.id];
      const lines = m.reasons.map((r) => `Skipped: ${r}`);
      const mock = file.mocks.find((x) => x.id === m.id);
      const warn = held.has(m.id) && mock ? warnView(mock, confirmed) : undefined;
      if (lines.length === 0 && warn) lines.push(OFFSITE_TEXT.waiting(warn.to));
      else if (lines.length === 0 && refused !== undefined) lines.push(`No rule: ${refused}`);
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
