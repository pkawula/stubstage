// The only part of the Workers runtime the website uses: the bindings of wrangler.jsonc (typed in src/lib/install.ts).
declare module 'cloudflare:workers' {
  export const env: Record<string, unknown>;
}
