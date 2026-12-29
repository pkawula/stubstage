// `pnpm test:cypress` (issue 233): the tests of `stubstage/cypress` in a real Cypress, against the built package. Run by hand:
// not part of `pnpm test`, `pnpm check` or CI. Needs the Cypress app and Playwright's Chromium. Arguments go to `cypress run`.
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { serve } from '../cypress/server.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const run = (command, ...args) => spawnSync(command, args, { cwd: root, stdio: 'inherit' }).status;

if (run('pnpm', 'exec', 'cypress', 'verify') !== 0) {
  console.error(`
No Cypress app to run. Get it with:
  pnpm --filter stubstage exec cypress install
or point CYPRESS_CACHE_FOLDER at a folder that has it.`);
  process.exit(1);
}
if (run('pnpm', 'build') !== 0) process.exit(1);

const server = await serve();
const args = ['exec', 'cypress', 'run', '--project', 'cypress', '--config', `baseUrl=${server.url}`, ...process.argv.slice(2)];
// Not spawnSync: the server runs in this process.
spawn('pnpm', args, { cwd: root, stdio: 'inherit' }).on('close', (status) => {
  server.close();
  process.exitCode = status ?? 1;
});
