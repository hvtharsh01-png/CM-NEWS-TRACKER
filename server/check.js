// Checking ONE portal for the day's news: read its articles, match every news item. Used by the runner (this server) and by the
// serverless function (Vercel), so both give the same answers. It never throws: a portal that cannot be read becomes a row
// with a reason (kind), never a "not published".
'use strict';
const { PortalError, limitedView, collect } = require('./crawl');
const { bestMatch, empty, relevant } = require('./match');

// ctx: { compiled (news compiled by match.compile), since, until (the search window), cfg, seen (Set of pages already found irrelevant, optional) }
async function checkPortal(p, fetcher, ctx) {
  const { compiled, since, until, cfg, seen } = ctx;
  const t = Date.now();
  const row = { portalId: p.id, portal: p.domain, name: p.name || '', type: p.type, method: '', error: '', kind: '', warning: '', seconds: 0, results: {} };
  const skip = (why, k) => { row.error = why; row.kind = k; for (const nw of compiled) row.results[nw.code] = empty(nw, 'not_checked'); };
  if (p.type === 'app') skip('This is an app without article pages. Check it manually.', 'app');
  else if (!Object.keys(p.endpoints || {}).length) skip(p.error || 'The portal could not be read.', p.errorKind || 'no_source');
  else {
    try {
      const c = await collect(fetcher, p, since, until, cfg, seen, compiled);
      row.method = Object.entries(c.stats).map(([k, v]) => `${k}: ${v}`).join('; ');
      row.warning = [c.warning, limitedView(p.endpoints)].filter(Boolean).join(' ');
      for (const nw of compiled) row.results[nw.code] = bestMatch(nw, c.articles, cfg);
      if (seen) {
        const byUrl = new Map(c.articles.map((a) => [a.url, a]));
        // A page read from a sitemap can turn out (once opened) to be dated outside the window; it is then no longer in c.articles. Treat it as irrelevant, never crash.
        for (const u of c.read) { const a = byUrl.get(u); if (!a || !relevant(compiled, a)) seen.add(u); }
      }
    } catch (e) {
      if (e instanceof PortalError) skip(e.message, e.kind); else skip(`Crawl failed: ${e.message}`, 'crawl_error');
    }
  }
  row.seconds = Math.round((Date.now() - t) / 100) / 10;
  return row;
}

// A row for a portal whose check had to be given up (for example its time ran out): reported as not checked, with the reason.
function giveUp(p, compiled, why, kind = 'connection') {
  const row = { portalId: p.id, portal: p.domain, name: p.name || '', type: p.type, method: '', error: why, kind, warning: '', seconds: 0, results: {} };
  for (const nw of compiled) row.results[nw.code] = empty(nw, 'not_checked');
  return row;
}

module.exports = { checkPortal, giveUp };
