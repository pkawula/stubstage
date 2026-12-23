import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { NOTICES_FILE, parseNotices } from '../../extension/scripts/notices.mjs';
import { notices } from './notices.mjs';

const temp: string[] = [];
afterAll(() => temp.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

const write = (file: string, text: string) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
};

/** A small repo laid out like pnpm does it, with a website that has astro and pagefind but no wxt. */
function fixture() {
  const repo = mkdtempSync(join(tmpdir(), 'site-notices-'));
  temp.push(repo);
  const root = join(repo, 'apps', 'site');
  const out = join(repo, 'out');
  mkdirSync(out);
  const install = (name: string, files: Record<string, string> = { LICENSE: `${name} licence\n` }, from = root) => {
    const dir = join(repo, 'node_modules', '.pnpm', `${name.replace('/', '+')}@1.0.0`, 'node_modules', name);
    write(join(dir, 'package.json'), JSON.stringify({ name, version: '1.0.0', license: 'MIT' }));
    for (const [file, text] of Object.entries(files)) write(join(dir, file), text);
    const link = join(from, 'node_modules', name);
    mkdirSync(dirname(link), { recursive: true });
    symlinkSync(dir, link);
    return dir;
  };
  write(join(root, 'src/main.ts'), '');
  write(join(root, 'src/pages/index.astro'), '');
  install('pagefind', { 'LICENSE/LICENSE': 'pagefind licence\r\n', 'LICENSE/LICENSE-vscode-ripgrep': 'ripgrep licence\n' });
  return { repo, root, out, install };
}

type Hook = (this: { environment: { name: string } }, ...args: unknown[]) => void;
type Plugin = { renderChunk: Hook; generateBundle: Hook };
type Modules = Record<string, number>;

/** Runs the integration as Astro does: setup, the bundles of each environment, then `build:done`. Returns the notices text. */
function build(f: ReturnType<typeof fixture>, expected: string[], bundles: (run: { chunk(env: string, modules: Modules): void; asset(env: string, file: string): void }) => void) {
  const integration = notices({ expected });
  let plugin: Plugin | undefined;
  const hooks = integration.hooks as unknown as Record<string, (options: unknown) => void>;
  hooks['astro:config:setup']!({ command: 'build', config: { root: pathToFileURL(`${f.root}/`) }, updateConfig: (c: { vite: { plugins: Plugin[] } }) => (plugin = c.vite.plugins[0]) });
  const modules = (m: Modules) => Object.fromEntries(Object.entries(m).map(([id, renderedLength]) => [id, { renderedLength }]));
  bundles({
    chunk: (name, m) => plugin!.renderChunk.call({ environment: { name } }, '', { modules: modules(m) }),
    asset: (name, file) => plugin!.generateBundle.call({ environment: { name } }, {}, { a: { type: 'asset', originalFileNames: [file] } }),
  });
  hooks['astro:build:done']!({ dir: pathToFileURL(`${f.out}/`) });
  return readFileSync(join(f.out, NOTICES_FILE), 'utf8');
}

const names = (text: string) => parseNotices(text).map((e) => e.name);

describe('website notices: which modules count (gh-45b AC-2)', () => {
  it('takes client JS, but from prerender and ssr only stylesheets and assets; tool code maps without wxt', () => {
    const f = fixture();
    const astro = f.install('astro', { LICENSE: 'astro licence', 'dist/runtime.js': '' });
    const vite = f.install('vite', undefined, astro);
    f.install('rolldown', undefined, vite);
    const client = f.install('client-code', { LICENSE: 'l', 'a.js': '' });
    const server = f.install('server-code', { LICENSE: 'l', 'a.js': '', 'a.css': '', 'Widget.astro': '' });
    const shaken = f.install('shaken', { LICENSE: 'l', 'a.js': '' });
    const font = f.install('font', { LICENSE: 'l', 'a.woff2': '' });
    const text = build(f, ['astro', 'client-code', 'font', 'pagefind', 'rolldown', 'server-code', 'vite'], ({ chunk, asset }) => {
      // Astro inlines small scripts and removes their chunk in a late `generateBundle`: `renderChunk` has seen it.
      chunk('client', { [join(client, 'a.js')]: 10, [join(shaken, 'a.js')]: 0, [join(f.root, 'src/main.ts')]: 5, '\0vite/preload-helper.js': 3, '\0rolldown/runtime.js': 3, '\0astro:scripts/page.js': 3 });
      chunk('prerender', { [join(astro, 'dist/runtime.js')]: 100, [join(server, 'a.js')]: 100, [`${join(server, 'Widget.astro')}?astro&type=style&index=0&lang.css`]: 0 });
      chunk('ssr', { [join(server, 'a.js')]: 100 });
      asset('prerender', join(font, 'a.woff2'));
      asset('prerender', 'virtual:astro:page:src/pages/index@_@astro');
    });
    expect(names(text)).toEqual(['astro', 'client-code', 'font', 'pagefind', 'rolldown', 'server-code', 'vite']);
  });

  it('follows the @import of a package in our stylesheets', () => {
    const f = fixture();
    f.install('reset', { LICENSE: 'reset licence', 'reset.css': '' });
    write(join(f.root, 'src/a.css'), "@import './b.css';");
    write(join(f.root, 'src/b.css'), "@import 'reset/reset.css';");
    expect(names(build(f, ['pagefind', 'reset'], ({ chunk }) => chunk('prerender', { [join(f.root, 'src/a.css')]: 0 })))).toEqual(['pagefind', 'reset']);
    write(join(f.root, 'src/b.css'), "@import 'not-installed/x.css';");
    expect(() => build(f, ['pagefind'], ({ chunk }) => chunk('prerender', { [join(f.root, 'src/a.css')]: 0 }))).toThrow('not-installed/x.css');
  });
});

describe('website notices: pagefind (gh-45b AC-3)', () => {
  it('lists pagefind without any bundle, with both files of its LICENSE folder unchanged', () => {
    const text = build(fixture(), ['pagefind'], () => {});
    expect(text).toContain('--- LICENSE/LICENSE ---\n\npagefind licence\r\n');
    expect(text).toContain('--- LICENSE/LICENSE-vscode-ripgrep ---\n\nripgrep licence\n');
  });
});

describe('website notices: the build fails (gh-45b AC-4)', () => {
  it('names a module that is no package', () => {
    expect(() => build(fixture(), ['pagefind'], ({ chunk }) => chunk('client', { '\0mystery:thing': 1 }))).toThrow('mystery:thing');
  });
  it('names a package without a licence text', () => {
    const f = fixture();
    const bare = f.install('bare', { 'a.js': '' });
    expect(() => build(f, ['bare', 'pagefind'], ({ chunk }) => chunk('client', { [join(bare, 'a.js')]: 1 }))).toThrow(/bare@1\.0\.0: no licence file/);
  });
  it('names the packages that differ from the expected list', () => {
    expect(() => build(fixture(), ['gone'], () => {})).toThrow(/add: pagefind\n {2}remove: gone/);
  });
  it('has a sorted expected list with no @stubstage package', () => {
    const expected = JSON.parse(readFileSync(fileURLToPath(new URL('./notices-data/expected-packages.json', import.meta.url)), 'utf8')) as string[];
    expect(expected).toEqual([...new Set(expected)].sort());
    expect(expected).toEqual(expect.arrayContaining(['@fontsource/figtree', '@fontsource/martian-mono', '@fontsource/rubik', 'pagefind']));
    expect(expected.filter((n) => n.startsWith('@stubstage/'))).toEqual([]);
  });
});
