// Install check (issue 161, AC-19): packs the package, installs the tarball with npm in new folders outside the repo (one
// CommonJS, one ESM), type-checks a TypeScript test that imports `stubstage/playwright` and runs it headless, and runs the
// command line there with `npx stubstage` (issue 164) and its MCP server (issue 163). The unpacked package, with no Playwright, runs
// them too, and `import` (issue 197).
// New folders with Cypress and no Playwright type-check and bundle a spec that imports `stubstage/cypress` (issue 233), and run
// it when a Cypress app is there.
// Before that it checks the files in the tarball (issue 194). With a folder as argument, the tested tarball is kept there.
// Needs the npm registry (for Playwright and TypeScript) and Playwright's Chromium. Not part of CI; the npm release runs it.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { NOTICES_FILE, parseNotices, readExpected } from '../../../apps/extension/scripts/notices.mjs';
import { examples, fences, GUIDE_FILES, readExamples, readGuide } from './guide.mjs';

const here = fileURLToPath(new URL('..', import.meta.url));
const { devDependencies } = JSON.parse(readFileSync(join(here, 'package.json'), 'utf8'));
const keep = process.argv[2];
if (keep && !isAbsolute(keep)) throw new Error('the folder for the tarball must be an absolute path');
const root = mkdtempSync(join(tmpdir(), 'stubstage-pack-'));
const run = (cwd, cmd, ...args) => execFileSync(cmd, args, { cwd, stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8' });

const FILES = ['LICENSE', 'README.md', NOTICES_FILE, 'dist/cli.mjs', 'dist/cypress.cjs', 'dist/cypress.mjs', 'dist/playwright.cjs', 'dist/playwright.mjs', 'package.json', ...GUIDE_FILES, 'types/cypress.d.cts', 'types/cypress.d.mts', 'types/log.d.cts', 'types/playwright.d.cts', 'types/playwright.d.mts'];

/** Unpacks a tarball into a new folder and checks that it holds exactly FILES. Returns the folder of the package. */
function unpack(tarball, name) {
  const dir = join(root, name);
  mkdirSync(dir);
  run(root, 'tar', '-xzf', tarball, '-C', dir);
  const files = run(root, 'tar', '-tzf', tarball).split('\n').filter((f) => f && !f.endsWith('/')).map((f) => f.replace(/^package\//, ''));
  const missing = FILES.filter((f) => !files.includes(f));
  const extra = files.filter((f) => !FILES.includes(f));
  if (missing.length || extra.length) throw new Error(`files in the tarball: missing [${missing.join(', ')}], extra [${extra.join(', ')}]`);
  return join(dir, 'package');
}

const TEST = `import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { writeFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { stubstage, type LogExport, type Stage } from 'stubstage/playwright';

test('a mock file answers the page', async ({ page }, info) => {
  const server = createServer((req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(req.url === '/api' ? 'real' : '<p>page'));
  await new Promise<void>((done) => server.listen(0, done));
  const file = info.outputPath('mocks.stubstage.json');
  const mock = { id: 'm', name: 'm', enabled: true, match: { url: { type: 'contains', value: '/api' } }, sequence: { pick: 'order', cues: [{ type: 'response', status: 200, text: 'mocked' }] } };
  writeFileSync(file, JSON.stringify({ version: 1, mocks: [mock], scenes: [] }));
  const stage: Stage = await stubstage(page, { file });
  await page.goto(\`http://127.0.0.1:\${(server.address() as AddressInfo).port}/\`);
  expect(await page.evaluate(async () => (await fetch('/api')).text())).toBe('mocked');
  expect(stage.warnings).toEqual([]);
  const log: LogExport = await stage.log();
  expect(log.entries.map((e) => e.who)).toEqual(['mock']);
  server.closeAllConnections();
  server.close();
});
`;

// The test of the agent guide (issue 196), taken from the guide unchanged, with the app it needs: a list from
// GET /api/products that shows an alert and a Retry button when the call fails. The app's own answer is never wanted.
const guide = examples(readExamples());
const APP = `import { createServer } from 'node:http';
const html = \`<!doctype html><meta charset="utf-8"><main></main><script>
const main = document.querySelector('main');
async function load() {
  main.innerHTML = '<p>Loading</p>';
  try {
    const res = await fetch('/api/products');
    if (!res.ok) throw new Error(res.status);
    main.innerHTML = '<ul>' + (await res.json()).map((p) => '<li>' + p.name + '</li>').join('') + '</ul>';
  } catch {
    main.innerHTML = '<p role="alert">No products</p><button>Retry</button>';
    main.querySelector('button').onclick = load;
  }
}
load();
</script>\`;
createServer((req, res) => {
  if (req.url === '/api/products') res.writeHead(200, { 'content-type': 'application/json' }).end('[{"name":"from the server"}]');
  else res.writeHead(200, { 'content-type': 'text/html' }).end(html);
}).listen(Number(process.argv[2]), '127.0.0.1');
`;
const config = (port) => `export default {
  testMatch: '*.spec.ts',
  use: { baseURL: 'http://127.0.0.1:${port}' },
  webServer: { command: 'node app.mjs ${port}', url: 'http://127.0.0.1:${port}', reuseExistingServer: false },
};
`;
/** A shorter snippet of the guide, put where its names exist. */
const wrapped = (body) => `import type { BrowserContext, Page } from '@playwright/test';
import { stubstage } from 'stubstage/playwright';
export async function snippet(page: Page, context: BrowserContext) {
  {
${body}  }
}
`;

/** The one JSON line of a command, with its exit code. */
function result(cwd, cmd, ...args) {
  const { status, stdout, stderr } = spawnSync(cmd, args, { cwd, encoding: 'utf8' });
  if (stderr) throw new Error(`stubstage ${args.join(' ')} wrote to stderr: ${stderr}`);
  return { status, ...JSON.parse(stdout) };
}
const expect = (ok, what, got) => {
  if (!ok) throw new Error(`${what}: ${JSON.stringify(got)}`);
};
function validateAndList(cwd, file, cmd, ...first) {
  for (const command of ['validate', 'list']) {
    const got = result(cwd, cmd, ...first, command, file);
    expect(got.status === 0 && got.ok, command, got);
  }
}

/** `import` (issue 197) of an OpenAPI file in YAML and of a HAR, into one new mock file. */
function importOnce(cwd, cmd, ...first) {
  const api = 'openapi: 3.0.0\ninfo: { title: Shop }\npaths:\n  /cart:\n    get: { responses: { 200: { description: ok } } }\n';
  const entry = { startedDateTime: '2026-12-01T10:00:00.000Z', request: { method: 'GET', url: 'https://shop.test/cart', headers: [] }, response: { status: 200, headers: [], content: { size: 2, mimeType: 'application/json', text: '{}' } } };
  writeFileSync(join(cwd, 'api.yaml'), api);
  writeFileSync(join(cwd, 'shop.har'), JSON.stringify({ log: { entries: [entry] } }));
  for (const [input, kind, created] of [['api.yaml', 'openapi', true], ['shop.har', 'har', false]]) {
    const got = result(cwd, cmd, ...first, 'import', input, 'imported.stubstage.json', '--only', 'GET /cart', '--on');
    expect(got.status === 0 && got.ok && got.kind === kind && got.created === created && got.added.length === 1 && got.added[0].active, `import ${input}`, got);
  }
  validateAndList(cwd, 'imported.stubstage.json', cmd, ...first);
}

/** `mcp` from start to end: a handshake and one `list_mocks`, over stdin and stdout. */
function handshake(cwd, file, cmd, ...first) {
  const input = [
    { id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'check', version: '1' } } },
    { method: 'notifications/initialized' },
    { id: 2, method: 'tools/call', params: { name: 'list_mocks', arguments: {} } },
  ].map((m) => `${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
  // Stdin stays open until the answer came: its end stops the server.
  return new Promise((done, fail) => {
    const child = spawn(cmd, [...first, 'mcp', file], { cwd, stdio: ['pipe', 'pipe', 'inherit'] });
    let out = '';
    const limit = setTimeout(() => (child.kill('SIGKILL'), fail(new Error(`mcp did not answer: ${out}`))), 60_000);
    child.stdout.on('data', (d) => {
      out += d;
      if (out.split('\n').length > 2) child.stdin.end();
    });
    child.on('close', (status) => {
      clearTimeout(limit);
      try {
        const answers = out.split('\n').filter(Boolean).map((l) => JSON.parse(l));
        const listed = JSON.parse(answers.find((a) => a.id === 2).result.content[0].text);
        expect(status === 0 && listed.ok && listed.total > 0, 'mcp list_mocks', out);
        done();
      } catch (e) {
        fail(e);
      }
    });
    child.stdin.write(input.join(''));
  });
}

/** `open` from start line to SIGTERM, against the app of the folder. */
async function openAndStop(dir, port) {
  const app = spawn('node', ['app.mjs', String(port)], { cwd: dir, stdio: 'ignore' });
  let child;
  try {
    for (let i = 0; i < 100 && !(await fetch(`http://127.0.0.1:${port}`).catch(() => undefined)); i++) await new Promise((done) => setTimeout(done, 100));
    child = spawn('npx', ['stubstage', 'open', guide.file, `http://127.0.0.1:${port}`, '--log', 'log.json'], { cwd: dir, stdio: ['ignore', 'pipe', 'inherit'] });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    const exit = new Promise((done) => child.on('close', done));
    for (let i = 0; i < 600 && !out.includes('\n') && child.exitCode === null; i++) await new Promise((done) => setTimeout(done, 100));
    const start = JSON.parse(out.split('\n')[0] || 'null');
    expect(start?.ok, 'open', out);
    // The pid of the command itself: npx stands between.
    process.kill(start.pid, 'SIGTERM');
    expect((await exit) === 0, 'open stopped with SIGTERM', out);
    expect(JSON.parse(readFileSync(start.log, 'utf8')).format === 'stubstage-log', 'log of open', start.log);
  } finally {
    child?.kill('SIGTERM');
    app.kill();
  }
}

const CYPRESS_TEST = `import 'stubstage/cypress';
import type { LogExport, Stage } from 'stubstage/cypress';

it('a mock file answers the page', () => {
  cy.stubstage('mocks.stubstage.json', { scene: 'Down' }).then((stage: Stage) => {
    cy.visit('/');
    cy.get('[role=alert]').should('be.visible');
    cy.then(() => {
      const log: LogExport = stage.log();
      expect(stage.warnings).to.deep.equal([]);
      expect(log.entries.map((e) => e.who)).to.deep.equal(['mock']);
    });
  });
});
`;
const CYPRESS_MOCKS = JSON.stringify({
  version: 1,
  mocks: [{ id: 'm', name: 'm', enabled: true, sceneId: 's', match: { url: { type: 'contains', value: '/api/products' } }, sequence: { pick: 'order', cues: [{ type: 'response', status: 500, text: 'down' }] } }],
  scenes: [{ id: 's', name: 'Down', enabled: false }],
});

/** A project with Cypress and no Playwright: installs, type-checks, bundles and, with a Cypress app, runs. */
async function cypressProject(tarball, kind) {
  const dir = join(root, `cypress-${kind}`);
  mkdirSync(dir);
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: `check-cypress-${kind}`, private: true, ...(kind === 'esm' ? { type: 'module' } : {}) }));
  writeFileSync(join(dir, 'tsconfig.json'), JSON.stringify({ compilerOptions: { target: 'es2022', module: 'nodenext', strict: true, noEmit: true, types: ['cypress'], lib: ['es2023', 'dom', 'dom.iterable'] }, include: ['*.ts'] }));
  writeFileSync(join(dir, 'example.cy.ts'), CYPRESS_TEST);
  // The ts examples of the agent guide, taken from it unchanged: type-checked here, not run.
  const fromGuide = fences(readGuide('cypress.md')).filter((b) => b.lang === 'ts');
  expect(fromGuide.length > 0, 'ts examples in cypress.md', fromGuide);
  fromGuide.forEach((b, i) => writeFileSync(join(dir, `guide-${i}.ts`), b.body));
  writeFileSync(join(dir, 'mocks.stubstage.json'), CYPRESS_MOCKS);
  // With a `<head>`: Cypress puts its own script there, so the mocks are in place before the scripts of the page.
  writeFileSync(join(dir, 'app.mjs'), APP.replace('<!doctype html>', '<!doctype html><head></head>'));
  writeFileSync(join(dir, 'cypress.config.mjs'), "export default { e2e: { supportFile: false, specPattern: '*.cy.ts', video: false, screenshotOnRunFailure: false } };\n");
  // Without the app: `cypress verify` below looks for one that is already there.
  execFileSync('npm', ['install', '--no-audit', '--no-fund', '--strict-peer-deps', tarball, `cypress@${devDependencies.cypress}`, 'typescript@~6.0.3'], { cwd: dir, stdio: 'inherit', env: { ...process.env, CYPRESS_INSTALL_BINARY: '0' } });
  for (const name of ['@playwright', 'playwright', 'playwright-core']) expect(!existsSync(join(dir, 'node_modules', name)), 'installed without being asked', name);
  run(dir, 'npx', 'tsc');
  const resolve = kind === 'esm' ? "console.log(import.meta.resolve('stubstage/cypress'))" : "console.log(require.resolve('stubstage/cypress'))";
  const found = run(dir, 'node', `--input-type=${kind === 'esm' ? 'module' : 'commonjs'}`, '-e', resolve).trim();
  expect(found.endsWith(kind === 'esm' ? 'dist/cypress.mjs' : 'dist/cypress.cjs'), 'stubstage/cypress resolves', found);
  await build({ absWorkingDir: dir, entryPoints: ['example.cy.ts'], bundle: true, platform: 'browser', write: false, logLevel: 'warning' });

  const verified = spawnSync('npx', ['cypress', 'verify'], { cwd: dir, encoding: 'utf8' });
  if (verified.status !== 0) {
    console.log(`cypress ${kind}: installed, type-checked and bundled. The run in Cypress was SKIPPED: no Cypress ${devDependencies.cypress} app (set CYPRESS_CACHE_FOLDER, or \`npx cypress install\`).`);
    return;
  }
  const port = run(dir, 'node', '-e', "const s = require('node:net').createServer().listen(0, '127.0.0.1', () => { console.log(s.address().port); s.close(); });").trim();
  const app = spawn('node', ['app.mjs', port], { cwd: dir, stdio: 'ignore' });
  try {
    for (let i = 0; i < 100 && !(await fetch(`http://127.0.0.1:${port}`).catch(() => undefined)); i++) await new Promise((done) => setTimeout(done, 100));
    execFileSync('npx', ['cypress', 'run', '--config', `baseUrl=http://127.0.0.1:${port}`], { cwd: dir, stdio: 'inherit', timeout: 300_000 });
  } finally {
    app.kill();
  }
  console.log(`cypress ${kind}: installed, type-checked, bundled and passed`);
}

try {
  run(here, 'pnpm', 'build');
  run(here, 'pnpm', 'pack', '--pack-destination', root);
  const tarball = join(root, readdirSync(root).find((f) => f.endsWith('.tgz')));

  const pkg = unpack(tarball, 'packed');
  if (!readFileSync(join(pkg, 'LICENSE')).equals(readFileSync(join(here, '../../LICENSE')))) throw new Error('LICENSE differs from the one of the repo');
  const listed = parseNotices(readFileSync(join(pkg, NOTICES_FILE), 'utf8')).filter((e) => e.text).map((e) => e.name);
  if (listed.join() !== readExpected(join(here, 'scripts/notices-data')).join()) throw new Error(`${NOTICES_FILE} has a licence text only for ${listed.join(', ')}`);
  const packed = readFileSync(join(pkg, 'package.json'), 'utf8');
  if (packed.includes('workspace:')) throw new Error('the packed package.json has "workspace:" text');
  const manifest = JSON.parse(packed);
  const own = Object.keys({ ...manifest.dependencies, ...manifest.peerDependencies, ...manifest.optionalDependencies }).filter((n) => n.startsWith('@stubstage/'));
  if (own.length > 0) throw new Error(`runtime or peer dependency on ${own.join(', ')}`);

  for (const f of GUIDE_FILES) if (!readFileSync(join(pkg, f)).equals(readFileSync(join(here, f)))) throw new Error(`${f} differs from the one of the repo`);

  // With no node_modules to be found, only `open` needs Playwright.
  const bare = join(pkg, 'dist/cli.mjs');
  const mocks = join(root, guide.file);
  writeFileSync(mocks, guide.mocks);
  validateAndList(root, mocks, 'node', bare);
  await handshake(root, mocks, 'node', bare);
  importOnce(root, 'node', bare);
  const without = result(root, 'node', bare, 'open', mocks, 'http://127.0.0.1:9', '--log', join(root, 'log.json'));
  expect(without.status === 3 && without.error.code === 'NO_PLAYWRIGHT' && without.error.message.includes('npm install --save-dev @playwright/test'), 'open without Playwright', without);

  // The release stages the unpacked folder, which npm packs again: the files must stay the same.
  const repack = join(root, 'repack');
  mkdirSync(repack);
  run(pkg, 'npm', 'pack', '--ignore-scripts', '--silent', '--pack-destination', repack);
  const again = unpack(join(repack, basename(tarball)), 'packed-again');
  for (const f of FILES) if (!readFileSync(join(again, f)).equals(readFileSync(join(pkg, f)))) throw new Error(`npm changes ${f} when it packs the package`);

  for (const kind of ['commonjs', 'esm']) {
    const dir = join(root, kind);
    mkdirSync(dir);
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: `check-${kind}`, private: true, ...(kind === 'esm' ? { type: 'module' } : {}) }));
    writeFileSync(join(dir, 'tsconfig.json'), JSON.stringify({ compilerOptions: { target: 'es2022', module: 'nodenext', strict: true, noEmit: true, types: ['node'], lib: ['es2023', 'dom', 'dom.iterable'] }, include: ['*.ts'] }));
    writeFileSync(join(dir, 'example.spec.ts'), TEST);
    writeFileSync(join(dir, 'guide.spec.ts'), guide.test);
    writeFileSync(join(dir, guide.file), guide.mocks);
    guide.snippets.forEach((body, i) => writeFileSync(join(dir, `snippet-${i}.ts`), wrapped(body)));
    writeFileSync(join(dir, 'app.mjs'), APP);
    const port = run(dir, 'node', '-e', "const s = require('node:net').createServer().listen(0, '127.0.0.1', () => { console.log(s.address().port); s.close(); });").trim();
    writeFileSync(join(dir, 'playwright.config.mjs'), config(port));
    run(dir, 'npm', 'install', '--no-audit', '--no-fund', tarball, `@playwright/test@${devDependencies['@playwright/test']}`, 'typescript@~6.0.3', '@types/node@^24');
    run(dir, 'npx', 'tsc');
    run(dir, 'npx', 'playwright', 'test');
    validateAndList(dir, guide.file, 'npx', 'stubstage');
    await handshake(dir, guide.file, 'npx', 'stubstage');
    await openAndStop(dir, port);
    console.log(`${kind}: installed, type-checked and passed`);
  }
  for (const kind of ['commonjs', 'esm']) await cypressProject(tarball, kind);
  if (keep) {
    mkdirSync(keep, { recursive: true });
    copyFileSync(tarball, join(keep, basename(tarball)));
    console.log(`tested tarball: ${join(keep, basename(tarball))}`);
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}
