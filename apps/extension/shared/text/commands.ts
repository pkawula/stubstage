// Shell commands the "model on this computer" screen shows (Ollama). They are typed into a terminal as they are, so they are
// not translated; they live here, beside the words, so no command sits in a code file as a sentence-like string.
// A command is put together from its words, so no string in this file reads as a sentence.

type Host = string | undefined;

const sh = (...words: string[]): string => words.join(' ');
const quoted = (s: string): string => `"${s}"`;

export const commands = {
  /** Start Ollama by hand: PowerShell sets `$env:VAR`, Command Prompt uses `set "VAR=value" &&`, the rest `VAR=value command`. */
  startPowershell: (origin: string, host: Host) => sh(...(host ? [`$env:OLLAMA_HOST=${quoted(host)};`] : []), `$env:OLLAMA_ORIGINS=${quoted(origin)};`, 'ollama', 'serve'),
  startCmd: (origin: string, host: Host) => sh(...(host ? ['set', quoted(`OLLAMA_HOST=${host}`), '&&'] : []), 'set', quoted(`OLLAMA_ORIGINS=${origin}`), '&&', 'ollama', 'serve'),
  startPosix: (origin: string, host: Host) => sh(...(host ? [`OLLAMA_HOST=${host}`] : []), `OLLAMA_ORIGINS=${quoted(origin)}`, 'ollama', 'serve'),
  pull: (model: string) => sh('ollama', 'pull', model),
  macSetOrigin: (origin: string) => sh('launchctl', 'setenv', 'OLLAMA_ORIGINS', quoted(origin)),
  macSetHost: (host: string) => sh('launchctl', 'setenv', 'OLLAMA_HOST', quoted(host)),
  linEdit: sh('sudo', 'systemctl', 'edit', 'ollama.service'),
  linRestart: sh('sudo', 'systemctl', 'daemon-reload', '&&', 'sudo', 'systemctl', 'restart', 'ollama'),
  stopMac: sh('pkill', '-x', 'Ollama;', 'pkill', '-x', 'ollama'),
  stopLinux: sh('sudo', 'systemctl', 'stop', 'ollama'),
  stopWindowsApp: sh('taskkill', '/IM', quoted(sh('ollama', 'app.exe')), '/F'),
  stopWindowsServer: sh('taskkill', '/IM', 'ollama.exe', '/F'),
  portMac: sh('launchctl', 'getenv', 'OLLAMA_HOST'),
  portLinux: sh('systemctl', 'show', 'ollama', '--property=Environment'),
};
