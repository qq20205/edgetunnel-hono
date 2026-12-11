/**
 * Deno Deploy / 本地 deno run --allow-net --allow-env --unstable-kv src/server/deno.js
 * 存储默认用 Deno KV；也可以用 KV_REST_API_URL / KV_REST_API_TOKEN 指向 Upstash。
 */
import app from '../index.js'

const 执行上下文 = { waitUntil() {}, passThroughOnException() {} }

Deno.serve((request) => app.fetch(request, { ...Deno.env.toObject() }, 执行上下文))
