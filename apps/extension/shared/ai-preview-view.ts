import type { AiBuild } from '@stubstage/core/ai-payload';
import { text } from './text/text';
import { aiSend, aiTypeWord, previewFor, removedBy } from './text/compose';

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
  const chip = site ? text.ai.leftOutOn({ host: site.host }) : text.ai.leftOutRun;
  const view: PreviewView = {
    heading: text.ai.previewTitle,
    forLine: previewFor(provider, `${method} ${path}`),
    showPayload: state.kind === 'ready' || state.kind === 'save-error',
    fields: build.fields.map((f) => ({ path: f.path, type: aiTypeWord(f.type), checked: !f.leftOut, disabled: f.leftOut && !f.chosen, ...(f.chosen ? { chip } : {}) })),
    removed: run ? removedBy(build.removedBy) : text.ai.removed({ n: build.removed }),
    leftOut: text.ai.leftOut({ n: build.leftOut }),
    tokens: run ? text.ai.gen.tokensWith({ n: run.instructionsTokens }) : text.ai.tokens({ n: build.tokenEstimate }),
    text: run?.note ? `${build.text}\n\n${text.ai.gen.reviewScreen.noteInPreview}: ${run.note}` : build.text,
    canSend: state.kind === 'ready',
    sendLabel: aiSend(provider),
  };
  if (build.fields.length === 0) view.noFields = text.ai.noFields;
  if (state.kind === 'loading') view.loading = text.ai.loading;
  if (state.kind === 'read-error') view.error = text.ai.readError;
  if (state.kind === 'save-error') view.error = state.error;
  if (!site) view.note = text.ai.runOnly;
  return view;
}

/** The list after the user leaves out `path` (`out`) or puts it back. */
export const toggleLeftOut = (list: readonly string[], path: string, out: boolean): string[] => (out ? (list.includes(path) ? [...list] : [...list, path].sort()) : list.filter((p) => p !== path));
