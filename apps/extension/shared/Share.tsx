import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  choicesFor,
  exportText,
  parseImport,
  planImport,
  previewImport,
  MAX_IMPORT_BYTES,
  NO_SCENE_NOTE,
  problem,
  tooBig,
  type Choice,
  type Choices,
  type MockFile,
  type Selection,
} from '@stubstage/core/format';
import { DropFile } from './DropFile';
import type { Done } from './import-done';
import { useLanguage } from './language-react';
import { warnView } from './network-view';
import { text as ui } from './text/text';
import { problemOf } from './panel-view';
import { panelText, wordsOf, type Problem } from './problem-text';
import { heldAfterImport, store } from './store';
import { OffSiteWarning, useConfirmed } from './Warning';

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'item';

interface Download {
  label: string;
  name: string;
  href: string;
}

/** Plain links to blob addresses: no `downloads` permission. Revoked when the data changes. */
function useDownloads(file: MockFile | undefined): Download[] {
  // The labels are words: made again when the language changes.
  const language = useLanguage();
  const links = useMemo(() => {
    void language;
    const made: Download[] = [];
    if (!file) return made;
    const add = (label: string, name: string, selection: Selection) => {
      const text = exportText(file, selection);
      if (text !== undefined) made.push({ label, name, href: URL.createObjectURL(new Blob([text], { type: 'application/json' })) });
    };
    add(ui.share.exportAll, 'stubstage-all.json', { kind: 'all' });
    for (const s of file.scenes) add(ui.share.exportScene({ name: s.name }), `stubstage-scene-${slug(s.name)}.json`, { kind: 'scene', id: s.id });
    for (const m of file.mocks) add(ui.share.exportMock({ name: m.name }), `stubstage-mock-${slug(m.name)}.json`, { kind: 'mock', id: m.id });
    return made;
  }, [file, language]);
  useEffect(() => () => links.forEach((d) => URL.revokeObjectURL(d.href)), [links]);
  return links;
}

interface Opened {
  incoming: MockFile;
  base: MockFile;
}

/** What a mock-file import holds while it is open: the file read, the choice per item, and what came of it. */
export interface MockImport {
  opened?: Opened;
  choices: Choices;
  problems: Problem[];
  done?: string;
  /** A confirm that failed (the preview stays). */
  failure?: string;
  preview?: ReturnType<typeof previewImport>;
  plan?: ReturnType<typeof planImport>;
  /** Mocks that come in switched off until their destination is confirmed. */
  waiting: number;
  confirmed: string[];
  /** Reads a mock file's text. Gives the problems when it cannot be imported. */
  openText(text: string): Promise<Problem[] | undefined>;
  setChoice(key: string, c: Choice): void;
  /** Imports with the choices. Gives what came in when done. */
  confirm(): Promise<Done | undefined>;
  reset(): void;
  setProblems(p: Problem[]): void;
  setDone(s: string | undefined): void;
}

export function useMockImport(confirmed: string[]): MockImport {
  const [problems, setProblems] = useState<Problem[]>([]);
  const [opened, setOpened] = useState<Opened>();
  const [choices, setChoices] = useState<Choices>({});
  const [done, setDone] = useState<string>();
  const [failure, setFailure] = useState<string>();
  // The latest open: one that answers after a newer open or a reset changes nothing.
  const gen = useRef(0);

  const reset = useCallback(() => {
    gen.current++;
    setOpened(undefined);
    setChoices({});
    setProblems([]);
    setFailure(undefined);
  }, []);

  const openText = async (text: string): Promise<Problem[] | undefined> => {
    const my = ++gen.current;
    setDone(undefined);
    setOpened(undefined);
    setChoices({});
    setFailure(undefined);
    const parsed = parseImport(text);
    if (!parsed.ok) return (setProblems(parsed.errors), parsed.errors);
    const current = await store().read();
    if (my !== gen.current) return undefined;
    if (!current.ok) {
      const p = [panelText(current.error.message, ui.share.pathSaved)];
      return (setProblems(p), p);
    }
    setProblems([]);
    setOpened({ incoming: parsed.file, base: current.value });
    return undefined;
  };

  const preview = useMemo(() => (opened ? previewImport(opened.base, opened.incoming) : undefined), [opened]);
  const plan = useMemo(() => (opened ? planImport(opened.base, opened.incoming, choices) : undefined), [opened, choices]);
  // Mocks that come in switched off until their destination is confirmed (gh-55, D3): the store works out the same list.
  const waiting = useMemo(() => (opened && plan ? heldAfterImport(opened.base, plan.file, confirmed).length : 0), [opened, plan, confirmed]);

  const confirm = async (): Promise<Done | undefined> => {
    if (!opened) return undefined;
    const r = await store().importFile(opened.base, opened.incoming, choices);
    if (!r.ok) {
      setProblems([panelText(r.error.message, ui.share.pathImport)]);
      setFailure(r.error.message);
      return undefined;
    }
    const c = r.value.counts;
    reset();
    const status = ui.share.imported({ added: c.added, replaced: c.replaced, copied: c.copied, skipped: c.skipped });
    setDone(status);
    return { text: status, ids: r.value.ids };
  };

  const setChoice = (key: string, c: Choice) => setChoices((old) => ({ ...old, [key]: c }));

  return { opened, choices, problems, done, failure, preview, plan, waiting, confirmed, openText, setChoice, confirm, reset, setProblems, setDone };
}

/** The rows of the preview: one choice per item, the off-site warning, network changes and notes. */
export function MockPreview({ m }: { m: MockImport }) {
  const { opened, preview, plan, choices, confirmed } = m;
  if (!preview) return null;
  const row = (item: (typeof preview)['mocks'][number]) => {
    const options = choicesFor(item.status);
    const chosen: Choice = choices[item.key] && options.includes(choices[item.key]!) ? choices[item.key]! : options[0]!;
    const incoming = item.kind === 'mock' ? opened?.incoming.mocks.find((x) => x.id === item.id) : undefined;
    // A copy gets a new id, so it is never confirmed yet.
    const warn = incoming && warnView(incoming, chosen === 'copy' ? [] : confirmed);
    const warnId = `import-warn-${item.key.replace(/[^A-Za-z0-9_-]/g, '_')}`;
    return (
      <li key={item.key} className="mock">
        <strong>{item.name}</strong> <span className="muted">{ui.share.row({ kind: item.kind, state: item.enabled ? ui.share.rowOn : ui.share.rowOff, status: item.status })}</span>
        <select aria-label={ui.share.choice({ kind: item.kind, name: item.name })} aria-describedby={warn ? warnId : undefined} value={chosen} disabled={options.length === 1} onChange={(e) => m.setChoice(item.key, e.target.value as Choice)}>
          {options.map((o) => (
            <option key={o} value={o}>
              {o === 'copy' ? ui.share.addAsCopy : ui.share.choiceOption({ choice: o })}
            </option>
          ))}
        </select>
        {warn && <OffSiteWarning id={warnId} warn={warn} />}
        {item.networkChanges.map((c) => (
          <div key={c} className="notice">
            {c}
          </div>
        ))}
        {plan?.notes[item.key] && (
          <div role="note" className="notice">
            {plan.notes[item.key] === NO_SCENE_NOTE ? ui.share.noSceneNote : plan.notes[item.key]}
          </div>
        )}
      </li>
    );
  };
  return (
    <>
      <h3>{ui.share.preview}</h3>
      <ul className="plain">{[...preview.scenes, ...preview.mocks].map(row)}</ul>
    </>
  );
}

/** The export warning and one download link per scene and mock. */
export function ExportLinks({ file }: { file: MockFile | undefined }) {
  const links = useDownloads(file);
  return (
    <>
      <p className="notice">{ui.share.exportWarning}</p>
      <ul className="plain">
        {links.map((d) => (
          <li key={d.href}>
            <a href={d.href} download={d.name}>
              {d.label}
            </a>
          </li>
        ))}
      </ul>
    </>
  );
}

/** Export and import of mock files (Stubstage files only), on the settings page. */
export function Share() {
  const [file, setFile] = useState<MockFile>();
  /** Why the saved mocks cannot be used: nothing is imported then, and nothing is written. */
  const [blocked, setBlocked] = useState<string>();
  const input = useRef<HTMLInputElement>(null);
  const confirmed = useConfirmed();
  const m = useMockImport(confirmed);

  const load = useCallback(() => void store().read().then((r) => (setFile(r.ok ? r.value : undefined), setBlocked(r.ok ? undefined : problemOf(r.error).text))), []);
  useEffect(() => {
    load();
    const onChange = (_: unknown, area: string) => area === 'local' && load();
    browser.storage.onChanged.addListener(onChange);
    return () => browser.storage.onChanged.removeListener(onChange);
  }, [load]);

  const reset = () => {
    m.reset();
    if (input.current) input.current.value = '';
  };

  const open = async (picked: File | undefined) => {
    m.setDone(undefined);
    m.reset();
    if (!picked) return;
    if (tooBig(picked.size)) return m.setProblems([problem(ui.share.pathFile, 'TOO_BIG', { mb: MAX_IMPORT_BYTES / 1024 / 1024 })]);
    await m.openText(await picked.text());
  };

  const confirm = async () => {
    if (await m.confirm()) {
      if (input.current) input.current.value = '';
      load();
    }
  };

  return (
    <section aria-labelledby="share-title" className="stack">
      <h2 id="share-title">{ui.share.heading}</h2>
      {blocked && (
        <p role="alert" className="notice bad">
          {blocked}
        </p>
      )}
      <ExportLinks file={file} />
      <DropFile label={ui.share.importFile} prompt={ui.share.drop} accept=".json,application/json" disabled={blocked !== undefined} inputRef={input} onFile={(f) => void open(f)} />
      {m.problems.length > 0 && (
        <div role="alert" className="notice bad">
          <ul>
            {m.problems.slice(0, 50).map((p, i) => (
              <li key={i}>
                {p.path}: {wordsOf(p)}
              </li>
            ))}
          </ul>
        </div>
      )}
      {m.preview && (
        <div className="stack">
          <MockPreview m={m} />
          <div className="row">
            <button onClick={() => void confirm()}>{ui.offsite.importButton({ n: m.waiting })}</button>
            <button className="secondary" onClick={reset}>
              {ui.common.cancel}
            </button>
          </div>
        </div>
      )}
      {m.done && (
        <p role="status" className="notice ok">
          {m.done}
        </p>
      )}
    </section>
  );
}
