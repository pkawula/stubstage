import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { isActive } from '@stubstage/core';
import type { MockFile } from '@stubstage/core/format';
import { CliError, usage } from './cli-error';
import { loadStage, warningsOf, words, type Failure } from './load';
import { open, type Runner } from './open';
import { shown } from './shown';

// `stubstage validate | list | import | open | mcp`. Each result is one JSON line, errors too; only `--help` is plain text. `mcp`
// speaks MCP on stdio instead.

export const HELP = `Usage:
  stubstage validate <file>
  stubstage list <file>
  stubstage import <input> <mock file> [--only "<METHOD> <path>"]... [--on]
  stubstage open <file> <url> --log <path> [--scene <id or exact name>] [--headed]
  stubstage mcp <file> [--name <name>] [--headed]
  stubstage --help

validate  check a mock file
list      show its scenes and mocks
import    add the requests of a HAR or OpenAPI file to a mock file, as mocks in a new scene
open      open the url in Chromium with the mocks; it runs until the browser closes or it is stopped
mcp       an MCP server on stdio with tools to change the mocks of the file, open a browser and read its log

Options of import:
  --only <"METHOD path">  only this request; repeat it for more. A path is written as in the OpenAPI file,
                          or without host and query for a HAR. "POST /graphql GetCart" is one GraphQL operation
  --on                    switch the new mocks on (default: off)

import makes the mock file when there is none. Mocks already in the file stay first, so they win over new ones for the
same request. Secrets found in a HAR are removed, and its mocks answer only on the site it was recorded on. Nothing is
downloaded: parts of an OpenAPI file that are in other files are skipped.

Options of open:
  --log <path>    where the request log is written (needed)
  --scene <name>  switch this scene on and all others off
  --headed        show the browser

Options of mcp:
  --name <name>   the name Playwright MCP joins the browser by, with --endpoint (default: stubstage)
  --headed        show the browser

Each result is one JSON object on one line.

Exit codes:
  0  done
  1  a file, scene or --only value is not usable
  2  wrong command, argument or option
  3  open could not start or go on, or import could not write the mock file
`;

/** The arguments of each command, and the options it takes besides --help. */
const COMMANDS: Record<string, { args: string[]; options: string[] }> = {
  validate: { args: ['<file>'], options: [] },
  list: { args: ['<file>'], options: [] },
  import: { args: ['<input>', '<mock file>'], options: ['only', 'on'] },
  open: { args: ['<file>', '<url>'], options: ['log', 'scene', 'headed'] },
  mcp: { args: ['<file>'], options: ['name', 'headed'] },
};

function parse(argv: string[]) {
  try {
    return parseArgs({
      args: argv,
      allowPositionals: true,
      options: { help: { type: 'boolean' }, log: { type: 'string' }, scene: { type: 'string' }, name: { type: 'string' }, headed: { type: 'boolean' }, only: { type: 'string', multiple: true }, on: { type: 'boolean' } },
    });
  } catch (e) {
    throw usage(shown((e as Error).message));
  }
}

async function command(argv: string[], runner: Runner): Promise<void> {
  const { values, positionals } = parse(argv);
  if (values.help) return runner.print(HELP.trimEnd());
  const [name, ...args] = positionals;
  if (name === undefined) throw usage('No command. See stubstage --help');
  const wanted = Object.hasOwn(COMMANDS, name) ? COMMANDS[name]! : undefined;
  if (!wanted) throw usage(`Unknown command "${shown(name)}". See stubstage --help`);
  const other = Object.keys(values).find((o) => !wanted.options.includes(o));
  if (other !== undefined) throw usage(`${name} has no option --${other}`);
  if (args.length < wanted.args.length) throw usage(`${name} needs ${wanted.args.slice(args.length).join(' ')}`);
  // Mostly an --only value with no quotes, which may hold a secret: not repeated.
  if (name === 'import' && args.length > wanted.args.length) throw usage('Extra argument for import. Put an --only value in quotes: --only "GET /api/cart"');
  if (args.length > wanted.args.length) throw usage(`Extra argument "${args[wanted.args.length]}" for ${name}`);
  const path = args[0]!;

  if (name === 'open') {
    const url = args[1]!;
    if (!/^https?:\/\//i.test(url) || !URL.canParse(url)) throw usage(`The url must be a whole http:// or https:// address, not "${url}"`);
    if (!values.log) throw usage('open needs --log <path>');
    return open({ path, url, log: values.log, scene: values.scene, headed: values.headed === true }, runner);
  }

  if (name === 'mcp') {
    const as = values.name ?? 'stubstage';
    if (!/^[A-Za-z0-9._-]{1,64}$/.test(as)) throw usage(`The name must be 1 to 64 of A-Z, a-z, 0-9, ".", "_" and "-", not "${as}"`);
    const { serve } = await import('./mcp');
    return serve({ path, name: as, headed: values.headed === true }, runner.pageScript!, runner.version);
  }

  if (name === 'import') {
    const { importFile } = await import('./import');
    return runner.print(JSON.stringify(await importFile(path, args[1]!, { only: values.only, on: values.on === true })));
  }

  if (name === 'validate') return runner.print(JSON.stringify({ ok: true, ...(await validate(path)) }));
  const { file } = await loadStage(path);
  runner.print(JSON.stringify({ ok: true, file: resolve(path), ...listed(file) }));
}

/** The result of `validate`. */
export async function validate(path: string) {
  const { file } = await loadStage(path);
  return { file: resolve(path), warnings: warningsOf(file, true) };
}

/** The scenes and mocks as `list` gives them. */
export function listed(file: MockFile) {
  const scenes = file.scenes.map(({ id, name, enabled }) => ({ id, name, enabled }));
  const mocks = file.mocks.map((m) => ({
    id: m.id,
    name: m.name,
    enabled: m.enabled,
    active: isActive(m, file.scenes),
    // Left out of the line when the mock does not have them.
    sceneId: m.sceneId,
    methods: m.match.methods,
    url: m.match.url,
  }));
  return { scenes, mocks };
}

/** The error of a refused file or scene, or of anything else. */
function known(e: unknown): CliError {
  if (e instanceof CliError) return e;
  const { kind, problems, message } = e as Failure;
  if (!kind) return new CliError(3, 'FAILED', message);
  if (!problems) return new CliError(1, kind, message);
  const count = `${problems.length} problem${problems.length === 1 ? '' : 's'}`;
  // The runner's first line is "Cannot load <absolute path>:".
  return new CliError(1, kind, `${message.split('\n', 1)[0]} ${count}`, problems.map((p) => ({ path: p.path, code: p.code, message: words(p) })));
}

/** The `error` of a result, for anything that was thrown. */
export function errorLine(e: unknown) {
  const { code, message, problems } = known(e);
  // A code of its own on a refused file.
  const own = e instanceof CliError ? undefined : (e as { code?: unknown }).code;
  return { code: own === 'BAD_MOCK' ? own : code, message, problems };
}

/** Runs one command and gives its exit code. */
export async function run(argv: string[], runner: Runner): Promise<number> {
  try {
    await command(argv, runner);
    return 0;
  } catch (e) {
    const { exit, code, message, problems } = known(e);
    runner.print(JSON.stringify({ ok: false, error: { code, message, problems } }));
    return exit;
  }
}
