import { useEffect, useRef, type ReactNode, type RefObject } from 'react';
import type { HarCueRow, HarGroupSummary } from '../../shared/har-session';
import { fitsFilter, shownPath } from '../../shared/record-view';
import { text } from '../../shared/text/text';
import { harFacts, harLeft } from '../../shared/text/compose';
import { chipClass, CloseIcon, FileIcon, PathText } from './import-parts';
import type { HarImport } from './har-import';

/** How a removed item is shown: header names as browsers write them (`Set-Cookie`); JSON keys and `JWT` as they are. Display only. */
const removedLabel = (r: Pick<HarGroupSummary['removed'][number], 'name' | 'where'>): string =>
  r.where.endsWith('header') ? r.name.replace(/(^|-)([a-z])/g, (_, dash: string, c: string) => dash + c.toUpperCase()) : r.name;

const MAX_CHIPS = 4;

function Chevron() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="chev">
      <path d="M9 6l6 6-6 6" />
    </svg>
  );
}

function Chips({ g }: { g: HarGroupSummary }) {
  const shown = g.statuses.slice(0, MAX_CHIPS);
  const more = g.statuses.length - shown.length;
  return (
    <span className="ep-chips">
      {shown.map((s) => (
        <span key={s} className={chipClass(s)}>
          {s}
        </span>
      ))}
      {more > 0 && <span className="chip">{`+${more}`}</span>}
      {g.failed && <span className="chip bad">{text.ai.gen.chip.failed}</span>}
    </span>
  );
}

/** A picker row: checkbox, `METHOD path`, what it holds, chips, and the button to its preview. A recording (#22) gives its own words. */
export function HarRow({ g, picked, onToggle, onOpen, sub, chips }: { g: HarGroupSummary; picked: boolean; onToggle: (on: boolean) => void; onOpen: () => void; sub?: string; chips?: ReactNode }) {
  return (
    <li className="har-row">
      <label className="ep">
        <input type="checkbox" checked={picked} onChange={(e) => onToggle(e.target.checked)} aria-label={text.openapi.pick({ method: g.method, path: shownPath(g) })} />
        <span className="ep-main">
          <PathText method={g.method} path={g.path} operation={g.operationName} />
          <span className="muted ep-name">{sub ?? text.common.calls({ n: g.calls })}</span>
        </span>
        {chips ?? <Chips g={g} />}
      </label>
      <button className="icon ghost" data-open={g.id} aria-label={text.har.see({ method: g.method, path: shownPath(g) })} onClick={onOpen}>
        <Chevron />
      </button>
    </li>
  );
}

function CueRow({ c, n }: { c: HarCueRow; n: number }) {
  const words = c.failed ? text.har.networkError : c.steps !== undefined ? text.record.streamCue({ n: c.steps }) : c.snippet || (c.missing ? text.har.bodyMissing : c.statusText || text.form.noBody);
  return (
    <li className="har-cue">
      <span className="num" aria-hidden="true">
        {n}
      </span>
      <span className={c.snippet ? 'mono what' : 'what'}>
        <span className="sr-only">{`${n}. `}</span>
        {words}
      </span>
      <span className="ep-chips">
        {c.repeat > 1 && (
          <span className="chip cue" aria-label={text.har.repeatLabel({ n: c.repeat })}>
            {text.har.repeat({ n: c.repeat })}
          </span>
        )}
        {c.failed ? <span className="chip bad">{text.ai.gen.chip.failed}</span> : <span className={chipClass(c.status)}>{c.status}</span>}
      </span>
    </li>
  );
}

/** A network log (#23): a HAR file read in a worker, a picker of requests, a preview of what each becomes. State: `useHarImport`. */
export function ImportHar({ har, onClear }: { har: HarImport; onClear: () => void }) {
  const { phase } = har;
  const section = useRef<HTMLDivElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  useHarFocus(har.open, section, back);

  const clear = onClear;

  const ready = phase.kind === 'ready' ? phase : undefined;
  const group = ready && har.open ? ready.summary.groups.find((g) => g.id === har.open) : undefined;
  const q = har.filter.trim();
  const visible = ready ? ready.summary.groups.filter((g) => fitsFilter(g, q)) : [];
  const allOn = visible.length > 0 && visible.every((g) => har.picked.has(g.id));
  const left = ready ? harLeft(ready.summary.skipped, ready.summary.dropped) : '';
  const card =
    phase.kind === 'reading' ? { name: phase.name, facts: harFacts(phase.size, phase.browser) } : ready && !group ? { name: ready.name, facts: harFacts(ready.size, ready.summary.browser, ready.summary.groups.length) } : undefined;

  return (
    <div ref={section} className="stack flow">

      {card && (
        <div className="file-card">
          <FileIcon />
          <div className="grow">
            <h3 className="card-title" tabIndex={-1}>
              {card.name}
            </h3>
            <span className="muted">{card.facts}</span>
          </div>
          <button className="icon ghost" aria-label={text.openapi.remove} onClick={clear}>
            <CloseIcon />
          </button>
        </div>
      )}

      {phase.kind === 'reading' && (
        <>
          <div className="stack tight-s">
            <strong>{phase.total === undefined ? text.har.opening : text.har.reading}</strong>
            <Progress done={phase.done} total={phase.total} />
          </div>
          <p className="notice">{text.har.keepUsing}</p>
          <div className="notice ok problem">
            <strong>{text.har.secretsTitle}</strong>
            <span>{text.har.secretsHelp}</span>
          </div>
        </>
      )}

      {ready && !group && (
        <>
          {left && <p className="muted hint">{left}</p>}
          <p className="muted hint">
            {ready.summary.site ? text.har.mocksSite({ host: ready.summary.site }) : text.har.mocksAnySite}
          </p>
          <div className="field">
            <label htmlFor="har-filter">{text.har.filter}</label>
            <input id="har-filter" type="search" dir="auto" value={har.filter} onChange={(e) => har.setFilter(e.target.value)} />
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
              {visible.map((g) => (
                <HarRow key={g.id} g={g} picked={har.picked.has(g.id)} onToggle={(on) => har.toggle([g.id], on)} onOpen={() => har.openGroup(g.id)} />
              ))}
            </ul>
          )}
          <p className="muted hint">{text.har.pickerHelp}</p>
        </>
      )}

      {ready && group && <HarGroupView har={har} group={group} backLabel={text.har.back({ name: ready.name })} backRef={back} />}

      {har.failure && (
        <p role="alert" className="notice bad">
          {har.failure}
        </p>
      )}

      {phase.kind === 'reading' && (
        <div className="p-foot sheet-foot">
          <button className="secondary" onClick={clear}>
            {text.har.stop}
          </button>
        </div>
      )}
      {ready && !group && (
        <div className="p-foot sheet-foot">
          {har.picked.size === 0 && (
            <p id="har-pick-one" className="muted hint">
              {text.har.pickOne}
            </p>
          )}
          <button disabled={har.picked.size === 0 || har.busy} aria-describedby={har.picked.size === 0 ? 'har-pick-one' : undefined} onClick={() => void har.create()}>
            {text.har.create({ n: har.picked.size })}
          </button>
        </div>
      )}
      {ready && group && <HarGroupFoot har={har} group={group} />}
    </div>
  );
}

function Progress({ done, total }: { done: number; total?: number }) {
  const pct = total ? Math.min(100, Math.floor((done / total) * 100)) : 0;
  return (
    <>
      <div role="progressbar" aria-label={text.har.progressLabel} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} className="progress">
        <div style={{ width: `${pct}%` }} />
      </div>
      <span className="progress-text muted">
        <span>{total === undefined ? '' : text.har.progress({ done, total })}</span>
        <span>{text.har.percent({ p: pct })}</span>
      </span>
    </>
  );
}

/** Focus follows the view: into the preview (its Back button), and back to the row that opened it. */
export function useHarFocus(open: string | undefined, section: RefObject<HTMLElement | null>, back: RefObject<HTMLButtonElement | null>) {
  const lastOpen = useRef<string>(undefined);
  useEffect(() => {
    if (open) {
      lastOpen.current = open;
      back.current?.focus();
    } else if (lastOpen.current) {
      section.current?.querySelector<HTMLElement>(`[data-open="${CSS.escape(lastOpen.current)}"]`)?.focus();
      lastOpen.current = undefined;
    }
  }, [open, section, back]);
}

/** The preview of one request: its cues (cleaned text only), what was removed with keep boxes. */
export function HarGroupView({ har, group, backLabel, backRef, neverKept = text.har.neverKept }: { har: HarImport; group: HarGroupSummary; backLabel: string; backRef: RefObject<HTMLButtonElement | null>; neverKept?: string }) {
  const kept = har.keep[group.id] ?? [];
  const preview = har.preview;
  return (
    <>
      <button ref={backRef} className="link back" onClick={() => har.openGroup(undefined)}>
        {backLabel}
      </button>
      <div className="stack tight">
        <h3 className="mono har-title">
          {group.method} {shownPath(group)}
        </h3>
        <span className="muted">{text.har.becomes({ n: group.calls, m: preview?.cues.length ?? group.calls })}</span>
      </div>
      {preview ? (
        <ol className="plain har-cues" aria-label={text.har.cuesLabel}>
          {preview.cues.map((c, i) => (
            <CueRow key={i} c={c} n={i + 1} />
          ))}
        </ol>
      ) : (
        <p className="muted" role="status">
          {text.openapi.loading}
        </p>
      )}
      {group.dropped > 0 && <p className="muted hint">{text.har.groupDropped({ n: group.dropped })}</p>}
      <h3>{text.har.removedTitle}</h3>
      {group.removed.length === 0 ? (
        <p className="muted">{text.har.nothingRemoved}</p>
      ) : (
        <>
          <ul className="plain" aria-label={text.har.removedTitle}>
            {group.removed.map((r) => (
              <li key={r.id}>
                <label className="ep">
                  <input type="checkbox" disabled={!r.canKeep} checked={kept.includes(r.id)} onChange={(e) => har.setKept(group.id, r.id, e.target.checked)} aria-label={text.har.keep({ name: removedLabel(r), where: r.where })} />
                  <span className="ep-main">
                    <span className="mono ep-path">{removedLabel(r)}</span>
                    <span className="muted ep-name">{r.where}</span>
                  </span>
                  <span className="ep-chips">
                    <span className="chip">{text.har.removedChip}</span>
                  </span>
                </label>
              </li>
            ))}
          </ul>
          <p className="muted hint">{text.har.keepNote}</p>
          {group.removed.some((r) => !r.canKeep) && <p className="muted hint">{neverKept}</p>}
        </>
      )}
    </>
  );
}

/** The footer of the preview: Merge same calls, and Use this request. */
export function HarGroupFoot({ har, group }: { har: HarImport; group: HarGroupSummary }) {
  const preview = har.preview;
  const merged = har.merge.has(group.id);
  return (
    <div className="p-foot sheet-foot">
      {preview && !preview.canMerge && !merged && (
        <p id="har-merge-none" className="sr-only">
          {text.har.mergeNone}
        </p>
      )}
      <button
        className="secondary"
        aria-pressed={merged}
        disabled={!preview || (!preview.canMerge && !merged)}
        aria-describedby={preview && !preview.canMerge && !merged ? 'har-merge-none' : undefined}
        onClick={() => har.setMerged(group.id, !merged)}
      >
        {text.har.merge}
      </button>
      <button
        onClick={() => {
          har.toggle([group.id], true);
          har.openGroup(undefined);
        }}
      >
        {text.har.use}
      </button>
    </div>
  );
}
