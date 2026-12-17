import { useEffect, useState, type ReactNode } from 'react';
import { hostOf, isLocalProvider, type AiError, type AiProviderId, type RemoteProviderId } from '../../shared/ai/types';
import { AI_PORT, type AiPort } from '../../shared/ai-port';
import { connectionOf, errorText, homeModel, modelView, nameOf, readPrefs, withModel, writePrefs, type ListState, type AiPrefs, type Connection } from '../../shared/ai-settings-view';
import { keyStore, type KeyStatus, type SessionArea } from '../../shared/key-store';
import { idbVault } from '../../shared/key-vault';
import { AI_KEY } from '../../shared/keys';
import { watchGrants } from '../../shared/site';
import { text as ui } from '../../shared/text/text';

const t = ui.ai;

/** The worker's AI port (#30): pages call providers only through it. */
export const connectAi = (): AiPort => browser.runtime.connect({ name: AI_PORT }) as unknown as AiPort;

/** Whether the provider's host grant is there, kept up to date (also for changes made in Chrome's settings). */
export function useGranted(provider: RemoteProviderId | undefined): boolean | undefined {
  const [granted, setGranted] = useState<{ for?: RemoteProviderId; value?: boolean }>({});
  useEffect(() => {
    if (!provider) return;
    let live = true;
    const check = () =>
      void browser.permissions.contains({ origins: [hostOf(provider)] }).then(
        (value) => live && setGranted({ for: provider, value }),
        () => live && setGranted({ for: provider, value: false }),
      );
    check();
    const stop = watchGrants(browser.permissions, check);
    return () => {
      live = false;
      stop();
    };
  }, [provider]);
  return provider && granted.for === provider ? granted.value : undefined;
}

/** The AI settings (`stubstage:ai`), kept up to date. */
export function usePrefs(): AiPrefs | undefined {
  const [prefs, setPrefs] = useState<AiPrefs>();
  useEffect(() => {
    let live = true;
    const load = () => void readPrefs(browser.storage.local).then((p) => live && setPrefs(p));
    load();
    const changed = (c: Record<string, unknown>, area: string) => void (area === 'local' && AI_KEY in c && load());
    browser.storage.onChanged.addListener(changed);
    return () => {
      live = false;
      browser.storage.onChanged.removeListener(changed);
    };
  }, []);
  return prefs;
}

/** Design AiError: what went wrong, in our words only (#30 AC-15), with the caller's actions. The caller keeps its inputs. */
export function AiErrorBox({ error, provider, children }: { error: AiError; provider: string; children?: ReactNode }) {
  const { title, text } = errorText(error, nameOf(provider), isLocalProvider(provider));
  return (
    <div role="alert" className="ai-error">
      <strong>{title}</strong>
      <span>{text}</span>
      {children && <span className="row">{children}</span>}
    </div>
  );
}

/** Design AiHome connection row: provider, model and whether it is ready. */
export function AiConnection({ provider, model, state, onSettings }: { provider: AiProviderId; model?: string; state: Connection; onSettings?: () => void }) {
  return (
    <div className="ai-row ai-home" aria-label={t.connectionLabel}>
      <span className="grow">
        <strong>{nameOf(provider)}</strong>
        <span className="muted hint">
          {' '}
          {model ?? t.noModel} · <span className="ai-state">{t.connection[state]}</span>
        </span>
      </span>
      {onSettings && (
        <button type="button" className="secondary" onClick={onSettings}>
          {ui.popup.settings}
        </button>
      )}
    </div>
  );
}

const store = keyStore({ session: browser.storage.session as unknown as SessionArea, vault: idbVault() });

/** The chosen provider with its model and whether it is ready (AiHome's connection row); undefined while it loads or nothing is chosen. */
export function useConnection(): { provider: AiProviderId; model: string; state: Connection } | undefined {
  const prefs = usePrefs();
  const provider = prefs?.provider;
  const granted = useGranted(provider && !isLocalProvider(provider) ? provider : undefined);
  const [status, setStatus] = useState<KeyStatus>();
  useEffect(() => {
    const load = () => void store.status().then((r) => r.ok && setStatus(r.value));
    load();
    const changed = (_c: unknown, area: string) => void (area === 'session' && load());
    browser.storage.onChanged.addListener(changed);
    return () => browser.storage.onChanged.removeListener(changed);
  }, []);
  const local = isLocalProvider(provider);
  if (!prefs || !provider || !status || (!local && granted === undefined)) return undefined;
  return { provider, model: homeModel(prefs, provider), state: connectionOf(status, provider, granted ?? true) };
}

/** The AiHome row for the chosen provider. */
export function AiHomeRow({ onSettings }: { onSettings?: () => void }) {
  const c = useConnection();
  return c ? <AiConnection provider={c.provider} model={c.model} state={c.state} onSettings={onSettings} /> : null;
}

/** Design AiManage "Model": the remembered pick per provider (AC-12), kept and marked when the provider no longer lists it (AC-13). */
export function ModelSelect({ provider, remembered, list, disabled }: { provider: AiProviderId; remembered?: string; list: ListState; disabled: boolean }) {
  const v = modelView(provider, remembered, list);
  const described = ['ai-model-hint', v.listError ? 'ai-model-err' : ''].filter(Boolean).join(' ');
  return (
    <div className="field">
      <label htmlFor="ai-model">{t.model}</label>
      <select
        id="ai-model"
        value={v.selected}
        disabled={disabled}
        aria-invalid={v.unavailable ? true : undefined}
        aria-describedby={described}
        onChange={(e) => void writePrefs(browser.storage.local, (x) => withModel(x, provider, e.target.value))}
      >
        {v.options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.label}
          </option>
        ))}
      </select>
      <span id="ai-model-hint" className="hint muted">
        {v.hint}
      </span>
      {v.listError && (
        <span id="ai-model-err" className="err" role="alert">
          {v.listError}
        </span>
      )}
      {v.unavailable && <AiErrorBox error={{ kind: 'model' }} provider={provider} />}
    </div>
  );
}
