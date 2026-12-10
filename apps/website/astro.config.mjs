// @ts-check
import { defineConfig } from 'astro/config';
import cloudflare from '@astrojs/cloudflare';
import sitemap from '@astrojs/sitemap';
import mdx from '@astrojs/mdx';

// Every page is prerendered HTML served by Workers static assets. No Worker code; client JS only where a page needs it.
export default defineConfig({
  site: 'https://stubstage.com',
  output: 'static',
  adapter: cloudflare({ imageService: 'passthrough' }),
  integrations: [mdx(), sitemap({ filter: (page) => !page.endsWith('/404/') && !page.endsWith('/404') })],
  // No Astro sessions: no KV binding (the site is static, no cookies).
  session: false,
  trailingSlash: 'never',
  build: { format: 'file' },
  server: { host: true, port: 4322 },
});
