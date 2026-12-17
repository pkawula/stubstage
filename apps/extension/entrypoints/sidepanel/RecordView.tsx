import { useEffect, useRef, useState, type RefObject } from 'react';
import { pickRow, recordSceneName, type Chip } from '../../shared/record-view';
import { text } from '../../shared/text/text';
import { clock, recordFacts } from '../../shared/text/compose';
import { Confirm } from './Confirm';
import { HarGroupFoot, HarGroupView, HarRow, useHarFocus } from './ImportHar';
import type { Recorder, RecordPhase } from './record-flow';

// "Record this page" (#22): the banner while recording, and the Mocks tab's recording screens (designs RecordOn, RecordPick).

/** Now, every second. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  return now;
}

/** Above every tab while recording: "Recording <host> · m:ss" and Stop (= Stop and pick). */
export function RecordBanner({ host, startedAt, onStop }: { host: string; startedAt: number; onStop: () => void }) {
  const now = useNow();
  return (
    <div className="rec-bar" role="region" aria-label={text.record.bannerLabel}>
      <span className="rec-dot" aria-hidden="true" />
      <strong className="rec-what">{text.record.banner({ host, time: clock(now - startedAt) })}</strong>
      <button aria-label={text.record.stopLabel} onClick={onStop}>
        {text.ai.gen.stop}
      </button>
    </div>
  );
}

function Chips({ chips }: { chips: Chip[] }) {
  return (
    <span className="ep-chips">
      {chips.map((c) => (
        <span key={c.text} className={c.kind === 'n' ? 'chip' : `chip ${c.kind}`}>
          {c.text}
        </span>
      ))}
    </span>
  );
}

/** The Mocks tab while a recording is on, stopped empty, or being picked. */
export function RecordScreen({ rec }: { rec: Recorder }) {
  const { phase } = rec;
  const [asking, setAsking] = useState(false);
  const head = useRef<HTMLHeadingElement>(null);
  // Focus follows the screen to its heading when the user moved it (start, stop), not when the tab is only shown again.
  useEffect(() => {
    if (rec.takeFocus()) head.current?.focus();
  }, [rec, phase.kind]);

  const count = phase.kind === 'on' || phase.kind === 'pick' ? phase.count : 0;
  const leave = rec.discard;
  /** Discard and Back drop the recording; with calls caught they ask first. */
  const askDrop = () => (count > 0 ? setAsking(true) : leave());

  return (
    <div className="stack flow rec">
      {phase.kind === 'on' && <Live phase={phase} head={head} onDiscard={askDrop} onStop={rec.stop} />}
      {phase.kind === 'empty' && (
        <>
          <h2 ref={head} tabIndex={-1}>
            {text.record.recorded({ host: phase.host })}
          </h2>
          <div className="empty">
            <p>{text.record.nothing}</p>
            <button onClick={rec.again}>{text.record.again}</button>
          </div>
          <div className="p-foot sheet-foot">
            <button className="secondary" onClick={leave}>
              {text.ai.back}
            </button>
          </div>
        </>
      )}
      {phase.kind === 'pick' && <Pick rec={rec} phase={phase} head={head} onBack={askDrop} />}
      {asking && (
        <Confirm
          title={text.record.discardTitle}
          text={text.record.discardText({ n: count })}
          action={text.ai.gen.reviewScreen.discardYes}
          onYes={() => {
            setAsking(false);
            leave();
          }}
          onNo={() => setAsking(false)}
        />
      )}
    </div>
  );
}

function Live({ phase, head, onDiscard, onStop }: { phase: Extract<RecordPhase, { kind: 'on' }>; head: RefObject<HTMLHeadingElement | null>; onDiscard: () => void; onStop: () => void }) {
  return (
    <>
      <div className="rec-head">
        <h2 ref={head} tabIndex={-1}>
          {text.record.caught}
        </h2>
        <span className="muted">{text.common.requests({ n: phase.count })}</span>
      </div>
      {phase.rows.length === 0 ? (
        <p className="muted">{text.record.waiting}</p>
      ) : (
        <ul className="plain" aria-label={text.record.caughtLabel}>
          {phase.rows.map((r) => (
            <li key={r.key} className="ep">
              <span className="ep-main">
                <span className="mono ep-path">{r.label}</span>
                <span className="muted ep-name">{r.sub}</span>
              </span>
              <Chips chips={r.chips} />
            </li>
          ))}
        </ul>
      )}
      <p className="notice">{text.record.worksNormal}</p>
      <p className="notice ok">{text.record.secrets}</p>
      <div className="p-foot sheet-foot">
        <button className="secondary" onClick={onDiscard}>
          {text.ai.gen.reviewScreen.discardYes}
        </button>
        <button onClick={onStop}>{text.record.stopPick}</button>
      </div>
    </>
  );
}

function Pick({ rec, phase, head, onBack }: { rec: Recorder; phase: Extract<RecordPhase, { kind: 'pick' }>; head: RefObject<HTMLHeadingElement | null>; onBack: () => void }) {
  const { har } = rec;
  const [scene, setScene] = useState(() => recordSceneName(phase.title, phase.host, new Date()));
  const section = useRef<HTMLDivElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  useHarFocus(har.open, section, back);

  const ready = har.phase.kind === 'ready' ? har.phase : undefined;
  const group = ready && har.open ? ready.summary.groups.find((g) => g.id === har.open) : undefined;
  const q = har.filter.trim().toLowerCase();
  const visible = ready ? ready.summary.groups.filter((g) => q === '' || g.path.toLowerCase().includes(q)) : [];
  const allOn = visible.length > 0 && visible.every((g) => har.picked.has(g.id));
  const none = har.picked.size === 0;

  return (
    <div ref={section} className="stack flow">
      {group ? (
        <HarGroupView har={har} group={group} backLabel={text.har.back({ name: text.record.recording })} backRef={back} neverKept={text.record.neverKept} />
      ) : (
        <>
          <div className="stack tight-s">
            <h2 ref={head} tabIndex={-1}>
              {text.record.recorded({ host: phase.host })}
            </h2>
            <span className="muted">{recordFacts(phase.took, phase.count, ready?.summary.groups.length ?? 0)}</span>
          </div>
          {phase.full && (
            <p role="status" className="notice cue">
              {phase.full}
            </p>
          )}
          {har.phase.kind === 'reading' && (
            <p role="status" className="muted">
              {text.record.reading}
            </p>
          )}
          {har.phase.kind === 'failed' && (
            <div role="alert" className="notice bad problem">
              <span>{text.record.unreadable}</span>
              <button onClick={rec.again}>{text.record.again}</button>
            </div>
          )}
          {ready && (
            <>
              <p className="muted hint">
                {ready.summary.site ? text.har.mocksSite({ host: ready.summary.site }) : text.har.mocksAnySite}
              </p>
              <div className="field">
                <label htmlFor="rec-filter">{text.har.filter}</label>
                <input id="rec-filter" type="search" dir="auto" value={har.filter} onChange={(e) => har.setFilter(e.target.value)} />
              </div>
              <div className="pick-head">
                <strong>{text.har.pickTitle}</strong>
                {visible.length > 0 && (
                  <button className="link" aria-label={q ? (allOn ? text.har.noneShown : text.har.allShown) : undefined} onClick={() => har.toggle(visible.map((g) => g.id), !allOn)}>
                    {allOn ? text.openapi.none : text.openapi.all}
                  </button>
                )}
              </div>
              {visible.length === 0 ? (
                <p className="muted">{text.har.noMatch({ q: har.filter.trim() })}</p>
              ) : (
                <ul className="plain" aria-label={text.har.pickTitle}>
                  {visible.map((g) => {
                    const row = pickRow(g);
                    return <HarRow key={g.id} g={g} picked={har.picked.has(g.id)} onToggle={(on) => har.toggle([g.id], on)} onOpen={() => har.openGroup(g.id)} sub={row.sub} chips={<Chips chips={row.chips} />} />;
                  })}
                </ul>
              )}
              <div className="field">
                <label htmlFor="rec-scene">{text.record.sceneLabel}</label>
                <input id="rec-scene" dir="auto" value={scene} onChange={(e) => setScene(e.target.value)} />
              </div>
            </>
          )}
        </>
      )}

      {har.failure && (
        <p role="alert" className="notice bad">
          {har.failure}
        </p>
      )}

      {group ? (
        <HarGroupFoot har={har} group={group} />
      ) : (
        <div className="p-foot sheet-foot">
          {ready && none && (
            <p id="rec-pick-one" className="muted hint">
              {text.record.pickOne}
            </p>
          )}
          <div className="row">
            <button className="secondary" onClick={onBack}>
              {text.ai.back}
            </button>
            <button disabled={!ready || none || har.busy} aria-describedby={ready && none ? 'rec-pick-one' : undefined} onClick={() => void rec.create(scene)}>
              {text.record.make({ n: ready ? har.picked.size : 0 })}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
