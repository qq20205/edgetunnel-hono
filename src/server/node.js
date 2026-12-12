/**
 * Node / Docker / VPS / Heroku / Railway 之类
 *
 *   STORAGE=redis KV_REST_API_URL=... KV_REST_API_TOKEN=... node src/server/node.js
 *   STORAGE=memory node src/server/node.js
 *
 * 这里补上 Cloudflare 有、Node 没有的两样东西：
 *   · 出站 TCP（net.connect）  → 挂到 request.平台TCP
 *   · WebSocket 升级（ws 库）  → 监听 upgrade，注入 __平台WebSocket对
 */
import { serve } from '@hono/node-server'
import app from '../index.js'
import { 挂载WebSocket升级, 创建TCP连接, 修正编码头 } from './node-platform.js'

const port = Number(process.env.PORT || 8787)
const 环境 = { ...process.env }
const 执行上下文 = {
	waitUntil(promise) {
		Promise.resolve(promise).catch(() => {})
	},
	passThroughOnException() {},
}

const 服务器 = serve(
	{
		port,
		fetch: (request) => {
			// 让引擎里的 创建请求TCP连接器 能拿到 Node 的实现
			request.平台TCP = 创建TCP连接
			return app.fetch(request, 环境, 执行上下文).then(修正编码头)
		},
	},
	(info) => console.log(`edgetunnel-hono 已启动: http://localhost:${info.port}`),
)

挂载WebSocket升级(服务器, (请求, env, ctx) => app.fetch(请求, env, ctx), () => 环境)