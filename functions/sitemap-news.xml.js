// Cloudflare Pages Function: /sitemap-news.xml, computed per request so it always
// reflects the last 48 hours of original publication times. Takes priority over the
// build-time dist/sitemap-news.xml (see public/_routes.json). Never serves that stale
// snapshot on error: upstream failure is a retryable 503.
import { NEWS_WINDOW_MS, fetchPublicRows, preflight, renderNewsSitemap, selectNewsSitemapEntries, sitemapResponse, sitemapUnavailable } from '../scripts/lib/sitemaps.mjs';

export async function onRequest(context) {
  const { request, env } = context;
  const early = preflight(request);
  if (early) return early;
  const now = Date.now();
  try {
    const rows = await fetchPublicRows(context.fetch || fetch, env, 'immigration_news', {
      select: 'id,title,status,source_url,source_verified,published_at',
      status: 'eq.published',
      published_at: `gte.${new Date(now - NEWS_WINDOW_MS).toISOString()}`,
      order: 'published_at.desc',
      limit: '1000',
    });
    const { entries } = selectNewsSitemapEntries(rows, now);
    return sitemapResponse(request, renderNewsSitemap(entries), 'runtime-sitemap-news-v1', 'public, max-age=300');
  } catch {
    return sitemapUnavailable(request);
  }
}
