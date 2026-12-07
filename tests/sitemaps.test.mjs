import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Policy module + request-time Pages Functions for /sitemap-news.xml and /sitemap.xml.
// External I/O (Supabase REST) is the only thing substituted; selection, rendering,
// routing and error handling are the real code.
const load = (path) => import(new URL(path, import.meta.url));
const policy = () => load('../scripts/lib/sitemaps.mjs');
const newsRoute = async () => (await load('../functions/sitemap-news.xml.js')).onRequest;
const mainRoute = async () => (await load('../functions/sitemap.xml.js')).onRequest;

const NOW = Date.parse('2026-12-07T12:00:00Z');
const H = 3600e3;
const iso = (ms) => new Date(ms).toISOString();
const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const row = (n, over = {}) => ({
  id: uuid(n), title: `Story ${n}`, status: 'published', source_url: `https://example.gov/doc/${n}`,
  source_verified: false, published_at: iso(NOW - 2 * H), created_at: iso(NOW - 1 * H), updated_at: iso(NOW - 1 * H), ...over,
});
const urls = (xml) => [...xml.matchAll(/<url>[\s\S]*?<\/url>/g)].map((m) => m[0]);
const locs = (xml) => [...xml.matchAll(/<loc>([^<]*)<\/loc>/g)].map((m) => m[1]);
const lastmodFor = (xml, loc) => (urls(xml).find((u) => u.includes(`<loc>${loc}</loc>`)) || '').match(/<lastmod>([^<]*)<\/lastmod>/)?.[1] ?? null;
function wellFormedEnough(xml) {
  assert.match(xml, /^<\?xml version="1\.0" encoding="UTF-8"\?>\n<urlset /);
  assert.ok(xml.trimEnd().endsWith('</urlset>'));
  assert.equal(xml.match(/<url>/g)?.length ?? 0, xml.match(/<\/url>/g)?.length ?? 0);
  assert.doesNotMatch(xml, /&(?!amp;|lt;|gt;|quot;|apos;)/, 'every & must be an entity');
}

// ---------------------------------------------------------------- News sitemap policy
test('news: a story first published within the last 48 hours is included with its original publication time', async () => {
  const { selectNewsSitemapEntries } = await policy();
  const { entries } = selectNewsSitemapEntries([row(1, { published_at: '2026-12-06T09:30:00.000Z' })], NOW);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].loc, `https://immigronews.com/news/${uuid(1)}`);
  assert.equal(entries[0].publicationDate, '2026-12-06T09:30:00Z');
});

test('news: 48-hour boundary is inclusive; one millisecond older is stale', async () => {
  const { selectNewsSitemapEntries } = await policy();
  const { entries, excluded } = selectNewsSitemapEntries([
    row(1, { published_at: iso(NOW - 48 * H) }), row(2, { published_at: iso(NOW - 48 * H - 1) }),
  ], NOW);
  assert.deepEqual(entries.map((e) => e.loc), [`https://immigronews.com/news/${uuid(1)}`]);
  assert.deepEqual(excluded, [{ id: uuid(2), reason: 'older-than-48h' }]);
});

test('news: stale stories (the Nov 25 situation) are excluded and an all-stale input yields a valid empty sitemap', async () => {
  const { selectNewsSitemapEntries, renderNewsSitemap } = await policy();
  const stale = ['2026-11-25T21:48:11Z', '2026-11-25T20:38:15Z', '2026-11-25T19:24:48Z'].map((p, i) => row(i + 1, { published_at: p }));
  const { entries, excluded } = selectNewsSitemapEntries(stale, NOW);
  assert.equal(entries.length, 0);
  assert.ok(excluded.every((e) => e.reason === 'older-than-48h'));
  const xml = renderNewsSitemap(entries);
  wellFormedEnough(xml);
  assert.match(xml, /xmlns:news="http:\/\/www\.google\.com\/schemas\/sitemap-news\/0\.9"/);
  assert.equal(urls(xml).length, 0);
});

test('news: an old story edited today stays out (publication time, not updated_at, decides) while a new story is in', async () => {
  const { selectNewsSitemapEntries } = await policy();
  const edited = row(1, { published_at: '2026-08-01T10:00:00Z', created_at: '2026-08-01T10:05:00Z', updated_at: iso(NOW - 10 * 60e3) });
  const fresh = row(2, { published_at: iso(NOW - 3 * H) });
  const { entries, excluded } = selectNewsSitemapEntries([edited, fresh], NOW);
  assert.deepEqual(entries.map((e) => e.loc), [`https://immigronews.com/news/${uuid(2)}`]);
  assert.deepEqual(excluded, [{ id: uuid(1), reason: 'older-than-48h' }]);
});

test('news: null, empty and unparseable publication times are excluded, never replaced by "now"', async () => {
  const { selectNewsSitemapEntries } = await policy();
  const rows = [null, undefined, '', 'not a date'].map((p, i) => row(i + 1, { published_at: p }));
  const { entries, excluded } = selectNewsSitemapEntries(rows, NOW);
  assert.equal(entries.length, 0);
  assert.ok(excluded.every((e) => e.reason === 'missing-publication-time'), JSON.stringify(excluded));
});

test('news: future-dated publications (beyond 5 minutes of clock skew) wait until their publication time', async () => {
  const { selectNewsSitemapEntries } = await policy();
  const ok = row(1, { published_at: iso(NOW + 5 * 60e3) });
  const scheduled = row(2, { published_at: iso(NOW + 5 * 60e3 + 1), created_at: iso(NOW - 40 * H) });
  const { entries, excluded } = selectNewsSitemapEntries([ok, scheduled], NOW);
  assert.equal(entries.length, 1);
  assert.deepEqual(excluded, [{ id: uuid(2), reason: 'future-publication-time' }]);
  // ...and the same scheduled row is included once its publication time has arrived.
  assert.equal(selectNewsSitemapEntries([scheduled], NOW + 6 * 60e3).entries.length, 1);
});

test('news: unsupported rows are excluded with a reason (status, id, title, source)', async () => {
  const { selectNewsSitemapEntries } = await policy();
  const { entries, excluded } = selectNewsSitemapEntries([
    row(1, { status: 'draft' }), row(2, { id: 'not-a-uuid' }), row(3, { title: '   ' }), row(4, { title: null }),
    row(5, { source_url: null }), row(6, { source_url: 'javascript:alert(1)' }), null,
  ], NOW);
  assert.equal(entries.length, 0);
  assert.deepEqual(excluded.map((e) => e.reason), ['not-published', 'invalid-id', 'missing-title', 'missing-title', 'missing-source', 'missing-source', 'invalid-row']);
});

test('news: source verification is not required by default but can be required explicitly', async () => {
  const { selectNewsSitemapEntries } = await policy();
  const rows = [row(1, { source_verified: false }), row(2, { source_verified: true }), row(3, { source_verified: null })];
  assert.equal(selectNewsSitemapEntries(rows, NOW).entries.length, 3);
  const strict = selectNewsSitemapEntries(rows, NOW, { requireSourceVerified: true });
  assert.deepEqual(strict.entries.map((e) => e.loc), [`https://immigronews.com/news/${uuid(2)}`]);
  assert.deepEqual(strict.excluded.map((e) => e.reason), ['unverified-source', 'unverified-source']);
});

test('news: newest first, deterministic ties, capped at 1,000 URLs', async () => {
  const { selectNewsSitemapEntries, NEWS_SITEMAP_LIMIT } = await policy();
  assert.equal(NEWS_SITEMAP_LIMIT, 1000);
  const many = Array.from({ length: 1005 }, (_, i) => row(i + 1, { published_at: iso(NOW - (i % 40) * H) }));
  const { entries } = selectNewsSitemapEntries(many, NOW);
  assert.equal(entries.length, 1000);
  for (let i = 1; i < entries.length; i++) {
    const a = Date.parse(entries[i - 1].publicationDate), b = Date.parse(entries[i].publicationDate);
    assert.ok(a > b || (a === b && entries[i - 1].loc < entries[i].loc));
  }
});

test('news: XML escapes titles and strips characters that are illegal in XML 1.0', async () => {
  const { selectNewsSitemapEntries, renderNewsSitemap, xmlEscape } = await policy();
  assert.equal(xmlEscape(`A & B <c> "d" 'e'`), 'A &amp; B &lt;c&gt; &quot;d&quot; &apos;e&apos;');
  assert.equal(xmlEscape('bell\u0007 and \uFFFE gone; tab\tkept'), 'bell and  gone; tab\tkept');
  const { entries } = selectNewsSitemapEntries([row(1, { title: `USCIS & DHS: "<Fees>" rise \u0001 'now'` })], NOW);
  const xml = renderNewsSitemap(entries);
  wellFormedEnough(xml);
  assert.ok(xml.includes('<news:title>USCIS &amp; DHS: &quot;&lt;Fees&gt;&quot; rise  &apos;now&apos;</news:title>'), xml);
  assert.ok(xml.includes('<news:name>ImmigroNews</news:name>') && xml.includes('<news:language>en</news:language>'));
});

// ---------------------------------------------------------------- Main sitemap lastmod policy
test('main: lastmod is the last real content write (valid updated_at, else published_at)', async () => {
  const { contentLastModified } = await policy();
  assert.equal(contentLastModified({ published_at: '2026-08-01T10:00:00Z', updated_at: '2026-12-01T10:03:00.123Z' }, NOW), '2026-12-01T10:03:00Z');
  assert.equal(contentLastModified({ published_at: '2026-08-01T10:00:00Z', updated_at: null }, NOW), '2026-08-01T10:00:00Z');
  // Federal Register style: written 40h before its official publication time. lastmod is the write,
  // and must not jump when the clock passes published_at (no content changed then).
  const fr = { published_at: '2026-12-07T05:00:00Z', updated_at: '2026-12-05T13:00:00Z' };
  assert.equal(contentLastModified(fr, NOW), '2026-12-05T13:00:00Z');
  assert.equal(contentLastModified(fr, Date.parse('2026-12-06T00:00:00Z')), '2026-12-05T13:00:00Z');
});

test('main: future and unparseable timestamps never become lastmod; with none left, lastmod is omitted', async () => {
  const { contentLastModified } = await policy();
  assert.equal(contentLastModified({ published_at: '2026-12-01T00:00:00Z', updated_at: iso(NOW + 24 * H) }, NOW), '2026-12-01T00:00:00Z');
  assert.equal(contentLastModified({ published_at: iso(NOW + 24 * H), updated_at: '2026-12-05T13:00:00Z' }, NOW), '2026-12-05T13:00:00Z');
  assert.equal(contentLastModified({ published_at: null, updated_at: 'garbage' }, NOW), null);
  assert.equal(contentLastModified({}, NOW), null);
});

test('main: static pages carry no build-time lastmod; news/blog rows carry content lastmod; unsupported rows are dropped', async () => {
  const { buildMainSitemapEntries, renderUrlset } = await policy();
  const entries = buildMainSitemapEntries({
    nowMs: NOW,
    blogRows: [{ slug: 'boundless-vs-immigronews', status: 'published', published_at: '2026-09-01T00:00:00Z', updated_at: '2026-11-24T10:04:45Z' },
      { slug: '', status: 'published', published_at: '2026-09-01T00:00:00Z' }, { slug: 'draft-post', status: 'draft' }],
    newsRows: [row(1, { published_at: '2026-08-01T10:00:00Z', updated_at: '2026-12-01T10:03:00Z' }),
      row(2, { published_at: null, updated_at: null }), row(3, { source_url: null }), row(4, { id: 'nope' })],
  });
  const xml = renderUrlset(entries);
  wellFormedEnough(xml);
  assert.ok(locs(xml).includes('https://immigronews.com/'));
  assert.ok(locs(xml).includes('https://immigronews.com/news'));
  assert.equal(lastmodFor(xml, 'https://immigronews.com/'), null, 'static pages must not claim the build date');
  assert.equal(lastmodFor(xml, 'https://immigronews.com/news'), null);
  assert.equal(lastmodFor(xml, 'https://immigronews.com/blog/boundless-vs-immigronews'), '2026-11-24T10:04:45Z');
  assert.equal(lastmodFor(xml, `https://immigronews.com/news/${uuid(1)}`), '2026-12-01T10:03:00Z');
  assert.ok(locs(xml).includes(`https://immigronews.com/news/${uuid(2)}`), 'a page without timestamps is still listed, just without lastmod');
  assert.equal(lastmodFor(xml, `https://immigronews.com/news/${uuid(2)}`), null);
  assert.ok(!locs(xml).includes(`https://immigronews.com/news/${uuid(3)}`), 'news without a source stays out (existing rule)');
  assert.ok(!locs(xml).some((l) => l.endsWith('/news/nope') || l.endsWith('/blog/') || l.endsWith('/draft-post')));
  assert.ok(!xml.includes(new Date(NOW).toISOString().slice(0, 10)), 'no generation-date stamp anywhere');
});

test('main: slugs are URL-encoded and XML-escaped', async () => {
  const { buildMainSitemapEntries, renderUrlset } = await policy();
  const xml = renderUrlset(buildMainSitemapEntries({ nowMs: NOW, newsRows: [], blogRows: [{ slug: 'a&b <c>', status: 'published', published_at: '2026-09-01T00:00:00Z' }] }));
  wellFormedEnough(xml);
  assert.ok(locs(xml).includes('https://immigronews.com/blog/a%26b%20%3Cc%3E'));
});

// ---------------------------------------------------------------- Request-time Pages Functions
function ctx({ path, rows = {}, status = 200, throws = false, method = 'GET', host = 'immigronews.com', body } = {}) {
  const calls = [];
  return {
    request: new Request(`https://${host}${path}`, { method }), params: {}, env: {},
    next: async () => { calls.push('next'); return new Response('STALE STATIC FILE'); },
    fetch: async (url, options) => {
      calls.push([String(url), options]);
      if (throws) throw new Error('network unavailable');
      if (body !== undefined) return new Response(body, { status });
      const table = new URL(url).pathname.split('/').pop();
      return Response.json(rows[table] ?? [], { status });
    },
    calls,
  };
}
const realNow = Date.now;
const atNow = async (fn) => { Date.now = () => NOW; try { return await fn(); } finally { Date.now = realNow; } };

test('GET /sitemap-news.xml is computed at request time from the database, never the build snapshot', async () => {
  const onRequest = await newsRoute();
  const c = ctx({ path: '/sitemap-news.xml', rows: { immigration_news: [row(1, { published_at: iso(NOW - 5 * H) }), row(2, { published_at: '2026-11-25T21:48:11Z' })] } });
  const res = await atNow(() => onRequest(c));
  const xml = await res.text();
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /^application\/xml; charset=utf-8$/);
  assert.equal(res.headers.get('x-immigronews-render'), 'runtime-sitemap-news-v1');
  assert.match(res.headers.get('cache-control'), /max-age=300/);
  assert.ok(!c.calls.includes('next'), 'must not fall through to the static file');
  wellFormedEnough(xml);
  assert.deepEqual(locs(xml), [`https://immigronews.com/news/${uuid(1)}`]);
  const [url, options] = c.calls.find(Array.isArray);
  const q = new URL(url).searchParams;
  assert.equal(new URL(url).pathname, '/rest/v1/immigration_news');
  assert.equal(q.get('status'), 'eq.published');
  assert.equal(q.get('published_at'), `gte.${iso(NOW - 48 * H)}`);
  assert.equal(q.get('order'), 'published_at.desc');
  assert.ok(q.get('select').split(',').includes('published_at'));
  assert.ok(options.signal, 'upstream call must have a timeout');
  assert.ok(options.headers.apikey);
});

test('GET /sitemap-news.xml with nothing new in 48h is a valid empty sitemap (200), not an error', async () => {
  const onRequest = await newsRoute();
  const res = await atNow(() => onRequest(ctx({ path: '/sitemap-news.xml', rows: { immigration_news: [] } })));
  assert.equal(res.status, 200);
  const xml = await res.text(); wellFormedEnough(xml); assert.equal(urls(xml).length, 0);
});

test('GET /sitemap.xml lists current rows with content lastmod and no build-date stamps', async () => {
  const onRequest = await mainRoute();
  const c = ctx({ path: '/sitemap.xml', rows: {
    immigration_news: [row(1, { published_at: '2026-08-01T10:00:00Z', updated_at: '2026-12-06T09:00:00Z' }), row(9, { published_at: iso(NOW - H), updated_at: iso(NOW - H) })],
    blog_articles: [{ slug: 'five-sources', status: 'published', published_at: '2026-09-01T00:00:00Z', updated_at: '2026-11-23T10:03:44Z' }],
  } });
  const res = await atNow(() => onRequest(c));
  const xml = await res.text();
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-immigronews-render'), 'runtime-sitemap-v1');
  assert.match(res.headers.get('content-type'), /^application\/xml; charset=utf-8$/);
  wellFormedEnough(xml);
  assert.equal(lastmodFor(xml, `https://immigronews.com/news/${uuid(1)}`), '2026-12-06T09:00:00Z', 'DB edit after the last build is visible');
  assert.ok(locs(xml).includes(`https://immigronews.com/news/${uuid(9)}`), 'row published after the last build is listed');
  assert.equal(lastmodFor(xml, 'https://immigronews.com/blog/five-sources'), '2026-11-23T10:03:44Z');
  assert.equal(lastmodFor(xml, 'https://immigronews.com/'), null);
  const tables = c.calls.filter(Array.isArray).map(([u]) => new URL(u));
  const news = tables.find((u) => u.pathname.endsWith('/immigration_news')).searchParams;
  assert.equal(news.get('status'), 'eq.published'); assert.equal(news.get('source_url'), 'not.is.null');
  assert.equal(tables.find((u) => u.pathname.endsWith('/blog_articles')).searchParams.get('status'), 'eq.published');
  assert.ok(!c.calls.includes('next'));
});

test('GET /sitemap.xml pages past the 1,000-row API cap, de-duplicates, and never serves a partial list', async () => {
  const onRequest = await mainRoute();
  const all = Array.from({ length: 2500 }, (_, i) => row(i + 1, { published_at: iso(NOW - (i + 1) * 60e3), updated_at: null }));
  const pages = [];
  const paged = (failOnOffset) => ({
    request: new Request('https://immigronews.com/sitemap.xml'), params: {}, env: {}, next: async () => new Response('STALE'),
    fetch: async (url) => {
      const u = new URL(url); const offset = Number(u.searchParams.get('offset') || 0); const limit = Number(u.searchParams.get('limit'));
      if (u.pathname.endsWith('/blog_articles')) return Response.json([]);
      pages.push([offset, limit, u.searchParams.get('order')]);
      if (offset === failOnOffset) return new Response('boom', { status: 500 });
      // Simulate a row inserted at the head between page requests: offsets shift by one.
      const shift = offset >= 1000 ? 1 : 0;
      return Response.json(all.slice(Math.max(0, offset - shift), offset - shift + limit));
    },
  });
  const ok = await atNow(() => onRequest(paged(-1)));
  const xml = await ok.text();
  assert.equal(ok.status, 200);
  const newsLocs = locs(xml).filter((l) => l.includes('/news/'));
  assert.equal(newsLocs.length, 2500, 'every published row, not just the first 1,000');
  assert.equal(new Set(newsLocs).size, 2500, 'page-boundary overlap must not duplicate URLs');
  assert.ok(pages.every(([, limit, order]) => limit === 1000 && order === 'published_at.desc,id.desc'), JSON.stringify(pages.slice(0, 3)));
  const failed = await atNow(() => onRequest(paged(1000)));
  assert.equal(failed.status, 503, 'a failed later page must not produce a truncated 200 sitemap');
});

test('upstream failures return retryable 503 no-store for both sitemaps, never a stale or partial 200', async () => {
  for (const route of [newsRoute, mainRoute]) {
    const onRequest = await route();
    const path = route === newsRoute ? '/sitemap-news.xml' : '/sitemap.xml';
    for (const opts of [{ status: 500 }, { throws: true }, { body: 'not json' }, { body: '{"not":"an array"}' }]) {
      const c = ctx({ path, ...opts });
      const res = await atNow(() => onRequest(c));
      assert.equal(res.status, 503, `${path} ${JSON.stringify(opts)}`);
      assert.equal(res.headers.get('cache-control'), 'no-store');
      assert.equal(res.headers.get('retry-after'), '60');
      assert.ok(!c.calls.includes('next'));
    }
  }
});

test('HEAD has headers and no body; other methods are 405; www redirects to the apex host', async () => {
  for (const [route, path] of [[newsRoute, '/sitemap-news.xml'], [mainRoute, '/sitemap.xml']]) {
    const onRequest = await route();
    const head = await atNow(() => onRequest(ctx({ path, method: 'HEAD' })));
    assert.equal(head.status, 200); assert.equal(await head.text(), '');
    assert.match(head.headers.get('content-type'), /application\/xml/);
    const post = await atNow(() => onRequest(ctx({ path, method: 'POST' })));
    assert.equal(post.status, 405); assert.equal(post.headers.get('allow'), 'GET, HEAD');
    const www = ctx({ path, host: 'www.immigronews.com' });
    const redirect = await atNow(() => onRequest(www));
    assert.equal(redirect.status, 301); assert.equal(redirect.headers.get('location'), `https://immigronews.com${path}`);
    assert.equal(www.calls.length, 0, 'redirect happens before any database call');
    // Parity with public/_redirects (which Pages does not apply to Function routes): always https apex.
    const plain = { ...www, request: new Request(`http://www.immigronews.com${path}?x=1`) };
    assert.equal((await onRequest(plain)).headers.get('location'), `https://immigronews.com${path}?x=1`);
  }
});

// ---------------------------------------------------------------- Wiring
test('Pages routes the two sitemap paths to Functions (and nothing else new)', () => {
  const routes = JSON.parse(readFileSync(new URL('../public/_routes.json', import.meta.url)));
  assert.deepEqual(routes, { version: 1, include: ['/news/*', '/sitemap.xml', '/sitemap-news.xml'], exclude: [] });
});

test('build-time generators use the same policy (no build-date lastmod, no ad-hoc 48h filter)', () => {
  const sitemap = readFileSync(new URL('../scripts/generate-sitemap.mjs', import.meta.url), 'utf8');
  const feeds = readFileSync(new URL('../scripts/generate-feeds.mjs', import.meta.url), 'utf8');
  assert.match(sitemap, /from '\.\/lib\/sitemaps\.mjs'/);
  assert.ok(!sitemap.includes('<lastmod>${today}</lastmod>'), 'static pages must not get the build date');
  assert.match(feeds, /selectNewsSitemapEntries/);
  assert.ok(!feeds.includes('twoDaysAgo'), 'one 48h rule, in the shared policy');
});

test('the policy module stays runtime-neutral so Pages can bundle it (no Node built-ins)', () => {
  const source = readFileSync(new URL('../scripts/lib/sitemaps.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /from ['"]node:|require\(/);
});
