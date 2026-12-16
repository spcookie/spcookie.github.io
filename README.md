# 咸小鱼的猫会发光

博客使用 [Astro Sienna](https://github.com/anjay-goel/astro-sienna/tree/9ed54f3531e5d41a0871130007bf1b973b70f523)。站点源码、Vercel 函数和配置都在仓库根目录。[MIT 许可](LICENSE) 适用于主题代码，博客文章和配图保留原作者权利。

## 本地预览

在仓库根目录运行，建议使用 .nvmrc 中的 Node.js 24 和 pnpm 10.34.6。

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm preview --host 127.0.0.1 --port 4321 --background
```

打开 [本地首页](http://127.0.0.1:4321/)。运行 `pnpm exec astro preview status` 查看状态，运行 `pnpm exec astro preview stop` 停止。已装好依赖时可略过安装。

- 日常写作用 `pnpm dev` 实时预览。Pagefind 全文搜索索引由 `pnpm build` 生成，修改文章后重新构建并在预览站检查搜索。
- 搜索支持 `/`、`⌘ K` 或 `Ctrl K`，可按标签筛选，用方向键选择文章，回车打开。
- `pnpm test` 检查目录锚点、置顶排序、Mermaid 和访问统计。构建包含 `astro check`。

## 写文章

在 `src/content/post/` 中新增 Markdown 或 MDX 文件。文件名用于生成 `/posts/文件名/`。站点默认按上海时区显示日期。标题、发布日期和 10 至 160 字的摘要必填。

```yaml
---
title: 一篇新文章
publishDate: "2026-12-16T09:00:00+08:00"
description: 简要说明本文讨论的问题和结论。
tags: [Java, 测试]
pinned: false
draft: true
---
```

- 首页和文章列表优先放置最多三篇标有 `pinned: true` 的文章，同组按时间倒序排列。标签页、普通文章的上下篇和 RSS 保持时间顺序。草稿只出现在开发模式。
- [Tocbot](https://github.com/tscanlin/tocbot) 自动收录二至四级标题。宽屏在右侧跟随阅读位置，窄屏通过正文上方的“文章目录”展开。超过 20 项时自动折叠子目录，可用箭头手动展开。关闭 JavaScript 后仍可使用基础目录链接。没有相应标题时隐藏目录。
- 提示框使用 `:::note[提示]` 开头、单独一行 `:::` 结束。也支持 `tip`、`warning`、`important` 和 `caution`。
- 代码高亮与复制使用 Expressive Code。流程图用语言为 `mermaid` 的代码块，数学公式使用 KaTeX，任务列表用 Markdown 的 `- [x]`。
- 折叠内容用 `<details>` 和 `<summary>`。图片自动支持点击放大。分步图解用 `.figure-tabs` 和带有 `data-tab` 的 `figure`，默认选中项加 `data-selected`。可参考 [ICT 读图手册](src/content/post/ict-price-action.md)、[时间线与流程图](src/content/post/concurrent-lock-writing.md) 和 [折叠示例](src/content/post/compress-test.md)。

### 写系列文章

在同组文章的 Markdown 或 MDX 文件头部加上两个字段。普通文章可以一起省略。

```yaml
series: server-basics
seriesOrder: 2
```

- `series` 是专栏标识。相同标识的文章会自动汇总到 `/series/<标识>/`，文章原地址保持不变。可以直接用中文，也可以在 [series.ts](src/data/series.ts) 里为标识配置显示名称和简介。
- `seriesOrder` 是正整数，同一专栏内不能重复。按从小到大的顺序阅读，允许留出空号。目录按可见文章连续编号，文章底部的上下篇只在该专栏内切换。
- `/series/` 按每组最新文章的发布日期倒序展示。新建、移除或更名专栏后，运行 `pnpm build` 并检查 `lib/stats-pages.json` 的路由变化。

## 迁移范围

保留原文、标题、标签、日期、参考资料与配图。旧 Hexo 模板标签已转换为上面的写法。文章时间与原站 Atom 记录对齐，缺失的摘要已补写。70 张 SVG 在 `public/trading/ict-price-action/figures/`，其余图片继续引用原网址。Kubernetes 文章中两处指向空锚点 `/k8s-note/#` 的链接保留文字。

站点资料在 `src/site.config.ts`，文章预览图由 Satori 生成。中文字体为 [霞鹜文楷](https://github.com/lxgw/LxgwWenKai) 的常用字子集 [Blog Card SC](src/assets/fonts/OFL-WenKai.txt)，仅在构建时使用。如需自定义分享图，可设置 `ogImage`。

## 构建与发布

正式站为 [blog.spcookie.top](https://blog.spcookie.top/)。规范链接、RSS 和分享链接默认使用该域名，构建时可通过 `SITE_URL` 覆盖。

- [Vercel 生产环境](https://vercel.com/supercookies-projects/spcookie-blog/settings/environments/production) 跟踪 `codex/sienna-vercel`。推送到该分支会自动触发生产构建，成功后正式域名自动切换到新版本。推送到 `main` 不会发布到该 Vercel 生产环境。
- Vercel 按 [vercel.json](vercel.json) 运行 `pnpm run ci`，完成 Astro 检查、静态生成、统计路径清单更新、Pagefind 索引、自动化测试和产物核验。GitHub Actions 独立运行同一套检查，并核对统计清单与提交是否一致。
- 分支预览不加载统计。回退时可在 [Vercel 部署记录](https://vercel.com/supercookies-projects/spcookie-blog/deployments) 恢复上一个生产部署。
- 旧文章、归档和 Atom 链接在 Vercel 永久跳转。更改文章路径时同步维护 [跳转规则](vercel.json) 和 [历史计数映射](lib/legacy-posts.json)。构建后将更新的 `lib/stats-pages.json` 随文章提交。
- [访问统计说明](STATS.md) 介绍 Vercel 和 Neon 的接入与核验。未启用评论。
