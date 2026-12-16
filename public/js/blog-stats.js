(() => {
  'use strict';
  if (!/^https?:$/.test(location.protocol) || !globalThis.crypto?.randomUUID) return;

  // One identifier per document. Anchors, tabs, reader mode and a restored
  // back/forward cache entry must not produce extra views.
  const eventId = crypto.randomUUID();
  const path = location.pathname;
  const send = async () => {
    if (document.visibilityState !== 'visible') return;
    document.removeEventListener('visibilitychange', send);

    try {
      const report = () => fetch('/api/stats', {
        method: 'POST',
        credentials: 'same-origin',
        referrerPolicy: 'origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path, eventId }),
        keepalive: true
      });
      // Concurrent first visits from tabs share the first Set-Cookie response.
      const response = globalThis.navigator?.locks?.request
        ? await navigator.locks.request('blog-stats', report)
        : await report();
      if (!response.ok || response.status === 204) return;
      const counts = await response.json();
      document.querySelectorAll('[data-blog-stat]').forEach(node => {
        const value = counts[node.dataset.blogStat];
        const valid = typeof value === 'string' ? /^\d+$/.test(value) : Number.isSafeInteger(value) && value >= 0;
        if (valid) {
          node.textContent = String(value);
        }
      });
    } catch {
      // The article remains readable with the static — placeholders.
    }
  };

  document.addEventListener('visibilitychange', send);
  send();
})();
