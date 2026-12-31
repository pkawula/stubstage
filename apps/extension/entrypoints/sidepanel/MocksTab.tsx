import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { MockFile, SceneDef } from '@stubstage/core/format';
import type { MockCheck } from '@stubstage/core/check';
import { API_KINDS, kindOfMock, type KeptFiles } from '../../shared/api-check';
import { listView, type Group, type Row } from '../../shared/panel-view';
import { store, type StoreResult } from '../../shared/store';
import { useLanguage } from '../../shared/language-react';
import { text } from '../../shared/text/text';
import { OffSiteWarning } from '../../shared/Warning';
import { ApiCard } from './ApiCard';
import { Confirm } from './Confirm';
import { Network } from './Network';
import { MoreMenu } from './MoreMenu';
import { Switch } from './Switch';
import { useSay } from './Toast';

/** A name form closed: its opener gets focus back once React has drawn it, unless focus is elsewhere by then (#276). */
function useReturnFocus(open: boolean, target: () => HTMLElement | null | undefined) {
  const wasOpen = useRef(false);
  useEffect(() => {
    if (!open && wasOpen.current && document.activeElement === document.body) target()?.focus();
    wasOpen.current = open;
  });
}

type Ask = { kind: 'mock'; id: string; name: string } | { kind: 'scene'; id: string; name: string };
interface Props {
  file: MockFile | undefined;
  /** Every save control is off (broken or newer data). */
  locked: boolean;
  query: string;
  setQuery(q: string): void;
  onOpen(id: string): void;
  /** "New mock" was pressed. */
  onNew(): void;
  /** After the editor was left: what to give focus ('new' or a mock id). */
  restore?: string;
  onRestored(): void;
  /** Runs a save and shows what went wrong. */
  save(run: () => Promise<StoreResult<unknown>>): Promise<boolean>;
  /** Confirmed destinations (gh-55). */
  confirmed: readonly string[];
  /** The kept API files (one per kind, issue 25) and every mock checked against the one of its kind (issue 26). None: no card, no labels. */
  api?: { files: KeptFiles; checks: ReadonlyMap<string, MockCheck> };
}

const RowView = memo(function RowView({ row, numbered, locked, save, flip, onOpen, ask }: { row: Row; numbered: boolean; locked: boolean; save: Props['save']; flip(id: string): void; onOpen(id: string): void; ask(a: Ask): void }) {
  const id = useId();
  const warnId = `${id}-warn`;
  const say = useSay();
  useLanguage(); // `memo` skips a row whose props did not change; the words in it still follow the language
  const warn = row.warn;
  const move = (to: number | undefined) => to !== undefined && void save(() => store().moveMock(row.id, to));
  return (
    <li className="mock">
      <div className="mock-top">
        <input type="checkbox" aria-label={text.mocks.use({ name: row.name })} aria-describedby={warn ? warnId : undefined} checked={row.enabled} disabled={locked} onChange={() => flip(row.id)} />
        {/* The button is the name; it takes clicks of the whole row (CSS), so its label holds all the words it shows. */}
        <div className="mock-main">
          <span className="grow">
            <button type="button" className="mock-open" data-open={row.id} aria-label={text.mocks.openLabel({ name: row.name })} aria-describedby={`${id}-at`} onClick={() => onOpen(row.id)}>
              {row.name}
            </button>
            <span id={`${id}-at`} className="mono">
              {row.methods} {row.address}
            </span>
          </span>
          {numbered && (
            <span className="muted pri">
              <span className="sr-only">{text.mocks.priority}</span>#{row.priority}
            </span>
          )}
          <span className="chips">
            <span className={`chip ${row.chip.kind === 'n' ? '' : row.chip.kind}`}>{row.chip.text}</span>
            {row.check && <span className={`chip ${row.check.kind === 'n' ? '' : row.check.kind}`}>{row.check.text}</span>}
          </span>
        </div>
        <MoreMenu
          id={row.id}
          label={text.common.more({ name: row.name })}
          disabled={locked}
          items={() => [
            { label: text.common.copy, onPick: () => void save(() => store().copyMock(row.id)).then((ok) => ok && say.ok(text.mocks.copied({ name: row.name }))) },
            { label: text.common.moveUp, off: row.up === undefined, onPick: () => move(row.up) },
            { label: text.common.moveDown, off: row.down === undefined, onPick: () => move(row.down) },
            { label: text.common.delete, danger: true, onPick: () => ask({ kind: 'mock', id: row.id, name: row.name }) },
          ]}
        />
      </div>
      {(row.unsupported || row.sceneOff) && (
        <div className="flags">
          {row.unsupported && <span className="chip bad">{text.mocks.notSupported}</span>}
          {row.sceneOff && <span className="chip bad">{text.mocks.sceneOff}</span>}
        </div>
      )}
      {warn && <OffSiteWarning id={warnId} warn={warn} short onConfirm={locked ? undefined : () => void save(() => store().confirm(row.id, warn.keys))} />}
    </li>
  );
});

function SceneHead({ group, locked, save, ask }: { group: Group; locked: boolean; save: Props['save']; ask(a: Ask): void }) {
  const scene = group.scene as SceneDef;
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(scene.name);
  const head = useRef<HTMLDivElement>(null);
  const edit = () => {
    setName(scene.name);
    setEditing(true);
  };
  // The name box is gone: focus goes back to the menu it came from.
  useReturnFocus(editing, () => head.current?.querySelector<HTMLElement>('[data-more]'));
  /** A rename is running: a second one would be refused as a conflict (#265). */
  const writing = useRef(false);
  const rename = async () => {
    const next = name.trim();
    if (next === '' || writing.current) return;
    writing.current = true;
    const ok = await save(() => store().updateScene(scene, { ...scene, name: next }));
    writing.current = false;
    if (ok) setEditing(false);
  };
  return (
    <div className="ghead" ref={head}>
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
          <button type="submit" data-once>
            {text.common.save}
          </button>
          <button type="button" className="secondary" onClick={() => setEditing(false)}>
            {text.common.cancel}
          </button>
        </form>
      ) : (
        <>
          <div className="gname">
            <h3 id={`g-${group.key}`}>{scene.name}</h3>
            <span className="muted">{text.common.mocks({ n: group.size })}</span>
          </div>
          <Switch on={scene.enabled} label={text.mocks.sceneOn({ name: scene.name })} disabled={locked} onFlip={() => void save(() => store().updateScene(scene, { ...scene, enabled: !scene.enabled }))} />
          <MoreMenu
            id={scene.id}
            label={text.mocks.moreScene({ name: scene.name })}
            disabled={locked}
            items={() => [
              { label: text.mocks.rename, onPick: edit },
              { label: text.common.moveUp, off: group.sceneUp === undefined, onPick: () => void save(() => store().moveScene(scene.id, group.sceneUp!)) },
              { label: text.common.moveDown, off: group.sceneDown === undefined, onPick: () => void save(() => store().moveScene(scene.id, group.sceneDown!)) },
              { label: text.common.delete, danger: true, onPick: () => ask({ kind: 'scene', id: scene.id, name: scene.name }) },
            ]}
          />
        </>
      )}
    </div>
  );
}

/** The Mocks tab: search, scene groups with their mocks, and the network rules note. */
export function MocksTab({ file, locked, query, setQuery, onOpen, onNew, restore, onRestored, save, confirmed, api }: Props) {
  const files = api?.files;
  const marks = useMemo(() => (files ? [...(files.openapi?.marks ?? []), ...(files.asyncapi?.marks ?? [])] : undefined), [files]);
  const checks = api?.checks;
  const language = useLanguage(); // the words in the rows are made with the view
  const view = useMemo(() => (void language, file ? listView(file, query, confirmed, checks && marks ? { checks, marks } : undefined) : undefined), [file, query, confirmed, checks, marks, language]);
  const heading = useRef<HTMLHeadingElement>(null);
  const [asking, setAsking] = useState<Ask>();
  const [adding, setAdding] = useState(false);
  const [sceneName, setSceneName] = useState('');
  const addButton = useRef<HTMLButtonElement>(null);
  useReturnFocus(adding, () => addButton.current);
  const find = useRef<HTMLInputElement>(null);
  // The editor was left: focus goes back to the button that opened it.
  useEffect(() => {
    if (restore === undefined || !view) return;
    const target = restore === 'new' ? document.querySelector('[data-new]') : document.querySelector(`[data-open="${CSS.escape(restore)}"]`);
    (target as HTMLElement | null)?.focus();
    onRestored();
  }, [restore, view, onRestored]);
  const say = useSay();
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
    const rows = a.kind === 'mock' ? [...document.querySelectorAll<HTMLElement>('[data-open]')] : [];
    const at = rows.findIndex((r) => r.dataset.open === a.id);
    const ok = await save(() => (a.kind === 'mock' ? store().deleteMock(a.id) : store().deleteScene(a.id)));
    if (!ok) return;
    say.ok(text.mocks.deleted({ name: a.name }));
    // The row is gone: focus goes to the one that took its place (or the search box), and the list does not scroll away.
    const next = rows[at + 1] ?? rows[at - 1];
    const to = next?.isConnected ? next : (find.current ?? document.querySelector<HTMLElement>('[data-new]'));
    to?.focus({ preventScroll: true });
  };
  const doomed = asking?.kind === 'mock' ? file?.mocks.find((m) => m.id === asking.id) : undefined;
  /** A scene is being added: a second submit would add it again (#265). */
  const creating = useRef(false);
  const addScene = async () => {
    const name = sceneName.trim();
    if (name === '' || creating.current) return;
    creating.current = true;
    const ok = await save(() => store().createScene({ id: crypto.randomUUID(), name, enabled: true }));
    creating.current = false;
    if (ok) {
      setAdding(false);
      setSceneName('');
    }
  };

  return (
    <div className="stack">
      <h2 ref={heading} tabIndex={-1} className="sr-only">
        {text.panel.tabs.Mocks}
      </h2>
      {api &&
        API_KINDS.map((kind) => {
          const kept = api.files[kind];
          return kept && <ApiCard key={kind} kind={kind} kept={kept} mocks={(file?.mocks ?? []).filter((m) => kindOfMock(m) === kind)} checks={api.checks} onRemoved={() => heading.current?.focus()} />;
        })}
      {!view ? (
        <div className="row">
          <button disabled>{text.common.newMock}</button>
          <button className="secondary" disabled>
            {text.mocks.addScene}
          </button>
        </div>
      ) : view.state === 'empty' ? (
        <div className="empty">
          <p>{text.mocks.empty}</p>
          <button data-new disabled={locked} onClick={onNew}>
            {text.common.newMock}
          </button>
        </div>
      ) : (
        <>
          <label className="field">
            {text.mocks.find}
            <input id="find" ref={find} type="search" dir="auto" placeholder={text.mocks.findPlaceholder} value={query} onChange={(e) => setQuery(e.target.value)} />
          </label>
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
                  <RowView key={r.id} row={r} numbered={view.mixed} locked={locked} save={save} flip={flip} onOpen={onOpen} ask={setAsking} />
                ))}
              </ul>
            </section>
          ))}
          {view.total > 1 && <p className="muted hint">{text.mocks.priorityNote}</p>}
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
              <button type="submit" data-once disabled={locked}>
                {text.common.add}
              </button>
              <button type="button" className="secondary" onClick={() => setAdding(false)}>
                {text.common.cancel}
              </button>
            </form>
          ) : (
            <button ref={addButton} className="secondary" disabled={locked} onClick={() => setAdding(true)}>
              {text.mocks.addScene}
            </button>
          )}
        </div>
      )}
      {file && <Network save={save} locked={locked} />}
      {asking && (
        <Confirm
          title={asking.kind === 'mock' ? text.mocks.deleteTitle({ name: asking.name }) : text.mocks.deleteSceneTitle({ name: asking.name })}
          text={asking.kind === 'mock' ? text.mocks.deleteMockText({ n: doomed?.sequence?.cues.length ?? 0 }) : text.mocks.deleteSceneText}
          action={asking.kind === 'mock' ? text.mocks.deleteMockYes : text.mocks.deleteSceneYes}
          cancel={text.mocks.keepIt}
          danger
          onYes={() => void confirm()}
          onNo={() => setAsking(undefined)}
        />
      )}
    </div>
  );
}
