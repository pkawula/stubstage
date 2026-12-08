import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  choicesFor,
  EXPORT_WARNING,
  exportText,
  parseImport,
  planImport,
  previewImport,
  tooBig,
  TOO_BIG_MESSAGE,
  type Choice,
  type Choices,
  type MockFile,
  type Selection,
} from '@stubstage/core/format';
import { warnView } from './network-view';
import { en } from './text/en';
import { problemOf } from './panel-view';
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
  const links = useMemo(() => {
    const made: Download[] = [];
    if (!file) return made;
    const add = (label: string, name: string, selection: Selection) => {
      const text = exportText(file, selection);
      if (text !== undefined) made.push({ label, name, href: URL.createObjectURL(new Blob([text], { type: 'application/json' })) });
    };
    add(en.share.exportAll, 'stubstage-all.json', { kind: 'all' });
    for (const s of file.scenes) add(en.share.exportScene(s.name), `stubstage-scene-${slug(s.name)}.json`, { kind: 'scene', id: s.id });
    for (const m of file.mocks) add(en.share.exportMock(m.name), `stubstage-mock-${slug(m.name)}.json`, { kind: 'mock', id: m.id });
    return made;
  }, [file]);
  useEffect(() => () => links.forEach((d) => URL.revokeObjectURL(d.href)), [links]);
  return links;
}

interface Opened {
  incoming: MockFile;
  base: MockFile;
}

/** Export and import of mock files (Stubstage files only), in the Import tab and on the settings page. */
export function Share() {
  const [file, setFile] = useState<MockFile>();
  /** Why the saved mocks cannot be used: nothing is imported then, and nothing is written. */
  const [blocked, setBlocked] = useState<string>();
  const [problems, setProblems] = useState<{ path: string; message: string }[]>([]);
  const [opened, setOpened] = useState<Opened>();
  const [choices, setChoices] = useState<Choices>({});
  const [done, setDone] = useState<string>();
  const input = useRef<HTMLInputElement>(null);
  const links = useDownloads(file);
  const confirmed = useConfirmed();

  const load = useCallback(() => void store().read().then((r) => (setFile(r.ok ? r.value : undefined), setBlocked(r.ok ? undefined : problemOf(r.error).text))), []);
  useEffect(() => {
    load();
    const onChange = (_: unknown, area: string) => area === 'local' && load();
    browser.storage.onChanged.addListener(onChange);
    return () => browser.storage.onChanged.removeListener(onChange);
  }, [load]);

  const reset = () => {
    setOpened(undefined);
    setChoices({});
    setProblems([]);
    if (input.current) input.current.value = '';
  };

  const open = async (picked: File | undefined) => {
    setDone(undefined);
    setOpened(undefined);
    setChoices({});
    if (!picked) return setProblems([]);
    if (tooBig(picked.size)) return setProblems([{ path: en.share.pathFile, message: TOO_BIG_MESSAGE }]);
    const parsed = parseImport(await picked.text());
    if (!parsed.ok) return setProblems(parsed.errors);
    const current = await store().read();
    if (!current.ok) return setProblems([{ path: en.share.pathSaved, message: current.error.message }]);
    setProblems([]);
    setOpened({ incoming: parsed.file, base: current.value });
  };

  const preview = useMemo(() => (opened ? previewImport(opened.base, opened.incoming) : undefined), [opened]);
  const plan = useMemo(() => (opened ? planImport(opened.base, opened.incoming, choices) : undefined), [opened, choices]);
  // Mocks that come in switched off until their destination is confirmed (gh-55, D3): the store works out the same list.
  const waiting = useMemo(() => (opened && plan ? heldAfterImport(opened.base, plan.file, confirmed).length : 0), [opened, plan, confirmed]);

  const confirm = async () => {
    if (!opened) return;
    const r = await store().importFile(opened.base, opened.incoming, choices);
    if (!r.ok) return setProblems([{ path: en.share.pathImport, message: r.error.message }]);
    const c = r.value.counts;
    setDone(en.share.imported(c.added, c.replaced, c.copied, c.skipped));
    reset();
    load();
  };

  const row = (item: NonNullable<typeof preview>['mocks'][number]) => {
    const options = choicesFor(item.status);
    const chosen: Choice = choices[item.key] && options.includes(choices[item.key]!) ? choices[item.key]! : options[0]!;
    const incoming = item.kind === 'mock' ? opened?.incoming.mocks.find((m) => m.id === item.id) : undefined;
    // A copy gets a new id, so it is never confirmed yet.
    const warn = incoming && warnView(incoming, chosen === 'copy' ? [] : confirmed);
    const warnId = `import-warn-${item.key.replace(/[^A-Za-z0-9_-]/g, '_')}`;
    return (
      <li key={item.key} className="mock">
        <strong>{item.name}</strong> <span className="muted">({item.kind}, {item.enabled ? en.share.rowOn : en.share.rowOff}, {item.status})</span>
        <select aria-label={en.share.choice(item.kind, item.name)} aria-describedby={warn ? warnId : undefined} value={chosen} disabled={options.length === 1} onChange={(e) => setChoices({ ...choices, [item.key]: e.target.value as Choice })}>
          {options.map((o) => (
            <option key={o} value={o}>
              {o === 'copy' ? en.share.addAsCopy : o}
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
            {plan.notes[item.key]}
          </div>
        )}
      </li>
    );
  };

  return (
    <section aria-labelledby="share-title" className="stack">
      <h2 id="share-title">{en.share.heading}</h2>
      {blocked && (
        <p role="alert" className="notice bad">
          {blocked}
        </p>
      )}
      <p className="notice">{EXPORT_WARNING}</p>
      <ul className="plain">
        {links.map((d) => (
          <li key={d.href}>
            <a href={d.href} download={d.name}>
              {d.label}
            </a>
          </li>
        ))}
      </ul>
      <label className="field">
        {en.share.importFile} <input ref={input} type="file" accept=".json,application/json" disabled={blocked !== undefined} onChange={(e) => void open(e.target.files?.[0])} />
      </label>
      {problems.length > 0 && (
        <ul role="alert" className="notice bad">
          {problems.slice(0, 50).map((p, i) => (
            <li key={i}>
              {p.path}: {p.message}
            </li>
          ))}
        </ul>
      )}
      {preview && (
        <div className="stack">
          <h3>{en.share.preview}</h3>
          <ul className="plain">{[...preview.scenes, ...preview.mocks].map(row)}</ul>
          <div className="row">
            <button onClick={() => void confirm()}>{en.offsite.importButton(waiting)}</button>
            <button className="secondary" onClick={reset}>
              {en.common.cancel}
            </button>
          </div>
        </div>
      )}
      {done && (
        <p role="status" className="notice ok">
          {done}
        </p>
      )}
    </section>
  );
}
