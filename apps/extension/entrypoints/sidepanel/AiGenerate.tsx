import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { stableJson } from '@stubstage/core/ai-payload';
import { dealSlots, standInMock, type Kind as ScenarioKind, type PendingPack } from '@stubstage/core/ai-scenarios';
import type { ApiEndpoint } from '@stubstage/core/check';
import { AiPreview } from './AiPreview';
import { AiTab } from './AiTab';
import { AiConnection, AiErrorBox, useConnection, usePrefs } from './AiParts';
import { usePending, type AiRunFlow } from './ai-run-flow';
import { discardPending } from '../../shared/ai-pending';
import { endpointOf, formView, progressView, type KindRow } from '../../shared/ai-run-view';
import { nameOf } from '../../shared/ai-settings-view';
import type { KeptApi } from '../../shared/api-check';
import type { LocalArea } from '../../shared/off';
import type { Site } from '../../shared/site';
import { en } from '../../shared/text/en';

const t = en.ai.gen;
const local = () => browser.storage.local as unknown as LocalArea;

/** A screen's title: focus goes to it when the screen replaces another one after a run (not when the tab opens, so focus stays on the tab). */
function useTitleFocus(focus: boolean) {
  const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (focus) ref.current?.focus();
  }, [focus]);
  return ref;
}

/** Design AiEmpty: scenarios are checked against an API file, so one has to be kept first. */
function AiEmpty({ ready, children, onImport }: { ready: ReactNode; children?: ReactNode; onImport: () => void }) {
  return (
    <section className="flow ai" aria-labelledby="ai-h">
      <div className="stack">
        <h2 id="ai-h">{t.emptyTitle}</h2>
        <p>{t.emptyText}</p>
        <div className="ai-box">
          <strong>{t.worksWith}</strong>
          <span>{t.worksWithText}</span>
        </div>
        {ready}
        {children}
      </div>
      <div className="p-foot sheet-foot">
        <button type="button" onClick={onImport}>
          {t.goImport}
        </button>
      </div>
    </section>
  );
}

function Kind({ row, on }: { row: KindRow; on: (checked: boolean) => void }) {
  const id = useId();
  return (
    <label className={row.disabled ? 'ai-kind off' : 'ai-kind'}>
      <input type="checkbox" checked={row.checked} disabled={row.disabled} aria-describedby={row.reason ? id : undefined} onChange={(e) => on(e.currentTarget.checked)} />
      <span className="grow">{row.label}</span>
      {row.reason && (
        <span id={id} className="muted hint">
          {row.reason}
        </span>
      )}
    </label>
  );
}

/** Design AiHome: pick an endpoint, kinds and a count; "Check what will be sent" opens the preview (#33). */
function AiHome({ flow, endpoints, api, site, conn, focus, onSettings }: { flow: AiRunFlow; focus: boolean; endpoints: readonly ApiEndpoint[]; api: KeptApi; site?: Site; conn: NonNullable<ReturnType<typeof useConnection>>; onSettings: () => void }) {
  const { form, notice } = flow;
  const view = formView(endpoints, form, conn.state, api.name);
  const endpoint = endpointOf(endpoints, form);
  const ref = useTitleFocus(focus);
  const source = useMemo(() => (endpoint ? { mock: standInMock(endpoint), endpoints: [endpoint] } : undefined), [endpoint]);
  const chosenKey = view.chosen.join(',');
  const slots = useMemo(() => (view.count === undefined ? [] : dealSlots(chosenKey.split(',').filter(Boolean) as ScenarioKind[], view.count)), [chosenKey, view.count]);
  const forRun = useMemo(() => ({ slots }), [slots]);
  const errId = useId();
  const whyId = useId();
  const set = (patch: Partial<typeof form>) => flow.setForm({ ...form, ...patch });
  const preview = flow.phase.kind === 'preview' && source && endpoint && view.canCheck;

  return (
    <section className="flow ai" aria-labelledby="ai-h">
      <form
        id="ai-gen"
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          if (view.canCheck) flow.openPreview();
        }}
      >
        <AiConnection provider={conn.provider} model={conn.model} state={conn.state} onSettings={onSettings} />
        <h2 id="ai-h" ref={ref} tabIndex={-1}>
          {t.homeTitle}
        </h2>
        {notice?.error && <AiErrorBox error={notice.error} provider={conn.provider} />}
        {notice?.keep && (
          <p role="alert" className="notice bad">
            {notice.keep === 'exists' ? t.keepExists : t.keepFailed}
          </p>
        )}
        <div className="field">
          <label htmlFor="ai-endpoint">{t.endpoint}</label>
          <select id="ai-endpoint" value={view.selected} onChange={(e) => set({ endpoint: e.target.value })}>
            {view.endpoints.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
          <span className="hint muted">{view.from}</span>
        </div>
        <fieldset className="ai-keep">
          <legend>{t.kinds}</legend>
          {view.kinds.map((row) => (
            <Kind key={row.kind} row={row} on={(checked) => set({ kinds: checked ? [...form.kinds, row.kind] : form.kinds.filter((k) => k !== row.kind) })} />
          ))}
        </fieldset>
        <div className="field">
          <div className="ai-count">
            <label htmlFor="ai-count" className="grow">
              {t.howMany}
            </label>
            <input id="ai-count" type="number" inputMode="numeric" min={1} max={12} step={1} value={form.count} aria-invalid={view.countError ? true : undefined} aria-describedby={view.countError ? errId : undefined} onChange={(e) => set({ count: e.target.value })} />
          </div>
          {view.countError && (
            <span id={errId} className="err" role="alert">
              {view.countError}
            </span>
          )}
        </div>
        {view.reason && view.reason !== view.countError && (
          <p id={whyId} className="muted hint">
            {view.reason}
          </p>
        )}
      </form>
      <div className="p-foot sheet-foot">
        <button type="submit" form="ai-gen" disabled={!view.canCheck} aria-describedby={view.reason ? whyId : undefined}>
          {t.checkSend}
        </button>
      </div>
      {preview && (
        <AiPreview
          source={source}
          site={site}
          area={local()}
          provider={nameOf(conn.provider)}
          forRun={forRun}
          onCancel={flow.closePreview}
          onConfirm={(payload) =>
            flow.start(
              { endpoint, kinds: view.chosen, count: view.count!, model: conn.model, provider: conn.provider, site: site?.host ?? '', apiName: api.name, payloadText: stableJson(payload), text: en.check, words: en.scenarioCheck },
              conn.provider,
            )
          }
        />
      )}
    </section>
  );
}

/** Design AiProgress: one row per slot while the scenarios are written and checked. */
function AiProgress({ flow }: { flow: AiRunFlow }) {
  const p = flow.phase;
  const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => ref.current?.focus(), []);
  if (p.kind !== 'running') return null;
  const v = progressView(p.total, p.states, p.model);
  return (
    <section className="flow ai" aria-labelledby="ai-h">
      <div className="stack">
        <h2 id="ai-h" ref={ref} tabIndex={-1}>
          {v.title}
        </h2>
        <div className="stack tight-s">
          <div className="ai-bar" role="progressbar" aria-label={v.title} aria-valuenow={v.percent} aria-valuemin={0} aria-valuemax={100}>
            <div style={{ width: `${v.percent}%` }} />
          </div>
          <span className="muted hint">{v.label}</span>
        </div>
        <div className="ai-rows" role="list">
          {v.rows.map((r) => (
            <div key={r.slot} className="ai-row ai-slot" role="listitem">
              <span className="grow">
                <strong>{r.name}</strong>
                {r.note && <span className="muted hint"> {r.note}</span>}
              </span>
              <span className={r.chip.tone === 'ok' ? 'chip ok' : r.chip.tone === 'warn' ? 'chip cue' : 'chip'}>{r.chip.text}</span>
            </div>
          ))}
          {v.more && <div className="ai-row ai-slot muted" role="listitem">
              {v.more}
            </div>}
        </div>
        <span className="ai-live" role="status" aria-live="polite">
          {v.announce}
        </span>
        <p className="muted">{t.review}</p>
      </div>
      <div className="p-foot sheet-foot">
        <button type="button" className="secondary" onClick={flow.stop}>
          {t.stop}
        </button>
      </div>
    </section>
  );
}

/** Until #35 reviews it: how many are ready and dropped, and Discard. */
function AiPending({ pack, focus }: { pack: PendingPack; focus: boolean }) {
  const [failed, setFailed] = useState(false);
  const ref = useTitleFocus(focus);
  return (
    <section className="flow ai" aria-labelledby="ai-h">
      <div className="stack">
        <h2 id="ai-h" ref={ref} tabIndex={-1}>
          {t.pendingTitle}
        </h2>
        <p role="status">{t.pending(pack.scenarios.length, pack.dropped.length)}</p>
        <p className="muted">{t.pendingNote}</p>
        {failed && (
          <p role="alert" className="notice bad">
            {t.discardFailed}
          </p>
        )}
      </div>
      <div className="p-foot sheet-foot">
        <button type="button" className="secondary" onClick={() => void discardPending(local() as unknown as { remove(key: string): Promise<void> }).then((ok) => setFailed(!ok))}>
          {t.discard}
        </button>
      </div>
    </section>
  );
}

/**
 * The AI tab (issue 34). Settings (#29, #30) while there is no connection; AiEmpty without an API file; AiHome to start a run;
 * AiProgress while it goes; the pending pack's placeholder after it, until #35 reviews it.
 */
export function AiPanel({ flow, api, site, onImport, onDone }: { flow: AiRunFlow; api: KeptApi | undefined; site?: Site; onImport: () => void; onDone: () => void }) {
  const prefs = usePrefs();
  const conn = useConnection();
  const pending = usePending();
  const [settings, setSettings] = useState(false);
  // Leaving settings puts focus back on the Settings button that opened them.
  const opened = useRef(false);
  useEffect(() => {
    if (settings) opened.current = true;
    else if (opened.current) {
      opened.current = false;
      document.querySelector<HTMLButtonElement>('.ai-home button')?.focus();
    }
  }, [settings, prefs, pending.loaded]);
  // Screens that replace the progress screen take focus; opening the tab does not.
  const ran = flow.ran;
  if (!prefs || !pending.loaded) return null;
  if (flow.phase.kind === 'running') return <AiProgress flow={flow} />;
  if (pending.pack) return <AiPending pack={pending.pack} focus={ran} />;
  if (!prefs.provider || settings) {
    return (
      <AiTab
        {...(prefs.provider ? { onBack: () => setSettings(false) } : {})}
        onDone={() => {
          setSettings(false);
          if (!prefs.provider) onDone();
        }}
      />
    );
  }
  if (!conn) return null;
  const endpoints = api?.endpoints ?? [];
  if (!api || endpoints.length === 0) {
    return (
      <AiEmpty
        onImport={onImport}
        ready={<AiConnection provider={conn.provider} model={conn.model} state={conn.state} onSettings={() => setSettings(true)} />}
      />
    );
  }
  return <AiHome flow={flow} endpoints={endpoints} api={api} site={site} conn={conn} focus={ran} onSettings={() => setSettings(true)} />;
}
