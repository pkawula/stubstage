import { useRef, useState } from 'react';
import { readOpenApi, toMockFile, type OpenApiFile } from '@stubstage/core/openapi';
import { fetchRemote } from '../../shared/openapi-remote';
import type { Done } from '../../shared/import-done';
import { keptFrom } from '../../shared/api-keep';
import { uniqueScenes } from '../../shared/import-view';
import { store } from '../../shared/store';
import { text as ui } from '../../shared/text/text';
import type { Problem } from './import-parts';

// The state of an API file import (#24). It lives in the panel (#28 Decision 4), so a picker survives a tab switch.

export interface Loaded {
  /** File name, or "Pasted text". */
  name: string;
  text: string;
  file: OpenApiFile;
  /** Remote `$ref`s waiting for a choice. */
  asking: boolean;
  failed: { url: string; reason: string }[];
}

export interface OpenApiImport {
  loaded?: Loaded;
  picked: ReadonlySet<string>;
  busy: boolean;
  /** A create that failed (the picker stays). */
  failure?: string;
  /** "Check my mocks against this file" (issue 26, D5): on by default. */
  check: boolean;
  setCheck(on: boolean): void;
  /** Reads the text. Gives the problems when it cannot be read; nothing is kept then. */
  start(text: string, name: string): Problem[] | undefined;
  skip(): void;
  /** Loads the remote files (the only network use, after the user says so). Gives the problems when the file then fails. */
  load(): Promise<Problem[] | undefined>;
  toggle(ids: readonly string[], on: boolean): void;
  /** Keeps the file for checks (when `check`), then creates the mocks. Gives the status line when done. */
  create(): Promise<Done | undefined>;
  clear(): void;
}

const allIds = (f: OpenApiFile) => new Set(f.endpoints.map((e) => e.id));

export function useOpenApiImport(): OpenApiImport {
  const [loaded, setLoaded] = useState<Loaded>();
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string>();
  const [check, setCheck] = useState(true);
  // A load that answers after the file was removed changes nothing.
  const gen = useRef(0);

  const clear = () => {
    gen.current++;
    setLoaded(undefined);
    setPicked(new Set());
    setFailure(undefined);
    setBusy(false);
    setCheck(true);
  };

  const start = (text: string, name: string): Problem[] | undefined => {
    clear();
    const r = readOpenApi(text);
    if (!r.ok) return r.errors;
    setPicked(allIds(r.file));
    setLoaded({ name, text, file: r.file, asking: r.file.remoteRefs.length > 0, failed: [] });
    return undefined;
  };

  const skip = () => setLoaded((l) => (l ? { ...l, asking: false } : l));

  const load = async (): Promise<Problem[] | undefined> => {
    if (!loaded) return undefined;
    const my = ++gen.current;
    setBusy(true);
    const got = await fetchRemote(loaded.file.remoteRefs);
    if (my !== gen.current) return undefined;
    const r = readOpenApi(loaded.text, { remote: got.texts });
    setBusy(false);
    if (!r.ok) {
      setLoaded(undefined);
      return r.errors;
    }
    setPicked(allIds(r.file));
    setLoaded({ ...loaded, file: r.file, asking: false, failed: got.failed });
    return undefined;
  };

  const toggle = (ids: readonly string[], on: boolean) =>
    setPicked((old) => {
      const next = new Set(old);
      for (const id of ids) {
        if (on) next.add(id);
        else next.delete(id);
      }
      return next;
    });

  const create = async (): Promise<Done | undefined> => {
    if (!loaded) return undefined;
    setFailure(undefined);
    const current = await store().read();
    if (!current.ok) return void setFailure(ui.openapi.saved);
    // The file is kept first (replacing any kept one): a failure there creates nothing, so a retry never makes mocks twice.
    if (check) {
      const kept = await store().keepApi((old, saved) => keptFrom(loaded.name, loaded.file, Date.now(), saved ?? current.value.mocks, old));
      if (!kept.ok) return void setFailure(kept.error.message);
    }
    const keptLine = check ? ui.check.keptFor({ name: loaded.name }) : undefined;
    if (picked.size === 0) {
      clear();
      return keptLine === undefined ? undefined : { text: keptLine, ids: [] };
    }
    // A new scene, never one with a name already taken (#92).
    const incoming = uniqueScenes(toMockFile(loaded.file, [...picked]), current.value.scenes);
    const r = await store().importFile(current.value, incoming, {});
    if (!r.ok) return void setFailure(r.error.message);
    clear();
    return { text: ui.openapi.created({ n: incoming.mocks.length, scene: incoming.scenes[0]?.name ?? loaded.file.title }), more: keptLine, ids: r.value.ids };
  };

  return { loaded, picked, busy, failure, check, setCheck, start, skip, load, toggle, create, clear };
}
