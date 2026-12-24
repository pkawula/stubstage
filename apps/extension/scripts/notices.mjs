// Third-party licence notices of the production build (wired up in wxt.config.ts): THIRD_PARTY_NOTICES.txt at the root of the output.
// The packages come from what the vite builds really put in the output. Committed next to this file, in notices-data/:
//   expected-packages.json   the names of the bundled packages; a production build fails when the real set differs
//   fallbacks.json           reviewed upstream licence texts for packages that ship none (exact version, source URL)
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const NOTICES_FILE = 'THIRD_PARTY_NOTICES.txt';
export const dataDir = fileURLToPath(new URL('./notices-data', import.meta.url));

const json = (file) => JSON.parse(readFileSync(file, 'utf8'));
const order = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const stylesheet = /\.(css|pcss|scss|sass|less|styl)$/;
const path = (id) => id.split('?')[0];
/** A stylesheet file, or the style block of a component (`X.astro?astro&type=style&…`). */
const isStylesheet = (id) => stylesheet.test(path(id)) || /[?&]type=style\b/.test(id);

export const readExpected = (dir = dataDir) => json(join(dir, 'expected-packages.json'));
export const readFallbacks = (dir = dataDir) => json(join(dir, 'fallbacks.json')).map((f) => ({ ...f, text: readFileSync(join(dir, f.file), 'utf8') }));

/**
 * Collects the module ids and asset sources of vite builds. `plugin` goes into every real output build (workers too):
 * a module counts when it has rendered code or is a stylesheet; an emitted asset counts by its original file.
 * `stylesOnly` is for builds whose JS is not served: only stylesheets and assets count.
 */
export function createCollector() {
  const ids = new Set();
  const add = (bundle, { stylesOnly = false } = {}) => {
    for (const item of Object.values(bundle)) {
      if (item.type === 'chunk') {
        for (const [id, module] of Object.entries(item.modules)) if ((!stylesOnly && module.renderedLength > 0) || isStylesheet(id)) ids.add(id);
      } else for (const file of item.originalFileNames ?? []) ids.add(file);
    }
  };
  return { ids, add, plugin: { name: 'stubstage:notices', generateBundle: (_options, bundle) => add(bundle) } };
}

/** The folder of an installed package, found from `from` the way node does. */
export function installed(name, from) {
  for (let dir = realpathSync(from); ; dir = dirname(dir)) {
    const found = join(dir, 'node_modules', name);
    if (existsSync(join(found, 'package.json'))) return realpathSync(found);
    if (dir === dirname(dir)) return undefined;
  }
}

/** Code that tools generate (no file on disk): the package it belongs to. */
function helperOf(id) {
  const name = id.replace(/^\0/, '');
  if (name.startsWith('virtual:wxt-')) return 'wxt';
  if (name.startsWith('vite/')) return 'vite';
  if (name.startsWith('rolldown/')) return 'rolldown';
  if (/^(virtual:)?astro:/.test(name)) return 'astro';
  return undefined;
}

/** vite comes with wxt (the extension) or astro (the website), and rolldown with vite: neither is a direct dependency. */
function toolDir(tool, root) {
  if (tool === 'astro') return installed('astro', root);
  let dir = root;
  for (const name of [installed('wxt', root) ? 'wxt' : 'astro', 'vite', 'rolldown']) {
    dir = installed(name, dir);
    if (!dir || name === tool) return dir;
  }
}

/** The package folder of a module id, `null` for our own source, `undefined` when it cannot be told. */
function packageDirOf(moduleId, { root, repo }) {
  // Astro's wrapper of a page names the page's own file: `virtual:astro:page:src/pages/index@_@astro`.
  const page = /^\0?virtual:astro:page:(.+)@_@(\w+)$/.exec(moduleId);
  const id = page ? `${page[1]}.${page[2]}` : moduleId;
  const tool = helperOf(id);
  if (tool) return toolDir(tool, root);
  if (id.startsWith('\0')) return undefined;
  const file = isAbsolute(path(id)) ? path(id) : resolve(root, path(id));
  if (!existsSync(file)) return undefined;
  const parts = realpathSync(file).split(sep);
  const at = parts.lastIndexOf('node_modules');
  if (at !== -1) return parts.slice(0, at + (parts[at + 1]?.startsWith('@') ? 3 : 2)).join(sep);
  return realpathSync(file).startsWith(realpathSync(repo) + sep) ? null : undefined;
}

function packageAt(dir) {
  const { name, version, license, licenses } = json(join(dir, 'package.json'));
  const id = typeof license === 'string' ? license : (license?.type ?? licenses?.map((l) => l.type).join(' OR '));
  return { name, version, license: id, dir };
}

/**
 * The third-party packages behind the collected ids, one per name and version, sorted. `root` is the folder of the extension,
 * `repo` the folder of our own source. Throws naming every id that is neither a package, our source nor a tool helper.
 */
export function bundledPackages(ids, { root, repo }) {
  const found = new Map();
  const unknown = [];
  for (const id of ids) {
    const dir = packageDirOf(id, { root, repo });
    if (dir === undefined) unknown.push(JSON.stringify(id));
    if (!dir) continue;
    const pkg = packageAt(dir);
    if (!pkg.name.startsWith('@stubstage/')) found.set(`${pkg.name}@${pkg.version}`, pkg);
  }
  if (unknown.length) throw new Error(`notices: cannot tell which package these bundled modules come from:\n  ${unknown.sort(order).join('\n  ')}`);
  return [...found.values()].sort((a, b) => order(a.name, b.name) || order(a.version, b.version));
}

/** The non-empty licence and notice files at the root of a package, and in its licence folders (pagefind has `LICENSE/`). */
function filesOf(dir) {
  return readdirSync(dir)
    .filter((name) => /^(licen[cs]e|copying|notice)/i.test(name))
    .sort(order)
    .flatMap((name) => (statSync(join(dir, name)).isDirectory() ? readdirSync(join(dir, name)).sort(order).map((file) => `${name}/${file}`) : [name]))
    .filter((name) => statSync(join(dir, name)).isFile())
    .map((name) => ({ name, text: readFileSync(join(dir, name), 'utf8') }))
    .filter((file) => file.text.trim());
}

/** Each package with its licence texts: its own files, or else the reviewed fallback for exactly that version. */
export function licenceTexts(packages, fallbacks) {
  const problems = [];
  const used = new Set();
  const entries = packages.map((pkg) => {
    const id = `${pkg.name}@${pkg.version}`;
    const files = filesOf(pkg.dir);
    const own = files.some((f) => !/^notice/i.test(f.name));
    const fallback = fallbacks.find((f) => f.name === pkg.name && f.version === pkg.version);
    if (!pkg.license) problems.push(`${id}: no licence in its package.json`);
    if (fallback) used.add(fallback);
    if (own && fallback) problems.push(`${id}: ships its own licence file now, remove its fallback`);
    if (own) return { ...pkg, files };
    if (!fallback?.text.trim()) problems.push(`${id}: no licence file (or an empty one) and no reviewed fallback for this version`);
    return { ...pkg, source: fallback?.url, files: [{ name: 'LICENSE', text: fallback?.text ?? '' }, ...files] };
  });
  const names = new Set(packages.map((p) => p.name));
  for (const f of fallbacks) if (names.has(f.name) && !used.has(f)) problems.push(`${f.name}: its fallback is for ${f.version}, which is not the bundled version`);
  if (problems.length) throw new Error(`notices:\n  ${problems.join('\n  ')}`);
  return entries;
}

const rule = '='.repeat(78);

/** The text of the notices file. Licence texts are copied unchanged. */
export function noticesText(entries) {
  const block = ({ name, version, license, source, files }) =>
    [`${rule}\nPackage: ${name} ${version}\nLicense: ${license}\n${source ? `License text from: ${source}\n` : ''}${rule}\n`, ...files.map((f) => `--- ${f.name} ---\n\n${f.text}${f.text.endsWith('\n') ? '' : '\n'}`)].join('\n');
  return ['Stubstage includes the third-party software listed below.\n', ...entries.map(block)].join('\n');
}

/** The entries of a notices file: name, version and all the text under its header. */
export function parseNotices(text) {
  return text
    .split(`${rule}\nPackage: `)
    .slice(1)
    .map((part) => {
      const [name, version] = part.slice(0, part.indexOf('\n')).split(' ');
      const body = part.slice(part.indexOf(`${rule}\n`) + rule.length + 1);
      return { name, version, text: body.replace(/^--- .* ---$/gm, '').trim() };
    });
}

/** Throws when the bundled names differ from the committed list. */
export function checkExpected(packages, expected) {
  const real = new Set(packages.map((p) => p.name));
  const add = [...real].filter((name) => !expected.includes(name));
  const remove = expected.filter((name) => !real.has(name));
  if (add.length || remove.length)
    throw new Error(`notices: the bundled packages differ from scripts/notices-data/expected-packages.json.${add.length ? `\n  add: ${add.join(', ')}` : ''}${remove.length ? `\n  remove: ${remove.join(', ')}` : ''}`);
}

/** The notices text for the collected ids of one build. Throws on anything that would leave a package out. */
export function buildNotices(ids, { root, repo, expected = readExpected(), fallbacks = readFallbacks() }) {
  const packages = bundledPackages(ids, { root, repo });
  const entries = licenceTexts(packages, fallbacks);
  checkExpected(packages, expected);
  return noticesText(entries);
}

/** Every installed copy of the named packages in the dependency tree of the given workspace folders (no build needed). */
export function findInstalled(names, folders) {
  const found = new Map(names.map((name) => [name, new Map()]));
  const seen = new Set();
  const queue = folders.map((dir) => ({ dir: realpathSync(dir), own: true }));
  for (const { dir, own } of queue) {
    const manifest = json(join(dir, 'package.json'));
    for (const name of Object.keys({ ...manifest.dependencies, ...manifest.optionalDependencies, ...manifest.peerDependencies, ...(own ? manifest.devDependencies : {}) })) {
      const next = installed(name, dir);
      if (!next || seen.has(next)) continue;
      seen.add(next);
      queue.push({ dir: next, own: false });
      const pkg = packageAt(next);
      found.get(pkg.name)?.set(pkg.version, pkg);
    }
  }
  return new Map([...found].map(([name, versions]) => [name, [...versions.values()]]));
}
