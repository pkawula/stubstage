import type { AiBuild } from '@stubstage/core/ai-payload';
import { en } from './text/en';

/** A scenario run (#34): the removed count is split by kind and the estimate is the first call's, with the instructions. */
export interface RunPreview {
  instructionsTokens: number;
  /** A retry round's note (#109), as the prompt takes it: shown inside "What will be sent". */
  note?: string;
}

// The preview of what is sent to an AI (issue 33), without the DOM. `AiPreview.tsx` shows it.

/** `loading`: the left-out list is being read. `read-error` / `save-error`: nothing may be sent (D-7). */
export type PreviewState = { kind: 'loading' } | { kind: 'ready' } | { kind: 'read-error' } | { kind: 'save-error'; error: string };

export interface FieldRow {
  path: string;
  /** The type in plain words. */
  type: string;
  /** Sent: not left out. */
  checked: boolean;
  /** A parent is left out: this one goes with it. */
  disabled: boolean;
  /** "Left out on shop.test" on a field the user left out. */
  chip?: string;
}

export interface PreviewView {
  heading: string;
  forLine: string;
  /** Shown while loading; no payload, fields or counts yet. */
  loading?: string;
  error?: string;
  /** The page has no site: choices last for this run only. */
  note?: string;
  /** The field list, the counts and the payload text are shown. */
  showPayload: boolean;
  fields: FieldRow[];
  noFields?: string;
  removed: string;
  leftOut: string;
  tokens: string;
  text: string;
  canSend: boolean;
  sendLabel: string;
}

/** The site of the panel; undefined when Stubstage cannot run on the page. */
export interface PreviewSite {
  host: string;
}

export function previewView(build: AiBuild, state: PreviewState, site: PreviewSite | undefined, provider?: string, run?: RunPreview): PreviewView {
  const { method, path } = build.payload;
  const chip = site ? en.ai.leftOutOn(site.host) : en.ai.leftOutRun;
  const view: PreviewView = {
    heading: en.ai.previewTitle,
    forLine: en.ai.previewFor(provider, `${method} ${path}`),
    showPayload: state.kind === 'ready' || state.kind === 'save-error',
    fields: build.fields.map((f) => ({ path: f.path, type: en.ai.typeWord(f.type), checked: !f.leftOut, disabled: f.leftOut && !f.chosen, ...(f.chosen ? { chip } : {}) })),
    removed: run ? en.ai.gen.removedBy(build.removedBy) : en.ai.removed(build.removed),
    leftOut: en.ai.leftOut(build.leftOut),
    tokens: run ? en.ai.gen.tokensWith(run.instructionsTokens) : en.ai.tokens(build.tokenEstimate),
    text: run?.note ? `${build.text}\n\n${en.ai.gen.reviewScreen.noteInPreview}: ${run.note}` : build.text,
    canSend: state.kind === 'ready',
    sendLabel: en.ai.send(provider),
  };
  if (build.fields.length === 0) view.noFields = en.ai.noFields;
  if (state.kind === 'loading') view.loading = en.ai.loading;
  if (state.kind === 'read-error') view.error = en.ai.readError;
  if (state.kind === 'save-error') view.error = state.error;
  if (!site) view.note = en.ai.runOnly;
  return view;
}

/** The list after the user leaves out `path` (`out`) or puts it back. */
export const toggleLeftOut = (list: readonly string[], path: string, out: boolean): string[] => (out ? (list.includes(path) ? [...list] : [...list, path].sort()) : list.filter((p) => p !== path));
