// Matching: is this article a publication of this news item?
//
// Portals rewrite headlines but keep the facts. Each news item carries 6-12 key facts (names,
// numbers, places) with Hindi and English wordings; we count how many the article carries.
//   published / full     the headline itself names the news, or at least half the article is about it
//   published / partial  the facts are there inside a longer article or roundup (counts as published)
//   not_sure             a weak match: the operator approves or disapproves it on the Results page
//   not_published        nothing in the time window carries the facts
'use strict';
const { nfc } = require('./util');

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Latin wordings match on word boundaries (so "Sai" does not hit "said"); numbers must not be part
// of a longer number; Devanagari matches as written. A space also matches a hyphen ("700 bed" ~ "700-bed").
function aliasRegex(alias) {
  const a = nfc(alias).trim();
  const body = esc(a).replace(/\s+/g, '[\\s\\-]*');
  if (/^[\d.,]+$/.test(a)) return new RegExp(`(?<![\\d.])${body}(?!\\d)`);
  if (/[A-Za-z]/.test(a)) return new RegExp(`(?<![A-Za-z])${body}(?![A-Za-z])`, 'i');
  return new RegExp(body);
}

// keyFacts are the ones that tell this story apart from others: the names (items entered as Topic and Keywords, newsFields.js)
// or the facts marked must-have (older items).
function compile(item) {
  const facts = item.facts.map((f) => ({ ...f, res: f.aliases.map(aliasRegex), in(text) { return this.res.some((r) => r.test(text)); } }));
  return {
    ...item,
    issued: new Date(item.issuedAt),
    fullText: nfc([item.headline, item.text].join(' ')),
    facts,
    keyFacts: facts.filter((f) => (item.anchorsNeeded ? f.anchor : f.must)),
  };
}

function mustOk(news, found) {
  const must = news.facts.filter((f) => f.must).map((f) => f.label);
  // enough of the names, and every must-have (the Chief Minister, when the topic names them)
  if (news.anchorsNeeded) return must.every((l) => found.has(l)) && news.keyFacts.filter((f) => found.has(f.label)).length >= news.anchorsNeeded;
  if (!must.length) return true;
  return news.mustRule === 'all' ? must.every((l) => found.has(l)) : must.some((l) => found.has(l));
}

// Character n-gram TF-IDF cosine between two texts (meaningful only when both are in the same language).
function similarity(a, b) {
  if (a.length < 200 || b.length < 200) return null;
  const grams = (s) => {
    const m = new Map();
    for (const w of s.toLowerCase().split(/\s+/)) {
      const t = ` ${w} `;
      for (let n = 2; n <= 5; n++) for (let i = 0; i + n <= t.length; i++) { const g = t.slice(i, i + n); m.set(g, (m.get(g) || 0) + 1); }
    }
    return m;
  };
  const A = grams(a); const B = grams(b);
  const w = (tf, both) => (1 + Math.log(tf)) * (both ? 1 : Math.log(3 / 2) + 1);
  let dot = 0; let na = 0; let nb = 0;
  for (const [g, tf] of A) { const x = w(tf, B.has(g)); na += x * x; if (B.has(g)) dot += x * w(B.get(g), true); }
  for (const [g, tf] of B) { const x = w(tf, A.has(g)); nb += x * x; }
  return na && nb ? Math.round((dot / Math.sqrt(na * nb)) * 100) / 100 : null;
}

function classify(news, m, cfg) {
  const c = cfg.match;
  const found = new Set(m.factsFound);
  if (found.size < c.minFacts || !mustOk(news, found)) return ['not_published', null];
  const coverage = found.size / m.factsTotal;
  const share = m.share ?? 0;
  const headlineSaysIt = m.headlineMust && m.headlineHits >= c.fullHeadlineHits;
  // an item known only by everyday words, with none of the operator's own keywords in the article: the operator decides
  const unsure = news.weak && !(news.keywords || []).some((k) => found.has(k));
  if (headlineSaysIt || (!unsure && share >= c.fullShare && coverage >= 0.4) || (m.similarity ?? 0) >= c.fullSimilarity) return ['published', 'full'];
  if ((found.size <= c.minFacts || coverage < 0.3) && !m.headlineMust && share < 0.15) return ['not_sure', null];
  return unsure ? ['not_sure', null] : ['published', 'partial'];
}

function score(news, art, cfg) {
  const all = `${art.title} ${art.text}`;
  const m = {
    url: art.url, title: art.title, publishedAt: art.published ? art.published.toISOString() : '',
    factsFound: news.facts.filter((f) => f.in(all)).map((f) => f.label), factsTotal: news.facts.length,
    headlineHits: news.facts.filter((f) => f.in(art.title)).length,
    headlineMust: news.keyFacts.some((f) => f.in(art.title)),
    share: null, similarity: null,
  };
  if (art.paragraphs && art.paragraphs.length) {
    const words = (s) => s.split(/\s+/).length;
    const about = art.paragraphs.filter((p) => news.facts.some((f) => f.in(p))).reduce((n, p) => n + words(p), 0);
    m.share = Math.round((about / Math.max(1, art.paragraphs.reduce((n, p) => n + words(p), 0))) * 100) / 100;
  }
  if (m.factsFound.length >= cfg.match.minFacts) m.similarity = similarity(news.fullText, all);
  [m.status, m.matchType] = classify(news, m, cfg);
  return m;
}

const RANK = { published: 3, not_sure: 2, not_published: 1 };
const empty = (news, status = 'not_published') => ({
  status, matchType: null, url: '', title: '', publishedAt: '', factsFound: [], factsTotal: news.facts.length,
  headlineHits: 0, headlineMust: false, share: null, similarity: null, photos: [], review: null,
});

// Best article of one portal for one news item.
function bestMatch(news, articles, cfg) {
  let best = empty(news);
  for (const a of articles) {
    const m = score(news, a, cfg);
    const better = RANK[m.status] > RANK[best.status]
      || (RANK[m.status] === RANK[best.status] && m.status !== 'not_published'
        && ((m.matchType === 'full') - (best.matchType === 'full') || m.factsFound.length - best.factsFound.length) > 0);
    if (better) best = { ...m, photos: [], review: null };
  }
  return best;
}

// Does any article carry a must-have fact of any news item? Used to remember pages that are of no interest.
const relevant = (compiled, art) => compiled.some((n) => n.keyFacts.some((f) => f.in(`${art.title} ${art.text}`)));

module.exports = { compile, score, classify, bestMatch, empty, similarity, aliasRegex, relevant };
