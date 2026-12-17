import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { MockFile, SceneDef } from '@stubstage/core/format';
import type { MockCheck } from '@stubstage/core/check';
import { API_KINDS, kindOfMock, type KeptFiles } from '../../shared/api-check';
import { listView, type Group, type Row } from '../../shared/panel-view';
import type { StartKind } from '../../shared/editor';
import { store, type StoreResult } from '../../shared/store';
import { useLanguage } from '../../shared/language-react';
import { text } from '../../shared/text/text';
import { OffSiteWarning } from '../../shared/Warning';
import { ApiCard } from './ApiCard';
import { Confirm } from './Confirm';
import { Network } from './Network';
import { NewMenu, type RecordItem } from './NewMenu';

type Ask = { kind: 'mock'; id: string; name: string } | { kind: 'scene'; id: string; name: string };
interface Props {
  file: MockFile | undefined;
  /** Every save control is off (broken or newer data). */
  locked: boolean;
  query: string;
  setQuery(q: string): void;
  onOpen(id: string): void;
  onNew(kind: StartKind): void;
  /** After the editor was left: what to give focus ('new' or a mock id). */
  restore?: string;
  onRestored(): void;
  /** Runs a save and shows what went wrong. */
  save(run: () => Promise<StoreResult<unknown>>): Promise<boolean>;
  /** Confirmed destinations (gh-55). */
  confirmed: readonly string[];
  /** The kept API files (one per kind, issue 25) and every mock checked against the one of its kind (issue 26). None: no card, no labels. */
  api?: { files: KeptFiles; checks: ReadonlyMap<string, MockCheck> };
  /** "Record this page" in the New menu (#22). */
  record?: RecordItem;
}

const RowView = memo(function RowView({ row, locked, save, flip, onOpen, ask }: { row: Row; locked: boolean; save: Props['save']; flip(id: string): void; onOpen(id: string): void; ask(a: Ask): void }) {
  const warnId = useId();
  useLanguage(); // `memo` skips a row whose props did not change; the words in it still follow the language
  const warn = row.warn;
  return (
    <li className="mock">
      <div className="mock-top">
        <input type="checkbox" aria-label={text.mocks.use({ name: row.name })} aria-describedby={warn ? warnId : undefined} checked={row.enabled} disabled={locked} onChange={() => flip(row.id)} />
        <span className="grow">
          <strong>{row.name}</strong>
          <span className="mono">
            {row.methods} {row.address}
          </span>
        </span>
        <span className="muted pri">
          <span className="sr-only">{text.mocks.priority}</span>#{row.priority}
        </span>
        <span className="chips">
          <span className={`chip ${row.chip.kind === 'n' ? '' : row.chip.kind}`}>{row.chip.text}</span>
          {row.check && <span className={`chip ${row.check.kind === 'n' ? '' : row.check.kind}`}>{row.check.text}</span>}
        </span>
      </div>
      {(row.unsupported || row.sceneOff) && (
        <div className="flags">
          {row.unsupported && <span className="chip bad">{text.mocks.notSupported}</span>}
          {row.sceneOff && <span className="chip bad">{text.mocks.sceneOff}</span>}
        </div>
      )}
      {warn && <OffSiteWarning id={warnId} warn={warn} short onConfirm={locked ? undefined : () => void save(() => store().confirm(row.id, warn.keys))} />}
      <div className="mock-actions">
        <button className="secondary small" data-open={row.id} aria-label={text.mocks.openLabel({ name: row.name })} onClick={() => onOpen(row.id)}>
          {text.common.open}
        </button>
        <button className="secondary small" aria-label={text.mocks.copyLabel({ name: row.name })} disabled={locked} onClick={() => void save(() => store().copyMock(row.id))}>
          {text.common.copy}
        </button>
        <button className="secondary small" aria-label={text.mocks.deleteLabel({ name: row.name })} disabled={locked} onClick={() => ask({ kind: 'mock', id: row.id, name: row.name })}>
          {text.common.delete}
        </button>
        <button className="secondary small" aria-label={text.mocks.moveUp({ name: row.name })} disabled={locked || row.up === undefined} onClick={() => void save(() => store().moveMock(row.id, row.up!))}>
          {text.common.up}
        </button>
        <button className="secondary small" aria-label={text.mocks.moveDown({ name: row.name })} disabled={locked || row.down === undefined} onClick={() => void save(() => store().moveMock(row.id, row.down!))}>
          {text.common.down}
        </button>
      </div>
    </li>
  );
});

function SceneHead({ group, locked, save, ask }: { group: Group; locked: boolean; save: Props['save']; ask(a: Ask): void }) {
  const scene = group.scene as SceneDef;
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(scene.name);
  const edit = () => {
    setName(scene.name);
    setEditing(true);
  };
  const rename = async () => {
    const next = name.trim();
    if (next === '') return;
    if (await save(() => store().updateScene(scene, { ...scene, name: next }))) setEditing(false);
  };
  return (
    <div className="ghead">
      {editing ? (
        <form
          className="inline"
          onSubmit={(e) => {
            e.preventDefault();
            void rename();
          }}
        >
          <label>
            {text.mocks.sceneName}
            <input autoFocus dir="auto" value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <button type="submit">{text.common.save}</button>
          <button type="button" className="secondary" onClick={() => setEditing(false)}>
            {text.common.cancel}
          </button>
        </form>
      ) : (
        <>
          <h3 id={`g-${group.key}`}>{scene.name}</h3>
          <label className="check">
            <input type="checkbox" checked={scene.enabled} disabled={locked} onChange={() => void save(() => store().updateScene(scene, { ...scene, enabled: !scene.enabled }))} />
            {text.mocks.sceneOn({ name: scene.name })}
          </label>
          <div className="mock-actions">
            <button className="secondary small" aria-label={text.mocks.renameScene({ name: scene.name })} disabled={locked} onClick={edit}>
              {text.mocks.rename}
            </button>
            <button className="secondary small" aria-label={text.mocks.moveSceneUp({ name: scene.name })} disabled={locked || group.sceneUp === undefined} onClick={() => void save(() => store().moveScene(scene.id, group.sceneUp!))}>
              {text.common.up}
            </button>
            <button className="secondary small" aria-label={text.mocks.moveSceneDown({ name: scene.name })} disabled={locked || group.sceneDown === undefined} onClick={() => void save(() => store().moveScene(scene.id, group.sceneDown!))}>
              {text.common.down}
            </button>
            <button className="secondary small" aria-label={text.mocks.deleteScene({ name: scene.name })} disabled={locked} onClick={() => ask({ kind: 'scene', id: scene.id, name: scene.name })}>
              {text.common.delete}
            </button>
          </div>
        </>
      )}
    </div>
  );
}

/** The Mocks tab: search, scene groups with their mocks, and the network rules note. */
export function MocksTab({ file, locked, query, setQuery, onOpen, onNew, restore, onRestored, save, confirmed, api, record }: Props) {
  const files = api?.files;
  const marks = useMemo(() => (files ? [...(files.openapi?.marks ?? []), ...(files.asyncapi?.marks ?? [])] : undefined), [files]);
  const checks = api?.checks;
  const language = useLanguage(); // the words in the rows are made with the view
  const view = useMemo(() => (void language, file ? listView(file, query, confirmed, checks && marks ? { checks, marks } : undefined) : undefined), [file, query, confirmed, checks, marks, language]);
  const heading = useRef<HTMLHeadingElement>(null);
  const [asking, setAsking] = useState<Ask>();
  const [adding, setAdding] = useState(false);
  const [sceneName, setSceneName] = useState('');
  const find = useRef<HTMLInputElement>(null);
  // The editor was left: focus goes back to the button that opened it.
  useEffect(() => {
    if (restore === undefined || !view) return;
    const target = restore === 'new' ? document.querySelector('[data-new]') : document.querySelector(`[data-open="${CSS.escape(restore)}"]`);
    (target as HTMLElement | null)?.focus();
    onRestored();
  }, [restore, view, onRestored]);
  const latest = useRef(file);
  useEffect(() => {
    latest.current = file;
  }, [file]);
  // The saved copy is the base: if the mock changed elsewhere, nothing is overwritten.
  const flip = useCallback(
    (id: string) =>
      void save(async () => {
        const base = latest.current?.mocks.find((m) => m.id === id);
        return base ? store().updateMock(base, { ...base, enabled: !base.enabled }) : ({ ok: false, error: { type: 'not-found', message: text.store.notFound({ what: text.common.mock }) } } as const);
      }),
    [save],
  );

  const confirm = async () => {
    const a = asking;
    setAsking(undefined);
    if (!a) return;
    const ok = await save(() => (a.kind === 'mock' ? store().deleteMock(a.id) : store().deleteScene(a.id)));
    // The row is gone: focus goes to the search box.
    if (ok) find.current?.focus();
  };
  const addScene = async () => {
    const name = sceneName.trim();
    if (name === '') return;
    if (await save(() => store().createScene({ id: crypto.randomUUID(), name, enabled: true }))) {
      setAdding(false);
      setSceneName('');
    }
  };

  return (
    <div className="stack">
      <h2 ref={heading} tabIndex={-1}>
        {text.panel.tabs.Mocks}
      </h2>
      {api &&
        API_KINDS.map((kind) => {
          const kept = api.files[kind];
          return kept && <ApiCard key={kind} kind={kind} kept={kept} mocks={(file?.mocks ?? []).filter((m) => kindOfMock(m) === kind)} checks={api.checks} onRemoved={() => heading.current?.focus()} />;
        })}
      {!view ? (
        <div className="row">
          <NewMenu disabled onPick={onNew} />
          <button className="secondary" disabled>
            {text.mocks.addScene}
          </button>
        </div>
      ) : view.state === 'empty' ? (
        <div className="empty">
          <p>{text.mocks.empty}</p>
          <NewMenu disabled={locked} onPick={onNew} record={record} />
        </div>
      ) : (
        <>
          <label className="field">
            {text.mocks.find}
            <input id="find" ref={find} type="search" dir="auto" placeholder={text.mocks.findPlaceholder} value={query} onChange={(e) => setQuery(e.target.value)} />
          </label>
          <p className="muted">{text.mocks.priorityNote}</p>
          {view.state === 'nomatch' && (
            <div className="empty">
              <p>{text.mocks.noMatch}</p>
              <button className="secondary" onClick={() => setQuery('')}>
                {text.mocks.clearSearch}
              </button>
            </div>
          )}
          {view.groups.map((g) => (
            <section key={g.key} className="group" aria-labelledby={g.scene ? `g-${g.key}` : 'g-none'}>
              {g.scene ? <SceneHead group={g} locked={locked} save={save} ask={setAsking} /> : <h3 id="g-none">{g.name}</h3>}
              {g.rows.length === 0 && <p className="muted">{g.size === 0 ? text.mocks.noMocksInScene : text.mocks.noMocksFit}</p>}
              <ul className="plain">
                {g.rows.map((r) => (
                  <RowView key={r.id} row={r} locked={locked} save={save} flip={flip} onOpen={onOpen} ask={setAsking} />
                ))}
              </ul>
            </section>
          ))}
          {view.onPurpose && <p className="muted hint">{text.check.purposeNote}</p>}
        </>
      )}
      {view && (
        <div>
          {adding ? (
            <form
              className="inline"
              onSubmit={(e) => {
                e.preventDefault();
                void addScene();
              }}
            >
              <label>
                {text.mocks.newSceneName}
                <input autoFocus dir="auto" value={sceneName} onChange={(e) => setSceneName(e.target.value)} />
              </label>
              <button type="submit" disabled={locked}>
                {text.common.add}
              </button>
              <button type="button" className="secondary" onClick={() => setAdding(false)}>
                {text.common.cancel}
              </button>
            </form>
          ) : (
            <button className="secondary" disabled={locked} onClick={() => setAdding(true)}>
              {text.mocks.addScene}
            </button>
          )}
        </div>
      )}
      {file && <Network save={save} locked={locked} />}
      {asking && (
        <Confirm
          title={asking.kind === 'mock' ? text.mocks.deleteTitle({ name: asking.name }) : text.mocks.deleteSceneTitle({ name: asking.name })}
          text={asking.kind === 'mock' ? text.mocks.deleteMockText : text.mocks.deleteSceneText}
          action={text.common.delete}
          onYes={() => void confirm()}
          onNo={() => setAsking(undefined)}
        />
      )}
    </div>
  );
}
