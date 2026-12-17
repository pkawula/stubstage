import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { DEFAULT_LIMIT, OPENROUTER_KEYS_PAGE, parseLimit, requestSignInAccess, signInPort, SIGNIN_PORT, type SignInPort, type SignInReply } from '../../shared/openrouter-signin';
import { text as ui } from '../../shared/text/text';

const t = ui.ai.signIn;
const connect = (): SignInPort => browser.runtime.connect({ name: SIGNIN_PORT }) as unknown as SignInPort;

export type SignInPhase = 'form' | 'waiting' | 'failed';

/**
 * Sign in with OpenRouter (#31), panel side. The worker does the PKCE flow; the panel asks for the grants straight from the
 * click, sends the limit and shows the outcome. Nothing secret reaches this side. The port closes when the panel does (AC-11).
 */
export function useSignIn(onDone: (save: boolean) => void) {
  const [limit, setLimit] = useState(DEFAULT_LIMIT);
  /** "Keep the key" before signing in: until the browser closes (default, as a pasted key) or saved on this computer. */
  const [save, setSaveState] = useState(false);
  const saveRef = useRef(false);
  const [limitError, setLimitError] = useState<string>();
  const [phase, setPhaseState] = useState<SignInPhase>('form');
  const [refused, setRefused] = useState(false);
  const phaseRef = useRef<SignInPhase>('form');
  const port = useRef<ReturnType<typeof signInPort>>(undefined);
  const started = useRef('');
  const done = useRef(onDone);
  useEffect(() => {
    done.current = onDone;
  });
  const setPhase = useCallback((p: SignInPhase) => {
    phaseRef.current = p;
    setPhaseState(p);
  }, []);

  useEffect(
    () => () => {
      port.current?.close();
      port.current = undefined;
    },
    [],
  );

  const onReply = useCallback(
    (r: SignInReply | { type: 'closed' }) => {
      if (r.type === 'closed') {
        port.current = undefined;
        if (phaseRef.current === 'waiting') setPhase('failed');
        return;
      }
      if (phaseRef.current !== 'waiting') return;
      if (r.type === 'cancelled') return setPhase('form');
      if (r.type === 'failed') return setPhase('failed');
      port.current?.close();
      port.current = undefined;
      setPhase('form');
      const save = saveRef.current;
      // The next sign-in asks again, from the default.
      saveRef.current = false;
      setSaveState(false);
      done.current(save);
    },
    [setPhase],
  );

  const begin = (text: string) => {
    started.current = text;
    setPhase('waiting');
    port.current ??= signInPort(connect, onReply);
    port.current.start(text);
  };

  /**
   * "Sign in with OpenRouter" and "Try again": the grants are asked first, straight from the click (AC-2). The screens call it
   * through their `onStart` (AiTab's startSignIn), which asks "Replace key" first over a locked saved key.
   */
  const start = () => {
    const parsed = parseLimit(limit);
    if (!parsed.ok) return setLimitError(t.limitError);
    setLimitError(undefined);
    const asked = requestSignInAccess(browser);
    setRefused(false);
    void asked.then((r) => (r === 'granted' ? begin(parsed.limit ?? '') : setRefused(true)));
  };
  return {
    limit,
    setLimit: (v: string) => {
      setLimit(v);
      setLimitError(undefined);
    },
    limitError,
    phase,
    refused,
    save,
    setSave: (v: boolean) => {
      saveRef.current = v;
      setSaveState(v);
    },
    start,
    /** AC-8: back to the form, the limit kept, no message. */
    cancel: () => {
      port.current?.cancel();
      setPhase('form');
    },
    /** AC-9: the attempt is abandoned and a new one starts. */
    again: () => begin(started.current),
  };
}
export type SignIn = ReturnType<typeof useSignIn>;

function LimitField({ s, disabled, onStart }: { s: SignIn; disabled: boolean; onStart?: () => void }) {
  const described = ['ai-limit-hint', s.limitError ? 'ai-limit-err' : ''].filter(Boolean).join(' ');
  return (
    <div className="field">
      <label htmlFor="ai-limit">{t.limit}</label>
      <input
        id="ai-limit"
        type="text"
        dir="ltr"
        inputMode="decimal"
        autoComplete="off"
        spellCheck={false}
        value={s.limit}
        onChange={(e) => s.setLimit(e.target.value)}
        onKeyDown={(e) => {
          // Enter here signs in like the button (same Replace-key check), not "Use key" of the form around it.
          if (e.key !== 'Enter') return;
          e.preventDefault();
          if (!disabled) onStart?.();
        }}
        disabled={disabled}
        aria-invalid={s.limitError ? true : undefined}
        aria-describedby={described}
      />
      <span id="ai-limit-hint" className="hint muted">
        {t.limitHint}
      </span>
      {s.limitError && (
        <span id="ai-limit-err" className="err" role="alert">
          {s.limitError}
        </span>
      )}
    </div>
  );
}

/** "Keep the key" (#29 AI settings), also asked before sign-in (#31): until the browser closes, or saved with a passphrase. */
export function KeepChoice(p: { name: string; saved: boolean; onChange: (saved: boolean) => void; disabled: boolean; error?: string }) {
  return (
    <fieldset className="ai-keep" disabled={p.disabled}>
      <legend>{ui.ai.keep}</legend>
      {([false, true] as const).map((saved) => (
        <label key={String(saved)}>
          <input type="radio" name={p.name} checked={p.saved === saved} onChange={() => p.onChange(saved)} aria-describedby={p.error ? `${p.name}-err` : undefined} />
          {saved ? ui.ai.keepSaved : ui.ai.keepSession}
        </label>
      ))}
      {p.error && (
        <span id={`${p.name}-err`} className="err" role="alert">
          {p.error}
        </span>
      )}
    </fieldset>
  );
}

/** On the OpenRouter key-entry screen, above the key field (A-3): the limit, how to keep the key and the button; paste stays below. */
export function SignInStart({ s, disabled, onStart }: { s: SignIn; disabled: boolean; onStart: () => void }) {
  return (
    <div className="ai-signin">
      {s.refused && (
        <p role="alert" className="notice bad">
          {t.refused}
        </p>
      )}
      <LimitField s={s} disabled={disabled} onStart={onStart} />
      <KeepChoice name="ai-signin-keep" saved={s.save} onChange={s.setSave} disabled={disabled} />
      <button type="button" disabled={disabled} onClick={onStart}>
        {t.button}
      </button>
      <span className="muted">{t.orPaste}</span>
    </div>
  );
}

/** Design AiOpenRouter: waiting for the auth window, or the sign-in failed (AC-7, AC-10). */
export function SignInWait({ s, title, onStart }: { s: SignIn; title: (text: string) => ReactNode; onStart: () => void }) {
  return (
    <>
      <div className="stack">
        {title(ui.ai.signIn.button)}
        <LimitField s={s} disabled />
        {s.refused && (
          <p role="alert" className="notice bad">
            {t.refused}
          </p>
        )}
        {s.phase === 'waiting' ? (
          <div className="ai-box ai-wait">
            <strong>{t.waitTitle}</strong>
            <span>{t.waitText}</span>
            <div className="ai-bar busy" role="progressbar" aria-label={t.waiting}>
              <div />
            </div>
          </div>
        ) : (
          <div role="alert" className="ai-error">
            <strong>{t.failed}</strong>
            <span className="row">
              <button type="button" className="secondary" onClick={onStart}>
                {ui.ai.tryAgain}
              </button>
            </span>
          </div>
        )}
        <span className="muted hint">{t.keepNote}</span>
      </div>
      <div className="p-foot sheet-foot">
        <button type="button" className="secondary" onClick={s.cancel}>
          {ui.common.cancel}
        </button>
        {s.phase === 'waiting' && (
          <button type="button" onClick={s.again}>
            {t.again}
          </button>
        )}
      </div>
    </>
  );
}

/** AC-14: "Forget the key" for OpenRouter also says the key can be deleted at OpenRouter (no call to OpenRouter). */
export function DeleteAtOpenRouter() {
  return (
    <span id="ai-forget-or" className="hint muted">
      {t.deleteAt}{' '}
      <a href={OPENROUTER_KEYS_PAGE} target="_blank" rel="noreferrer noopener">
        {t.keysPage}
      </a>{' '}
      {t.newTab}
    </span>
  );
}
