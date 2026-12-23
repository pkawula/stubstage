// `pnpm store:listing`: writes store-assets/<lang>/listing.md for en, pl, de, es, ja. Dev only. Exit 1 if a language misses keys.
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { localesDir } from './i18n.mjs';
import { LANGS, runListing } from './store-listing-lib.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const r = runListing({ langs: LANGS, locales: localesDir, state: join(here, 'i18n-data', 'state'), out: join(here, '..', '..', '..', 'store-assets') });
for (const w of r.warnings) console.warn(`warning: ${w}`);
for (const e of r.errors) console.error(`error: ${e}`);
process.exit(r.code);
