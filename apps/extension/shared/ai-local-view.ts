import { SUGGESTED_MODELS, type LanguageModelApi } from './ai/types';
import type { ListState } from './ai-settings-view';

/**
 * What the "model on this computer" screen (#32, design AiLocal) shows and does, apart from React: the exact commands for
 * Ollama, which help applies to a model list, and the Chrome built-in model's states and its one-time download.
 */

export const OLLAMA_MODEL = SUGGESTED_MODELS.ollama;
/** The command that lets this install call Ollama (CORS): `origin` is `chrome-extension://<id>` or Firefox's `moz-extension://<uuid>`. */
export const startCommand = (origin: string): string => `OLLAMA_ORIGINS=${origin} ollama serve`;
export const PULL_COMMAND = `ollama pull ${OLLAMA_MODEL}`;

/** This install's own origin, read from the runtime (`runtime.getURL('/')`): the Firefox uuid differs per install. */
export function ownOrigin(getURL: (path: string) => string): string {
  // `URL.origin` is "null" for extension schemes, so cut the path off by hand.
  const url = new URL(getURL('/'));
  return `${url.protocol}//${url.host}`;
}

export type OllamaHelp = 'start' | 'pull' | undefined;
/** `start`: Ollama is not reachable or refused this origin. `pull`: reachable, no models. Nothing while loading or when it works. */
export function ollamaHelp(list: ListState): OllamaHelp {
  if (list === undefined || list === 'loading') return undefined;
  if (!list.ok) return list.error.kind === 'offline' || list.error.kind === 'noAccess' ? 'start' : undefined;
  return list.models.length === 0 ? 'pull' : undefined;
}

export type OllamaState = 'checking' | 'ready' | 'unreachable' | 'noModel' | 'error';
export function ollamaState(list: ListState): OllamaState {
  if (list === undefined || list === 'loading') return 'checking';
  if (!list.ok) return ollamaHelp(list) ? 'unreachable' : 'error';
  return list.models.length ? 'ready' : 'noModel';
}

export type Availability = Awaited<ReturnType<LanguageModelApi['availability']>>;
export type ChromeState = 'hidden' | 'ready' | 'needsDownload' | 'downloading';
/** The Chrome model option: not shown at all when the browser has none or cannot run it (no error either). */
export const chromeState = (a: Availability | undefined): ChromeState =>
  a === 'available' ? 'ready' : a === 'downloadable' ? 'needsDownload' : a === 'downloading' ? 'downloading' : 'hidden';

/** `LanguageModel.availability()` for a page that may not have it; never rejects. */
export async function chromeAvailability(api: LanguageModelApi | undefined): Promise<Availability | undefined> {
  try {
    return api ? await api.availability() : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Starts the Chrome model download. Called straight from the click: `create` runs before anything is awaited, so the user
 * activation still counts. `onProgress` gets 0..1 from `downloadprogress`. Resolves `ready` or `failed`; never rejects.
 */
export function startDownload(api: LanguageModelApi, onProgress: (fraction: number) => void): Promise<'ready' | 'failed'> {
  let made: ReturnType<LanguageModelApi['create']>;
  try {
    made = api.create({
      monitor(m) {
        m.addEventListener('downloadprogress', (e) => {
          const loaded = (e as Event & { loaded?: unknown }).loaded;
          if (typeof loaded === 'number' && Number.isFinite(loaded)) onProgress(Math.min(1, Math.max(0, loaded)));
        });
      },
    });
  } catch {
    return Promise.resolve('failed');
  }
  return made.then(
    (session) => {
      try {
        session.destroy();
      } catch {
        // already gone
      }
      return 'ready' as const;
    },
    () => 'failed' as const,
  );
}
