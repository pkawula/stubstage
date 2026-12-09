import { createRoot, type Root } from 'react-dom/client';
import type { AiPayload, AiSource } from '@stubstage/core/ai-payload';
import type { LocalArea } from '../../shared/off';
import { AiPreview } from '../sidepanel/AiPreview';

// Test build only: the AI preview (issue 33) has no production entry point yet (#34 adds one). Browser tests open it here.

export interface AiRun {
  confirmed: AiPayload[];
  cancelled: number;
  open: boolean;
}
/** `fail`: make the left-out list fail to read or to save, or never finish reading (`hang`). `keepOpen`: Send does not close it. */
export interface AiOpen {
  source: AiSource;
  site?: { pattern: string; host: string };
  provider?: string;
  fail?: 'read' | 'save' | 'hang';
  keepOpen?: boolean;
}

let root: Root | undefined;
export const aiRun: AiRun = { confirmed: [], cancelled: 0, open: false };

export async function openAi(opts: AiOpen): Promise<void> {
  await import('../../shared/theme.css');
  const real = chrome.storage.local as unknown as LocalArea;
  const area: LocalArea = {
    get: (k) => (opts.fail === 'read' ? Promise.reject(new Error('unreadable')) : opts.fail === 'hang' ? new Promise(() => {}) : real.get(k)),
    set: (items) => (opts.fail === 'save' ? Promise.reject(new Error('quota')) : real.set(items)),
  };
  let host = document.getElementById('ai-host');
  if (!host) {
    host = document.createElement('div');
    host.id = 'ai-host';
    document.body.append(host);
  }
  root?.unmount();
  root = createRoot(host);
  const close = () => {
    aiRun.open = false;
    root?.unmount();
    root = undefined;
  };
  aiRun.open = true;
  root.render(
    <AiPreview
      source={opts.source}
      site={opts.site}
      area={area}
      provider={opts.provider}
      onConfirm={(p) => {
        aiRun.confirmed.push(p);
        if (!opts.keepOpen) close();
      }}
      onCancel={() => {
        aiRun.cancelled++;
        close();
      }}
    />,
  );
}
