import { useEffect, useRef, useState } from 'react';
import type { LanguageModelApi } from '../../shared/ai/types';
import { askOnce, type AiReply } from '../../shared/ai-port';
import { chromeAvailability, chromeState, ollamaHelp, ollamaState, ownOrigin, PULL_COMMAND, startCommand, startDownload, type Availability } from '../../shared/ai-local-view';
import { withProvider, writePrefs, type AiPrefs, type ListState } from '../../shared/ai-settings-view';
import { en } from '../../shared/text/en';
import { AiErrorBox, connectAi, ModelSelect } from './AiParts';

const t = en.ai;
const l = t.local;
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
        aria-label={l.copyLabel(what)}
        onClick={() => void navigator.clipboard.writeText(text).then(() => setDone(true), () => setDone(false))}
      >
        {done ? l.copied : l.copy}
      </button>
    </div>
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
  }, [check, asked]);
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
          {l.title}
        </h2>
        <p>{l.note}</p>

        <section className="ai-box" aria-labelledby="ai-ollama">
          <div className="ai-row">
            <strong id="ai-ollama" className="grow">
              {t.providers.ollama}
            </strong>
            {asked && (
              <span className={`chip${ollama === 'ready' ? ' ok' : ''}`} role="status">
                {l.ollamaState[ollama]}
              </span>
            )}
          </div>
          {help === 'start' && (
            <>
              <span>{l.startHelp}</span>
              <Command text={startCommand(ownOrigin((p) => browser.runtime.getURL(p as '/')))} what={l.startWhat} />
            </>
          )}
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
                {l.chromeState[cstate]}
              </span>
            </div>
            <span className="muted hint">{l.chromeNote}</span>
            {cstate === 'downloading' && progress !== undefined && <progress max={1} value={progress} aria-label={l.downloadProgress(Math.round(progress * 100))} />}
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
          {l.back}
        </button>
      </div>
    </>
  );
}
