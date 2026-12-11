/**
 * 存储适配层
 *
 * 引擎只用到两个方法：get(key) → string | null、put(key, value)。
 * 这里把它抽象出来，让同一份代码能在 Cloudflare 之外跑：
 *
 *   1. env.KV                    Cloudflare Workers KV，或任何实现了 get/put 的对象
 *   2. Upstash / Vercel KV REST  KV_REST_API_URL + KV_REST_API_TOKEN（或 UPSTASH_ 前缀）
 *   3. Deno KV                   Deno.openKv()，Deno Deploy 和本地 deno run 都能用
 *   4. 内存                      STORAGE=memory，重启即丢，仅用于本地调试
 *
 * 解析顺序：显式绑定 > 显式 STORAGE > 自动探测 > 无（面板降级为 noKV 提示）
 */

const 键前缀 = 'edgetunnel:';

/** 内存存储：进程内 Map，进程没了数据就没了 */
function 创建内存存储() {
	const 表 = new Map();
	console.warn('[storage] 使用内存存储，重启后配置与日志会丢失，仅适合本地调试');
	return {
		类型: 'memory',
		async get(键) {
			return 表.has(键) ? 表.get(键) : null;
		},
		async put(键, 值) {
			表.set(键, 值);
		},
		async delete(键) {
			表.delete(键);
		},
		async list() {
			return [...表.keys()].map((name) => ({ name }));
		},
	};
}

/** Upstash / Vercel KV 的 REST 协议：GET /get/:key、POST /set/:key */
function 创建REST存储({ url, token }) {
	const 基址 = url.replace(/\/$/, '');
	const 请求头 = { Authorization: `Bearer ${token}` };

	async function 调用(路径, 初始化 = {}) {
		const 响应 = await fetch(`${基址}${路径}`, { ...初始化, headers: { ...请求头, ...(初始化.headers || {}) } });
		if (!响应.ok) throw new Error(`存储请求失败 ${响应.status} ${await 响应.text()}`);
		return 响应.json();
	}

	return {
		类型: 'redis',
		async get(键) {
			const 结果 = await 调用(`/get/${encodeURIComponent(键前缀 + 键)}`);
			return 结果.result ?? null;
		},
		async put(键, 值) {
			await 调用(`/set/${encodeURIComponent(键前缀 + 键)}`, { method: 'POST', body: String(值) });
		},
		async delete(键) {
			await 调用(`/del/${encodeURIComponent(键前缀 + 键)}`, { method: 'POST' });
		},
	};
}

/** Deno KV：键是数组，这里统一加前缀变成 [前缀+键] */
function 创建Deno存储(kv) {
	return {
		类型: 'deno',
		async get(键) {
			const 结果 = await kv.get([键前缀 + 键]);
			return 结果.value ?? null;
		},
		async put(键, 值) {
			await kv.set([键前缀 + 键], String(值));
		},
		async delete(键) {
			await kv.delete([键前缀 + 键]);
		},
	};
}

function 取REST配置(env) {
	const url = env.KV_REST_API_URL || env.UPSTASH_REDIS_REST_URL || env.REDIS_REST_URL;
	const token = env.KV_REST_API_TOKEN || env.UPSTASH_REDIS_REST_TOKEN || env.REDIS_REST_TOKEN;
	if (url && token) return { url, token };
	return null;
}

/**
 * 解析出唯一存储实例。拿不到就返回 undefined，
 * 引擎看到 env.KV 不存在会走原来的 noKV 提示。
 */
export async function 解析存储(env) {
	if (env.KV && typeof env.KV.get === 'function') return env.KV;

	const 模式 = String(env.STORAGE || '').toLowerCase();
	const rest = 取REST配置(env);
	const 有DenoKV = typeof globalThis.Deno?.openKv === 'function';

	if (模式 === 'memory') return 创建内存存储();
	if (模式 === 'deno') {
		if (!有DenoKV) throw new Error('STORAGE=deno，但当前运行时没有 Deno.openKv');
		return 创建Deno存储(await globalThis.Deno.openKv(env.DENO_KV_PATH || undefined));
	}
	if (rest && (模式 === '' || 模式 === 'redis' || 模式 === 'upstash' || 模式 === 'vercel')) {
		return 创建REST存储(rest);
	}
	if (模式 === '' && 有DenoKV) {
		return 创建Deno存储(await globalThis.Deno.openKv());
	}
	return undefined;
}

/** 把解析结果挂回 env，不修改调用方传进来的对象 */
export async function 注入存储(env) {
	const 存储 = await 解析存储(env);
	if (!存储 || 存储 === env.KV) return env;
	return { ...env, KV: 存储 };
}