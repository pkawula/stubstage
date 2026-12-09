import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Confirm } from './Confirm';
import { keyStore, type KeyResult, type KeyStatus, type Provider, type SessionArea } from '../../shared/key-store';
import { idbVault } from '../../shared/key-vault';
import { activeOf, addKey, changePassphrase, replacesLocked, saveWithNewPassphrase, screenOf, unlock, type Errors, type Nav } from '../../shared/ai-view';
import { en } from '../../shared/text/en';
import { AI_PROVIDERS, isLocalProvider, isRemoteProvider, type RemoteProviderId } from '../../shared/ai/types';
import { askOnce, type AiReply } from '../../shared/ai-port';
import { afterAccess, defaultToKeep, readPrefs, removeAccess, requestAccess, withModel, withProvider, writePrefs, type AccessResult, type ListState } from '../../shared/ai-settings-view';
import { AiErrorBox, connectAi, ModelSelect, useGranted, usePrefs } from './AiParts';
import { AiLocal } from './AiLocal';
import { DeleteAtOpenRouter, SignInStart, SignInWait, useSignIn } from './AiSignIn';

const t = en.ai;
/** The supported AI providers (issue 30). */
const PROVIDERS: readonly string[] = AI_PROVIDERS;
const listOf = (r: AiReply): ListState => (r.type === 'models' ? { ok: true, models: r.models, ...(r.preselected === undefined ? {} : { preselected: r.preselected }) } : { ok: false, error: r.type === 'error' ? r.error : { kind: 'provider' } });
const nameOf = (id: string | undefined) => (id ? (t.providers[id] ?? id) : '');
const form = (r: KeyResult<unknown>): Errors | undefined => (r.ok ? undefined : { form: r.error });

const store = keyStore({ session: browser.storage.session as unknown as SessionArea, vault: idbVault() });

/** A password field with its hint and its error under it (designs AiPassphrase, AiUnlock). */
function Secret(p: { id: string; label: string; value: string; set: (v: string) => void; error?: string; hint?: string; fresh?: boolean; disabled: boolean }) {
  const described = [p.hint ? `${p.id}-hint` : '', p.error ? `${p.id}-err` : ''].filter(Boolean).join(' ');
  return (
    <div className="field">
      <label htmlFor={p.id}>{p.label}</label>
      <input
        id={p.id}
        type="password"
        autoComplete={p.fresh ? 'new-password' : 'off'}
        spellCheck={false}
        value={p.value}
        onChange={(e) => p.set(e.target.value)}
        disabled={p.disabled}
        aria-invalid={p.error ? true : undefined}
        aria-describedby={described || undefined}
      />
      {p.hint && (
        <span id={`${p.id}-hint`} className="hint muted">
          {p.hint}
        </span>
      )}
      {p.error && (
        <span id={`${p.id}-err`} className="err" role="alert">
          {p.error}
        </span>
      )}
    </div>
  );
}

/**
 * The AI tab (issue 29): the key stays on this computer, in memory or saved under a passphrase. Screens follow the designs
 * AiManage ("AI settings"), AiPassphrase and AiUnlock; key entry and "Change passphrase" use the side panel parts. Of a key,
 * only "Key ending …XXXX" is ever shown.
 */
export function AiTab({ onDone }: { onDone?: () => void }) {
  const [status, setStatus] = useState<KeyStatus>();
  const [picked, setPicked] = useState<Provider>();
  const [nav, setNav] = useState<{ to: Nav; change?: boolean }>();
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<Errors>({});
  const [note, setNote] = useState<string>();
  const [confirming, setConfirming] = useState(false);
  /** A new key waiting for "Replace key": it would replace a locked saved key of the same provider. */
  const [replacing, setReplacing] = useState<{ provider: Provider; key: string; asked?: Promise<AccessResult> } | { provider: Provider; signIn: true }>();
  /** Why a provider's host access is missing or was refused (issue 30 AC-8). */
  const [accessNote, setAccessNote] = useState<string>();
  /** The "model on this computer" screen (#32): opened here, or shown while Ollama / Chrome's model is the chosen provider. */
  const [localOpen, setLocalOpen] = useState<boolean>();
  const prefs = usePrefs();
  const [provider, setProvider] = useState(PROVIDERS[0] ?? '');
  const [key, setKey] = useState('');
  const [pass, setPass] = useState('');
  const [repeat, setRepeat] = useState('');
  const [current, setCurrent] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);

  const refresh = useCallback(() => store.status().then((r) => (r.ok ? setStatus(r.value) : setErrors({ form: r.error }))), []);
  useEffect(() => {
    void refresh();
    // Another panel (or the browser) changed the keys.
    const changed = (_c: unknown, area: string) => void (area === 'session' && refresh());
    browser.storage.onChanged.addListener(changed);
    return () => browser.storage.onChanged.removeListener(changed);
  }, [refresh]);

  // Sign in with OpenRouter (#31): the worker stored the key, and the host was granted with `identity`. The same next screen
  // as after a pasted OpenRouter key whose access was allowed (AC-5): AI settings, OpenRouter chosen.
  const signIn = useSignIn(() => {
    setNav(undefined);
    setErrors({});
    setAccessNote(undefined);
    setPicked('openrouter');
    setLocalOpen(false);
    setNote(t.added(nameOf('openrouter')));
    void writePrefs(browser.storage.local, (x) => withProvider(x, 'openrouter')).then(refresh);
  });

  // The chosen provider (issue 30) is the active one until another is picked here.
  const active = status ? activeOf(status, picked ?? prefs?.provider) : undefined;
  const screen = status ? screenOf(status, active, nav?.to) : undefined;
  const row = status?.providers.find((p) => p.id === active);

  // AI settings for a supported provider: its host grant, its model list and (OpenRouter) its key check, through the worker.
  const aiActive = screen === 'manage' && row && isRemoteProvider(row.id) ? row.id : undefined;
  // The worker serves only the chosen provider (KEY-STORAGE rule 5): another one shown here needs "Allow access" to become it.
  const hostGranted = useGranted(aiActive);
  const granted = hostGranted === undefined ? undefined : hostGranted && prefs?.provider === aiActive;
  // Answers are kept with the provider and key they are for: anything else counts as still loading.
  const asking = aiActive && granted === true ? `${aiActive}|${row?.ending ?? ''}` : undefined;
  const [list, setList] = useState<{ for: string; state: ListState }>();
  const [keyError, setKeyError] = useState<{ for: string; error?: Extract<AiReply, { type: 'error' }>['error'] }>();
  useEffect(() => {
    if (!asking) return;
    const provider = asking.split('|')[0] as RemoteProviderId;
    const ctl = new AbortController();
    void askOnce(connectAi, { type: 'models', provider }, ctl.signal).then((r) => {
      if (ctl.signal.aborted) return;
      const state = listOf(r);
      setList({ for: asking, state });
      // Nothing picked and the list's default is not the suggested model: keep it, so the AiHome row shows the same one.
      if (defaultToKeep(provider, undefined, state)) void writePrefs(browser.storage.local, (x) => {
        const keep = defaultToKeep(provider, x.models[provider], state);
        return keep ? withModel(x, provider, keep) : x;
      });
    });
    if (provider === 'openrouter') void askOnce(connectAi, { type: 'checkKey', provider }, ctl.signal).then((r) => void (!ctl.signal.aborted && setKeyError({ for: asking, ...(r.type === 'error' ? { error: r.error } : {}) })));
    return () => ctl.abort();
  }, [asking]);
  const keyRefused = asking && keyError?.for === asking ? keyError.error : undefined;

  // A new screen: focus goes to its title (not on the first one, so opening the tab keeps focus on the tab).
  const shown = useRef<string>(undefined);
  useEffect(() => {
    if (shown.current !== undefined && shown.current !== screen) heading.current?.focus();
    if (screen) shown.current = screen;
  }, [screen]);

  /** Opens a screen with empty passphrase fields and no errors. */
  const go = (to: Nav | undefined, change = false) => {
    setNav(to ? { to, change } : undefined);
    setErrors({});
    setNote(undefined);
    setAccessNote(undefined);
    setPass('');
    setRepeat('');
    setCurrent('');
  };

  /** Runs one step with the busy state; passphrase fields are always emptied. */
  const act = async (fn: () => Promise<Errors | undefined>, done: string, after?: () => void): Promise<boolean> => {
    setBusy(true);
    setErrors({});
    setNote(undefined);
    setAccessNote(undefined);
    let bad: Errors | undefined;
    try {
      bad = await fn();
    } catch {
      bad = { form: t.storeFailed };
    }
    setPass('');
    setRepeat('');
    setCurrent('');
    if (bad) setErrors(bad);
    else {
      setNote(done);
      after?.();
    }
    await refresh();
    setBusy(false);
    return !bad;
  };
  const submit = (fn: () => void) => (e: FormEvent) => {
    e.preventDefault();
    if (!busy) fn();
  };

  if (!status || !screen || !prefs) return null;
  if (localOpen ?? isLocalProvider(prefs.provider)) {
    return (
      <section className="flow ai" aria-labelledby="ai-h">
        <AiLocal prefs={prefs} onBack={() => setLocalOpen(false)} />
      </section>
    );
  }
  const unlockedVault = status.hasVault && !status.locked;
  const lockedName = nameOf(status.providers.find((p) => p.id === active && p.saved)?.id ?? status.providers.find((p) => p.saved)?.id);

  /** After the access question for a new provider: granted makes it the chosen one; refused keeps the previous choice (AC-8). */
  const settle = async (p: RemoteProviderId, asked: Promise<AccessResult>) => {
    const result = await asked;
    const [now, st] = await Promise.all([readPrefs(browser.storage.local), store.status()]);
    if (result === 'granted') {
      await writePrefs(browser.storage.local, (x) => withProvider(x, p));
      setPicked(p);
    }
    // The key status could not be read: a granted choice is kept above; the error shows.
    if (!st.ok) return setErrors({ form: st.error });
    const after = afterAccess(now, p, result, st.value);
    setPicked(after.active);
    setAccessNote(after.note);
  };

  const add = (p: Provider, k: string, asked?: Promise<AccessResult>) =>
    void act(() => addKey(store, p, k, !!nav?.change && !!row?.saved), t.added(nameOf(p)), () => {
      setPicked(p);
      setLocalOpen(false);
      setNav(undefined);
    }).then((ok) => void (ok && asked && isRemoteProvider(p) && settle(p, asked)));
  const openLocal = () => {
    go(undefined);
    setLocalOpen(true);
  };

  /** "Allow access" for the active provider, straight from the click (AC-10: asked again after the grant was removed). */
  const allow = (p: RemoteProviderId) =>
    void requestAccess(browser, p).then(async (result) => {
      if (result === 'granted') {
        await writePrefs(browser.storage.local, (x) => withProvider(x, p));
        setAccessNote(undefined);
      } else setAccessNote(t.accessRefused(nameOf(p)));
    });

  /** "Sign in with OpenRouter": a locked saved OpenRouter key is replaced only after "Replace key", like a pasted one. */
  const startSignIn = () => {
    if (replacesLocked(status, 'openrouter')) return setReplacing({ provider: 'openrouter', signIn: true });
    signIn.start();
  };

  const keepAs = (saved: boolean) => {
    if (!row || saved === row.saved) return;
    if (!saved) return void act(async () => (await store.keep(row.id, { save: false })).ok ? undefined : { keep: t.storeFailed }, t.sessionNote);
    if (!status.hasVault) return go('passphrase');
    if (status.locked) return setErrors({ keep: t.unlockFirst });
    void act(async () => {
      const r = await store.keep(row.id, { save: true });
      return r.ok ? undefined : { keep: r.error };
    }, t.savedNote);
  };

  const top = (
    <>
      {errors.form && (
        <p role="alert" className="notice bad">
          {errors.form}
        </p>
      )}
      {accessNote && (
        <p role="alert" className="notice bad">
          {accessNote}
        </p>
      )}
      <p role="status" className="muted ai-status">
        {busy ? t.working : note}
      </p>
    </>
  );
  const title = (text: string) => (
    <h2 id="ai-h" ref={heading} tabIndex={-1}>
      {text}
    </h2>
  );

  return (
    <section className="flow ai" aria-labelledby="ai-h" aria-busy={busy}>
      {screen === 'entry' && signIn.phase !== 'form' && <SignInWait s={signIn} title={title} onStart={startSignIn} />}
      {screen === 'entry' && signIn.phase === 'form' && (
        <>
          <form id="ai-form" className="stack" onSubmit={submit(() => {
            const k = key;
            const change = !!nav?.change && !!active;
            const p = change && active ? active : provider;
            // Issue 30 AC-8: choosing a provider asks for its host first, straight from the click (nothing awaited before).
            const asked = !change && k.trim() && isRemoteProvider(p) ? requestAccess(browser, p) : undefined;
            // The key field is emptied at every try (AC-16, AC-27).
            setKey('');
            if (k.trim() && replacesLocked(status, p)) setReplacing({ provider: p, key: k, asked });
            else add(p, k, asked);
          })}>
            {title(nav?.change ? t.changeKeyTitle : t.entryTitle)}
            {top}
            {!nav?.change && <p>{t.entryNote}</p>}
            {nav?.change ? (
              <p>
                <strong>{nameOf(active)}</strong>
              </p>
            ) : (
              <div className="field">
                <label htmlFor="ai-provider">{t.provider}</label>
                <select id="ai-provider" value={provider} onChange={(e) => setProvider(e.target.value)} disabled={busy}>
                  {PROVIDERS.map((id) => (
                    <option key={id} value={id}>
                      {nameOf(id)}
                    </option>
                  ))}
                </select>
              </div>
            )}
            {!nav?.change && provider === 'openrouter' && <SignInStart s={signIn} disabled={busy} onStart={startSignIn} />}
            <Secret id="ai-key" label={t.key} value={key} set={setKey} error={errors.key} disabled={busy} />
          </form>
          <div className="p-foot sheet-foot">
            {nav && (
              <button type="button" className="secondary" disabled={busy} onClick={() => go(undefined)}>
                {t.back}
              </button>
            )}
            <button type="button" className="secondary" disabled={busy} onClick={openLocal}>
              {t.local.open}
            </button>
            <button type="submit" form="ai-form" disabled={busy}>
              {t.useKey}
            </button>
          </div>
        </>
      )}

      {screen === 'manage' && row && (
        <>
          <div className="stack">
            {title(t.title)}
            {top}
            <div className="ai-row">
              <span className="grow">
                <strong>{nameOf(row.id)}</strong>
                <span className="muted hint">
                  {t.keyEnding} <span className="mono">…{row.ending}</span>
                </span>
              </span>
              {row.saved && <span className="chip ok">{t.unlockedChip}</span>}
            </div>
            {aiActive && granted === false && (
              <div className="ai-access">
                <span>{t.needsAccessLine(nameOf(aiActive))}</span>
                <button type="button" className="secondary" disabled={busy} onClick={() => allow(aiActive)}>
                  {t.allowAccess}
                </button>
              </div>
            )}
            {aiActive && keyRefused && (
              <AiErrorBox error={keyRefused} provider={aiActive}>
                <button type="button" className="secondary" disabled={busy} onClick={() => go('entry', true)}>
                  {t.changeKey}
                </button>
              </AiErrorBox>
            )}
            {aiActive && <ModelSelect provider={aiActive} remembered={prefs.models[aiActive]} list={asking ? (list?.for === asking ? list.state : 'loading') : undefined} disabled={busy} />}
            <fieldset className="ai-keep" disabled={busy}>
              <legend>{t.keep}</legend>
              {([false, true] as const).map((saved) => (
                <label key={String(saved)}>
                  <input type="radio" name="ai-keep" checked={row.saved === saved} onChange={() => keepAs(saved)} aria-describedby={errors.keep ? 'ai-keep-err' : undefined} />
                  {saved ? t.keepSaved : t.keepSession}
                </label>
              ))}
              {errors.keep && (
                <span id="ai-keep-err" className="err" role="alert">
                  {errors.keep}
                </span>
              )}
            </fieldset>
            <div className="row">
              <button type="button" className="secondary" disabled={busy} onClick={() => void act(async () => form(await store.lock()), t.lockedNow)}>
                {t.lockNow}
              </button>
              <button type="button" className="secondary" disabled={busy} onClick={() => go('entry', true)}>
                {t.changeKey}
              </button>
              <button
                type="button"
                className="secondary"
                disabled={busy}
                onClick={() => {
                  setProvider(PROVIDERS.find((id) => id !== row.id) ?? row.id);
                  go('entry');
                }}
              >
                {t.anotherProvider}
              </button>
              <button type="button" className="secondary" disabled={busy} onClick={openLocal}>
                {t.local.open}
              </button>
              {unlockedVault && (
                <button type="button" className="secondary" disabled={busy} onClick={() => go('change')}>
                  {t.changePassphrase}
                </button>
              )}
            </div>
            <div className="ai-forget">
              <button type="button" className="danger" disabled={busy} aria-describedby={row.id === 'openrouter' ? 'ai-forget-help ai-forget-or' : 'ai-forget-help'} onClick={() =>
                  void act(async () => {
                    const bad = form(await store.forget(row.id));
                    if (bad || !isRemoteProvider(row.id)) return bad;
                    // Issue 30 AC-9: removing the provider removes its host grant and the choice.
                    const id = row.id;
                    await writePrefs(browser.storage.local, (x) => (x.provider === id ? { models: x.models } : x));
                    return (await removeAccess(browser, id)) ? undefined : { form: t.removeFailed };
                  }, t.forgotten(nameOf(row.id)), () => setPicked(undefined))
                }>
                {t.forget}
              </button>
              <span id="ai-forget-help" className="hint muted">
                {t.forgetHelp}
              </span>
              {row.id === 'openrouter' && <DeleteAtOpenRouter />}
            </div>
          </div>
          <div className="p-foot sheet-foot">
            <button type="button" disabled={busy} onClick={() => onDone?.()}>
              {t.done}
            </button>
          </div>
        </>
      )}

      {screen === 'passphrase' && (
        <>
          <form id="ai-form" className="stack" onSubmit={submit(() => void act(() => saveWithNewPassphrase(store, active ?? '', pass, repeat), t.savedNote, () => setNav(undefined)))}>
            {title(t.saveTitle)}
            {top}
            <p>{t.saveNote}</p>
            <Secret id="ai-pass" label={t.passphrase} hint={t.passphraseHint} value={pass} set={setPass} error={errors.pass} fresh disabled={busy} />
            <Secret id="ai-repeat" label={t.repeat} value={repeat} set={setRepeat} error={errors.repeat} fresh disabled={busy} />
            <div className="ai-box">
              <strong>{t.noRecoveryTitle}</strong>
              <span>{t.noRecovery}</span>
            </div>
          </form>
          <div className="p-foot sheet-foot">
            <button type="button" className="secondary" disabled={busy} onClick={() => go(undefined)}>
              {t.back}
            </button>
            <button type="submit" form="ai-form" disabled={busy}>
              {t.saveKey}
            </button>
          </div>
        </>
      )}

      {screen === 'unlock' && (
        <>
          <form id="ai-form" className="stack" onSubmit={submit(() => {
            const who = status.providers.find((p) => p.id === active && p.saved)?.id ?? status.providers.find((p) => p.saved)?.id;
            void act(() => unlock(store, pass), t.unlocked, () => setPicked(who));
          })}>
            {title(t.unlockTitle)}
            {top}
            <p>
              {t.unlockYour} <span className="chip">{lockedName}</span> {t.unlockLocked}
            </p>
            <Secret id="ai-unlock" label={t.passphrase} value={pass} set={setPass} error={errors.pass} disabled={busy} />
            <div className="ai-forget">
              <span id="ai-forgot" className="hint muted">
                {t.forgotIt}
              </span>
              <button type="button" className="danger" disabled={busy} aria-describedby="ai-forgot" onClick={() => setConfirming(true)}>
                {t.forgetSaved}
              </button>
            </div>
          </form>
          <div className="p-foot sheet-foot">
            <button type="button" className="secondary" disabled={busy} onClick={() => go('entry')}>
              {t.anotherKey}
            </button>
            <button type="submit" form="ai-form" disabled={busy}>
              {t.unlock}
            </button>
          </div>
        </>
      )}

      {screen === 'change' && (
        <>
          <form id="ai-form" className="stack" onSubmit={submit(() => void act(() => changePassphrase(store, current, pass, repeat), t.changed, () => setNav(undefined)))}>
            {title(t.changePassphrase)}
            {top}
            <Secret id="ai-current" label={t.currentPassphrase} value={current} set={setCurrent} error={errors.current} disabled={busy} />
            <Secret id="ai-next" label={t.newPassphrase} hint={t.passphraseHint} value={pass} set={setPass} error={errors.next} fresh disabled={busy} />
            <Secret id="ai-repeat" label={t.repeatNew} value={repeat} set={setRepeat} error={errors.repeat} fresh disabled={busy} />
          </form>
          <div className="p-foot sheet-foot">
            <button type="button" className="secondary" disabled={busy} onClick={() => go(undefined)}>
              {t.back}
            </button>
            <button type="submit" form="ai-form" disabled={busy}>
              {t.changePassphrase}
            </button>
          </div>
        </>
      )}

      {replacing && (
        <Confirm
          title={t.replaceSavedTitle}
          text={t.replaceSavedText}
          action={t.replaceSaved}
          onNo={() => setReplacing(undefined)}
          onYes={() => {
            setReplacing(undefined);
            if ('signIn' in replacing) signIn.start();
            else add(replacing.provider, replacing.key, replacing.asked);
          }}
        />
      )}

      {confirming && (
        <Confirm
          title={t.forgetSavedTitle}
          text={t.forgetSavedText}
          action={t.forgetSaved}
          onNo={() => setConfirming(false)}
          onYes={() => {
            setConfirming(false);
            void act(async () => form(await store.forgetAllSaved()), t.forgetSavedDone, () => {
              setPicked(undefined);
              setNav(undefined);
            });
          }}
        />
      )}
    </section>
  );
}
