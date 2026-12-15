import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { LanguageModelApi } from '../../shared/ai/types';
import { askOnce, type AiReply } from '../../shared/ai-port';
import { OLLAMA_ORIGIN, ollamaAddress } from '../../shared/ai/types';
import { chromeAvailability, chromeState, detectOs, methodsFor, ollamaHelp, ollamaState, ownOrigin, PULL_COMMAND, startDownload, stepsFor, troubleFor, type Availability, type Method } from '../../shared/ai-local-view';
import { ollamaOf, withOllama, withProvider, writePrefs, type AiPrefs, type ListState } from '../../shared/ai-settings-view';
import { text as ui } from '../../shared/text/text';
import { AiErrorBox, connectAi, ModelSelect } from './AiParts';

const t = ui.ai;
const l = t.local;
/** A step or a trouble text: a line, and sometimes what its command is for. */
type Step = { text: string; what?: string };
const listOf = (r: AiReply): ListState => (r.type === 'models' ? { ok: true, models: r.models, ...(r.preselected === undefined ? {} : { preselected: r.preselected }) } : { ok: false, error: r.type === 'error' ? r.error : { kind: 'provider' } });
const languageModel = () => (globalThis as unknown as { LanguageModel?: LanguageModelApi }).LanguageModel;

/** A command in a box with a copy button that copies exactly this text (AC-10, AC-11). */
function Command({ text, what }: { text: string; what: string }) {
  const [done, setDone] = useState(false);
  return (
    <div className="ai-cmd">
      <code className="mono">{text}</code>
      <button
        type="button"
        className="secondary"
        aria-label={l.copyLabel({ what })}
        onClick={() => void navigator.clipboard.writeText(text).then(() => setDone(true), () => setDone(false))}
      >
        {done ? l.copied : ui.common.copy}
      </button>
    </div>
  );
}

/** The steps to let Stubstage call Ollama, for the way Ollama runs on this computer; the user's own system first. */
function Setup({ address }: { address: string }) {
  const origin = ownOrigin((p) => browser.runtime.getURL(p as '/'));
  const os = detectOs(navigator as Parameters<typeof detectOs>[0]);
  const methods = methodsFor(os);
  const [method, setMethod] = useState<Method>(methods[0]!);
  return (
    <div className="stack">
      <div role="tablist" aria-label={l.methodLabel} className="tabs">
        {methods.map((m) => (
          <button key={m} type="button" role="tab" id={`ai-m-${m}`} aria-selected={m === method} aria-controls="ai-steps" onClick={() => setMethod(m)}>
            {l.methods[m]}
          </button>
        ))}
      </div>
      <div role="tabpanel" id="ai-steps" aria-labelledby={`ai-m-${method}`} className="stack">
        {stepsFor(method, origin, address, os).map((s) => (
          <div key={s.id} className="stack">
            <span>{(l.steps[s.id] as Step).text}</span>
            {s.command !== undefined && <Command text={s.command} what={(l.steps[s.id] as Step).what ?? s.id} />}
          </div>
        ))}
      </div>
    </div>
  );
}

/** Common problems, per system. Open by itself while Ollama is not running or refuses Stubstage; otherwise behind "Having trouble?". */
function Trouble({ address, open }: { address: string; open: boolean }) {
  const origin = ownOrigin((p) => browser.runtime.getURL(p as '/'));
  const list = troubleFor(detectOs(navigator as Parameters<typeof detectOs>[0]), origin, address);
  return (
    <details open={open || undefined} key={open ? 'open' : 'closed'}>
      <summary>{open ? l.troubleTitle : l.troubleOpen}</summary>
      <div className="stack">
        {list.map((item) => (
          <div key={item.id} className="stack">
            <strong>{l.troubleHeadings[item.id]}</strong>
            {item.items.map((i) => (
              <div key={i.key} className="stack">
                <span>{(l.trouble[i.key] as Step).text}</span>
                {i.command !== undefined && <Command text={i.command} what={(l.trouble[i.key] as Step).what ?? i.key} />}
              </div>
            ))}
          </div>
        ))}
      </div>
    </details>
  );
}

/** The Ollama address: this computer only (KEY-STORAGE rule 5); kept with the AI settings, never with the keys. */
function Address({ prefs }: { prefs: AiPrefs }) {
  const current = ollamaOf(prefs);
  const [typed, setTyped] = useState<{ for: string; text: string }>();
  // What is typed counts only for the stored address it was typed over: a change from outside (Reset, another window) shows the stored one.
  const text = typed?.for === current ? typed.text : current;
  const setText = (v: string) => setTyped({ for: current, text: v });
  const [error, setError] = useState<string>();
  const shownError = error ?? (prefs.ollamaBad || !ollamaAddress(text) ? l.addressInvalid : undefined);
  const save = async (value: string | undefined) => {
    setError(undefined);
    if (!(await writePrefs(browser.storage.local, (x) => withOllama(x, value)))) setError(l.addressNotSaved);
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const ok = ollamaAddress(text);
    if (!ok) return setError(l.addressInvalid);
    setText(ok);
    void save(ok);
  };
  const reset = () => {
    setText(OLLAMA_ORIGIN);
    void save(undefined);
  };
  return (
    <form className="stack" onSubmit={submit} noValidate>
      <label className="field">
        {l.addressLabel}
        <input className="mono" dir="ltr" value={text} onChange={(e) => setText(e.target.value)} spellCheck={false} autoComplete="off" aria-invalid={shownError ? true : undefined} aria-describedby={shownError ? 'ai-addr-err' : 'ai-addr-hint'} />
      </label>
      <span id="ai-addr-hint" className="muted hint">
        {l.addressHint}
      </span>
      {shownError && (
        <p id="ai-addr-err" role="alert" className="notice bad">
          {shownError}
        </p>
      )}
      <div className="row">
        <button type="submit" className="secondary" disabled={!ollamaAddress(text)}>
          {l.addressSave}
        </button>
        <button type="button" className="secondary" disabled={current === OLLAMA_ORIGIN && text === OLLAMA_ORIGIN && !prefs.ollamaBad} onClick={reset}>
          {l.addressReset}
        </button>
      </div>
    </form>
  );
}

/**
 * Design AiLocal: use Ollama or Chrome's built-in model. No key, no passphrase, no host grant (#32 AC-8, AC-13): Ollama is
 * reached with `OLLAMA_ORIGINS` (CORS) alone. The Chrome option is not shown when the browser has no usable model.
 */
export function AiLocal({ prefs, onBack }: { prefs: AiPrefs; onBack: () => void }) {
  const heading = useRef<HTMLHeadingElement>(null);
  const [check, setCheck] = useState(0);
  const [list, setList] = useState<{ for: number; state: ListState }>();
  const [avail, setAvail] = useState<Availability>();
  const [progress, setProgress] = useState<number>();
  const [failed, setFailed] = useState(false);

  // The worker serves only the chosen provider (KEY-STORAGE rule 5): Ollama is checked once it is the chosen one ("Use Ollama").
  const asked = prefs.provider === 'ollama';
  useEffect(() => {
    if (!asked) return;
    const ctl = new AbortController();
    void askOnce(connectAi, { type: 'models', provider: 'ollama' }, ctl.signal).then((r) => void (!ctl.signal.aborted && setList({ for: check, state: listOf(r) })));
    return () => ctl.abort();
  }, [check, asked, prefs.ollama]);
  useEffect(() => {
    let live = true;
    void chromeAvailability(languageModel()).then((a) => live && setAvail(a));
    return () => void (live = false);
  }, []);

  const state: ListState = asked && list?.for === check ? list.state : 'loading';
  const help = asked ? ollamaHelp(state) : undefined;
  const ollama = ollamaState(state);
  const cstate = progress !== undefined ? 'downloading' : chromeState(avail);
  const choose = (p: 'ollama' | 'chrome') => void writePrefs(browser.storage.local, (x) => withProvider(x, p));
  const download = () => {
    const api = languageModel();
    if (!api) return;
    setFailed(false);
    setProgress(0);
    // Straight from the click: nothing is awaited before `create` (user activation).
    void startDownload(api, (f) => setProgress(f)).then(async (r) => {
      setProgress(undefined);
      if (r === 'failed') setFailed(true);
      setAvail(await chromeAvailability(api));
    });
  };

  return (
    <>
      <div className="stack">
        <h2 id="ai-h" ref={heading} tabIndex={-1}>
          {ui.ai.local.open}
        </h2>
        <p>{l.note}</p>

        <section className="ai-box" aria-labelledby="ai-ollama">
          <div className="ai-row">
            <strong id="ai-ollama" className="grow">
              {t.providers.ollama}
            </strong>
            {asked && (
              <span className={`chip${ollama === 'ready' ? ' ok' : ollama === 'offline' || ollama === 'blocked' ? ' warn' : ''}`} role="status">
                {l.ollamaState[ollama]}
              </span>
            )}
          </div>
          {asked && (ollama === 'offline' || ollama === 'blocked') && <span>{ollama === 'offline' ? l.offlineHelp : l.blockedHelp}</span>}
          {(help === 'offline' || help === 'blocked') && <Setup address={ollamaOf(prefs)} />}
          <Address prefs={prefs} />
          <Trouble address={ollamaOf(prefs)} open={asked && (ollama === 'offline' || ollama === 'blocked')} />
          {help === 'pull' && (
            <>
              <span>{l.pullHelp}</span>
              <Command text={PULL_COMMAND} what={l.pullWhat} />
            </>
          )}
          {help && (
            <div className="row">
              <button type="button" className="secondary" onClick={() => setCheck((n) => n + 1)}>
                {l.checkAgain}
              </button>
            </div>
          )}
          {asked && ollama === 'error' && typeof state === 'object' && !state.ok && <AiErrorBox error={state.error} provider="ollama" />}
          {asked && ollama === 'ready' && <ModelSelect provider="ollama" remembered={prefs.models.ollama} list={state} disabled={false} />}
          <div className="row">
            <button type="button" disabled={prefs.provider === 'ollama'} onClick={() => choose('ollama')}>
              {prefs.provider === 'ollama' ? l.using : l.useOllama}
            </button>
          </div>
        </section>

        {cstate !== 'hidden' && (
          <section className="ai-box" aria-labelledby="ai-chrome">
            <div className="ai-row">
              <strong id="ai-chrome" className="grow">
                {l.chromeName}
              </strong>
              <span className={`chip${cstate === 'ready' ? ' ok' : ''}`} role="status">
                {cstate === 'ready' ? l.ollamaState.ready : l.chromeState[cstate]}
              </span>
            </div>
            <span className="muted hint">{l.chromeNote}</span>
            {cstate === 'downloading' && progress !== undefined && <progress max={1} value={progress} aria-label={l.downloadProgress({ percent: Math.round(progress * 100) })} />}
            {failed && cstate === 'needsDownload' && (
              <p role="alert" className="notice bad">
                {l.downloadFailed}
              </p>
            )}
            <div className="row">
              {cstate === 'needsDownload' && (
                <button type="button" onClick={download}>
                  {l.download}
                </button>
              )}
              {cstate === 'ready' && (
                <button type="button" disabled={prefs.provider === 'chrome'} onClick={() => choose('chrome')}>
                  {prefs.provider === 'chrome' ? l.using : l.useChrome}
                </button>
              )}
            </div>
          </section>
        )}
      </div>
      <div className="p-foot sheet-foot">
        <button type="button" className="secondary" onClick={onBack}>
          {ui.ai.back}
        </button>
      </div>
    </>
  );
}
