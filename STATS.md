# 博客访问统计

Astro 生成静态页面，Vercel 的 Node.js 函数提供同源 `/api/stats`。浏览器只接收计数，Neon 连接由函数从环境变量读取。评论界面和评论脚本已经移除，部署这些代码不会停机或删除旧 Artalk 数据。

## 统计规则

- 正式站页面首次变为可见时计一次浏览，刷新计一次。页面内目录、阅读模式和图表切换不重复计数。只接受本次 Astro 构建生成的页面路径及历史文章别名，404 页面跳过。
- 每篇文章的永久链接单独计数。文章、首页、文章列表、标签、项目和关于页均计入全站总访问量。阅读参数、锚点、末尾斜杠和 index.html 会归并。
- 访客指同一站点域名下的浏览器。用 365 天的第一方随机 Cookie 去重。清理或拒收 Cookie、换设备、换浏览器、切换域名或过期都会影响计数。数据库只保存随机标识的 SHA-256 摘要，不保存 IP、User-Agent 或浏览路径明细。事件 UUID 用于重试去重，满 24 小时后随新访问分批清理。浏览器端或平台日志不在这套数据库的控制范围内。
- 浏览量不会因读取 GET 接口而改变。正常使用中会排除常见爬虫和跨站请求，数据仅作参考。如流量异常，可在 Vercel Firewall 给 POST /api/stats 配置限速。
- 生产以外的部署不读写这套数据库，正式站访问统计接口失败时统计位显示「—」。原有 Vercel Analytics 和 Speed Insights 继续独立运行。

## 数据库与部署

1. 在博客的 Vercel 项目中连接 [Neon Postgres](https://vercel.com/marketplace/neon)，使用独立的博客数据库或分支，确认 Production 有 `DATABASE_URL`。保留 Vercel 的系统环境变量。无需把数据库连接写进 Astro 配置、仓库或浏览器脚本。
2. Vercel 从仓库根目录运行 [构建流水线](vercel.json)，静态产物在 `dist/`，函数入口为 `api/stats.js`。构建阶段通过 `VERCEL_ENV=production` 启用访问统计、Web Analytics 和 Speed Insights。数据库首次使用时需允许创建表和索引。沿用已有 Neon 数据库时无需重新导入。
3. 使用只读请求 [全站统计](https://blog.spcookie.top/api/stats?path=/)、[旧地址](https://blog.spcookie.top/api/stats?path=/trading/ict-price-action/) 与[新地址](https://blog.spcookie.top/api/stats?path=/posts/ict-price-action/) 核对。响应字段为 siteUv、sitePv、postPv，计数为十进制字符串，非文章路径的 postPv 为 null。
4. [历史文章映射](lib/legacy-posts.json) 让新旧地址共用原 Hexo 路径作为数据库键。新文章默认使用自己的地址。回退到之前的部署时保留数据库，避免丢失新访问量。

## 历史数据

`lib/stats-history.json` 保存 2026-12-15 23:12（上海时间）的旧站快照。全站浏览量 2,285 仅在建表时初始化为历史基数。旧访客数 1,434 只留档，不与新访客相加。历史单篇浏览量尚未取得，首次接入从零开始。若旧站在快照后仍有流量，切换时用旧站最终数值更新基数。

如能取得原服务的历史值，按以下格式准备 JSON。只写要替换的历史字段，全站基数应包含旧站全部页面。单篇数字不能再叠加到全站基数上。

```json
{
  "sitePv": 2285,
  "posts": {}
}
```

posts 中的键是文章路径，例如 `/trading/ict-price-action/`，值为非负整数。不要使用含评论个人信息的原始导出。先在本地校验，在可信终端以数据库环境变量运行导入。重复导入同一份数据不会重复相加。

```sh
node tools/import-stats.js snapshot.json
node tools/import-stats.js snapshot.json --apply
```

## 本地验证

安装依赖后，在仓库根目录运行以下命令。测试使用内存 PostgreSQL（PGlite），无需线上凭据。

```sh
pnpm run ci
node tools/import-stats.js lib/stats-history.json
```

构建刷新 `lib/stats-pages.json`，并检查每条旧地址映射均有对应的文章。将清单和文章变更一并提交，保证函数打包步骤也能得到最新的页面清单。
