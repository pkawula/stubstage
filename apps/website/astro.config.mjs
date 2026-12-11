// @ts-check
import { defineConfig } from 'astro/config';
import cloudflare from '@astrojs/cloudflare';
import sitemap from '@astrojs/sitemap';

// Every page is prerendered HTML served by Workers static assets. No Worker code, no client JS.
export default defineConfig({
  site: 'https://stubstage.com',
  output: 'static',
  adapter: cloudflare({ imageService: 'passthrough' }),
  integrations: [sitemap({ filter: (page) => !page.endsWith('/404/') && !page.endsWith('/404') })],
  // No Astro sessions: no KV binding (the site is static, no cookies).
  session: false,
  trailingSlash: 'never',
  build: { format: 'file' },
  server: { host: true, port: 4322 },
});
