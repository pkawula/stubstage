import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Confirm } from './Confirm';
import { keyStore, type KeyResult, type KeyStatus, type Provider, type SessionArea } from '../../shared/key-store';
import { idbVault } from '../../shared/key-vault';
import { activeOf, addKey, changePassphrase, replacesLocked, saveStepOf, saveWithNewPassphrase, screenOf, unlock, unlockAndSave, type Errors, type Nav } from '../../shared/ai-view';
import { text as ui } from '../../shared/text/text';
import { providerName } from '../../shared/text/compose';
import { AI_PROVIDERS, isLocalProvider, isRemoteProvider, type RemoteProviderId } from '../../shared/ai/types';
import { askOnce, type AiReply } from '../../shared/ai-port';
import { afterAccess, defaultToKeep, readPrefs, removeAccess, requestAccess, withModel, withProvider, writePrefs, type AccessResult, type ListState } from '../../shared/ai-settings-view';
import { AiErrorBox, connectAi, ModelSelect, useGranted, usePrefs } from './AiParts';
import { AiLocal } from './AiLocal';
import { DeleteAtOpenRouter, KeepChoice, SignInStart, SignInWait, useSignIn } from './AiSignIn';

const t = ui.ai;
/** The supported AI providers (issue 30). */
const PROVIDERS: readonly string[] = AI_PROVIDERS;
const listOf = (r: AiReply): ListState => (r.type === 'models' ? { ok: true, models: r.models, ...(r.preselected === undefined ? {} : { preselected: r.preselected }) } : { ok: false, error: r.type === 'error' ? r.error : { kind: 'provider' } });
/** A private-use character that stands for the provider chip while the message is formatted. */
const CHIP = '\uE000';
const nameOf = (id: string | undefined) => (id ? providerName(id) : '');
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
export function AiTab({ onDone, onBack }: { onDone?: () => void; onBack?: () => void }) {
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
  /** The passphrase or unlock screen was opened to save a signed-in key ("On this computer" chosen before sign-in, #31). */
  const [afterSignIn, setAfterSignIn] = useState(false);
  const prefs = usePrefs();
  const [pickedProvider, setProvider] = useState<string>();
  const [key, setKey] = useState('');
  const [pass, setPass] = useState('');
  const [repeat, setRepeat] = useState('');
  const [current, setCurrent] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);
  // The chosen provider is the one the key entry offers (not the first in the list).
  const chosen = prefs?.provider;
  const provider = pickedProvider ?? (chosen && PROVIDERS.includes(chosen) ? chosen : (PROVIDERS[0] ?? ''));

  const refresh = useCallback(() => store.status().then((r) => (r.ok ? setStatus(r.value) : setErrors({ form: r.error }))), []);
  useEffect(() => {
    void refresh();
    // Another panel (or the browser) changed the keys.
    const changed = (_c: unknown, area: string) => void (area === 'session' && refresh());
    browser.storage.onChanged.addListener(changed);
    return () => browser.storage.onChanged.removeListener(changed);
  }, [refresh]);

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
    setAfterSignIn(false);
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
  /** "On this computer" chosen before sign-in: the signed-in key goes through the #29 save flow. */
  const saveSignedIn = async () => {
    const st = await store.status();
    if (!st.ok) return setErrors({ form: st.error });
    const step = saveStepOf(st.value);
    if (step === 'save') return void act(async () => form(await store.keep('openrouter', { save: true })), t.signIn.done({ how: t.savedNote }));
    go(step);
    setAfterSignIn(true);
  };
  // Sign in with OpenRouter (#31): the worker stored the key (memory only), and the host was granted with `identity`. The same
  // next screen as after a pasted OpenRouter key whose access was allowed (AC-5): AI settings, OpenRouter chosen. With "On this
  // computer" chosen before, the #29 save flow follows: a new passphrase, an unlock, or the save straight away.
  const signIn = useSignIn((save) => {
    setNav(undefined);
    setErrors({});
    setAccessNote(undefined);
    setAfterSignIn(false);
    setPicked('openrouter');
    setLocalOpen(false);
    setNote(t.signIn.done({ how: t.sessionNote }));
    void writePrefs(browser.storage.local, (x) => withProvider(x, 'openrouter'))
      .then(refresh)
      .then(() => (save ? saveSignedIn() : undefined));
  });
  /** Back from the passphrase or unlock screen; one opened to save a signed-in key says the key stays until the browser closes. */
  const back = () => {
    const kept = afterSignIn;
    go(undefined);
    if (kept) setNote(t.signIn.notSaved);
  };
  /** The key was saved: back to AI settings (the note stays). */
  const closeSave = () => {
    setNav(undefined);
    setAfterSignIn(false);
  };
  const submit = (fn: () => void) => (e: FormEvent) => {
    e.preventDefault();
    if (!busy) fn();
  };

  if (!status || !screen || !prefs) return null;
  if (localOpen ?? isLocalProvider(prefs.provider)) {
    return (
      <section className="flow ai" aria-labelledby="ai-h">
        <AiLocal prefs={prefs} onBack={() => (localOpen === undefined && onBack ? onBack() : setLocalOpen(false))} />
      </section>
    );
  }
  const unlockedVault = status.hasVault && !status.locked;
  // One message holds the provider, so a language puts it where its word order needs it; the chip takes the place of a private-use mark.
  const [unlockPre = '', unlockPost = ''] = t.unlockNote({ provider: CHIP }).split(CHIP);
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
    void act(() => addKey(store, p, k, !!nav?.change && !!row?.saved), t.added({ name: nameOf(p) }), () => {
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
      } else setAccessNote(t.accessRefused({ name: nameOf(p) }));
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
            {(nav || onBack) && (
              <button type="button" className="secondary" disabled={busy} onClick={() => (nav ? go(undefined) : onBack?.())}>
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
                <span>{t.needsAccessLine({ name: nameOf(aiActive) })}</span>
                <button type="button" className="secondary" disabled={busy} onClick={() => allow(aiActive)}>
                  {t.allowAccess}
                </button>
              </div>
            )}
            {aiActive && keyRefused && (
              <AiErrorBox error={keyRefused} provider={aiActive}>
                <button type="button" className="secondary" disabled={busy} onClick={() => go('entry', true)}>
                  {ui.ai.changeKeyTitle}
                </button>
              </AiErrorBox>
            )}
            {aiActive && <ModelSelect provider={aiActive} remembered={prefs.models[aiActive]} list={asking ? (list?.for === asking ? list.state : 'loading') : undefined} disabled={busy} />}
            <KeepChoice name="ai-keep" saved={row.saved} onChange={keepAs} disabled={busy} error={errors.keep} />
            <div className="row">
              <button type="button" className="secondary" disabled={busy} onClick={() => void act(async () => form(await store.lock()), t.lockedNow)}>
                {t.lockNow}
              </button>
              <button type="button" className="secondary" disabled={busy} onClick={() => go('entry', true)}>
                {ui.ai.changeKeyTitle}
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
                  }, t.forgotten({ name: nameOf(row.id) }), () => setPicked(undefined))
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
          <form id="ai-form" className="stack" onSubmit={submit(() => void act(() => saveWithNewPassphrase(store, active ?? '', pass, repeat), afterSignIn ? t.signIn.done({ how: t.savedNote }) : t.savedNote, closeSave))}>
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
            <button type="button" className="secondary" disabled={busy} onClick={back}>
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
            if (afterSignIn) return void act(() => unlockAndSave(store, 'openrouter', pass), t.signIn.done({ how: t.savedNote }), closeSave);
            const who = status.providers.find((p) => p.id === active && p.saved)?.id ?? status.providers.find((p) => p.saved)?.id;
            void act(() => unlock(store, pass), t.unlocked, () => setPicked(who));
          })}>
            {title(t.unlockTitle)}
            {top}
            <p>
              {unlockPre}
              <span className="chip">{lockedName}</span>
              {unlockPost}
            </p>
            <Secret id="ai-unlock" label={t.passphrase} value={pass} set={setPass} error={errors.pass} disabled={busy} />
            {/* Saving a signed-in key: "Forget the saved key" would drop it too, so only Back (it stays until the browser closes). */}
            {!afterSignIn && (
              <div className="ai-forget">
                <span id="ai-forgot" className="hint muted">
                  {t.forgotIt}
                </span>
                <button type="button" className="danger" disabled={busy} aria-describedby="ai-forgot" onClick={() => setConfirming(true)}>
                  {t.forgetSaved}
                </button>
              </div>
            )}
          </form>
          <div className="p-foot sheet-foot">
            {afterSignIn ? (
              <button type="button" className="secondary" disabled={busy} onClick={back}>
                {t.back}
              </button>
            ) : (
              <>
                {onBack && (
                  <button type="button" className="secondary" disabled={busy} onClick={onBack}>
                    {t.back}
                  </button>
                )}
                <button type="button" className="secondary" disabled={busy} onClick={() => go('entry')}>
                  {t.anotherKey}
                </button>
              </>
            )}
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
