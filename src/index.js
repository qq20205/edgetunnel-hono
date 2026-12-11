/**
 * edgetunnel · Hono 版
 *
 * 原来 _worker.js 里一个巨大的 if / else if 分发链，现在拆成：
 *   1. 一个中间件负责「算上下文」（UUID、HOST、反代 IP、路径归一化…）
 *   2. 每个分支一条显式路由
 *   3. 协议实现留在 core/engine.js，未改动
 */
import { Hono } from 'hono'
import {
	创建上下文,
	handleBridge,
	handleVersion,
	handleWebSocket,
	handleProxyBody,
	handleLogin,
	handleAdmin,
	handleLogout,
	handleSub,
	handleLocations,
	handleRobots,
	handlePage,
} from './core/engine.js'

/**
 * @typedef {Object} Bindings
 * @property {string}  [ADMIN]      管理面板密码（也接受 admin/PASSWORD/pswd/TOKEN/KEY/UUID）
 * @property {string}  [KEY]        订阅加密密钥
 * @property {string}  [UUID]       固定 VLESS UUID
 * @property {string}  [HOST]       自定义域名，多个用逗号分隔
 * @property {string}  [PROXYIP]    反代 IP / 反代域名
 * @property {KVNamespace} [KV]     配置与日志存储
 * @property {string}  [URL]        伪装页地址
 * @property {string}  [DEBUG]      1/true 打印调试日志
 * @property {string}  [BEST_SUB]   1/true 作为优选订阅生成器
 * @property {string}  [GO2SOCKS5]  强制走 SOCKS5 的域名
 * @property {string}  [PRELOAD_RACE_DIAL]
 * @property {string}  [TCP_CONCURRENT_DIAL]
 * @property {string}  [PROXY_CONCURRENT_DIAL]
 */

const app = new Hono()

// ─────────────────────────── 上下文 ───────────────────────────
// 只算一次，后续所有 handler 共用（原来是 fetch 顶部的 30 多行）
app.use('*', async (c, next) => {
	const K = await 创建上下文(c.req.raw, c.env, c.executionCtx)
	c.set('K', K)
	await next()
})

// ─────────────────────── 一、桥接与会话 ───────────────────────
// /api/v1/session、/api/v1/ws：早期数据 / 会话换取
app.all('/api/v1/session', async (c) => (await handleBridge(c.get('K'))) ?? handlePage(c.get('K')))
app.all('/api/v1/ws', async (c) => (await handleBridge(c.get('K'))) ?? handlePage(c.get('K')))

// 根路径带 ?bridge 参数时，同样交给桥接处理（只认 GET / HEAD）
app.on(['GET', 'HEAD'], '/', async (c, next) => {
	const K = c.get('K')
	if (K.url.searchParams.has('bridge')) return handleBridge(K)
	return next()
})

// 客户端版本探测：/version?uuid=xxx
// 版本号不匹配时原逻辑会继续往下走，落到伪装页
app.all('/version', async (c) => (await handleVersion(c.get('K'))) ?? handlePage(c.get('K')))

// ─────────────────── 二、代理直连（需管理员密码） ───────────────────
// 顺序与原文一致：先 WebSocket，再 POST 的 gRPC / 叉HTTP
app.use('*', async (c, next) => {
	const K = c.get('K')
	const method = c.req.method

	if (K.管理员密码 && K.upgradeHeader === 'websocket') {
		return handleWebSocket(K)
	}

	if (
		K.管理员密码 &&
		!K.访问路径.startsWith('admin/') &&
		K.访问路径 !== 'login' &&
		method === 'POST'
	) {
		return handleProxyBody(K)
	}

	await next()
})

// ────────────────────── 三、强制 https 跳转 ──────────────────────
// 原逻辑里这一步在「代理分支」之后、「noADMIN」之前，位置保持一致
app.use('*', async (c, next) => {
	const K = c.get('K')
	// 只在真的走明文时跳转：CF 边缘、或代理转发了 x-forwarded-proto: http、或显式 FORCE_HTTPS=1
	const 明文 = K.url.protocol === 'http:'
	const 已加密 = (c.req.header('x-forwarded-proto') || '').toLowerCase() === 'https'
	const 强制 = K.env.FORCE_HTTPS === '1' || K.env.FORCE_HTTPS === 'true'
	if (明文 && !已加密 && (K.request.cf || 强制)) {
		return Response.redirect(
			K.url.href.replace(`http://${K.url.hostname}`, `https://${K.url.hostname}`),
			301,
		)
	}
	await next()
})

// ───────────────────────── 四、管理面板 ─────────────────────────
app.all('/login', (c) => handleLogin(c.get('K')))
app.all('/admin', (c) => handleAdmin(c.get('K')))
app.all('/admin/*', (c) => handleAdmin(c.get('K')))
app.all('/logout', (c) => handleLogout(c.get('K')))

// 访问 /<UUID> 也是登出（原逻辑：uuidRegex.test(访问路径)）
// 由 handlePage 兜底处理，这里不单独建路由。

// ────────────────────────── 五、订阅 ──────────────────────────
// token 不对时原逻辑同样落到伪装页
app.all('/sub', async (c) => (await handleSub(c.get('K'))) ?? handlePage(c.get('K')))

// ──────────────────────── 六、杂项接口 ────────────────────────
app.all('/locations', async (c) => (await handleLocations(c.get('K'))) ?? handlePage(c.get('K')))
app.get('/robots.txt', () => handleRobots())

// ───────────────── 七、兜底：快速订阅 / 伪装页 ─────────────────
// 剩下的所有路径：http→https、noADMIN、KEY 快速订阅跳转、noKV、反向代理伪装页
app.all('*', (c) => handlePage(c.get('K')))

// ────────────────────────── 错误处理 ──────────────────────────
app.onError((err, c) => {
	console.error('[hono]', err && err.stack ? err.stack : err)
	return c.text('Internal Server Error', 500)
})

app.notFound((c) => c.text('Not Found', 404))

export default app