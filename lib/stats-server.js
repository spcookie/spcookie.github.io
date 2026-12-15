'use strict';

const { randomBytes, createHash } = require('node:crypto');
const { canonical } = require('./stats-path');
const { readOrCount, neonRunner } = require('./stats-db');

const eventId = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const visitor = /(?:^|;\s*)__Host-blog-visitor=([a-f0-9]{64})(?:;|$)/;

function makeHandler({ pages, env = process.env, connect = neonRunner }) {
  return async function stats(req, res) {
    res.setHeader('Cache-Control', 'private, no-store');
    const fail = status => res.status(status).json({ error: 'stats_unavailable' });
    const writing = req.method === 'POST';
    if (!writing && req.method !== 'GET') {
      res.setHeader('Allow', 'GET, POST');
      return fail(405);
    }
    if (env.VERCEL_ENV !== 'production' || !env.DATABASE_URL) return fail(503);
    let path, event, fresh;
    if (writing) {
      const h = req.headers;
      if (!h.host || h.origin !== 'https://' + h.host ||
          (h['sec-fetch-site'] && h['sec-fetch-site'] !== 'same-origin')) return fail(403);
      if (!/^application\/json(?:\s*;|$)/i.test(h['content-type'] || '')) return fail(415);
      if (Number(h['content-length']) > 4096) return fail(413);
      if (/bot\b|crawler|spider|facebookexternalhit|headlesschrome/i.test(h['user-agent'] || '')) {
        return res.status(204).end();
      }
      let input;
      try { input = typeof req.body === 'string' ? JSON.parse(req.body) : req.body; }
      catch { return fail(400); }
      if (typeof input?.eventId !== 'string' || !eventId.test(input.eventId)) return fail(400);
      path = canonical(input.path);
      const saved = visitor.exec(h.cookie || '')?.[1];
      const token = saved || randomBytes(32).toString('hex');
      if (!saved) fresh = token;
      event = { id: input.eventId, digest: createHash('sha256').update(token).digest('hex') };
    } else {
      path = canonical(req.query?.path ?? '/');
    }
    if (!path || !Object.hasOwn(pages, path)) return fail(404);
    try {
      const counts = await readOrCount(connect(env.DATABASE_URL), pages[path] === 'post' ? path : null, event);
      if (fresh) res.setHeader('Set-Cookie', '__Host-blog-visitor=' + fresh +
        '; Max-Age=31536000; Path=/; Secure; HttpOnly; SameSite=Lax');
      return res.status(200).json(counts);
    } catch (err) {
      // Never log DATABASE_URL, cookies, request bodies or raw database errors.
      console.error('blog stats unavailable', /^[0-9A-Z]{5}$/.test(err?.code) ? err.code : 'DB');
      return fail(503);
    }
  };
}

module.exports = { makeHandler };
