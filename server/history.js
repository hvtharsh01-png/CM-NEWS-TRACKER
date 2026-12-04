// History: every day that has news or results, with its counts and the checks that were run on it.
// Summaries are cached until the day's results or reviews change, so opening the page stays quick.
'use strict';
const fs = require('fs');
const path = require('path');
const store = require('./store');
const { DATA } = require('./util');

const RETRY = new Set(['connection', 'dead', 'crawl_error']);
const cache = new Map();
const mtime = (f) => { try { return fs.statSync(f).mtimeMs; } catch { return 0; } };

const newsDates = () => {
  try { return fs.readdirSync(path.join(DATA, 'news')).filter((f) => /^\d{4}-\d\d-\d\d\.json$/.test(f)).map((f) => f.slice(0, 10)); } catch { return []; }
};

function summarize(date) {
  const key = `${mtime(store.P.results(date))}|${mtime(store.P.reviews(date))}|${mtime(store.P.news(date))}`;
  const hit = cache.get(date);
  if (hit && hit.key === key) return hit.value;
  const items = store.getNews(date).items;
  const res = store.getResults(date);
  let value = { date, results: false, newsCount: items.length, codes: items.map((n) => n.code), news: [], runs: [], shared: null, portals: 0, unreachable: 0, generatedAt: '' };
  if (res) {
    store.applyReviews(res, store.getReviews(date)); // the operator's decisions count
    value = {
      date, results: true, newsCount: res.news.length, codes: res.news.map((n) => n.code), generatedAt: res.generatedAt,
      portals: res.rows.length, unreachable: res.rows.filter((r) => RETRY.has(r.kind)).length,
      shared: res.shared ? { at: res.shared.at, to: res.shared.to } : null,
      runs: (res.runs || []).slice().reverse(),
      news: res.news.map((n) => {
        const c = { published: 0, not_sure: 0, not_published: 0, not_checked: 0 };
        for (const r of res.rows) { const m = r.results[n.code]; if (m) c[m.status]++; }
        return { code: n.code, title: n.title, ...c, checked: res.rows.length - c.not_checked };
      }),
    };
  }
  cache.set(date, { key, value });
  return value;
}

// Newest day first.
const list = () => [...new Set([...store.resultDates(), ...newsDates()])].sort().reverse().map(summarize);

module.exports = { list, summarize };
