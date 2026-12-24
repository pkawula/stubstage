// Install check (issue 161, AC-19): packs the package, installs the tarball with npm in new folders outside the repo (one
// CommonJS, one ESM), type-checks a TypeScript test that imports `stubstage/playwright` and runs it headless.
// Before that it checks the files in the tarball (issue 194). With a folder as argument, the tested tarball is kept there.
// Needs the npm registry (for Playwright and TypeScript) and Playwright's Chromium. Not part of CI; the npm release runs it.
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NOTICES_FILE, parseNotices, readExpected } from '../../../apps/extension/scripts/notices.mjs';

const here = fileURLToPath(new URL('..', import.meta.url));
const { devDependencies } = JSON.parse(readFileSync(join(here, 'package.json'), 'utf8'));
const keep = process.argv[2];
if (keep && !isAbsolute(keep)) throw new Error('the folder for the tarball must be an absolute path');
const root = mkdtempSync(join(tmpdir(), 'stubstage-pack-'));
const run = (cwd, cmd, ...args) => execFileSync(cmd, args, { cwd, stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8' });

const FILES = ['LICENSE', 'README.md', NOTICES_FILE, 'dist/playwright.cjs', 'dist/playwright.mjs', 'package.json', 'types/playwright.d.cts', 'types/playwright.d.mts'];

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
    run(dir, 'npm', 'install', '--no-audit', '--no-fund', tarball, `@playwright/test@${devDependencies['@playwright/test']}`, 'typescript@~6.0.3', '@types/node@^24');
    run(dir, 'npx', 'tsc');
    run(dir, 'npx', 'playwright', 'test');
    console.log(`${kind}: installed, type-checked and passed`);
  }
  if (keep) {
    mkdirSync(keep, { recursive: true });
    copyFileSync(tarball, join(keep, basename(tarball)));
    console.log(`tested tarball: ${join(keep, basename(tarball))}`);
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}
