import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { buildNotices, bundledPackages, createCollector, findInstalled, licenceTexts, NOTICES_FILE, parseNotices, readExpected, readFallbacks, type Bundle, type Fallback } from '../scripts/notices.mjs';

const temp: string[] = [];
afterAll(() => temp.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

const write = (file: string, text: string) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
};

/** A small repo laid out like pnpm does it: real folders in `.pnpm`, links where a package is used. */
function fixture() {
  const repo = mkdtempSync(join(tmpdir(), 'notices-'));
  temp.push(repo);
  const root = join(repo, 'apps', 'ext');
  write(join(root, 'main.ts'), '');
  const install = (name: string, version: string, files: Record<string, string>, from = root) => {
    const dir = join(repo, 'node_modules', '.pnpm', `${name.replace('/', '+')}@${version}`, 'node_modules', name);
    write(join(dir, 'package.json'), JSON.stringify({ name, version, license: 'MIT' }));
    for (const [file, text] of Object.entries(files)) write(join(dir, file), text);
    const link = join(from, 'node_modules', name);
    mkdirSync(dirname(link), { recursive: true });
    symlinkSync(dir, link);
    return dir;
  };
  return { repo, root, install };
}

const chunk = (modules: Record<string, number>): Bundle[string] => ({ type: 'chunk', modules: Object.fromEntries(Object.entries(modules).map(([id, renderedLength]) => [id, { renderedLength }])) });
const options = (f: { repo: string; root: string }, expected: string[], fallbacks: Fallback[] = []) => ({ repo: f.repo, root: f.root, expected, fallbacks });
const idsOf = (bundle: Bundle) => {
  const collector = createCollector();
  collector.add(bundle);
  return collector.ids;
};

describe('notices from the module graph (AC-2)', () => {
  function project() {
    const f = fixture();
    const code = f.install('@scope/code', '1.0.0', { 'LICENSE.md': 'code licence\n', NOTICE: 'code notice', 'dist/package.json': '{"type":"module"}', 'dist/index.js': '' });
    const styles = f.install('styles', '2.0.0', { 'licence.txt': 'styles licence\r\n', 'a.css': '' });
    const font = f.install('font', '3.0.0', { COPYING: 'font licence', 'files/a.woff2': '' });
    const shaken = f.install('shaken', '1.0.0', { LICENSE: 'shaken licence', 'index.js': '' });
    const wxt = f.install('wxt', '4.0.0', { LICENSE: 'wxt licence' });
    const vite = f.install('vite', '5.0.0', { LICENSE: 'vite licence' }, dirname(wxt));
    f.install('rolldown', '6.0.0', { LICENSE: 'rolldown licence' }, dirname(vite));
    const bundle: Bundle = {
      'a.js': chunk({ [join(code, 'dist/index.js')]: 10, [join(f.root, 'main.ts')]: 5, [join(shaken, 'index.js')]: 0, [`${join(styles, 'a.css')}?used`]: 0 }),
      'b.js': chunk({ [`\0virtual:wxt-background-entrypoint?${join(f.root, 'main.ts')}`]: 3, '\0vite/modulepreload-polyfill.js': 3, '\0rolldown/runtime.js': 3 }),
      'a.woff2': { type: 'asset', originalFileNames: [`../../node_modules/.pnpm/font@3.0.0/node_modules/font/files/a.woff2`] },
    };
    expect(font).toContain('font@3.0.0');
    return { ...f, bundle };
  }
  const names = ['@scope/code', 'font', 'rolldown', 'styles', 'vite', 'wxt'];

  it('has one entry per bundled package (code, stylesheet, asset, tool helper), sorted, with every licence text; tree-shaken and own files are not listed', () => {
    const f = project();
    const text = buildNotices(idsOf(f.bundle), options(f, names));
    const entries = parseNotices(text);
    expect(entries.map((e) => `${e.name} ${e.version}`)).toEqual(['@scope/code 1.0.0', 'font 3.0.0', 'rolldown 6.0.0', 'styles 2.0.0', 'vite 5.0.0', 'wxt 4.0.0']);
    expect(entries[0]!.text).toContain('code licence');
    expect(entries[0]!.text).toContain('code notice');
    expect(text).toContain('License: MIT');
    expect(text).toContain('styles licence\r\n');
    expect(text).not.toContain(f.repo);
  });

  it('gives the same bytes whatever the order of the ids', () => {
    const f = project();
    const ids = [...idsOf(f.bundle)];
    expect(buildNotices(ids.reverse(), options(f, names))).toBe(buildNotices(idsOf(f.bundle), options(f, names)));
  });

  it('(AC-6) names the packages to add and remove when the set differs from the expected list', () => {
    const f = project();
    expect(() => buildNotices(idsOf(f.bundle), options(f, [...names.slice(1), 'gone']))).toThrow(/add: @scope\/code\n {2}remove: gone/);
  });

  it('(AC-5) fails naming a module that is no package, no source of ours and no known helper', () => {
    const f = project();
    for (const id of ['\0mystery:thing', 'virtual:other', join(tmpdir(), 'nowhere.js'), fileURLToPath(import.meta.url)])
      expect(() => bundledPackages([id], f), id).toThrow(JSON.stringify(id));
  });
});

describe('packages without a licence file (AC-3, AC-4)', () => {
  const bare = (files: Record<string, string> = {}) => {
    const f = fixture();
    f.install('bare', '1.2.3', { ...files, 'index.js': '' });
    return bundledPackages([join(f.root, 'node_modules/bare/index.js')], f);
  };
  const fallback: Fallback = { name: 'bare', version: '1.2.3', url: 'https://example.com/LICENSE', file: 'x', text: 'upstream licence\n' };

  it('fails naming the package and version when there is no file or an empty one', () => {
    for (const files of [{}, { LICENSE: ' \n' }, { NOTICE: 'only a notice' }]) expect(() => licenceTexts(bare(files as Record<string, string>), [])).toThrow(/bare@1\.2\.3: no licence file/);
  });
  it('uses the reviewed fallback and shows its source', () => {
    const [entry] = licenceTexts(bare(), [fallback]);
    expect(entry).toMatchObject({ source: fallback.url, files: [{ text: 'upstream licence\n' }] });
  });
  it('fails when the installed version differs or the package ships its own file now', () => {
    expect(() => licenceTexts(bare(), [{ ...fallback, version: '1.2.2' }])).toThrow(/fallback is for 1\.2\.2/);
    expect(() => licenceTexts(bare({ LICENSE: 'own' }), [{ ...fallback, version: '1.2.2' }])).toThrow(/fallback is for 1\.2\.2/);
    expect(() => licenceTexts(bare({ LICENSE: 'own' }), [fallback])).toThrow(/ships its own licence file/);
  });
});

describe('the expected list, without a build (AC-7)', () => {
  const extension = fileURLToPath(new URL('..', import.meta.url));
  const core = fileURLToPath(new URL('../../../packages/core', import.meta.url));
  const expected = readExpected();

  it('is sorted and has no duplicates', () => {
    expect(expected).toEqual([...new Set(expected)].sort());
  });
  it('names only installed packages that have a licence text (own or a valid fallback)', () => {
    const found = findInstalled(expected, [extension, core]);
    expect(expected.filter((name) => !found.get(name)?.length)).toEqual([]);
    const fallbacks = readFallbacks();
    expect(() => licenceTexts([...found.values()].flat(), fallbacks)).not.toThrow();
    for (const f of fallbacks) expect(expected, f.name).toContain(f.name);
  });
  it('has every dependency of the extension and of core', () => {
    const dependencies = [extension, core].flatMap((dir) => Object.keys((JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { dependencies: Record<string, string> }).dependencies));
    expect(dependencies.filter((name) => !name.startsWith('@stubstage/') && !expected.includes(name))).toEqual([]);
  });
});

/** Skipped when there is no production build (`pnpm build`). */
describe('the notices of the built extension (AC-8)', () => {
  const built = fileURLToPath(new URL('../.output/chrome-mv3', import.meta.url));
  it.skipIf(!existsSync(join(built, 'manifest.json')))('has an entry with a licence text for every expected package and no others', () => {
    const entries = parseNotices(readFileSync(join(built, NOTICES_FILE), 'utf8'));
    expect([...new Set(entries.map((e) => e.name))].sort()).toEqual(readExpected());
    expect(entries.filter((e) => !e.text).map((e) => e.name)).toEqual([]);
  });
});
