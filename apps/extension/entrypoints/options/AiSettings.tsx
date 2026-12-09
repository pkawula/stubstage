import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Confirm } from '../sidepanel/Confirm';
import { keyStore, type KeyResult, type KeyStatus, type SessionArea } from '../../shared/key-store';
import { idbVault } from '../../shared/key-vault';
import { en } from '../../shared/text/en';

const t = en.ai;
/** The providers offered here until issue 30 owns the list. */
const PROVIDERS = Object.keys(t.providers);
const nameOf = (id: string) => t.providers[id] ?? id;

const store = keyStore({ session: browser.storage.session as unknown as SessionArea, vault: idbVault() });

/** AI settings (issue 29): keys stay on this computer, in memory or saved under a passphrase. No part of a key is ever shown. */
export function AiSettings() {
  const [status, setStatus] = useState<KeyStatus>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [note, setNote] = useState<string>();
  const [provider, setProvider] = useState(PROVIDERS[0] ?? '');
  const [key, setKey] = useState('');
  const [save, setSave] = useState(false);
  const [pass, setPass] = useState('');
  const [unlockPass, setUnlockPass] = useState('');
  const [oldPass, setOldPass] = useState('');
  const [newPass, setNewPass] = useState('');
  const [confirming, setConfirming] = useState(false);

  const refresh = useCallback(() => store.status().then((r) => (r.ok ? setStatus(r.value) : setError(r.error))), []);
  useEffect(() => {
    void refresh();
    // Another settings page (or the browser) changed the keys.
    const changed = (_c: unknown, area: string) => void (area === 'session' && refresh());
    browser.storage.onChanged.addListener(changed);
    return () => browser.storage.onChanged.removeListener(changed);
  }, [refresh]);

  /** Runs one store call with the busy state; passphrase fields are always emptied. */
  const act = async (fn: () => Promise<KeyResult<unknown>>, done: string, after?: () => void) => {
    setBusy(true);
    setError(undefined);
    setNote(undefined);
    const r = await fn();
    setPass('');
    setUnlockPass('');
    setOldPass('');
    setNewPass('');
    if (r.ok) {
      setNote(done);
      after?.();
    } else setError(r.error);
    await refresh();
    setBusy(false);
  };
  const submit = (fn: () => void) => (e: FormEvent) => {
    e.preventDefault();
    if (!busy) fn();
  };

  if (!status) return null;
  const locked = status.hasVault && status.locked;
  const unlocked = status.hasVault && !status.locked;
  const creating = save && !status.hasVault;

  const add = () =>
    act(
      async () => {
        if (creating) {
          const made = await store.createPassphrase(pass);
          if (!made.ok) return made;
        }
        return store.setKey(provider, key, { save });
      },
      t.added(nameOf(provider)),
      () => setKey(''),
    );

  return (
    <section className="stack ai" aria-labelledby="ai-title" aria-busy={busy}>
      <h2 id="ai-title">{t.title}</h2>
      <p className="muted">{t.intro}</p>
      {error && (
        <p role="alert" className="notice bad">
          {error}
        </p>
      )}
      <p role="status" className="muted">
        {busy ? t.working : note}
      </p>

      {locked && (
        <form className="stack" onSubmit={submit(() => void act(() => store.unlock(unlockPass), t.unlocked))} aria-labelledby="ai-unlock-title">
          <h3 id="ai-unlock-title">{t.unlockTitle}</h3>
          <p>{t.unlockNote}</p>
          <label className="field">
            {t.passphrase}
            <input type="password" autoComplete="off" value={unlockPass} onChange={(e) => setUnlockPass(e.target.value)} disabled={busy} />
          </label>
          <div className="row">
            <button type="submit" disabled={busy}>
              {t.unlock}
            </button>
          </div>
          <p className="hint">{t.forgotNote}</p>
          <div className="row">
            <button type="button" className="secondary" disabled={busy} onClick={() => setConfirming(true)}>
              {t.forgetSaved}
            </button>
          </div>
        </form>
      )}

      {status.providers.length === 0 ? (
        <p>{t.none}</p>
      ) : (
        <ul className="plain stack" aria-label={t.title}>
          {status.providers.map((p) => (
            <li key={p.id} className="row ai-key">
              <span className="grow">
                <strong>{nameOf(p.id)}</strong>
              </span>
              <span className="chip">{p.inMemory ? (p.saved ? t.saved : t.inMemory) : t.locked}</span>
              <button type="button" className="secondary" disabled={busy} aria-label={t.forgetLabel(nameOf(p.id))} onClick={() => void act(() => store.forget(p.id), t.forgotten(nameOf(p.id)))}>
                {t.forget}
              </button>
            </li>
          ))}
        </ul>
      )}

      <form className="stack" onSubmit={submit(() => void add())} aria-label={t.add}>
        <label className="field">
          {t.provider}
          <select value={provider} onChange={(e) => setProvider(e.target.value)} disabled={busy}>
            {PROVIDERS.map((id) => (
              <option key={id} value={id}>
                {nameOf(id)}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          {t.key}
          <input type="password" autoComplete="off" spellCheck={false} value={key} onChange={(e) => setKey(e.target.value)} disabled={busy} />
        </label>
        <label className="check">
          <input type="checkbox" checked={save && !locked} disabled={busy || locked} onChange={(e) => setSave(e.target.checked)} />
          {t.save}
        </label>
        {locked && <p className="hint">{t.unlockFirst}</p>}
        {creating && (
          <fieldset className="sub">
            <legend>{t.createTitle}</legend>
            <p className="hint">{t.createNote}</p>
            <label className="field">
              {t.passphrase}
              <input type="password" autoComplete="new-password" value={pass} onChange={(e) => setPass(e.target.value)} disabled={busy} aria-describedby="ai-pass-hint" />
            </label>
            <p id="ai-pass-hint" className="hint">
              {t.passphraseHint}
            </p>
          </fieldset>
        )}
        <div className="row">
          <button type="submit" disabled={busy}>
            {t.add}
          </button>
        </div>
      </form>

      {unlocked && (
        <>
          <div className="row">
            <button type="button" className="secondary" disabled={busy} onClick={() => void act(() => store.lock(), t.lockedNow)}>
              {t.lockNow}
            </button>
          </div>
          <form className="stack" onSubmit={submit(() => void act(() => store.changePassphrase(oldPass, newPass), t.changed))} aria-labelledby="ai-change-title">
            <h3 id="ai-change-title">{t.changeTitle}</h3>
            <label className="field">
              {t.currentPassphrase}
              <input type="password" autoComplete="off" value={oldPass} onChange={(e) => setOldPass(e.target.value)} disabled={busy} />
            </label>
            <label className="field">
              {t.newPassphrase}
              <input type="password" autoComplete="new-password" value={newPass} onChange={(e) => setNewPass(e.target.value)} disabled={busy} aria-describedby="ai-new-hint" />
            </label>
            <p id="ai-new-hint" className="hint">
              {t.passphraseHint}
            </p>
            <div className="row">
              <button type="submit" disabled={busy}>
                {t.changeTitle}
              </button>
            </div>
          </form>
          <div className="row">
            <button type="button" className="secondary" disabled={busy} onClick={() => setConfirming(true)}>
              {t.forgetSaved}
            </button>
          </div>
        </>
      )}

      {confirming && (
        <Confirm
          title={t.forgetSavedTitle}
          text={t.forgetSavedText}
          action={t.forgetSaved}
          onNo={() => setConfirming(false)}
          onYes={() => {
            setConfirming(false);
            void act(() => store.forgetAllSaved(), t.forgetSavedDone, () => setSave(false));
          }}
        />
      )}
    </section>
  );
}
