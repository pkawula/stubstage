import { resolve } from 'node:path';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import type { MockFile } from '@stubstage/core/format';
import { CliError, usage } from './cli-error';
import { errorLine, listed, validate } from './commands';
import { createInstaller } from './install';
import { createBrowser } from './mcp-browser';
import { changeFile, createMock, deleteMock, isFields, readStage, switchScene, unknownId, updateMock, type Change, type Fields } from './mcp-file';
import { readLog } from './mcp-log';
import { CLOSE, SIGNALS } from './open';

// `stubstage mcp`: an MCP server on stdio. Stdout holds only MCP messages.

const PAGE = 50;
/** At most this many problems in one answer. */
const PROBLEMS = 10;

export interface McpOptions {
  path: string;
  name: string;
  headed: boolean;
}

const text = { type: 'string' };
const flag = { type: 'boolean' };
const number = { type: 'integer' };
const object = { type: 'object' };
const tool = (name: string, description: string, properties: Record<string, object> = {}, required: string[] = []) => ({
  name,
  description,
  inputSchema: { type: 'object' as const, properties, required, additionalProperties: false },
});

const MOCK_HELP =
  'A mock is {name, match, sequence?, request?, response?, sceneId?, enabled?, id?}. match: {methods?: ["GET"], url: {type: "exact"|"contains"|"wildcard"|"regex"|"param", value}, query?, headers?, body?}. ' +
  'A mocked answer: sequence: {pick: "order", cues: [{type: "response", status: 500, json|text?, headers?, delay?}]}; other cue types: "fault" (kind: "network-error"|"timeout"|"block"|"cut-body"), "stream", "real". ' +
  '"response" and "request" change real traffic. The first mock that matches wins.';

const TOOLS = [
  tool('open_browser', 'Start the mocked Chromium, joinable by name from Playwright MCP (--endpoint). Call before browser_navigate, and again after browser_close.'),
  tool('list_mocks', `Scenes and mocks in file order, ${PAGE} a page, without bodies. With id: that whole mock.`, { id: text, offset: number }),
  tool('create_mock', `Add a mock to the file and the open browser. Goes last, or before the mock in "before" (id). ${MOCK_HELP}`, { mock: object, before: text }, ['mock']),
  tool(
    'update_mock',
    'Replace top-level fields of the mock with this id; null removes an optional field. enabled turns it on or off.',
    {
      id: text,
      name: text,
      enabled: flag,
      sceneId: { type: ['string', 'null'] },
      match: object,
      sequence: { type: ['object', 'null'] },
      request: { type: ['object', 'null'] },
      response: { type: ['object', 'null'] },
    },
    ['id'],
  ),
  tool('delete_mock', 'Delete the mock with this id.', { id: text }, ['id']),
  tool('switch_scene', 'Switch one scene on (id or exact name) and all others off; null switches all off.', { scene: { type: ['string', 'null'] } }, ['scene']),
  tool('read_log', 'Requests of the mocked browser, newest first. Only mocked answers have a status. Pass "next" as cursor for older ones.', {
    limit: { type: 'integer', minimum: 1, maximum: 100, description: 'default 20' },
    cursor: text,
    url: { ...text, description: 'part of the address' },
    status: number,
    unmatched: { ...flag, description: 'went to the real server, no mock matched' },
  }),
  tool('validate_file', "Check the server's mock file, or another one, as `stubstage validate` does.", { path: text }),
];

type Args = Fields;

/** The value of an argument of the given type, or undefined when it was not passed. */
function arg<T>(args: Args, name: string, type: 'string' | 'number' | 'boolean'): T | undefined {
  const value = args[name];
  if (value !== undefined && typeof value !== type) throw usage(`${name} must be a ${type}`);
  return value as T | undefined;
}
const needed = (args: Args, name: string): string => {
  const value = arg<string>(args, name, 'string');
  if (value === undefined) throw usage(`${name} is needed`);
  return value;
};

/** Runs until stdin closes or a signal arrives, then closes the browser. */
export async function serve({ path, name, headed }: McpOptions, pageScript: string, version: string): Promise<void> {
  const file = resolve(path);
  const browser = createBrowser(name, headed, createInstaller(pageScript, version));
  let over = false;
  /** Calls that change the file or the browser, one after another. */
  let queue: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    const next = queue.then(() => {
      if (over) throw new Error('The server is stopping');
      return work();
    });
    queue = next.catch(() => {});
    return next;
  };

  const change = (make: (file: MockFile) => Change) =>
    inTurn(async () => {
      const made = await changeFile(file, make);
      const live = await browser.update(made.file).catch((e: Error) => {
        throw new CliError(3, 'FAILED', `The change is in the file, but the open browser did not get it: ${e.message.split('\n', 1)[0]}`);
      });
      return { id: made.id, live, warnings: made.warnings };
    });

  async function list(args: Args) {
    const id = arg<string>(args, 'id', 'string');
    const offset = arg<number>(args, 'offset', 'number') ?? 0;
    if (!Number.isInteger(offset) || offset < 0) throw usage('offset must be 0 or more');
    const got = (await readStage(file)).file;
    if (id !== undefined) {
      const mock = got.mocks.find((m) => m.id === id);
      if (!mock) throw unknownId(id, file);
      return { mock };
    }
    const { scenes, mocks } = listed(got);
    return { scenes, mocks: mocks.slice(offset, offset + PAGE), total: mocks.length };
  }

  const tools: Record<string, (args: Args) => Promise<object>> = {
    open_browser: () =>
      inTurn(async () => {
        if (browser.open()) return { name, opened: false, warnings: browser.warnings() };
        await browser.start((await readStage(file)).file);
        return { name, opened: true, warnings: browser.warnings() };
      }),
    list_mocks: list,
    create_mock: (args) => change((f) => createMock(f, file, args['mock'], arg<string>(args, 'before', 'string'))),
    update_mock: (args) => {
      const id = needed(args, 'id');
      const fields = Object.fromEntries(Object.entries(args).filter(([key]) => key !== 'id'));
      return change((f) => updateMock(f, file, id, fields));
    },
    delete_mock: (args) => {
      const id = needed(args, 'id');
      return change((f) => deleteMock(f, file, id));
    },
    switch_scene: (args) => {
      const scene = args['scene'] === null ? null : needed(args, 'scene');
      return change((f) => switchScene(f, file, scene));
    },
    async read_log(args) {
      const query = {
        limit: arg<number>(args, 'limit', 'number'),
        cursor: arg<string>(args, 'cursor', 'string'),
        url: arg<string>(args, 'url', 'string'),
        status: arg<number>(args, 'status', 'number'),
        unmatched: arg<boolean>(args, 'unmatched', 'boolean'),
      };
      const stage = browser.stage();
      return { ...readLog(stage?.store.entries() ?? [], query), ...(stage ? {} : { hint: 'No browser yet: call open_browser.' }) };
    },
    validate_file: async (args) => validate(arg<string>(args, 'path', 'string') ?? file),
  };

  const answer = (body: object, isError = false) => ({ content: [{ type: 'text' as const, text: JSON.stringify(body) }], ...(isError ? { isError } : {}) });

  const server = new Server({ name: 'stubstage', version }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: TOOLS }));
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    try {
      const run = Object.hasOwn(tools, params.name) ? tools[params.name]! : undefined;
      if (!run) throw usage(`Unknown tool "${params.name}"`);
      const args: unknown = params.arguments ?? {};
      if (!isFields(args)) throw usage('The arguments must be an object');
      const known = Object.keys(TOOLS.find((t) => t.name === params.name)!.inputSchema.properties);
      const other = Object.keys(args).find((a) => !known.includes(a));
      if (other !== undefined) throw usage(`${params.name} has no argument "${other}"`);
      return answer({ ok: true, ...(await run(args)) });
    } catch (e) {
      const { code, message, problems } = errorLine(e);
      const total = problems && problems.length > PROBLEMS ? problems.length : undefined;
      return answer({ ok: false, error: { code, message, problems: problems?.slice(0, PROBLEMS), total } }, true);
    }
  });

  let finish!: () => void;
  const ended = new Promise<void>((done) => (finish = done));
  // They stay until the process ends, so a second signal does not cut the clean-up short.
  for (const signal of SIGNALS) process.on(signal, finish);
  process.stdin.on('end', finish).on('close', finish);
  await server.connect(new StdioServerTransport());
  await ended;
  over = true;
  // A call on its way may still be opening the browser.
  let limit: NodeJS.Timeout | undefined;
  await Promise.race([queue, new Promise((done) => (limit = setTimeout(done, CLOSE)))]);
  clearTimeout(limit);
  await browser.close();
  await server.close();
  process.stdin.destroy();
}

