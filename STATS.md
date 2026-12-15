# 博客访问统计

Hexo 生成静态页面，Vercel 的 Node.js 函数提供同源 `/api/stats`。浏览器只接收计数，Neon 连接由函数从环境变量读取。评论界面和评论脚本已经移除，部署这些代码不会停机或删除旧 Artalk 数据。

## 统计规则

- 正式站页面首次变为可见时计一次浏览，刷新计一次。页面内目录、阅读模式和图表切换不重复计数。只接受本次 Hexo 构建生成的页面路径，404 页面跳过。
- 每篇文章的永久链接单独计数。文章、首页、归档、标签和分类均计入全站总访问量。阅读参数、锚点、末尾斜杠和 index.html 会归并。
- 访客指同一站点域名下的浏览器。用 365 天的第一方随机 Cookie 去重。清理或拒收 Cookie、换设备、换浏览器、切换域名或过期都会影响计数。数据库只保存随机标识的 SHA-256 摘要，不保存 IP、User-Agent 或浏览路径明细。事件 UUID 用于重试去重，满 24 小时后随新访问分批清理。浏览器端或平台日志不在这套数据库的控制范围内。
- 浏览量不会因读取 GET 接口而改变。正常使用中会排除常见爬虫和跨站请求，数据仅作参考。如流量异常，可在 Vercel Firewall 给 POST /api/stats 配置限速。
- 生产以外的部署不读写这套数据库，访问失败时统计位显示「—」。如果站点也发布到 GitHub Pages，该纯静态副本没有 Vercel 函数。原有 Vercel Analytics 和 Speed Insights 继续独立运行。

## 数据库与部署

1. 在博客的 Vercel 项目中连接 [Neon Postgres](https://vercel.com/marketplace/neon)，使用独立的博客数据库或分支，确认 Production 有 `DATABASE_URL`。保留 Vercel 的系统环境变量。无需把数据库连接写进 Hexo 配置、仓库或浏览器脚本。
2. 从源码根目录部署，保留根目录的 api、lib 和 scripts。构建使用 `npm run build`，静态输出为 public。主题子模块应指向仓库锁定的 Volantis 版本。原 vercel.json 会跳过非生产构建。数据库首次使用时需允许创建表和索引。后续常规计数只读写三张 blog_ 表。
3. 先用 GET /api/stats?path=/ 检查数据库初始化，再打开一篇文章验证三个数字。GET /api/stats?path=/trading/ict-price-action/ 可核对该文章。响应字段为 siteUv、sitePv、postPv，计数为十进制字符串，非文章路径的 postPv 为 null。上线前不要把测试写入生产库。
4. 切回先前的 Git 版本可以撤回代码。请保留数据库，防止丢失新访问量。旧后端的停用、备份及删除需要单独处理。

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

安装依赖和主题子模块后运行以下命令。测试使用内存 PostgreSQL（PGlite），无需线上凭据。

Hexo 的 `posts/:hash/` 链接包含文章发布时间。构建和预览脚本统一使用 Vercel 的 UTC 时区，避免同一篇文章在不同机器上产生两个统计路径。首次切换时先清理 Hexo 缓存，之后使用 `npm run build` 和 `npm run server`。

```sh
npm run clean && npm run build
npm test
```

当文章增删或永久链接变化时，构建刷新 `lib/stats-pages.json`。将该文件和文章变更一并提交，保证独立的函数打包步骤也能得到最新的页面清单。
