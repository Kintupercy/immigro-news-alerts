#!/usr/bin/env node
// generate-sitemap.mjs — Writes public/sitemap.xml before `vite build` so it
// ends up in dist/. Production serves /sitemap.xml from the request-time Pages
// Function functions/sitemap.xml.js (routed in public/_routes.json); this static
// file is only a build-time snapshot. Both use scripts/lib/sitemaps.mjs, so lastmod
// is the row's real content time (never the build date). Run via the `build` script.

import { writeFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClient } from '@supabase/supabase-js';
import { STATIC_PAGES, buildMainSitemapEntries, renderUrlset } from './lib/sitemaps.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PUBLIC = join(__dirname, '..', 'public');

const SUPABASE_URL =
  process.env.VITE_SUPABASE_URL ||
  process.env.SUPABASE_URL ||
  'https://xybpgorbkiaitimxiqej.supabase.co';

const SUPABASE_ANON_KEY =
  process.env.VITE_SUPABASE_ANON_KEY ||
  process.env.SUPABASE_ANON_KEY ||
  'sb_publishable_Wn6QDYJFnIMuhOSHsRjUlA_WpFVy3-v';

async function fetchNewsPosts() {
  try {
    const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { persistSession: false } });
    const { data, error } = await supabase
      .from('immigration_news')
      .select('id, status, source_url, updated_at, published_at')
      .eq('status', 'published')
      .not('source_url', 'is', null)
      .order('published_at', { ascending: false })
      .limit(1000);
    if (error) {
      console.warn(`[sitemap] Could not fetch immigration_news: ${error.message}`);
      return [];
    }
    console.log(`[sitemap] Found ${(data || []).length} published news post(s).`);
    return data || [];
  } catch (err) {
    console.warn(`[sitemap] Immigration news fetch error: ${err?.message || err}`);
    return [];
  }
}

async function fetchBlogPosts() {
  try {
    const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: { persistSession: false },
    });
    const { data, error } = await supabase
      .from('blog_articles')
      .select('slug, status, updated_at, published_at')
      .eq('status', 'published')
      .order('published_at', { ascending: false })
      .limit(500);
    if (error) {
      console.warn(`[sitemap] Could not fetch blog_articles: ${error.message}`);
      return [];
    }
    const posts = (data || []).filter(r => typeof r?.slug === 'string' && r.slug.length > 0);
    console.log(`[sitemap] Found ${posts.length} published blog post(s).`);
    return posts;
  } catch (err) {
    console.warn(`[sitemap] Supabase fetch error: ${err?.message || err}`);
    return [];
  }
}

async function main() {
  const [newsPosts, blogPosts] = await Promise.all([fetchNewsPosts(), fetchBlogPosts()]);
  const entries = buildMainSitemapEntries({ newsRows: newsPosts, blogRows: blogPosts, nowMs: Date.now() });

  await writeFile(join(PUBLIC, 'sitemap.xml'), renderUrlset(entries), 'utf8');
  console.log(
    `[sitemap] Written public/sitemap.xml — ${STATIC_PAGES.length} static + ${entries.length - STATIC_PAGES.length} news/blog routes ` +
    `(${entries.filter((e) => e.lastmod).length} with content lastmod; static pages carry none).`
  );
}

main().catch(err => {
  console.error('[sitemap] Fatal error:', err?.message || err);
  process.exit(1);
});
