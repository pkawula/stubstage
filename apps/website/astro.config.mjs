// @ts-check
import { defineConfig } from 'astro/config';
import cloudflare from '@astrojs/cloudflare';
import sitemap from '@astrojs/sitemap';
import mdx from '@astrojs/mdx';
import { notices } from './scripts/notices.mjs';

// Every page is prerendered HTML served by Workers static assets. The one on-demand route is /install (src/pages/install.ts, #41); client JS only where a page needs it.
export default defineConfig({
  site: 'https://stubstage.com',
  output: 'static',
  adapter: cloudflare({ imageService: 'passthrough' }),
  integrations: [notices(), mdx(), sitemap({ filter: (page) => !page.endsWith('/404/') && !page.endsWith('/404') })],
  // No Astro sessions: no KV binding (the site is static, no cookies).
  session: false,
  trailingSlash: 'never',
  // Code blocks are plain text: a highlighter writes inline styles.
  markdown: { syntaxHighlight: false },
  build: { format: 'file' },
  server: { host: true, port: 4322 },
});
