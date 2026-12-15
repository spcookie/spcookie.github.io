'use strict';

// Adapt only the two views that hard-code Volantis' statistics providers.
// The pinned theme submodule stays clean, including during local rebuilds.
hexo.extend.filter.register('before_generate', () => {
  const { theme } = hexo;
  const widget = '_widget/webinfo.ejs';
  const header = '_partial/header.ejs';
  const info = theme.getView(widget).data._content;
  if (!info.includes('data-blog-stat="siteUv"')) {
    const updated = info
      .replace('item.type.visitcounter.enable && theme.plugins.busuanzi.enable', 'item.type.visitcounter.enable')
      .replace(/<span id="busuanzi_value_site_uv">[\s\S]*?<\/span>/, '<span data-blog-stat="siteUv" title="统计切换后按浏览器去重">—</span>')
      .replace(/<span id="busuanzi_value_site_pv">[\s\S]*?<\/span>/, '<span data-blog-stat="sitePv">—</span>');
    if (updated.includes('busuanzi') || !updated.includes('data-blog-stat="sitePv"') || !updated.includes('data-blog-stat="siteUv"')) {
      throw new Error('Volantis webinfo template changed, review scripts/stats-views.js');
    }
    theme.setView(widget, updated);
  }

  // app.js writes to #s-comment.style when comments are off. Keep only an
  // inert node for that lookup, with no link, icon or user interaction.
  const nav = theme.getView(header).data._content;
  theme.setView(header, nav.replace(
    /<li><a id="s-comment"[^>]*><\/a><\/li>/,
    '<li id="s-comment" hidden></li>'
  ));
});
