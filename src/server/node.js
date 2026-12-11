/**
 * Node / Docker / 任何支持 node:http 的平台
 *   STORAGE=redis KV_REST_API_URL=... KV_REST_API_TOKEN=... node src/server/node.js
 *   STORAGE=memory node src/server/node.js
 */
import { serve } from '@hono/node-server'
import app from '../index.js'

const port = Number(process.env.PORT || 8787)

serve(
	{
		port,
		fetch: (request) =>
			app.fetch(request, process.env, {
				waitUntil(promise) {
					Promise.resolve(promise).catch(() => {})
				},
				passThroughOnException() {},
			}),
	},
	(info) => console.log(`edgetunnel-hono 已启动: http://localhost:${info.port}`),
)
