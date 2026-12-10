import { OLLAMA_ORIGIN, SUGGESTED_MODELS, type LanguageModelApi } from './ai/types';
import type { ListState } from './ai-settings-view';

/**
 * What the "model on this computer" screen (#32, design AiLocal) shows and does, apart from React: the exact commands for
 * Ollama, which help applies to a model list, and the Chrome built-in model's states and its one-time download.
 */

export const OLLAMA_MODEL = SUGGESTED_MODELS.ollama;
/** `OLLAMA_HOST` for an address that is not the default (`127.0.0.1:<port>`; `[::1]:<port>` for IPv6); undefined for the default. */
export function hostFor(address: string): string | undefined {
  if (address === OLLAMA_ORIGIN || address === 'http://127.0.0.1:11434') return undefined;
  const u = new URL(address);
  return `${u.hostname === 'localhost' ? '127.0.0.1' : u.hostname}:${u.port || '80'}`;
}
/** Running it yourself: `origin` is `chrome-extension://<id>` or Firefox's `moz-extension://<uuid>`; a non-default `address` adds `OLLAMA_HOST`. */
export type Shell = 'posix' | 'powershell' | 'cmd';
/** Windows has no `VAR=value command`: PowerShell sets `$env:VAR`, Command Prompt uses `set "VAR=value" &&`. */
export const startCommand = (origin: string, address: string = OLLAMA_ORIGIN, shell: Shell = 'posix'): string => {
  const host = hostFor(address);
  if (shell === 'powershell') return `${host ? `$env:OLLAMA_HOST="${host}"; ` : ''}$env:OLLAMA_ORIGINS="${origin}"; ollama serve`;
  if (shell === 'cmd') return `${host ? `set "OLLAMA_HOST=${host}" && ` : ''}set "OLLAMA_ORIGINS=${origin}" && ollama serve`;
  return `${host ? `OLLAMA_HOST=${host} ` : ''}OLLAMA_ORIGINS="${origin}" ollama serve`;
};
export const PULL_COMMAND = `ollama pull ${OLLAMA_MODEL}`;

/** This install's own origin, read from the runtime (`runtime.getURL('/')`): the Firefox uuid differs per install. */
export function ownOrigin(getURL: (path: string) => string): string {
  // `URL.origin` is "null" for extension schemes, so cut the path off by hand.
  const url = new URL(getURL('/'));
  return `${url.protocol}//${url.host}`;
}

/** Which computer the user is on, from `navigator.userAgentData.platform` or `navigator.platform` (then the user agent). */
export type Os = 'mac' | 'windows' | 'linux' | 'other';
export function detectOs(nav: { userAgentData?: { platform?: string }; platform?: string; userAgent?: string }): Os {
  const text = (nav.userAgentData?.platform || nav.platform || nav.userAgent || '').toLowerCase();
  if (/android|iphone|ipad|cros/.test(text)) return 'other';
  if (text.includes('mac')) return 'mac';
  if (text.includes('win')) return 'windows';
  if (text.includes('linux') || text.includes('x11')) return 'linux';
  return 'other';
}

/** How Ollama is run: as the macOS app, the Windows app, a Linux systemd service, or started by hand. */
export type Method = 'mac' | 'windows' | 'linux' | 'manual';
/** The methods, the user's own first; by hand first when the OS is unknown. */
export function methodsFor(os: Os): Method[] {
  const rest: Method[] = ['mac', 'windows', 'linux'];
  return os === 'other' ? ['manual', ...rest] : [os, ...rest.filter((m) => m !== os), 'manual'];
}

export type StepId = 'macSet' | 'macHost' | 'macRestart' | 'macLasts' | 'winQuit' | 'winOpen' | 'winName' | 'winValue' | 'winHostName' | 'winHostValue' | 'winStart' | 'linEdit' | 'linAdd' | 'linRestart' | 'manQuit' | 'manRun' | 'manRunPs' | 'manRunCmd';
export interface Step { id: StepId; command?: string }
/** The steps for one method, from the Ollama FAQ ("How do I configure Ollama server?"). A non-default `address` adds `OLLAMA_HOST`. */
export function stepsFor(method: Method, origin: string, address: string = OLLAMA_ORIGIN, os?: Os): Step[] {
  const host = hostFor(address);
  switch (method) {
    case 'mac':
      return [
        { id: 'macSet', command: `launchctl setenv OLLAMA_ORIGINS "${origin}"` },
        ...(host ? [{ id: 'macHost' as const, command: `launchctl setenv OLLAMA_HOST "${host}"` }] : []),
        { id: 'macRestart' },
        { id: 'macLasts' },
      ];
    case 'windows':
      return [
        { id: 'winQuit' },
        { id: 'winOpen' },
        { id: 'winName', command: 'OLLAMA_ORIGINS' },
        { id: 'winValue', command: origin },
        ...(host ? [{ id: 'winHostName' as const, command: 'OLLAMA_HOST' }, { id: 'winHostValue' as const, command: host }] : []),
        { id: 'winStart' },
      ];
    case 'linux':
      return [
        { id: 'linEdit', command: 'sudo systemctl edit ollama.service' },
        { id: 'linAdd', command: `[Service]\nEnvironment="OLLAMA_ORIGINS=${origin}"${host ? `\nEnvironment="OLLAMA_HOST=${host}"` : ''}` },
        { id: 'linRestart', command: 'sudo systemctl daemon-reload && sudo systemctl restart ollama' },
      ];
    case 'manual':
      return os === 'windows'
        ? [{ id: 'manQuit' }, { id: 'manRunPs', command: startCommand(origin, address, 'powershell') }, { id: 'manRunCmd', command: startCommand(origin, address, 'cmd') }]
        : [{ id: 'manQuit' }, { id: 'manRun', command: startCommand(origin, address) }];
  }
}

export type TroubleId = 'offline' | 'blocked' | 'addressBad' | 'inUse' | 'port' | 'origin' | 'models';
export type TroubleKey = 'offline' | 'blocked' | 'addressBad' | 'inUse' | 'stopMac' | 'stopLinux' | 'stopWindows' | 'stopWindows2' | 'startAgain' | 'startAgainPs' | 'startAgainCmd' | 'port' | 'portMac' | 'portLinux' | 'portWindows' | 'origin' | 'originMac' | 'models';
export interface Trouble { id: TroubleId; items: { key: TroubleKey; command?: string }[] }
const STOP: Record<'mac' | 'linux' | 'windows', { key: TroubleKey; command: string }[]> = {
  // Quitting the app (menu bar, tray) and `systemctl stop ollama` are in the Ollama docs; the process names are the app's own.
  mac: [{ key: 'stopMac', command: 'pkill -x Ollama; pkill -x ollama' }],
  linux: [{ key: 'stopLinux', command: 'sudo systemctl stop ollama' }],
  windows: [{ key: 'stopWindows', command: 'taskkill /IM "ollama app.exe" /F' }, { key: 'stopWindows2', command: 'taskkill /IM ollama.exe /F' }],
};
const PORT: Record<'mac' | 'linux' | 'windows', { key: TroubleKey; command: string }> = {
  mac: { key: 'portMac', command: 'launchctl getenv OLLAMA_HOST' },
  linux: { key: 'portLinux', command: 'systemctl show ollama --property=Environment' },
  windows: { key: 'portWindows', command: 'echo %OLLAMA_HOST%' },
};
/** Common problems and what to do, the user's own system first. */
export function troubleFor(os: Os, origin: string, address: string = OLLAMA_ORIGIN): Trouble[] {
  const systems = methodsFor(os).filter((m): m is 'mac' | 'linux' | 'windows' => m !== 'manual');
  return [
    { id: 'offline', items: [{ key: 'offline' }] },
    { id: 'blocked', items: [{ key: 'blocked' }] },
    { id: 'inUse', items: [{ key: 'inUse' }, ...systems.flatMap((m) => STOP[m]), ...(os === 'windows' ? [{ key: 'startAgainPs' as const, command: startCommand(origin, address, 'powershell') }, { key: 'startAgainCmd' as const, command: startCommand(origin, address, 'cmd') }] : [{ key: 'startAgain' as const, command: startCommand(origin, address) }])] },
    { id: 'addressBad', items: [{ key: 'addressBad' }] },
    { id: 'port', items: [{ key: 'port' }, ...systems.map((m) => PORT[m])] },
    { id: 'origin', items: [{ key: 'origin' }, { key: 'originMac' }] },
    { id: 'models', items: [{ key: 'models', command: PULL_COMMAND }] },
  ];
}

export type OllamaHelp = 'offline' | 'blocked' | 'pull' | undefined;
/** `offline`: nothing answers. `blocked`: it answers but refuses this origin. `pull`: reachable, no models. Nothing while loading or when it works. */
export function ollamaHelp(list: ListState): OllamaHelp {
  if (list === undefined || list === 'loading') return undefined;
  if (!list.ok) return list.error.kind === 'offline' ? 'offline' : list.error.kind === 'noAccess' ? 'blocked' : undefined;
  return list.models.length === 0 ? 'pull' : undefined;
}

export type OllamaState = 'checking' | 'ready' | 'offline' | 'blocked' | 'noModel' | 'error';
export function ollamaState(list: ListState): OllamaState {
  if (list === undefined || list === 'loading') return 'checking';
  if (!list.ok) {
    const h = ollamaHelp(list);
    return h === 'offline' || h === 'blocked' ? h : 'error';
  }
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
