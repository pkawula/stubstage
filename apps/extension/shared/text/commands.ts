// Shell commands the "model on this computer" screen shows (Ollama). They are typed into a terminal as they are, so they are
// not translated; they live here, beside the words, so no command sits in a code file as a sentence-like string.

type Host = string | undefined;

export const commands = {
  /** Start Ollama by hand: PowerShell sets `$env:VAR`, Command Prompt uses `set "VAR=value" &&`, the rest `VAR=value command`. */
  startPowershell: (origin: string, host: Host) => `${host ? `$env:OLLAMA_HOST="${host}"; ` : ''}$env:OLLAMA_ORIGINS="${origin}"; ollama serve`,
  startCmd: (origin: string, host: Host) => `${host ? `set "OLLAMA_HOST=${host}" && ` : ''}set "OLLAMA_ORIGINS=${origin}" && ollama serve`,
  startPosix: (origin: string, host: Host) => `${host ? `OLLAMA_HOST=${host} ` : ''}OLLAMA_ORIGINS="${origin}" ollama serve`,
  pull: (model: string) => `ollama pull ${model}`,
  macSetOrigin: (origin: string) => `launchctl setenv OLLAMA_ORIGINS "${origin}"`,
  macSetHost: (host: string) => `launchctl setenv OLLAMA_HOST "${host}"`,
  linEdit: 'sudo systemctl edit ollama.service',
  linRestart: 'sudo systemctl daemon-reload && sudo systemctl restart ollama',
  stopMac: 'pkill -x Ollama; pkill -x ollama',
  stopLinux: 'sudo systemctl stop ollama',
  stopWindowsApp: 'taskkill /IM "ollama app.exe" /F',
  stopWindowsServer: 'taskkill /IM ollama.exe /F',
  portMac: 'launchctl getenv OLLAMA_HOST',
  portLinux: 'systemctl show ollama --property=Environment',
};
