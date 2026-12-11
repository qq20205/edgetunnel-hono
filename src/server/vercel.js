/**
 * Vercel Edge Function：放到 api/index.js，vercel.json 里 rewrite 到 /api/index
 * 存储用 Upstash / Vercel KV 的 REST（KV_REST_API_URL + KV_REST_API_TOKEN）
 */
import { handle } from 'hono/vercel'
import app from '../index.js'

export const config = { runtime: 'edge' }

const 处理 = handle(app)
export const GET = 处理
export const POST = 处理
export const PUT = 处理
export const DELETE = 处理
export const HEAD = 处理
export const OPTIONS = 处理
