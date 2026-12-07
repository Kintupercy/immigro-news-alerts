// Cloudflare Pages Function: /sitemap.xml, computed per request so newly published
// rows and DB edits appear without a rebuild, with lastmod taken from real content
// timestamps (scripts/lib/sitemaps.mjs). Takes priority over the build-time
// dist/sitemap.xml (see public/_routes.json). Both queries must succeed; a partial or
// stale sitemap is never served (retryable 503 instead).
import { buildMainSitemapEntries, fetchAllPublicRows, preflight, renderUrlset, sitemapResponse, sitemapUnavailable } from '../scripts/lib/sitemaps.mjs';

export async function onRequest(context) {
  const { request, env } = context;
  const early = preflight(request);
  if (early) return early;
  const now = Date.now();
  try {
    const fetchImpl = context.fetch || fetch;
    const [newsRows, blogRows] = await Promise.all([
      fetchAllPublicRows(fetchImpl, env, 'immigration_news', {
        select: 'id,status,source_url,published_at,updated_at', status: 'eq.published', source_url: 'not.is.null', order: 'published_at.desc,id.desc',
      }),
      fetchAllPublicRows(fetchImpl, env, 'blog_articles', {
        select: 'slug,status,published_at,updated_at', status: 'eq.published', order: 'published_at.desc,slug.asc',
      }),
    ]);
    return sitemapResponse(request, renderUrlset(buildMainSitemapEntries({ newsRows, blogRows, nowMs: now })), 'runtime-sitemap-v1', 'public, max-age=900');
  } catch {
    return sitemapUnavailable(request);
  }
}
