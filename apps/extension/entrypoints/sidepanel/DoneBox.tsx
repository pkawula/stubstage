import { useRef } from 'react';
import type { MockFile } from '@stubstage/core/format';
import type { Done } from '../../shared/import-done';
import { warnView } from '../../shared/network-view';
import { store, type StoreResult } from '../../shared/store';
import { text as ui } from '../../shared/text/text';
import { CheckIcon } from './icons';

/**
 * What an import (or a recording) added, and the next step: new mocks come in switched off, so the box says so and turns them on.
 * It follows the saved mocks: once they are on it says that, and mocks deleted since are not offered.
 */
export function DoneBox({ done, file, confirmed, save, onShow }: { done: Done; file: MockFile | undefined; confirmed: readonly string[]; save(run: () => Promise<StoreResult<unknown>>): Promise<boolean>; /** Goes to the first of them in the list. None: they are in the list below. */ onShow?(first: string): void }) {
  const box = useRef<HTMLDivElement>(null);
  const added = file?.mocks.filter((m) => done.ids.includes(m.id)) ?? [];
  const off = added.filter((m) => !m.enabled);
  // A mock that may send requests to another site is confirmed on its own, in the list.
  const ready = off.filter((m) => !(warnView(m, confirmed)?.confirmed === false));
  const allOff = added.length > 0 && off.length === added.length;
  const scenes = new Map(file?.scenes.map((s) => [s.id, s.enabled]));
  const playing = added.length > 0 && off.length === 0 && added.every((m) => m.sceneId === undefined || scenes.get(m.sceneId) !== false);
  const turnOn = async () => {
    if (await save(() => store().enableMocks(ready.map((m) => m.id)))) box.current?.focus();
  };
  return (
    <div ref={box} tabIndex={-1} className="notice ok done">
      <CheckIcon />
      <div role="status" className="grow">
        <strong>{done.text}</strong>
        {done.more && <span>{done.more}</span>}
        {allOff && <span>{ui.importer.doneOff({ n: added.length })}</span>}
        {playing && <span>{ui.importer.doneOn({ n: added.length })}</span>}
      </div>
      {(allOff && ready.length > 0) || (onShow && added.length > 0) ? (
        <div className="row even">
          {onShow && added.length > 0 && (
            <button className="secondary" onClick={() => onShow(added[0]!.id)}>
              {ui.importer.showMocks}
            </button>
          )}
          {allOff && ready.length > 0 && <button onClick={() => void turnOn()}>{ui.importer.turnOn({ n: ready.length })}</button>}
        </div>
      ) : null}
    </div>
  );
}
