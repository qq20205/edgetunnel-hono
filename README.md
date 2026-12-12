# edgetunnel · Hono 版

把 [cmliu/edgetunnel](https://github.com/cmliu/edgetunnel) 那个 5 MB、3.4 万行的 `_worker.js` 拆成 **Hono 路由 + 协议引擎**两层。协议实现一行没改，只把 HTTP 分发那 540 行重新组织了一遍。

## 目录结构

```
edgetunnel-hono/
├── src/
│   ├── index.js            # Hono 应用：路由表、中间件、错误处理
│   ├── core/
│   │   ├── engine.js       # 常量 + 134 个协议函数 + 每个分支一个 handler
│   │   ├── storage.js      # 存储适配：CF KV / Upstash / Deno KV / 内存
│   │   └── md5.js          # 纯 JS MD5（Node、Deno 的 WebCrypto 不提供）
│   └── server/             # 非 Workers 平台的入口
│       ├── node.js         # @hono/node-server
│       ├── deno.js         # Deno.serve
│       └── vercel.js       # Vercel Edge Function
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

原版变量全部保留：`ADMIN`（也接受 `PASSWORD`/`pswd`/`TOKEN`/`KEY`/`UUID`）、`KEY`、`UUID`、`HOST`、`PROXYIP`、`URL`、`DEBUG`、`BEST_SUB`、`GO2SOCKS5`、`PRELOAD_RACE_DIAL`、`TCP_CONCURRENT_DIAL`、`PROXY_CONCURRENT_DIAL`。

新增的（都可选）：

| 变量 | 用途 |
| --- | --- |
| `STORAGE` | `redis` / `deno` / `memory`，不填则自动探测 |
| `KV_REST_API_URL`、`KV_REST_API_TOKEN` | Upstash / Vercel KV 的 REST 地址与令牌，也认 `UPSTASH_REDIS_REST_URL` 等前缀 |
| `DENO_KV_PATH` | Deno KV 的本地路径，默认用内置默认库 |
| `FORCE_HTTPS` | 自建环境想强制跳 https 时设 `1` |

## 非 Cloudflare 平台

存储没有写死成 `env.KV`，而是走一层适配（`src/core/storage.js`）。解析顺序：

1. `env.KV` —— Cloudflare Workers KV，或任何实现了 `get`/`put` 的对象；
2. `KV_REST_API_URL` + `KV_REST_API_TOKEN`（也认 `UPSTASH_` 前缀）—— Upstash Redis REST、Vercel KV 都是这套协议；
3. `STORAGE=file` —— 落盘到 `KV_FILE_PATH`（默认 `data/kv.json`），临时文件 + rename 原子写，自建 VPS / Docker 用这个；
4. `STORAGE=deno` —— `Deno.openKv()`，Deno Deploy 与本地 `deno run` 都能用；
5. `STORAGE=memory` —— 进程内 Map，重启即丢，只给本地调试；
6. 都没有 —— 面板降级成原来的 noKV 提示，代理和订阅照常。

### Node / Docker

```bash
npm i
STORAGE=redis KV_REST_API_URL=https://xxx.upstash.io KV_REST_API_TOKEN=xxx \
ADMIN=你的密码 KEY=你的密钥 PORT=8787 node src/server/node.js
```

没有 Redis 就先 `STORAGE=memory` 跑通再说。Node 的 WebCrypto 不支持 MD5，引擎里的 `MD5MD5` 会自动降级到 `src/core/md5.js` 的纯 JS 实现，结果一致（已对 `crypto.createHash('md5')` 逐个比对过）。

### Deno

```bash
deno run --allow-net --allow-env --allow-read src/server/deno.js
```

Deno 原生就有两个对应 API，比 Node 还直接：`Deno.connect()` 和 `Deno.upgradeWebSocket()`。实现放在 `src/server/deno-platform.js`，踩到的两个坑：

- `Deno.upgradeWebSocket(request)` 之后原 request 就废了（再读 header 报 `Request closed`），所以升级前先把 url 和 header 抄一份给引擎；
- `upgradeWebSocket` 返回时 socket 的 `readyState` 还是 `CONNECTING(0)`，引擎会拿它跟 `WebSocket.OPEN(1)` 比，于是判成「客户端已关闭」直接抛 `connection superseded`。门面里把 `readyState` 做成 getter，握手期一律当 1。

Deno KV 默认只在 `STORAGE=deno` 时启用；想用 Upstash 就换成两个 REST 变量。

### Vercel

`src/server/vercel.js` 放到 `api/index.js`（或改 `vercel.json` 的 rewrite），绑 Upstash 的两个环境变量即可。

### 自建时要注意的几点

- **https 跳转**：原版见到 `http:` 就 301。自建环境在反向代理后面，内部往往是明文，照抄会死循环。现在只在「Cloudflare 边缘（有 `request.cf`）」或「显式 `FORCE_HTTPS=1`」时跳转；`x-forwarded-proto: https` 时直接放行。

- **WebSocket 代理在 Node 上是能跑的**。VLESS over WS 原先依赖两个 Workers 专有能力，现在都在 `src/core/platform.js` 里做成了注入点：

  | Workers | Node（`src/server/node-platform.js`） |
  | --- | --- |
  | `request.fetcher.connect()` | `net.connect()` 包成 `{ readable, writable, opened, closed, close }` |
  | `new WebSocketPair()` | `ws` 库在 `upgrade` 时建连，服务端门面复刻 `accept` / `addEventListener` / `send` / `close` |

  引擎本身一行协议逻辑没动：只把 `创建请求TCP连接器` 换成 `取TCP连接器(request)`，把 `new WebSocketPair()` 换成 `创建WebSocket对()`。

  另外 undici 的 `Response` 拒绝 101，`安装101兼容()` 会把引擎返回的 101 降级成带标记的 200，`upgrade` 处理里认标记（或认「门面已 accept」）就算升级成功。

- **Deno 的 WS 还没接**。`src/server/deno.js` 目前只起了 HTTP（面板/订阅/管理接口可用）；要跑代理得用 `Deno.connect` + `Deno.upgradeWebSocket` 再写一份 `node-platform.js` 的等价物。本机没有 deno，未实测，所以没往里塞没验证过的代码。

## 几个说明

**为什么引擎留在一个文件里。** 那 134 个函数互相调用（`forwardataTCP` 会调到 `socks5Connect`、`TlsClient`、`创建上行Grain合包流`……），拆成多模块需要手工接几百条 import，收益是目录好看，风险是把能跑的代码改坏。现在这一层是"上游同步单元"：上游改了 `_worker.js`，重新跑一次拆分脚本替换 `engine.js` 即可，`index.js` 不受影响。

**体积。** 源码 5 MB / 3.4 万行，`wrangler deploy --dry-run` 打包后 487 KiB，gzip 105 KiB，没超过 Worker 的限制。

**已验证。** 两套运行环境都跑过：

- `wrangler dev --local`（CF 模拟）：`/admin` 面板、`/admin/config.json`、`/admin/log.json`、`/login` 全部 200，KV 读写正常，日志零报错；
- `node src/server/node.js` + `STORAGE=memory`：`/login` 返回 `{"success":true}`、`/admin` 出面板、`/admin/ADD.txt` 生成优选 IP、`/admin/config.json` 读写、`/sub?token=bad` 落回伪装页，零报错；
- **Node 上的真代理端到端**：`ws://127.0.0.1:PORT/<uuid>` 握手 101 → 服务端 `accept()` → `net.connect` 出站 → 发出 VLESS 首包 → 目标站返回的 890 字节原样从 WebSocket 推回客户端。也就是说拿这个 Node 服务当 VLESS 节点是通的，不只是面板能开。

CF 侧其它接口：`/robots.txt`、`/login`（POST 密码 → `{"success":true}` + Set-Cookie）、`/admin`（面板页）、`/admin/log.json`、`/admin/config.json`（GET/POST）、`/admin/cf.json`、`/admin/ADD.txt`、`/?bridge=1`（桥接页）、`POST /random`（叉HTTP → 400 Invalid request）、http 访问 301 跳 https、token 错误的 `/sub` 落回伪装页。日志零报错。

**落空要显式回退。** 原代码里 `version`、`sub`、`locations` 三个分支在条件不满足时没有 return，会自然落到后面的伪装页；Hono 的 handler 返回 `undefined` 会直接 500，所以这三处写成了 `(await handleX(K)) ?? handlePage(K)`。

## 许可

上游是 Apache-2.0（含附加条款），本仓库沿用，`LICENSE` 请从上游一并带走。