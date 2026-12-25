import { useRef, useState } from 'react';
import { MAX_IMPORT_BYTES } from '@stubstage/core/format';
import { detectImport, SNIFF_CHARS, type Detected } from '@stubstage/core/detect';
import { byteSize, detectText, errorLine, PASTE_BOX_MAX } from '../../shared/import-view';
import type { Done } from '../../shared/import-done';
import { panelText, type Problem } from '../../shared/problem-text';
import { explain, explainDetected, type Explained, type ReadBy } from '../../shared/openapi-view';
import { useMockImport, type MockImport } from '../../shared/Share';
import { text as ui } from '../../shared/text/text';
import { useHarImport, type HarImport } from './har-import';
import { useOpenApiImport, type OpenApiImport } from './openapi-import';
import { useAsyncApiImport, type AsyncApiImport } from './asyncapi-import';
import type { Source } from './import-parts';

// The import screen (#28): one entry for every file. The type comes from the content; the matching flow (#24 API file,
// #23 network log, #13 mock file, #25 AsyncAPI file) opens. The state lives in the panel, so a flow survives a tab switch. File and pasted
// text are only held here, in memory; nothing is written to storage before the user imports.

export type ImportView = 'start' | 'paste' | 'error' | 'openapi' | 'asyncapi' | 'har' | 'mocks';

/** Where the text came from: the card of the error view. */
export interface Origin {
  name: string;
  size: number;
  source: Source;
  /** What detection said (for "looks like"). */
  d?: Detected;
  /** The text, for the lines around an error. */
  text?: string;
}

/** The error box shown in the error view (a file) or the paste view (text). */
export interface Shown {
  x: Explained;
  line?: number;
}

export interface Importer {
  view: ImportView;
  origin?: Origin;
  shown?: Shown;
  /** The paste box. */
  text: string;
  /** Pasted text too long for the box (over 1 MB): read as it is, shown as a card. */
  big?: { text: string; size: number };
  /** "Only the first file is read". */
  note?: string;
  /** What the last import made. */
  done?: Done;
  har: HarImport;
  api: OpenApiImport;
  asyncApi: AsyncApiImport;
  mocks: MockImport;
  openFile(f: File | undefined, count: number): void;
  /** Text from the paste box (`box`) or from ⌘V (`clip`). */
  readText(text: string, how: 'box' | 'clip'): void;
  openPaste(): void;
  setText(t: string): void;
  /** Back to the start. */
  clear(): void;
  /** A flow is done: back to the start, which says what came in. */
  finish(done: Done): void;
  fail(errors: Problem[]): void;
}

const isText = (o: Origin | undefined) => o?.source === 'text';

/** `site`: the panel's allowed site (a match pattern); a network log's mocks work on it (#150). */
export function useImport(confirmed: string[], site?: string): Importer {
  const [view, setView] = useState<ImportView>('start');
  const [origin, setOrigin] = useState<Origin>();
  const [shown, setShown] = useState<Shown>();
  const [text, setTextState] = useState('');
  const [big, setBig] = useState<{ text: string; size: number }>();
  const [note, setNote] = useState<string>();
  const [done, setDone] = useState<Done>();
  // The latest read: an older one that answers late changes nothing.
  const gen = useRef(0);
  const originRef = useRef<Origin | undefined>(undefined);
  const fileRef = useRef<File | undefined>(undefined);

  const show = (s: Shown, o: Origin | undefined) => {
    setShown(s);
    setView(o?.source === 'text' ? 'paste' : 'error');
  };
  const failWith = (errors: readonly Problem[], by?: ReadBy) => {
    const o = originRef.current;
    show({ x: explain(errors, isText(o), by), line: isText(o) ? undefined : errorLine(errors) }, o);
  };

  const har = useHarImport({
    onFailed: (errors) => {
      const o = originRef.current;
      const f = fileRef.current;
      const my = gen.current;
      // Decision 6: a file over 10 MB goes to the HAR reader unsniffed; when it is not a HAR it is too big for the others.
      if (o && f && o.source === 'file' && o.size > MAX_IMPORT_BYTES) {
        void f
          .slice(0, SNIFF_CHARS)
          .text()
          .then((head) => {
            if (my !== gen.current) return;
            const d = detectImport(head);
            if (d.kind === 'har') return failWith(errors, 'har');
            const t = ui.importErr;
            const next = { ...o, d };
            originRef.current = next;
            setOrigin(next);
            show({ x: { title: t.bigTitle({ text: false }), lines: [t.tooBigForApi], list: [], fix: t.bigFix({ text: false }) } }, next);
          });
        return;
      }
      failWith(errors, 'har');
    },
    onDone: (made) => finish(made),
  }, site);
  const api = useOpenApiImport();
  const asyncApi = useAsyncApiImport();
  const mocks = useMockImport(confirmed);

  /** Drops every open flow and error (not the paste box). */
  const drop = () => {
    gen.current++;
    har.clear();
    api.clear();
    asyncApi.clear();
    mocks.reset();
    mocks.setDone(undefined);
    setShown(undefined);
    setDone(undefined);
  };

  const begin = (o: Origin) => {
    originRef.current = o;
    setOrigin(o);
  };

  const route = async (body: string, o: Origin, file?: File) => {
    const my = gen.current;
    const d = detectText(body);
    const next = { ...o, d, text: o.source === 'file' ? body : undefined };
    begin(next);
    switch (d.kind) {
      case 'openapi': {
        const errors = api.start(body, o.name);
        if (errors) return failWith(errors);
        return setView('openapi');
      }
      case 'asyncapi': {
        const errors = asyncApi.start(body, o.name);
        if (errors) return failWith(errors);
        return setView('asyncapi');
      }
      case 'har':
        fileRef.current = file;
        setView('har');
        // Pasted text goes to the worker as a Blob, like a file.
        return har.openFile(file ?? new File([body], o.name, { type: 'application/json' }));
      case 'stubstage': {
        const errors = await mocks.openText(body);
        if (my !== gen.current) return;
        if (errors) return failWith(errors, 'stubstage');
        return setView('mocks');
      }
      default: {
        const x = explainDetected(d, o.source === 'text')!;
        const at = d.kind === 'invalid' && d.where && o.source === 'file' ? errorLine([d.error]) : undefined;
        return show({ x, line: at }, next);
      }
    }
  };

  const openFile = (f: File | undefined, count: number) => {
    if (!f) return;
    drop();
    setNote(count > 1 ? ui.importer.oneAtATime({ n: count, name: f.name }) : undefined);
    setTextState('');
    setBig(undefined);
    const o: Origin = { name: f.name, size: f.size, source: 'file' };
    begin(o);
    fileRef.current = f;
    if (f.size > MAX_IMPORT_BYTES) {
      setView('har');
      return har.openFile(f);
    }
    const my = gen.current;
    void f.text().then(
      (body) => my === gen.current && void route(body, o, f),
      () => my === gen.current && show({ x: explain([panelText(ui.har.workerFailed)], false) }, o),
    );
  };

  const readText = (body: string, how: 'box' | 'clip') => {
    drop();
    setNote(undefined);
    fileRef.current = undefined;
    const size = byteSize(body);
    if (how === 'clip') {
      if (size > PASTE_BOX_MAX) {
        setBig({ text: body, size });
        setTextState('');
      } else {
        setBig(undefined);
        setTextState(body);
      }
    }
    void route(body, { name: ui.importer.pasted, size, source: 'text' });
  };

  const openPaste = () => {
    drop();
    setNote(undefined);
    setTextState('');
    setBig(undefined);
    setView('paste');
  };

  const setText = (t: string) => {
    setTextState(t);
    setShown(undefined);
  };

  const clear = () => {
    drop();
    setNote(undefined);
    setTextState('');
    setBig(undefined);
    originRef.current = undefined;
    fileRef.current = undefined;
    setOrigin(undefined);
    setView('start');
  };

  const finish = (made: Done) => {
    clear();
    setDone(made);
  };

  // A HAR read that was stopped (or a flow that ended) shows the start again.
  const shownView: ImportView = view === 'har' && har.phase.kind === 'empty' ? 'start' : view;

  return { view: shownView, origin, shown, text, big, note, done, har, api, asyncApi, mocks, openFile, readText, openPaste, setText, clear, finish, fail: (errors) => failWith(errors) };
}
