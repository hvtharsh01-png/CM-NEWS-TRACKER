// In-memory stand-in for the four @vercel/blob functions the tracker uses (put, get, list, del), for the tests.
// It behaves like the real store where it matters: private only, and no overwriting unless asked.
'use strict';

function fakeBlob() {
  const files = new Map();
  const mustBePrivate = (o) => { if (!o || o.access !== 'private') throw new Error('the tracker must store privately'); };
  return {
    files,
    async put(pathname, body, options) {
      mustBePrivate(options);
      if (files.has(pathname) && !options.allowOverwrite) throw new Error('This blob already exists');
      files.set(pathname, Buffer.from(body));
      return { pathname };
    },
    async get(pathname, options) {
      mustBePrivate(options);
      const bytes = files.get(pathname);
      return bytes ? { statusCode: 200, stream: new Response(bytes).body } : null;
    },
    async list({ prefix = '' } = {}) {
      return { blobs: [...files.keys()].filter((k) => k.startsWith(prefix)).map((pathname) => ({ pathname })), hasMore: false };
    },
    async del(pathname) { files.delete(pathname); },
  };
}

module.exports = { fakeBlob };
