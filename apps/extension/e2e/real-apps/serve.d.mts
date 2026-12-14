export interface JournalEntry { method: string; path: string; time: string }
export interface RunningApp {
  url: string;
  journal(): JournalEntry[];
  reset(): void;
  close(): Promise<void>;
}
export type AppName = 'vue' | 'angular' | 'react' | 'plain';
export function start(app: AppName): Promise<RunningApp>;
