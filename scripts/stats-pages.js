'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { canonical } = require('../lib/stats-path');

// Rebuild the server allowlist even when Hexo is invoked without npm scripts.
hexo.extend.filter.register('after_generate', () => {
  const normalize = key => canonical('/' + key.replace(/^\/+/, ''));
  const posts = new Set(hexo.locals.get('posts').toArray().map(p => normalize(p.path)));
  const pages = {};
  for (const route of hexo.route.list().sort()) {
    if (!route.endsWith('.html') || /^(?:404\.html|css\/|js\/)/.test(route)) continue;
    const key = normalize(route);
    if (key) pages[key] = posts.has(key) ? 'post' : 'page';
  }
  for (const key of posts) {
    if (pages[key] !== 'post') throw new Error('Missing generated post in stats manifest: ' + key);
  }
  const file = path.join(hexo.base_dir, 'lib/stats-pages.json');
  const data = JSON.stringify(pages, null, 2) + '\n';
  if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== data) fs.writeFileSync(file, data);
});
