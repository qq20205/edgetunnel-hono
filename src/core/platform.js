/**
 * 平台能力注入点
 *
 * 引擎只认两个平台能力：
 *   1. 出站 TCP —— Workers 上是 request.fetcher.connect()，Node 上是 net.connect
 *   2. WebSocket 服务端 —— Workers 上是 WebSocketPair，Node 上由 ws 库模拟
 *
 * 两边接口都对齐 Cloudflare 的形态（Socket: readable/writable/opened/closed/close；
 * WebSocket: accept/send/close/addEventListener），所以引擎代码不用改。
 */

/** 取出站 TCP 连接器，签名 (options: {hostname, port}, init?) => Socket */
export function 取TCP连接器(request) {
	const 原生 = request && request.fetcher;
	if (原生 && typeof 原生.connect === 'function') {
		return (options, init) => (init === undefined ? 原生.connect(options) : 原生.connect(options, init));
	}

	// 由各平台入口挂在 request 上的实现（Node / Deno）
	const 注入 = request && request.平台TCP;
	if (typeof 注入 === 'function') return 注入;

	throw new Error('当前平台没有可用的出站 TCP 连接器：Cloudflare 上需要 request.fetcher.connect，自建环境由入口注入 net.connect');
}

/** 建一对 WebSocket：返回 { 0: client, 1: server } */
export function 创建WebSocket对() {
	if (typeof WebSocketPair !== 'undefined') return new WebSocketPair();

	const 注入 = globalThis.__平台WebSocket对;
	if (typeof 注入 === 'function') return 注入();

	throw new Error('当前平台不支持 WebSocket 升级：Cloudflare 用 WebSocketPair，自建环境由入口提供 ws 模拟');
}