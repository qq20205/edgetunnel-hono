/**
 * Deno Deploy / 本地
 *   deno run --allow-net --allow-env --allow-read --unstable-kv src/server/deno.js
 *
 * 存储默认走 Deno KV（STORAGE=deno）；也可以用 KV_REST_API_URL / KV_REST_API_TOKEN 指向 Upstash。
 * WebSocket 用 Deno.upgradeWebSocket，出站 TCP 用 Deno.connect，都在 deno-platform.js 里。
 */
import app from '../index.js'
import { 处理WebSocket请求, 创建TCP连接, 安装101兼容, 修正编码头 } from './deno-platform.js'

安装101兼容()

const 环境 = Deno.env.toObject()
const 执行上下文 = {
	waitUntil(promise) {
		Promise.resolve(promise).catch(() => {})
	},
	passThroughOnException() {},
}
const port = Number(环境.PORT || 8787)

Deno.serve({ port }, (request) => {
	if ((request.headers.get('upgrade') || '').toLowerCase() === 'websocket') {
		return 处理WebSocket请求(request, app, 环境, 执行上下文)
	}
	request.平台TCP = 创建TCP连接
	return app.fetch(request, 环境, 执行上下文).then(修正编码头)
})

console.log(`edgetunnel-hono 已启动(Deno): http://localhost:${port}`)