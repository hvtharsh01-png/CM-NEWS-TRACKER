// Shared storage for the online version, in a PRIVATE Vercel Blob store: the portal list, and each day's news, results and
// operator decisions, one gzipped JSON file each. Every computer that signs in reads and writes the same files.
// The function passes the bytes through without opening them; the page compresses and decompresses.
'use strict';

const PREFIX = 'tracker/';
const KEY = /^(portals|(news|results|reviews):\d{4}-\d\d-\d\d)$/; // the only things that can be stored
const validKey = (key) => KEY.test(String(key || ''));
const pathOf = (key) => `${PREFIX}${key.replace(':', '/')}.json.gz`;
const keyOf = (pathname) => {
  const m = /^tracker\/(?:(portals)|(news|results|reviews)\/(\d{4}-\d\d-\d\d))\.json\.gz$/.exec(pathname);
  return m ? (m[1] || `${m[2]}:${m[3]}`) : null;
};

// sdk: the @vercel/blob module (the tests pass an in-memory stand-in with the same four functions)
function makeCloudStore(sdk) {
  return {
    async get(key) {
      let r;
      try { r = await sdk.get(pathOf(key), { access: 'private', useCache: false }); } catch (e) { if (e && e.constructor && e.constructor.name === 'BlobNotFoundError') return null; throw e; }
      if (!r || r.statusCode !== 200) return null;
      return Buffer.from(await new Response(r.stream).arrayBuffer());
    },
    async set(key, bytes) {
      await sdk.put(pathOf(key), bytes, { access: 'private', allowOverwrite: true, addRandomSuffix: false, contentType: 'application/gzip' });
    },
    async del(key) { await sdk.del(pathOf(key)); },
    async keys() {
      const out = [];
      let cursor;
      do {
        const r = await sdk.list({ prefix: PREFIX, cursor, limit: 1000 });
        for (const b of r.blobs) { const k = keyOf(b.pathname); if (k) out.push(k); }
        cursor = r.hasMore ? r.cursor : undefined;
      } while (cursor);
      return out;
    },
  };
}

module.exports = { makeCloudStore, validKey };
