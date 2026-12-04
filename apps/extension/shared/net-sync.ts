import { planNetwork, type NetRule } from '@stubstage/core/format';
import { heldIds, parseConfirmed } from './confirmations';
import { CONFIRM_KEY, DATA_KEY, OFF_KEY } from './keys';
import { parseOff } from './off';
import { parseStored, type StoreResult } from './store';

/** What the worker could not do, for the panel (in `storage.session`, closed to content scripts). Ids and plain reasons, no values. */
export const NET_KEY = 'stubstage:net';
export interface NetStatus {
  /** The last update failed: Chrome still has the rules from before. */
  error?: string;
  /** Mocks without a rule, and why (mock id to reason). */
  refused: Record<string, string>;
}

/** Chrome's limits for dynamic rules that can redirect or change headers, and for regex rules. */
export const LIMITS = { rules: 5000, regex: 1000 };
export const LIMIT_REASON = 'the limit of Chrome rules is reached';
export const REGEX_REASON = 'Chrome cannot use its address pattern (too large or not supported)';
export const REFUSED_REASON = 'Chrome refused the rule';
/** The worker's own part of the markers, kept for the browser session (`storage.session`, closed to pages and content scripts). */
export const MARK_KEY = 'stubstage:mark';
const isMark = (x: unknown): x is string => typeof x === 'string' && /^\.[a-z0-9]{12}$/.test(x);
const newMark = (): string => '.' + Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => (b % 36).toString(36)).join('');

/** The parts of the browser API used here, so tests can pass a fake. */
export interface NetApi {
  local: { get(keys: string[]): Promise<Record<string, unknown>> };
  session: { get(keys: string[]): Promise<Record<string, unknown>>; set(items: Record<string, unknown>): Promise<void> };
  permissions: { getAll(): Promise<{ origins?: string[] }> };
  rules: {
    getDynamicRules(): Promise<{ id: number }[]>;
    updateDynamicRules(change: { removeRuleIds: number[]; addRules: NetRule[] }): Promise<void>;
    isRegexSupported(options: { regex: string; isCaseSensitive: boolean; requireCapturing: boolean }): Promise<{ isSupported: boolean }>;
  };
}

const stable = (x: unknown): string =>
  JSON.stringify(x, (_k, v: unknown) => (typeof v === 'object' && v !== null && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v));
const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * Returns a function that makes Chrome's dynamic rules match the saved mocks, the allowed sites and the off list. Runs one at a
 * time, reads the newest data each time, and changes all rules in one call (Chrome takes all of it or nothing). A mock Chrome
 * cannot make a rule for is left out with a reason; the others keep theirs. Broken or newer data means no rules. A mock
 * waiting for the confirm of its destination gets no rule.
 */
export function netSync(api: NetApi, limits = LIMITS): () => Promise<StoreResult<void>> {
  let queue: Promise<unknown> = Promise.resolve();
  const known = new Map<string, boolean>();

  const regexOk = async (rule: NetRule): Promise<boolean> => {
    const regex = rule.condition.regexFilter;
    if (regex === undefined) return true;
    const requireCapturing = rule.action.type === 'redirect' && 'regexSubstitution' in rule.action.redirect;
    const key = `${requireCapturing} ${regex}`;
    let ok = known.get(key);
    if (ok === undefined) {
      ok = (await api.rules.isRegexSupported({ regex, isCaseSensitive: true, requireCapturing })).isSupported;
      if (known.size > 5000) known.clear();
      known.set(key, ok);
    }
    return ok;
  };

  async function run(): Promise<StoreResult<void>> {
    let refused: Record<string, string> = {};
    let result: StoreResult<void> = { ok: true, value: undefined };
    let error: string | undefined;
    try {
      const raw = await api.local.get([DATA_KEY, OFF_KEY, CONFIRM_KEY]);
      const file = parseStored(raw[DATA_KEY]);
      // Mocks that may send requests to another site wait for a confirm (gh-55). Not in the report: the panel works it out itself.
      const held = file.ok ? heldIds(file.value, parseConfirmed(raw[CONFIRM_KEY])) : new Set<string>();
      const access = { origins: (await api.permissions.getAll()).origins ?? [], off: parseOff(raw[OFF_KEY]) };
      const kept = (await api.session.get([MARK_KEY]))[MARK_KEY];
      const key = isMark(kept) ? kept : newMark();
      if (key !== kept) await api.session.set({ [MARK_KEY]: key });
      for (;;) {
        const plan = file.ok ? planNetwork(file.value, access, new Set([...Object.keys(refused), ...held]), key) : { mocks: [], shared: [] };
        const rules: NetRule[] = [];
        const ownerOf = new Map<number, string>();
        const bad: Record<string, string> = {};
        // Room for the rules of no single mock.
        const shared = plan.shared.length;
        let regexes = shared;
        for (const m of plan.mocks) {
          if (m.rules.length === 0) continue;
          let ok = true;
          for (const r of m.rules) ok &&= await regexOk(r);
          const uses = m.rules.filter((r) => r.condition.regexFilter !== undefined).length;
          if (!ok) bad[m.id] = REGEX_REASON;
          else if (regexes + uses > limits.regex || rules.length + m.rules.length + shared > limits.rules) bad[m.id] = LIMIT_REASON;
          else {
            regexes += uses;
            for (const r of m.rules) ownerOf.set(r.id, m.id);
            rules.push(...m.rules);
          }
        }
        // A mock that is left out no longer clashes with others: plan again without it.
        if (Object.keys(bad).length > 0) {
          refused = { ...refused, ...bad };
          continue;
        }
        rules.push(...plan.shared);
        const now = await api.rules.getDynamicRules();
        if (stable([...now].sort((a, b) => a.id - b.id)) === stable([...rules].sort((a, b) => a.id - b.id))) break;
        try {
          await api.rules.updateDynamicRules({ removeRuleIds: now.map((r) => r.id), addRules: rules });
          break;
        } catch (e) {
          const owner = ownerOf.get(Number(/\bid (\d+)/.exec(messageOf(e))?.[1]));
          if (owner === undefined) throw e;
          refused = { ...refused, [owner]: REFUSED_REASON };
        }
      }
    } catch (e) {
      error = `The network rules are not up to date: ${messageOf(e)}`;
      result = { ok: false, error: { type: 'write-failed', message: error } };
    }
    const status: NetStatus = { ...(error === undefined ? {} : { error }), refused };
    await api.session.set({ [NET_KEY]: status }).catch(() => {});
    return result;
  }

  return () => {
    const next = queue.then(run, run);
    queue = next;
    return next;
  };
}
