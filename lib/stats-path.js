'use strict';

// Hexo and Vercel can serve the same document through several spellings.
function canonical(input) {
  if (typeof input !== 'string' || !input.startsWith('/') || input.length > 2048) return null;
  const raw = input.split(/[?#]/, 1)[0];
  if (/%(?:2f|5c)/i.test(raw)) return null;
  let path;
  try { path = decodeURIComponent(raw).normalize('NFC'); } catch { return null; }
  if (/[\x00-\x1f\\?#]|\/\/|(?:^|\/)\.{1,2}(?:\/|$)/.test(path)) return null;
  path = path.replace(/\/index\.html$/, '/');
  return path.endsWith('/') || path.endsWith('.html') ? path : path + '/';
}

module.exports = { canonical };
