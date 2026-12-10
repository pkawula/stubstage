import { defineCollection } from 'astro:content';
import { glob } from 'astro/loaders';
import { z } from 'astro/zod';
import { compareSchema } from './lib/compare';

export const collections = {
  // Docs pages (gh-39a): one MDX file per menu entry; `title` is the menu label and the h1.
  docs: defineCollection({
    loader: glob({ pattern: '*.mdx', base: './src/content/docs' }),
    schema: z.object({ title: z.string(), description: z.string(), order: z.number() }),
  }),
  // Comparison pages (gh-40a): one YAML file per competitor; every competitor cell carries its source and check date.
  compare: defineCollection({ loader: glob({ pattern: '*.yaml', base: './src/content/compare' }), schema: compareSchema }),
};
