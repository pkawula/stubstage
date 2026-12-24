// Builds `dist/` and THIRD_PARTY_NOTICES.txt.
import { rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { NOTICES_FILE } from '../../../apps/extension/scripts/notices.mjs';
import { bundle, packageNotices } from './bundle.mjs';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
rmSync(here('../dist'), { recursive: true, force: true });
rmSync(here(`../${NOTICES_FILE}`), { force: true });
writeFileSync(here(`../${NOTICES_FILE}`), packageNotices(await bundle(here('../dist'))));
