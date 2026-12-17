# 咸小鱼的猫会发光

博客使用 [Astro Sienna](https://github.com/anjay-goel/astro-sienna/tree/9ed54f3531e5d41a0871130007bf1b973b70f523)。站点源码、Vercel 函数和配置都在仓库根目录。[MIT 许可](LICENSE) 适用于主题代码，博客文章和配图保留原作者权利。

[写文章](#写文章) · [上传图片](#上传图片) · [写系列文章](#写系列文章) · [维护项目](#维护项目) · [构建与发布](#构建与发布)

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
- `pnpm test` 检查目录锚点、置顶排序、图片上传与图解、专栏导航、Mermaid 和访问统计。上传测试不会写入线上存储。构建包含 `astro check`。

## 写文章

普通文章直接写在 `src/content/post/<文章标识>.md`，包括使用外链图片的文章。例如 [Kubernetes 笔记](src/content/post/k8s-note.md) 的地址是 `/posts/k8s-note/`。带本地 SVG 图解的文章用独立目录存放正文和配图，例如 [ICT 概念](src/content/post/ict-price-action/index.md) 的地址仍为 `/posts/ict-price-action/`。

```text
src/content/
├── post/
│   ├── k8s-note.md
│   └── ict-price-action/
│       ├── index.md
│       └── images/
│           └── walk0.svg
├── series/server-basics.yaml
├── projects/erii.yaml
└── page/about.md
```

标题、发布日期和 10 至 160 字的摘要必填。站点默认按上海时区显示日期。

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
- [Tocbot](https://github.com/tscanlin/tocbot) 自动收录二至四级标题。文章目录默认收起。视口宽度达到 1160px 时，右侧刻度标出当前章节，悬停可预览，点击可跳转，预览卡右上角的列表按钮可展开完整目录。窄屏时点击正文上方的“文章目录”展开，跳转后自动收起。超过 20 项时自动折叠子目录，可用箭头手动展开。关闭 JavaScript 后仍可使用基础目录链接。没有相应标题时隐藏目录。
- 提示框使用 `:::note[提示]` 开头、单独一行 `:::` 结束。也支持 `tip`、`warning`、`important` 和 `caution`。
- 代码高亮与复制使用 Expressive Code。流程图用语言为 `mermaid` 的代码块，数学公式使用 KaTeX，任务列表用 Markdown 的 `- [x]`。
- 折叠内容用 `<details>` 和 `<summary>`。可参考 [时间线与流程图](src/content/post/concurrent-lock-writing.md) 和 [折叠示例](src/content/post/compress-test.md)。

### 上传图片

普通文章的图片保存在 Vercel 的公开存储 `spcookie-blog-images`，正文统一使用 `https://img.spcookie.top`。无需在仓库里建图片目录。

点击正文中不带链接的图片会按需加载 [PhotoSwipe](https://photoswipe.com/)。可用滚轮或双指缩放，拖动查看细节，用方向键或左右滑动切图。图注优先取自 `figcaption`，没有图注时显示 `alt`。图解各步骤按正文顺序加入预览。

#### 第一次使用

在项目根目录安装好依赖后，可以先用仓库中的图标试跑。`--dry-run` 会预览生成的 Markdown，无需凭据，不会上传或改写剪贴板。

```sh
pnpm upload cas public/icon.png --alt "示例图片" --dry-run
```

首次真正上传前，登录 Vercel 并将本地目录关联到现有博客项目。脚本通过官方 Blob SDK 使用项目身份。也可以在已被 Git 忽略的 `.env.local` 中设置该存储的 `BLOB_READ_WRITE_TOKEN`。不要把令牌粘到文章、命令参数或版本库中。

```sh
npx vercel@latest login
npx vercel@latest link --project spcookie-blog --scope supercookies-projects
```

#### 写文章时

用 `pnpm upload <文章标识> <图片路径>` 上传。文章标识是去掉扩展名的文件名，如 `cas.md` 对应 `cas`。含空格的路径请加引号。`--alt` 可选，省略时使用图片文件名去掉扩展名后的文字。

```sh
pnpm upload cas ~/Downloads/flow.png --alt "CAS 登录流程"
```

这条命令把原图上传到 `posts/cas/flow.png`，成功后输出下面这行 Markdown。在 macOS 上可以直接按 ⌘V 粘贴到文章正文中，其他系统请复制终端输出。

```md
![CAS 登录流程](https://img.spcookie.top/posts/cas/flow.png)
```

支持 PNG、JPEG、WebP、GIF、AVIF 和 SVG。脚本会把文件名中的空格等特殊字符替换为短横线。相同路径的图片不会被覆盖，更新时请换一个文件名。上传的图片立即公开，即使文章仍是草稿。

#### 通过控制台上传

打开 [Vercel 博客项目](https://vercel.com/supercookies-projects/spcookie-blog)，进入 Storage → spcookie-blog-images → Browser 上传。复制图片的公开链接，将主机名替换为 `img.spcookie.top` 并保留原路径，再按上面的 Markdown 格式插入正文。

#### 图片域名

域名转发由 Vercel 项目的 CDN → Routing Rules 管理。现网规则仅匹配 Host 等于 `img.spcookie.top` 的请求，路径用正则 `^/(.*)$`，Rewrite 目标为 `https://ycz6l0oqbpfw6mab.public.blob.vercel-storage.com/$1`。原先的 `/:path*` 写法在此规则中会返回 `Blob not found`。不用在 `vercel.json` 中重复配置。

### 交易专栏的本地配图

[交易专栏](src/content/series/market-reading.yaml) 的 SVG 放在各篇文章自己的 `images/` 目录中，由 Astro 打包，无需上传。正文可用本站的 `::image` 简写直接引用文件名。方括号里的图注也用作替代文本，可用 `alt` 单独指定。`width` 只限制正文展示宽度，单位为像素。

```md
::image[先标出高低点]{src="walk0.svg" width="640"}
```

分步图解用 `:::figure-tabs` 包裹，每幅图用 `tab` 命名，`selected` 指定默认步骤。可参考 [ICT 概念](src/content/post/ict-price-action/index.md)。

每个独立交易模型和 ICT 读图小节都配一张对应的图。图注点明观察位置，正文说明何时确认、何时放弃。图上区分构造示例与历史回放，注明必要的单位、时段和成本假设。`pnpm test` 会检查配图是否缺失。

```md
:::figure-tabs
::image[先标出高低点]{src="walk0.svg" tab="定点"}
::image[观察价格跌破后的收盘位置]{src="walk1.svg" tab="扫低" selected}
:::
```

### 写系列文章

在 [series](src/content/series/) 中为每个专栏新建一个 YAML 文件。文件名去掉扩展名就是专栏标识，例如 [server-basics.yaml](src/content/series/server-basics.yaml)。`title` 必填，`description` 可选。

```yaml
title: 服务端部署与存储
description: 从 Linux 常用命令入手，用 Kubernetes 部署服务，再看 MinIO 如何存储和恢复数据。
```

在同组文章的文件头部加上两个字段。普通文章可以一起省略。

```yaml
series: server-basics
seriesOrder: 2
```

- `series` 必须引用已有专栏。相同标识的文章会自动汇总到 `/series/<标识>/`，文章原地址保持不变。没有可见文章的专栏不会展示。
- `seriesOrder` 是正整数，同一专栏内不能重复。按从小到大的顺序阅读，允许留出空号。目录按可见文章连续编号，文章底部的上下篇只在该专栏内切换。
- `/series/` 按每组最新文章的发布日期倒序展示。新建、移除或更名专栏后，运行 `pnpm build` 并检查 `lib/stats-pages.json` 的路由变化。

### 维护项目

在 [projects](src/content/projects/) 中为每个项目写一个 YAML 文件。首页和项目页共用这份数据，按 `order` 从小到大展示。`badge` 是可选的短标签，`draft: true` 只在开发模式展示。可参考 [erii.yaml](src/content/projects/erii.yaml)。

```yaml
name: Erii
href: https://github.com/spcookie/erii
stack: Kotlin · Ktor
desc: 能记住聊天内容的 AI 群聊机器人。
order: 1
```

## 迁移范围

保留原文、标题、标签、日期、参考资料与配图。旧 Hexo 模板标签已转换为上面的写法。文章时间与原站 Atom 记录对齐，缺失的摘要已补写。5 篇文章的 21 张图片改用 `img.spcookie.top`，Blob 文件和路径保持不变。[ICT 概念](src/content/post/ict-price-action/index.md)和[ICT 交易模型](src/content/post/ict-trading-models/index.md)最初迁入的 70 张 SVG 仍兼容旧的 `/trading/ict-price-action/figures/` 链接。新增配图跟随各自的正文管理。GitHub 动态徽章和统计卡片保留外链。Kubernetes 文章中两处指向空锚点 `/k8s-note/#` 的链接保留文字。

站点资料在 `src/site.config.ts`，文章预览图由 Satori 生成。中文字体为 [霞鹜文楷](https://github.com/lxgw/LxgwWenKai) 的常用字子集 [Blog Card SC](src/assets/fonts/OFL-WenKai.txt)，仅在构建时使用。如需自定义分享图，可设置 `ogImage`。

## 构建与发布

正式站为 [blog.spcookie.top](https://blog.spcookie.top/)。规范链接、RSS 和分享链接默认使用该域名，构建时可通过 `SITE_URL` 覆盖。

- [Vercel 生产环境](https://vercel.com/supercookies-projects/spcookie-blog/settings/environments/production) 跟踪 `main`。合并或推送到 `main` 会自动触发生产构建，成功后正式域名自动切换到新版本。
- Vercel 按 [vercel.json](vercel.json) 运行 `pnpm run ci`，完成 Astro 检查、静态生成、统计路径清单更新、Pagefind 索引、自动化测试和产物核验。GitHub Actions 独立运行同一套检查，并核对统计清单与提交是否一致。
- 分支预览不加载统计。回退时可在 [Vercel 部署记录](https://vercel.com/supercookies-projects/spcookie-blog/deployments) 恢复上一个生产部署。
- 旧文章、归档和 Atom 链接在 Vercel 永久跳转。更改文章路径时同步维护 [跳转规则](vercel.json) 和 [历史计数映射](lib/legacy-posts.json)。构建后将更新的 `lib/stats-pages.json` 随文章提交。
- 正式站通过 [统计接口](api/stats.js) 读写 Neon。可用 `node scripts/import-stats.js <快照文件>` 检查历史访问量数据，默认只校验，不写入数据库。
