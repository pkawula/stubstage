import { useEffect, useRef, type ReactNode, type RefObject } from 'react';
import type { HarCueRow, HarGroupSummary } from '../../shared/har-session';
import { en } from '../../shared/text/en';
import { chipClass, CloseIcon, FileIcon, PathText } from './import-parts';
import type { HarImport } from './har-import';

/** How a removed item is shown: header names as browsers write them (`Set-Cookie`); JSON keys and `JWT` as they are. Display only. */
const removedLabel = (r: Pick<HarGroupSummary['removed'][number], 'name' | 'where'>): string =>
  r.where.endsWith('header') ? r.name.replace(/(^|-)([a-z])/g, (_, dash: string, c: string) => dash + c.toUpperCase()) : r.name;

const MAX_CHIPS = 4;

function Chevron() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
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
      {g.failed && <span className="chip bad">{en.har.failedChip}</span>}
    </span>
  );
}

/** A picker row: checkbox, `METHOD path`, what it holds, chips, and the button to its preview. A recording (#22) gives its own words. */
export function HarRow({ g, picked, onToggle, onOpen, sub, chips }: { g: HarGroupSummary; picked: boolean; onToggle: (on: boolean) => void; onOpen: () => void; sub?: string; chips?: ReactNode }) {
  return (
    <li className="har-row">
      <label className="ep">
        <input type="checkbox" checked={picked} onChange={(e) => onToggle(e.target.checked)} aria-label={en.har.pick(g.method, g.path)} />
        <span className="ep-main">
          <PathText method={g.method} path={g.path} />
          <span className="muted ep-name">{sub ?? en.har.calls(g.calls)}</span>
        </span>
        {chips ?? <Chips g={g} />}
      </label>
      <button className="icon ghost" data-open={g.id} aria-label={en.har.see(g.method, g.path)} onClick={onOpen}>
        <Chevron />
      </button>
    </li>
  );
}

function CueRow({ c, n }: { c: HarCueRow; n: number }) {
  const words = c.failed ? en.har.networkError : c.steps !== undefined ? en.record.streamCue(c.steps) : c.snippet || (c.missing ? en.har.bodyMissing : c.statusText || en.form.noBody);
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
          <span className="chip cue" aria-label={en.har.repeatLabel(c.repeat)}>
            {en.har.repeat(c.repeat)}
          </span>
        )}
        {c.failed ? <span className="chip bad">{en.har.failedChip}</span> : <span className={chipClass(c.status)}>{c.status}</span>}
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
  const q = har.filter.trim().toLowerCase();
  const visible = ready ? ready.summary.groups.filter((g) => q === '' || g.path.toLowerCase().includes(q)) : [];
  const allOn = visible.length > 0 && visible.every((g) => har.picked.has(g.id));
  const left = ready ? en.har.left(ready.summary.skipped, ready.summary.dropped) : '';
  const card =
    phase.kind === 'reading' ? { name: phase.name, facts: en.har.facts(phase.size, phase.browser) } : ready && !group ? { name: ready.name, facts: en.har.facts(ready.size, ready.summary.browser, ready.summary.groups.length) } : undefined;

  return (
    <div ref={section} className="stack flow">

      {card && (
        <div className="file-card">
          <FileIcon />
          <span className="grow">
            <h3 className="card-title" tabIndex={-1}>
              {card.name}
            </h3>
            <span className="muted">{card.facts}</span>
          </span>
          <button className="icon ghost" aria-label={en.openapi.remove} onClick={clear}>
            <CloseIcon />
          </button>
        </div>
      )}

      {phase.kind === 'reading' && (
        <>
          <div className="stack tight-s">
            <strong>{phase.total === undefined ? en.har.opening : en.har.reading}</strong>
            <Progress done={phase.done} total={phase.total} />
          </div>
          <p className="notice">{en.har.keepUsing}</p>
          <div className="notice ok problem">
            <strong>{en.har.secretsTitle}</strong>
            <span>{en.har.secretsHelp}</span>
          </div>
        </>
      )}

      {ready && !group && (
        <>
          {left && <p className="muted hint">{left}</p>}
          <div className="field">
            <label htmlFor="har-filter">{en.har.filter}</label>
            <input id="har-filter" type="search" value={har.filter} onChange={(e) => har.setFilter(e.target.value)} />
          </div>
          <div className="pick-head">
            <strong>{en.har.pickTitle}</strong>
            {visible.length > 0 && (
              <button className="link" aria-label={q ? (allOn ? en.har.noneShown : en.har.allShown) : undefined} onClick={() => har.toggle(visible.map((g) => g.id), !allOn)}>
                {allOn ? en.openapi.none : en.openapi.all}
              </button>
            )}
          </div>
          {visible.length === 0 ? (
            <p className="muted">{en.har.noMatch(har.filter.trim())}</p>
          ) : (
            <ul className="plain" aria-label={en.har.pickTitle}>
              {visible.map((g) => (
                <HarRow key={g.id} g={g} picked={har.picked.has(g.id)} onToggle={(on) => har.toggle([g.id], on)} onOpen={() => har.openGroup(g.id)} />
              ))}
            </ul>
          )}
          <p className="muted hint">{en.har.pickerHelp}</p>
        </>
      )}

      {ready && group && <HarGroupView har={har} group={group} backLabel={en.har.back(ready.name)} backRef={back} />}

      {har.failure && (
        <p role="alert" className="notice bad">
          {har.failure}
        </p>
      )}

      {phase.kind === 'reading' && (
        <div className="p-foot sheet-foot">
          <button className="secondary" onClick={clear}>
            {en.har.stop}
          </button>
        </div>
      )}
      {ready && !group && (
        <div className="p-foot sheet-foot">
          {har.picked.size === 0 && (
            <p id="har-pick-one" className="muted hint">
              {en.har.pickOne}
            </p>
          )}
          <button disabled={har.picked.size === 0 || har.busy} aria-describedby={har.picked.size === 0 ? 'har-pick-one' : undefined} onClick={() => void har.create()}>
            {en.har.create(har.picked.size)}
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
      <div role="progressbar" aria-label={en.har.progressLabel} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} className="progress">
        <div style={{ width: `${pct}%` }} />
      </div>
      <span className="progress-text muted">
        <span>{total === undefined ? '' : en.har.progress(done, total)}</span>
        <span>{en.har.percent(pct)}</span>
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
export function HarGroupView({ har, group, backLabel, backRef, neverKept = en.har.neverKept }: { har: HarImport; group: HarGroupSummary; backLabel: string; backRef: RefObject<HTMLButtonElement | null>; neverKept?: string }) {
  const kept = har.keep[group.id] ?? [];
  const preview = har.preview;
  return (
    <>
      <button ref={backRef} className="link back" onClick={() => har.openGroup(undefined)}>
        {backLabel}
      </button>
      <div className="stack tight">
        <h3 className="mono har-title">
          {group.method} {group.path}
        </h3>
        <span className="muted">{en.har.becomes(group.calls, preview?.cues.length ?? group.calls)}</span>
      </div>
      {preview ? (
        <ol className="plain har-cues" aria-label={en.har.cuesLabel}>
          {preview.cues.map((c, i) => (
            <CueRow key={i} c={c} n={i + 1} />
          ))}
        </ol>
      ) : (
        <p className="muted" role="status">
          {en.openapi.loading}
        </p>
      )}
      {group.dropped > 0 && <p className="muted hint">{en.har.groupDropped(group.dropped)}</p>}
      <h3>{en.har.removedTitle}</h3>
      {group.removed.length === 0 ? (
        <p className="muted">{en.har.nothingRemoved}</p>
      ) : (
        <>
          <ul className="plain" aria-label={en.har.removedTitle}>
            {group.removed.map((r) => (
              <li key={r.id}>
                <label className="ep">
                  <input type="checkbox" disabled={!r.canKeep} checked={kept.includes(r.id)} onChange={(e) => har.setKept(group.id, r.id, e.target.checked)} aria-label={en.har.keep(removedLabel(r), r.where)} />
                  <span className="ep-main">
                    <span className="mono ep-path">{removedLabel(r)}</span>
                    <span className="muted ep-name">{r.where}</span>
                  </span>
                  <span className="ep-chips">
                    <span className="chip">{en.har.removedChip}</span>
                  </span>
                </label>
              </li>
            ))}
          </ul>
          <p className="muted hint">{en.har.keepNote}</p>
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
          {en.har.mergeNone}
        </p>
      )}
      <button
        className="secondary"
        aria-pressed={merged}
        disabled={!preview || (!preview.canMerge && !merged)}
        aria-describedby={preview && !preview.canMerge && !merged ? 'har-merge-none' : undefined}
        onClick={() => har.setMerged(group.id, !merged)}
      >
        {en.har.merge}
      </button>
      <button
        onClick={() => {
          har.toggle([group.id], true);
          har.openGroup(undefined);
        }}
      >
        {en.har.use}
      </button>
    </div>
  );
}
