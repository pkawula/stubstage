import { useState } from 'react';
import { asyncToMockFile, readAsyncApi, type AsyncApiFile } from '@stubstage/core/asyncapi';
import { keptFromAsync } from '../../shared/api-keep';
import type { Done } from '../../shared/import-done';
import { uniqueScenes } from '../../shared/import-view';
import { store } from '../../shared/store';
import { text as ui } from '../../shared/text/text';
import type { Problem } from './import-parts';

// The state of an AsyncAPI file import (issue 25). It lives in the panel like the OpenAPI one, so a picker survives a tab switch.

export interface AsyncLoaded {
  /** File name, or "Pasted text". */
  name: string;
  file: AsyncApiFile;
}

export interface AsyncApiImport {
  loaded?: AsyncLoaded;
  picked: ReadonlySet<string>;
  busy: boolean;
  /** A create that failed (the picker stays). */
  failure?: string;
  /** Reads the text. Gives the problems when it cannot be read; nothing is kept then. */
  start(text: string, name: string): Problem[] | undefined;
  toggle(id: string, on: boolean): void;
  /** Keeps the file for checks (replacing the kept AsyncAPI file only), then creates the mocks. Gives the status line when done. */
  create(): Promise<Done | undefined>;
  clear(): void;
}

/** AC-10: every "Server sends" message of the first channel is picked, nothing else. */
export const defaultPicks = (file: AsyncApiFile): Set<string> => new Set((file.channels[0]?.messages ?? []).filter((m) => m.direction === 'server-sends').map((m) => m.id));

export function useAsyncApiImport(): AsyncApiImport {
  const [loaded, setLoaded] = useState<AsyncLoaded>();
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string>();

  const clear = () => {
    setLoaded(undefined);
    setPicked(new Set());
    setFailure(undefined);
    setBusy(false);
  };

  const start = (text: string, name: string): Problem[] | undefined => {
    clear();
    const r = readAsyncApi(text);
    if (!r.ok) return r.errors;
    setPicked(defaultPicks(r.file));
    setLoaded({ name, file: r.file });
    return undefined;
  };

  const toggle = (id: string, on: boolean) =>
    setPicked((old) => {
      const next = new Set(old);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  const create = async (): Promise<Done | undefined> => {
    if (!loaded || picked.size === 0) return undefined;
    setFailure(undefined);
    setBusy(true);
    try {
      const current = await store().read();
      if (!current.ok) return void setFailure(ui.openapi.saved);
      // The file is kept first: a failure there creates nothing, so a retry never makes mocks twice. A kept OpenAPI file stays.
      const kept = await store().keepApi((old, saved) => keptFromAsync(loaded.name, loaded.file, Date.now(), saved ?? current.value.mocks, old), 'asyncapi');
      if (!kept.ok) return void setFailure(kept.error.message);
      // A new scene, never one with a name already taken (#92).
      const incoming = uniqueScenes(asyncToMockFile(loaded.file, [...picked]), current.value.scenes);
      const r = await store().importFile(current.value, incoming, {});
      if (!r.ok) return void setFailure(r.error.message);
      clear();
      return { text: ui.openapi.created({ n: incoming.mocks.length, scene: incoming.scenes[0]?.name ?? loaded.file.title }), more: ui.check.keptFor({ name: loaded.name }), ids: r.value.ids };
    } finally {
      setBusy(false);
    }
  };

  return { loaded, picked, busy, failure, start, toggle, create, clear };
}
