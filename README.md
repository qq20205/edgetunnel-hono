# edgetunnel · Hono 版

把 [cmliu/edgetunnel](https://github.com/cmliu/edgetunnel) 那个 5 MB、3.4 万行的 `_worker.js` 拆成 **Hono 路由 + 协议引擎**两层。协议实现一行没改，只把 HTTP 分发那 540 行重新组织了一遍。

## 目录结构

```
edgetunnel-hono/
├── src/
│   ├── index.js          # Hono 应用：路由表、中间件、错误处理（131 行）
│   └── core/
│       └── engine.js     # 常量 + 134 个协议函数 + 每个分支一个 handler
├── wrangler.toml
├── package.json
└── .dev.vars.example
```

`engine.js` 里原来 `export default { async fetch(request, env, ctx) { ... } }` 那一段，现在是：

- `创建上下文(request, env, ctx)` —— 原来 fetch 开头 30 多行的 UUID/HOST/反代 IP/路径归一化，抽成一个函数，由中间件调用一次；
- `handleBridge`、`handleVersion`、`handleWebSocket`、`handleProxyBody`、`handleLogin`、`handleAdmin`、`handleLogout`、`handleSub`、`handleLocations`、`handleRobots`、`handlePage` —— 每个 `else if` 分支一个。

## 路由对照

| 原判断条件 | 现在的路由 | 处理器 |
| --- | --- | --- |
| `api/v1/session`、`api/v1/ws`、`/?bridge` | `app.all('/api/v1/session')`、`app.all('/api/v1/ws')`、`app.on(['GET','HEAD'], '/')` | `handleBridge` |
| `version` | `app.all('/version')` | `handleVersion` |
| `Upgrade: websocket` + 有管理员密码 | `app.use('*')` 中间件 | `handleWebSocket` |
| POST 且非 `admin/*`、非 `login` | `app.use('*')` 中间件 | `handleProxyBody` |
| `login` | `app.all('/login')` | `handleLogin` |
| `admin`、`admin/*` | `app.all('/admin')`、`app.all('/admin/*')` | `handleAdmin` |
| `logout`、路径是 UUID | `app.all('/logout')` + 兜底里的 UUID 判断 | `handleLogout` / `handlePage` |
| `sub` | `app.all('/sub')` | `handleSub` |
| `locations` | `app.all('/locations')` | `handleLocations` |
| `robots.txt` | `app.get('/robots.txt')` | `handleRobots` |
| 其余全部 | `app.all('*')` | `handlePage`（http→https、noADMIN、KEY 快速订阅、noKV、伪装页反代） |

中间件顺序照抄原逻辑：上下文 → 桥接/版本 → WebSocket 与 POST 代理 → https 跳转 → 面板/订阅/杂项 → 兜底。

## 本地跑

```bash
npm install
cp .dev.vars.example .dev.vars   # 填 ADMIN / KEY
npm run dev                      # 默认 http://localhost:8787
```

要测面板和 https 跳转，用 HTTPS 起：

```bash
npx wrangler dev --local --local-protocol https
```

## 部署

```bash
npx wrangler login
npx wrangler deploy
```

绑定 KV 时把 `wrangler.toml` 里那段注释放开，`binding` 必须叫 `KV`：

```toml
[[kv_namespaces]]
binding = "KV"
id = "你的命名空间 id"
```

变量跟原版完全一致：`ADMIN`（也接受 `PASSWORD`/`pswd`/`TOKEN`/`KEY`/`UUID`）、`KEY`、`UUID`、`HOST`、`PROXYIP`、`URL`、`DEBUG`、`BEST_SUB`、`GO2SOCKS5`、`PRELOAD_RACE_DIAL`、`TCP_CONCURRENT_DIAL`、`PROXY_CONCURRENT_DIAL`。

## 几个说明

**为什么引擎留在一个文件里。** 那 134 个函数互相调用（`forwardataTCP` 会调到 `socks5Connect`、`TlsClient`、`创建上行Grain合包流`……），拆成多模块需要手工接几百条 import，收益是目录好看，风险是把能跑的代码改坏。现在这一层是"上游同步单元"：上游改了 `_worker.js`，重新跑一次拆分脚本替换 `engine.js` 即可，`index.js` 不受影响。

**体积。** 源码 5 MB / 3.4 万行，`wrangler deploy --dry-run` 打包后 487 KiB，gzip 105 KiB，没超过 Worker 的限制。

**已验证。** 本地 `wrangler dev` 起服务，实测通过：`/robots.txt`、`/login`（POST 密码 → `{"success":true}` + Set-Cookie）、`/admin`（面板页）、`/admin/log.json`、`/admin/config.json`（GET/POST）、`/admin/cf.json`、`/admin/ADD.txt`、`/?bridge=1`（桥接页）、`POST /random`（叉HTTP → 400 Invalid request）、http 访问 301 跳 https、token 错误的 `/sub` 落回伪装页。日志零报错。

**落空要显式回退。** 原代码里 `version`、`sub`、`locations` 三个分支在条件不满足时没有 return，会自然落到后面的伪装页；Hono 的 handler 返回 `undefined` 会直接 500，所以这三处写成了 `(await handleX(K)) ?? handlePage(K)`。

## 许可

上游是 Apache-2.0（含附加条款），本仓库沿用，`LICENSE` 请从上游一并带走。