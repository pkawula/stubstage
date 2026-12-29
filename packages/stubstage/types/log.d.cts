/** One request of the log. No header or body values. */
export interface LogExportEntry {
  /** ISO 8601, UTC. */
  time: string;
  method: string;
  url: string;
  kind: 'fetch' | 'xhr' | 'eventsource' | 'websocket';
  who: 'mock' | 'real' | 'missed' | 'aborted';
  status?: number | undefined;
  mock?: { id: string; name?: string | undefined; cue?: number | undefined; cueType?: 'response' | 'fault' | 'real' | 'stream' | undefined } | undefined;
  scene?: { id: string; name: string } | undefined;
  reason?: string | undefined;
  frame?: string | undefined;
  notes?: string[] | undefined;
}

/** The log export of Stubstage (the same shape the side panel saves). */
export interface LogExport {
  format: 'stubstage-log';
  version: 1;
  exportedAt: string;
  source: { tool: 'extension' | 'cli'; version: string; page?: string | undefined };
  seen: number;
  dropped: number;
  filter: { text?: string | undefined; method?: string | undefined; who?: 'mock' | 'real' | 'missed' | 'aborted' | undefined } | null;
  entries: LogExportEntry[];
}
