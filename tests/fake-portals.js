// Small fake news sites on localhost for the self-test. All content is invented test data.
'use strict';
const http = require('http');

const NOW = new Date();
const T = (h) => new Date(NOW.getTime() - h * 3600e3).toISOString();

const NEWS = {
  code: 'TEST-01', title: 'Test: 300-bed hospital at Testpur', issuedAt: T(6), url: '',
  headline: 'मुख्यमंत्री ने टेस्टपुर में 300 बिस्तर अस्पताल का किया भूमिपूजन',
  text: 'मुख्यमंत्री ने टेस्टपुर में 45 करोड़ की लागत से बनने वाले 300 बिस्तर अस्पताल का भूमिपूजन किया। कार्यक्रम में स्वास्थ्य मंत्री नमूना वर्मा उपस्थित थे। नया ब्लड बैंक भी शुरू होगा। '.repeat(3),
  facts: [
    { label: 'Testpur', must: true, aliases: ['टेस्टपुर', 'Testpur'] },
    { label: '300-bed', must: true, aliases: ['300 बिस्तर', '300 bed'] },
    { label: 'Rs 45 crore', must: false, aliases: ['45 करोड़', '45 crore'] },
    { label: 'Minister Verma', must: false, aliases: ['नमूना वर्मा', 'Namuna Verma'] },
    { label: 'Blood bank', must: false, aliases: ['ब्लड बैंक', 'blood bank'] },
  ],
};

const page = (t, h, body, aside = 'nothing') => `<html><head><meta property="article:published_time" content="${t}"></head><body><header>Fake Portal</header>
<article><h1>${h}</h1>${body}</article><aside><p>Related: ${aside}</p></aside></body></html>`;
const FILLER = `<p>${'This paragraph is about something else entirely and carries no facts of the tracked news item. '.repeat(2)}</p>`;
const ARTICLES = {
  '/chhattisgarh/full-story.html': [T(4), 'CM lays foundation of 300-bed hospital at Testpur',
    '<p>The Chief Minister on Monday laid the foundation of a 300-bed hospital at Testpur, to be built for Rs 45 crore.</p><p>Health Minister Namuna Verma was present; a new blood bank will also come up on the campus.</p>'],
  '/chhattisgarh/morning-roundup.html': [T(5), 'Morning news: ten things to know today',
    FILLER.repeat(9) + '<p>टेस्टपुर में 45 करोड़ से 300 बिस्तर अस्पताल बनेगा, मुख्यमंत्री आज करेंगे भूमिपूजन, स्वास्थ्य मंत्री नमूना वर्मा रहेंगे मौजूद।</p>'],
  '/chhattisgarh/sidebar-noise.html': [T(3), 'Road accident on the state highway', FILLER.repeat(4), 'CM lays foundation of 300-bed hospital at Testpur for Rs 45 crore'],
  '/chhattisgarh/stray-mention.html': [T(3), 'Weekly health department digest',
    FILLER.repeat(12) + '<p>Also this week: the blood bank roster for Testpur was revised by the department office.</p>'],
  '/chhattisgarh/unrelated.html': [T(2), 'Paddy procurement picks up pace in the district', FILLER.repeat(5)],
  '/national/old-story.html': [T(24 * 40), 'Old: 300-bed hospital at Testpur proposed', '<p>A 300-bed hospital at Testpur for Rs 45 crore was proposed last month.</p>'],
};
const WP_POSTS = [
  { path: '/wp/full-hindi/', h: 4, title: 'टेस्टपुर को 300 बिस्तर अस्पताल की सौगात',
    html: '<p>मुख्यमंत्री ने टेस्टपुर में 45 करोड़ की लागत से बनने वाले 300 बिस्तर अस्पताल का भूमिपूजन किया।</p><p>स्वास्थ्य मंत्री नमूना वर्मा ने बताया कि परिसर में नया ब्लड बैंक भी शुरू होगा।</p>' },
  { path: '/wp/other/', h: 2, title: 'जिले में धान खरीदी ने पकड़ी रफ्तार', html: `<p>${'धान खरीदी जारी है। '.repeat(20)}</p>` },
];

// kind: 'sitemap' | 'wordpress' | 'html';  blocked: 403 unless the request comes from a browser;  only: serve just these article paths
function serve({ kind = 'sitemap', blocked = false, only = null } = {}) {
  const arts = Object.fromEntries(Object.entries(ARTICLES).filter(([p]) => !only || only.includes(p)));
  const hits = { count: 0 };
  const server = http.createServer((req, res) => {
    hits.count++;
    const u = new URL(req.url, 'http://x');
    const base = `http://${req.headers.host}`;
    const send = (body, type = 'text/html; charset=utf-8', code = 200) => { res.writeHead(code, { 'Content-Type': type }); res.end(body); };
    if (blocked && !req.headers['sec-fetch-site']) return send('Access Denied', 'text/plain', 403);
    if (kind === 'html') { // a plain site: no feed, no sitemap, no WordPress API. A home page, a state menu and a search box
      const map = Object.fromEntries(Object.entries(arts).map(([p, v]) => ['/news/' + p.split('/').pop(), v]));
      // Some portals write Hindi letters such as ढ़ and ड़ as ONE character (U+095D, U+095C), others as a letter plus a nukta mark.
      const CG = String.fromCodePoint(0x091B, 0x0924, 0x094D, 0x0924, 0x0940, 0x0938, 0x0917, 0x095D);   // छत्तीसगढ़
      const CRORE = String.fromCodePoint(0x0915, 0x0930, 0x094B, 0x095C);                               // करोड़
      // a story that has already scrolled off the home page: reachable only through the menu page and the search box
      const BURIED = '/news/buried-story.html';
      const buried = [T(3), `${CG} के टेस्टपुर में 300 बिस्तर अस्पताल, 45 ${CRORE} की लागत`, `<p>टेस्टपुर में 300 बिस्तर अस्पताल बनेगा, इस पर 45 ${CRORE} खर्च होंगे। यह खबर अब होम पेज से हट चुकी है।</p>`];
      const link = (p, h) => `<a href="${p}">${h}</a>`;
      const fillers = Array.from({ length: 14 }, (_, i) => link(`/news/filler-${i}.html`, `Filler headline number ${i} about other things`)).join('');
      if (u.pathname === '/' && u.searchParams.has('s')) return send(`<html><body><p>Search results</p>${/टेस्टपुर|Testpur/i.test(u.searchParams.get('s')) ? link(BURIED, buried[1]) : ''}</body></html>`);
      if (u.pathname === '/') return send(`<html><body><nav>${link('/cg-news/', CG)}${link('/sports/', 'खेल')}</nav><form method="get" action="/"><input type="text" name="s"></form>${Object.entries(map).map(([p, [, h]]) => link(p, h)).join('')}${fillers}</body></html>`);
      if (u.pathname === '/cg-news/') return send(`<html><body>${link(BURIED, buried[1])}${fillers}</body></html>`);
      if (u.pathname === BURIED) return send(page(...buried));
      if (map[u.pathname]) return send(page(...map[u.pathname]));
      if (u.pathname.startsWith('/news/filler-')) return send(page(T(1), 'Filler', FILLER));
      return send('not found', 'text/plain', 404);
    }
    if (u.pathname === '/') return send("<html><body><a href='/chhattisgarh/'>Chhattisgarh</a><h1>Fake Portal</h1></body></html>");
    if (kind === 'wordpress') {
      if (u.pathname !== '/wp-json/wp/v2/posts') return send('not found', 'text/plain', 404);
      const stamp = (h) => new Date(NOW.getTime() - h * 3600e3 + 5.5 * 3600e3).toISOString().slice(0, 19); // India local time
      let posts = WP_POSTS.map((p) => ({ link: base + p.path, date: stamp(p.h), title: { rendered: p.title }, content: { rendered: p.html } }));
      const q = u.searchParams.get('search');
      if (q) { (hits.searches = hits.searches || []).push(q); posts = posts.filter((p) => `${p.title.rendered} ${p.content.rendered}`.toLowerCase().includes(q.toLowerCase())); }
      const after = u.searchParams.get('after'); const before = u.searchParams.get('before') || '9999';
      if (after) posts = posts.filter((p) => p.date >= after && p.date <= before);
      return send(JSON.stringify(u.searchParams.get('page') > 1 ? [] : posts), 'application/json');
    }
    if (u.pathname === '/robots.txt') return send(`User-agent: *\nSitemap: ${base}/news-sitemap.xml\n`, 'text/plain');
    if (u.pathname === '/news-sitemap.xml') {
      return send(`<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:news="http://www.google.com/schemas/sitemap-news/0.9">${
        Object.entries(arts).map(([p, [t, h]]) => `<url><loc>${base}${p}</loc><news:news><news:publication_date>${t}</news:publication_date><news:title>${h}</news:title></news:news></url>`).join('')}</urlset>`, 'application/xml');
    }
    if (u.pathname === '/feed/') return send(`<?xml version="1.0"?><rss version="2.0"><channel><item><title>Paddy procurement picks up pace in the district</title><link>${base}/chhattisgarh/unrelated.html</link><pubDate>${NOW.toUTCString()}</pubDate><description>Short note without the tracked facts.</description></item></channel></rss>`, 'application/rss+xml');
    if (u.pathname === '/chhattisgarh/') return send(`<html><body>${Object.entries(arts).map(([p, [, h]]) => `<a href="${p}">${h}</a>`).join('')}</body></html>`);
    if (arts[u.pathname]) return send(page(...arts[u.pathname]));
    return send('not found', 'text/plain', 404);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${server.address().port}`, hits, close: () => server.close() })));
}

module.exports = { serve, NEWS, NOW, T };
