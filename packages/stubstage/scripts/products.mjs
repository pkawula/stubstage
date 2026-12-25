// What differs between the releases, for release-notes.mjs and check-release.mjs. Paths are from the root of the repo.
export const PRODUCTS = {
  npm: {
    tagPrefix: 'npm-v',
    versionFile: 'packages/stubstage/package.json',
    // The package bundles core, which work on the extension or the website also changes.
    paths: ['packages/stubstage', 'packages/core'],
    skipScopes: ['extension', 'website'],
    nothing: 'No changes for users of the package.',
    closing: (version) => `## Install

\`\`\`bash
npm install --save-dev stubstage@${version} @playwright/test
\`\`\`

[Documentation](https://stubstage.com/docs/playwright) · [Package on npm](https://www.npmjs.com/package/stubstage)`,
  },
  extension: {
    tagPrefix: 'v',
    versionFile: 'apps/extension/package.json',
    paths: ['apps/extension', 'packages/core'],
    skipScopes: ['headless', 'website'],
    nothing: 'No changes for users of the extension.',
    closing: () => '[Install the extension](https://stubstage.com/install)',
  },
  website: {
    tagPrefix: 'website-v',
    versionFile: 'apps/website/package.json',
    paths: ['apps/website', 'packages/core', 'brand'],
    skipScopes: ['headless', 'extension'],
    nothing: 'No changes for visitors.',
    closing: () => '[stubstage.com](https://stubstage.com)',
    // The release is published by the run that makes the tag: a re-run on the tagged commit finishes it, and its notes start before that tag.
    resume: true,
    // Said instead of a list when there is no earlier tag. Without it, a missing tag is an error.
    first: 'This is the first versioned release of the website.',
  },
};

export function findProduct(name = 'npm') {
  if (!Object.hasOwn(PRODUCTS, name)) throw new Error(`unknown product "${name}"`);
  return PRODUCTS[name];
}
