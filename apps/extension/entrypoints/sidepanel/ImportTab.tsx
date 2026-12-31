import { useEffect, useId, useRef, useState, type ClipboardEvent, type ReactNode, type RefObject } from 'react';
import type { MockFile } from '@stubstage/core/format';
import { readOpenApi } from '@stubstage/core/openapi';
import { DropFile } from '../../shared/DropFile';
import { chipOf, detectText, excerpt, isTextField, looksLike, PASTE_BOX_MAX, byteSize, type Chip } from '../../shared/import-view';
import { ExportLinks, MockPreview } from '../../shared/Share';
import type { StoreResult } from '../../shared/store';
import { text as ui } from '../../shared/text/text';
import { importKinds, importOther, importerFacts } from '../../shared/text/compose';
import { DoneBox } from './DoneBox';
import { ImportHar } from './ImportHar';
import { ImportOpenApi } from './ImportOpenApi';
import { ImportAsyncApi } from './ImportAsyncApi';
import { CloseIcon, ExplainedBox, FileIcon } from './import-parts';
import type { Importer } from './import-flow';

const ACCEPT = '.har,.json,.yaml,.yml';
const isMac = () => /Mac|iPhone|iPad/.test(navigator.platform);
/** How long typing must stop before the paste chip is worked out again. */
const SETTLE_MS = 300;

/** The heading focus goes to when a view opens with no control in place of the one used: the file card's name, else the view's heading. */
const flowHeading = (top: HTMLElement | null): HTMLElement | null => top?.querySelector<HTMLElement>('h3.card-title, h3.h-section') ?? null;

/** The file card: icon, name, facts and the × that goes back to the start. */
function Card({ name, facts, label, onClear }: { name: string; facts: string; label?: string; onClear: () => void }) {
  return (
    <div className="file-card">
      <FileIcon />
      <div className="grow">
        <h3 className="card-title" tabIndex={-1}>
          {name}
        </h3>
        <span className="muted">{facts}</span>
      </div>
      <button className="icon ghost" aria-label={label ?? ui.openapi.remove} onClick={onClear}>
        <CloseIcon />
      </button>
    </div>
  );
}

/** The real file input of the views without a drop area ("Choose another file", "Choose a file instead"). */
function HiddenInput({ input, disabled, onFile }: { input: RefObject<HTMLInputElement | null>; disabled: boolean; onFile: (f: File | undefined, n: number) => void }) {
  const id = useId();
  return (
    <>
      <label htmlFor={id} className="sr-only">
        {ui.importer.file}
      </label>
      <input
        ref={input}
        id={id}
        type="file"
        className="sr-only"
        tabIndex={-1}
        accept={ACCEPT}
        disabled={disabled}
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          onFile(f, f ? 1 : 0);
        }}
      />
    </>
  );
}

function Start({ imp, blocked, onPaste, done }: { imp: Importer; blocked: boolean; onPaste: () => void; /** What the last import made. */ done: ReactNode }) {
  return (
    <>
      {done}
      <DropFile
        hideLabel
        label={ui.importer.file}
        prompt={ui.importer.drop}
        accept={ACCEPT}
        disabled={blocked}
        onFile={imp.openFile}
        beside={
          <button type="button" className="secondary" disabled={blocked} onClick={onPaste}>
            {ui.importer.pasteOpen}
          </button>
        }
      >
        <span className="muted hint">{ui.importer.local}</span>
      </DropFile>
      <h3 id="import-kinds" className="h-section">
        {ui.importer.kindsTitle}
      </h3>
      <ul className="plain kinds-list" aria-labelledby="import-kinds">
        {importKinds().map((k) => (
          <li key={k.name}>
            <span className="kind-name">
              <strong>{k.name}</strong>
            </span>
            <span className="muted">{k.about}</span>
          </li>
        ))}
      </ul>
      <p className="muted hint">{ui.importer.pasteHint({ mac: isMac() })}</p>
    </>
  );
}

/** The chip under the paste box, worked out once typing stops. */
function useSettledChip(text: string): { chip?: Chip; found?: number } {
  const [got, setGot] = useState<{ chip?: Chip; found?: number }>({});
  useEffect(() => {
    const t = setTimeout(() => {
      const d = detectText(text);
      const chip = chipOf(d);
      let found: number | undefined;
      if (d.kind === 'openapi') {
        const r = readOpenApi(text);
        if (r.ok && r.file.remoteRefs.length === 0) found = r.file.endpoints.length;
      }
      setGot({ chip, found });
    }, SETTLE_MS);
    return () => clearTimeout(t);
  }, [text]);
  return got;
}

function Paste({ imp, box, top, blocked, onChoose }: { imp: Importer; box: RefObject<HTMLTextAreaElement | null>; top: RefObject<HTMLElement | null>; blocked: boolean; onChoose: () => void }) {
  const { shown, big } = imp;
  // Read text turns into "Choose a file instead" when the text fails: focus goes to the text, so a second Enter does not open the file chooser.
  const reading = useRef(false);
  useEffect(() => {
    if (shown && reading.current) (box.current ?? flowHeading(top.current) ?? top.current)?.focus();
    reading.current = false;
  }, [shown, box, top]);
  const read = () => {
    reading.current = true;
    imp.readText(big ? big.text : imp.text, big ? 'clip' : 'box');
  };
  const settled = useSettledChip(big ? '' : imp.text);
  // The error box says it all once the text was read.
  const chip = big || shown ? undefined : settled.chip;
  const canRead = big !== undefined || imp.text.trim() !== '';
  const onBoxPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const got = e.clipboardData.getData('text');
    // Over 1 MB never goes in the box: it is read as it is, and shows as a card.
    if (got.length > PASTE_BOX_MAX / 4 && byteSize(got) > PASTE_BOX_MAX) {
      e.preventDefault();
      imp.readText(got, 'clip');
    }
  };
  return (
    <>
      <h3 className="h-section" tabIndex={-1}>
        {ui.importer.pasteOpen}
      </h3>
      {big ? (
        <>
          <Card name={ui.importer.pasted} facts={importerFacts(big.size, imp.origin?.d && looksLike(imp.origin.d))} label={ui.importer.removePasted} onClear={imp.clear} />
          <p className="muted hint">{ui.importer.bigPaste}</p>
        </>
      ) : (
        <div className="field">
          <label htmlFor="import-text">{ui.importer.pasteLabel}</label>
          <textarea
            id="import-text"
            dir="ltr"
            ref={box}
            className={shown ? 'paste-box short' : 'paste-box'}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            value={imp.text}
            aria-invalid={shown ? true : undefined}
            onChange={(e) => imp.setText(e.target.value)}
            onPaste={onBoxPaste}
          />
        </div>
      )}
      <div role="status" aria-label={ui.importer.detected} className="detect">
        {chip && <span className={chip.tone === 'plain' ? 'chip' : `chip ${chip.tone}`}>{chip.label}</span>}
        {chip && settled.found !== undefined && <span className="muted hint">{ui.importer.found({ n: settled.found })}</span>}
      </div>
      {shown ? (
        <>
          <ExplainedBox x={shown.x} />
          <p className="notice">{ui.importer.pasteNever}</p>
        </>
      ) : (
        <>
          <p className="notice">{ui.importer.pasteHelp}</p>
          <p className="notice ok">{ui.importer.pasteSafe}</p>
        </>
      )}
      <div className="p-foot sheet-foot">
        <button className="secondary" onClick={imp.clear}>
          {ui.common.clear}
        </button>
        {shown ? (
          <button disabled={blocked} onClick={onChoose}>
            {ui.importer.chooseInstead}
          </button>
        ) : (
          <button data-once disabled={!canRead} onClick={read}>
            {ui.importer.read}
          </button>
        )}
      </div>
    </>
  );
}

function Failed({ imp, blocked, onChoose }: { imp: Importer; blocked: boolean; onChoose: () => void }) {
  const { origin, shown } = imp;
  if (!origin || !shown) return null;
  const lines = shown.line !== undefined && origin.text !== undefined ? excerpt(origin.text, shown.line) : [];
  return (
    <>
      <Card name={origin.name} facts={importerFacts(origin.size, origin.d && looksLike(origin.d))} onClear={imp.clear} />
      <ExplainedBox x={shown.x} />
      {lines.length > 0 && (
        <div role="group" aria-label={ui.importer.excerpt} className="excerpt">
          {lines.map((l) => (
            <span key={l.n} className={l.bad ? 'ex-line bad' : 'ex-line'}>
              <span className="ex-n" aria-hidden="true">
                {l.n}
              </span>
              <span className="ex-text">
                {l.bad && <span className="sr-only">{ui.importer.badLine}</span>}
                {l.text}
              </span>
            </span>
          ))}
        </div>
      )}
      <div className="notice problem">
        <strong>{ui.importer.otherTitle}</strong>
        {importOther().map((o) => (
          <span key={o}>{o}</span>
        ))}
      </div>
      <div className="p-foot sheet-foot">
        <button disabled={blocked} onClick={onChoose}>
          {ui.importer.chooseAnother}
        </button>
      </div>
    </>
  );
}

function Mocks({ imp }: { imp: Importer }) {
  const m = imp.mocks;
  if (!m.opened || !imp.origin) return null;
  const incoming = m.opened.incoming;
  const confirm = async () => {
    const done = await m.confirm();
    if (done) imp.finish(done);
  };
  return (
    <div className="stack flow">
      <Card name={imp.origin.name} facts={ui.importer.stubFacts({ m: incoming.mocks.length, s: incoming.scenes.length })} onClear={imp.clear} />
      <MockPreview m={m} />
      {m.failure && (
        <p role="alert" className="notice bad">
          {m.failure}
        </p>
      )}
      <div className="p-foot sheet-foot">
        {m.waiting > 0 && (
          <p className="muted hint" aria-hidden="true">
            {ui.importer.waitNote({ n: m.waiting })}
          </p>
        )}
        <button aria-label={ui.offsite.importButton({ n: m.waiting })} onClick={() => void confirm()}>
          {ui.importer.confirm}
        </button>
      </div>
    </div>
  );
}

/** The Import tab (#28): one drop area for every file, paste, the matching flow (#25: AsyncAPI too), and export below. */
export function ImportTab({ imp, file, blocked, confirmed, save, onShow }: { imp: Importer; file: MockFile | undefined; blocked?: string; confirmed: readonly string[]; save(run: () => Promise<StoreResult<unknown>>): Promise<boolean>; /** "Show mocks": the list, at this mock. */ onShow(first: string): void }) {
  const section = useRef<HTMLElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const { view } = imp;
  const focusBox = useRef(false);
  const last = useRef(view);

  // Focus follows the view (#92): to the control that took the place of the one used (the drop area's button, the paste
  // box), else to the heading of what opened (the file card's name, the paste heading), so the keyboard goes on from there.
  useEffect(() => {
    if (last.current === view) return;
    last.current = view;
    const top = section.current;
    const target = view === 'paste' && focusBox.current ? box.current : view === 'start' ? top?.querySelector<HTMLElement>('.drop button:not(:disabled)') : flowHeading(top);
    (target ?? top)?.focus();
    focusBox.current = false;
  }, [view]);

  // ⌘V / Ctrl+V anywhere in the tab, while no flow is open and focus is not in a text field: read it at once.
  const live = useRef({ view, blocked, imp });
  useEffect(() => {
    live.current = { view, blocked, imp };
  });
  useEffect(() => {
    const onPaste = (e: globalThis.ClipboardEvent) => {
      const { view: v, blocked: b, imp: i } = live.current;
      if (b || (v !== 'start' && v !== 'error') || isTextField(e.target)) return;
      const got = e.clipboardData?.getData('text') ?? '';
      if (got.trim() === '') return;
      e.preventDefault();
      i.readText(got, 'clip');
    };
    document.addEventListener('paste', onPaste);
    return () => document.removeEventListener('paste', onPaste);
  }, []);

  const choose = () => input.current?.click();
  const openPaste = () => {
    focusBox.current = true;
    imp.openPaste();
  };

  return (
    <div className="import-tab">
      <section ref={section} aria-labelledby="import-title" className="stack importer" tabIndex={-1}>
        <h2 id="import-title" className="sr-only">
          {ui.importer.heading}
        </h2>
        {blocked && (
          <p role="alert" className="notice bad">
            {blocked}
          </p>
        )}
        {imp.note && view !== 'start' && (
          <p role="status" className="notice">
            {imp.note}
          </p>
        )}
        {view !== 'start' && <HiddenInput input={input} disabled={!!blocked} onFile={imp.openFile} />}
        {view === 'start' && <Start imp={imp} blocked={!!blocked} onPaste={openPaste} done={imp.done && <DoneBox done={imp.done} file={file} confirmed={confirmed} save={save} onShow={onShow} />} />}
        {view === 'paste' && <Paste imp={imp} box={box} top={section} blocked={!!blocked} onChoose={choose} />}
        {view === 'error' && <Failed imp={imp} blocked={!!blocked} onChoose={choose} />}
        {view === 'openapi' && <ImportOpenApi api={imp.api} onClear={imp.clear} onFail={imp.fail} onDone={imp.finish} />}
        {view === 'asyncapi' && <ImportAsyncApi api={imp.asyncApi} onClear={imp.clear} onDone={imp.finish} />}
        {view === 'har' && <ImportHar har={imp.har} onClear={imp.clear} />}
        {view === 'mocks' && <Mocks imp={imp} />}
      </section>
      {/* Hidden only while a flow (API file, network log, Stubstage file) is open. */}
      {(view === 'start' || view === 'paste' || view === 'error') && (
        <section aria-labelledby="export-title" className="stack">
          <h2 id="export-title">{ui.importer.exportTitle}</h2>
          <ExportLinks file={file} />
        </section>
      )}
    </div>
  );
}
