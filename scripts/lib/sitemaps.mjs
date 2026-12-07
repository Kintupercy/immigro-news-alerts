// Shared sitemap policy for ImmigroNews.
//
// Used by the request-time Cloudflare Pages Functions (functions/sitemap.xml.js,
// functions/sitemap-news.xml.js), which serve production, and by the build-time
// generators (scripts/generate-sitemap.mjs, scripts/generate-feeds.mjs), whose
// static files are only a snapshot/fallback. One rule set, tested in
// tests/sitemaps.test.mjs. Runtime-neutral: no Node built-ins, so Pages can bundle it.
//
// News sitemap: only articles whose ORIGINAL publication time (published_at, written
// once at insert by the fetchers and never by the editorial refresh scripts) falls in
// the last 48 hours. Edits (updated_at) never make an old article "new". Rows that
// cannot be served or verified as published articles are excluded with a reason. An
// empty sitemap is valid.
//
// Main sitemap lastmod: the last real write to the row (updated_at, set at insert and by
// the deliberate editorial refresh scripts; else published_at), never a future or
// unparseable value and never the build/request time. Static pages have no verifiable
// content date, so they carry no lastmod rather than the build date.

export const SITE_URL = 'https://immigronews.com';
export const PUBLICATION_NAME = 'ImmigroNews';
export const NEWS_WINDOW_MS = 48 * 60 * 60 * 1000;
export const CLOCK_SKEW_MS = 5 * 60 * 1000;
export const NEWS_SITEMAP_LIMIT = 1000;

// Same public, RLS-restricted defaults as functions/news/[id].js and the build scripts.
export const DEFAULT_SUPABASE_URL = 'https://xybpgorbkiaitimxiqej.supabase.co';
export const DEFAULT_SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_Wn6QDYJFnIMuhOSHsRjUlA_WpFVy3-v';

export const STATIC_PAGES = [
  { loc: '/',           priority: '1.0', changefreq: 'daily'   },
  { loc: '/news',       priority: '0.9', changefreq: 'hourly'  },
  { loc: '/blog',       priority: '0.8', changefreq: 'daily'   },
  { loc: '/faq',        priority: '0.7', changefreq: 'monthly' },
  { loc: '/signup',     priority: '0.6', changefreq: 'monthly' },
  { loc: '/resources',  priority: '0.5', changefreq: 'monthly' },
  { loc: '/about',      priority: '0.5', changefreq: 'monthly' },
  { loc: '/contact',    priority: '0.4', changefreq: 'monthly' },
  { loc: '/privacy',    priority: '0.3', changefreq: 'yearly'  },
  { loc: '/terms',      priority: '0.3', changefreq: 'yearly'  },
  { loc: '/disclaimer', priority: '0.3', changefreq: 'yearly'  },
];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Characters outside the XML 1.0 Char production (control chars, U+FFFE/U+FFFF, lone surrogates).
const ILLEGAL_XML = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
const ENTITIES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' };

export function xmlEscape(value) {
  return String(value ?? '').replace(ILLEGAL_XML, '').replace(/[&<>"']/g, (c) => ENTITIES[c]);
}

export function parseTimestamp(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

const toW3c = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

function isHttpUrl(value) {
  if (typeof value !== 'string') return false;
  try {
    const { protocol } = new URL(value);
    return protocol === 'https:' || protocol === 'http:';
  } catch {
    return false;
  }
}

// Returns 'ok' or the exclusion reason.
export function newsSitemapDecision(row, nowMs, { requireSourceVerified = false } = {}) {
  if (!row || typeof row !== 'object') return 'invalid-row';
  if (row.status !== 'published') return 'not-published';
  if (typeof row.id !== 'string' || !UUID.test(row.id)) return 'invalid-id';
  if (typeof row.title !== 'string' || !row.title.trim()) return 'missing-title';
  if (!isHttpUrl(row.source_url)) return 'missing-source';
  if (requireSourceVerified && row.source_verified !== true) return 'unverified-source';
  const published = parseTimestamp(row.published_at);
  if (published === null) return 'missing-publication-time';
  if (published > nowMs + CLOCK_SKEW_MS) return 'future-publication-time';
  if (published < nowMs - NEWS_WINDOW_MS) return 'older-than-48h';
  return 'ok';
}

export function selectNewsSitemapEntries(rows, nowMs, options = {}) {
  const included = [];
  const excluded = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    const reason = newsSitemapDecision(row, nowMs, options);
    if (reason !== 'ok') {
      excluded.push({ id: row && typeof row === 'object' ? row.id ?? null : null, reason });
      continue;
    }
    const seconds = Math.floor(parseTimestamp(row.published_at) / 1000);
    included.push({ seconds, entry: { loc: `${SITE_URL}/news/${row.id}`, publicationDate: toW3c(seconds * 1000), title: row.title.trim() } });
  }
  included.sort((a, b) => b.seconds - a.seconds || (a.entry.loc < b.entry.loc ? -1 : a.entry.loc > b.entry.loc ? 1 : 0));
  return { entries: included.slice(0, NEWS_SITEMAP_LIMIT).map((i) => i.entry), excluded };
}

export function renderNewsSitemap(entries) {
  const urls = entries.map((e) => `  <url>
    <loc>${xmlEscape(e.loc)}</loc>
    <news:news>
      <news:publication>
        <news:name>${xmlEscape(PUBLICATION_NAME)}</news:name>
        <news:language>en</news:language>
      </news:publication>
      <news:publication_date>${xmlEscape(e.publicationDate)}</news:publication_date>
      <news:title>${xmlEscape(e.title)}</news:title>
    </news:news>
  </url>
`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"
        xmlns:news="http://www.google.com/schemas/sitemap-news/0.9">
${urls}</urlset>
`;
}

// The last real write to the page content: updated_at (set at insert and by deliberate
// editorial refreshes; no automatic trigger in the tracked migrations), else published_at.
// Future/unparseable values are ignored, so lastmod never moves without a write.
export function contentLastModified(row, nowMs) {
  const latestAllowed = nowMs + CLOCK_SKEW_MS;
  for (const value of [row?.updated_at, row?.published_at]) {
    const t = parseTimestamp(value);
    if (t !== null && t <= latestAllowed) return toW3c(t);
  }
  return null;
}

export function buildMainSitemapEntries({ newsRows = [], blogRows = [], nowMs }) {
  const entries = STATIC_PAGES.map((p) => ({ loc: `${SITE_URL}${p.loc}`, lastmod: null, changefreq: p.changefreq, priority: p.priority }));
  const seen = new Set(entries.map((e) => e.loc));
  const add = (entry) => { if (!seen.has(entry.loc)) { seen.add(entry.loc); entries.push(entry); } };
  for (const r of Array.isArray(blogRows) ? blogRows : []) {
    if (!r || r.status !== 'published' || typeof r.slug !== 'string' || !r.slug.trim()) continue;
    add({ loc: `${SITE_URL}/blog/${encodeURIComponent(r.slug)}`, lastmod: contentLastModified(r, nowMs), changefreq: 'weekly', priority: '0.7' });
  }
  for (const r of Array.isArray(newsRows) ? newsRows : []) {
    if (!r || r.status !== 'published' || typeof r.id !== 'string' || !UUID.test(r.id) || !isHttpUrl(r.source_url)) continue;
    add({ loc: `${SITE_URL}/news/${r.id}`, lastmod: contentLastModified(r, nowMs), changefreq: 'daily', priority: '0.8' });
  }
  return entries;
}

export function renderUrlset(entries) {
  const urls = entries.map((e) => [
    '  <url>',
    `    <loc>${xmlEscape(e.loc)}</loc>`,
    ...(e.lastmod ? [`    <lastmod>${xmlEscape(e.lastmod)}</lastmod>`] : []),
    ...(e.changefreq ? [`    <changefreq>${xmlEscape(e.changefreq)}</changefreq>`] : []),
    ...(e.priority ? [`    <priority>${xmlEscape(e.priority)}</priority>`] : []),
    '  </url>',
    '',
  ].join('\n')).join('');
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"
        xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
        xsi:schemaLocation="http://www.sitemaps.org/schemas/sitemap/0.9
        http://www.sitemaps.org/schemas/sitemap/0.9/sitemap.xsd">
${urls}</urlset>
`;
}

// ---------------------------------------------------------------- request-time helpers

export async function fetchPublicRows(fetchImpl, env, table, params, timeoutMs = 8000) {
  const base = env?.VITE_SUPABASE_URL || env?.SUPABASE_URL || DEFAULT_SUPABASE_URL;
  const key = env?.VITE_SUPABASE_ANON_KEY || env?.SUPABASE_ANON_KEY || DEFAULT_SUPABASE_PUBLISHABLE_KEY;
  const url = new URL(`/rest/v1/${table}`, base);
  url.search = new URLSearchParams(params).toString();
  const response = await fetchImpl(url, { headers: { apikey: key, Accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) throw new Error(`${table}: HTTP ${response.status}`);
  const rows = await response.json();
  if (!Array.isArray(rows)) throw new Error(`${table}: unexpected payload`);
  return rows;
}

// Supabase/PostgREST returns at most 1,000 rows per request. Page in a deterministic
// order; any failed page fails the whole read so callers serve 503, never a partial list.
// maxRows stays under the 50,000-URL sitemap limit (beyond that, split into a sitemap index).
export async function fetchAllPublicRows(fetchImpl, env, table, params, { pageSize = 1000, maxRows = 45000 } = {}) {
  const rows = [];
  for (let offset = 0; offset < maxRows; offset += pageSize) {
    const page = await fetchPublicRows(fetchImpl, env, table, { ...params, limit: String(pageSize), offset: String(offset) });
    rows.push(...page);
    if (page.length < pageSize) break;
  }
  return rows;
}

// 405 for non-GET/HEAD, 301 www -> apex (Pages _redirects do not apply to Function routes).
export function preflight(request) {
  if (!['GET', 'HEAD'].includes(request.method)) {
    return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET, HEAD', 'Cache-Control': 'no-store', 'Content-Type': 'text/plain; charset=utf-8' } });
  }
  const url = new URL(request.url);
  if (url.hostname === 'www.immigronews.com') {
    url.protocol = 'https:';
    url.hostname = 'immigronews.com';
    return Response.redirect(url.href, 301);
  }
  return null;
}

export function sitemapResponse(request, xml, renderTag, cacheControl) {
  return new Response(request.method === 'HEAD' ? null : xml, {
    status: 200,
    headers: { 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': cacheControl, 'X-Immigronews-Render': renderTag, 'X-Content-Type-Options': 'nosniff' },
  });
}

// Never fall back to the build-time snapshot: a stale file is exactly the defect this fixes.
export function sitemapUnavailable(request) {
  return new Response(request.method === 'HEAD' ? null : 'Sitemap temporarily unavailable', {
    status: 503,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'Retry-After': '60', 'X-Robots-Tag': 'noindex', 'X-Content-Type-Options': 'nosniff' },
  });
}
