// The one on-demand route of the site (#41): counted "Add to Chrome" redirect. Everything else is prerendered.
// wrangler.jsonc `run_worker_first: ["/install"]` sends only this path to the Worker. The logic is in src/lib/install.ts.
import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { handleInstall, type InstallEnv } from '../lib/install';

export const prerender = false;

const respond: APIRoute = ({ request }) => handleInstall(request, env as InstallEnv);

export const GET = respond;
export const ALL = respond;
