/**
 * Node 端平台能力实现
 *
 * 把 Cloudflare 的两样东西用 Node 原生能力补出来：
 *   · Socket  —— net.connect 包成 CF 的 { readable, writable, opened, closed, close }
 *   · WebSocketPair —— 由 ws 库在 upgrade 时建立，服务端门面复刻 CF 的 accept / addEventListener
 */

import net from 'node:net'
import { WebSocket, WebSocketServer } from 'ws'

/**
 * undici 的 Response 只接受 200–599，而 Workers 用 101 表示「升级成功」。
 * 这里包一层：101 内部降级成 200 并打标记，upgrade 处理里认标记即可。
 */
function 安装101兼容() {
	if (globalThis.__已装101兼容) return;
	const 原生Response = globalThis.Response;
	class 兼容Response extends 原生Response {
		constructor(body, init) {
			if (init && init.status === 101) {
				const { status, webSocket, ...其余 } = init;
				super(body, { ...其余, status: 200 });
				Object.defineProperty(this, '__升级响应', { value: true, enumerable: false });
			} else {
				super(body, init);
			}
		}
	}
	globalThis.Response = 兼容Response;
	globalThis.__已装101兼容 = true;
}

安装101兼容()

/** 判断业务是否真的接受了升级 */
function 是升级响应(响应) {
	if (!响应) return false;
	if (响应.__升级响应 === true) return true;
	try {
		return 响应.status === 101;
	} catch {
		return false;
	}
}

/**
 * Node / Deno 的 fetch 会自动解压 gzip/br，但上游的 content-encoding / content-length
 * 头会被原样带出来，于是响应体被 content-length 截断（面板页面只剩开头一截）。
 * CF Workers 的 fetch 不解压，所以原版没这个问题。这里把这两个头摘掉。
 */
export function 修正编码头(响应) {
	if (!响应 || !响应.headers || !响应.headers.has('content-encoding')) return 响应;
	const 头 = new Headers(响应.headers);
	头.delete('content-encoding');
	头.delete('content-length');
	return new Response(响应.body, { status: 响应.status, statusText: 响应.statusText, headers: 头 });
}

/** CF 的 connect(options) → Socket */
export function 创建TCP连接({ hostname, port }, init = {}) {
	const 套接字 = net.connect({ host: hostname, port, ...init })
	if (process.env.TCP_DEBUG) console.log('[tcp] connect', hostname, port)
	套接字.on('data', (b) => { if (process.env.TCP_DEBUG) console.log('[tcp] recv', hostname, b.length) })
	套接字.on('error', (e) => { if (process.env.TCP_DEBUG) console.log('[tcp] err', hostname, e.code) })
	套接字.on('connect', () => { if (process.env.TCP_DEBUG) console.log('[tcp] connected', hostname) })

	const opened = new Promise((resolve, reject) => {
		套接字.once('connect', () =>
			resolve({
				remoteAddress: 套接字.remoteAddress,
				localAddress: 套接字.localAddress,
				remotePort: 套接字.remotePort,
				localPort: 套接字.localPort,
			}),
		)
		套接字.once('error', reject)
	})
	// 调用方不一定 await opened，避免 unhandledRejection
	opened.catch(() => {})

	const closed = new Promise((resolve) => {
		套接字.once('close', resolve)
		套接字.once('error', () => resolve())
	})

	const readable = new ReadableStream({
		start(控制器) {
			套接字.on('data', (块) => {
				try {
					控制器.enqueue(new Uint8Array(块))
				} catch {
					/* 流已关闭 */
				}
			})
			套接字.once('end', () => {
				try {
					控制器.close()
				} catch {
					/* 已关闭 */
				}
			})
			套接字.once('error', (错误) => {
				try {
					控制器.error(错误)
				} catch {
					/* 已关闭 */
				}
			})
		},
		cancel() {
			套接字.destroy()
		},
	})

	const writable = new WritableStream({
		write(块) {
			if (process.env.TCP_DEBUG) console.log('[tcp] write', hostname, 块?.byteLength ?? 块?.length)
			return new Promise((resolve, reject) => {
				if (套接字.destroyed) return reject(new Error('socket closed'))
				套接字.write(块, (错误) => (错误 ? reject(错误) : resolve()))
			})
		},
		close() {
			return new Promise((resolve) => 套接字.end(resolve))
		},
		abort() {
			套接字.destroy()
		},
	})

	return {
		readable,
		writable,
		opened,
		closed,
		close() {
			套接字.destroy()
			return closed
		},
	};
}

/**
 * CF 风格的服务端 WebSocket 门面
 * 消息可能先于 accept() 到达，所以先入队，accept 后再统一派发
 */
class 服务端WebSocket门面 {
	constructor(原生) {
		this.原生 = 原生;
		this.readyState = WebSocket.OPEN;
		this.监听 = { message: new Set(), close: new Set(), error: new Set(), open: new Set() };
		this.已接受 = false;
		this.待派发 = [];
		this.派发中 = false;

		原生.on('message', (数据, 是二进制) => {
			const 载荷 = 是二进制 ? new Uint8Array(数据) : 数据.toString();
			this.投递({ data: 载荷 });
		});
		原生.on('close', (代码, 原因) => {
			this.readyState = WebSocket.CLOSED;
			this.投递({ type: 'close', code: 代码, reason: 原因?.toString?.() || '' });
		});
		原生.on('error', (错误) => {
			this.投递({ type: 'error', error: 错误 });
		});
	}

	投递(事件) {
		if (!this.已接受) {
			this.待派发.push(事件);
			return;
		}
		this.派发(事件);
	}

	派发(事件) {
		const 类型 = 事件.type || 'message';
		const 集合 = this.监听[类型];
		if (!集合) return;
		const 包装 = { ...事件, type: 类型, target: this, currentTarget: this };
		for (const 处理器 of 集合) {
			try {
				处理器(包装);
			} catch (错误) {
				console.error('[ws] 处理器异常', 错误);
			}
		}
	}

	accept() {
		if (this.已接受) return;
		this.已接受 = true;
		const 队列 = this.待派发;
		this.待派发 = [];
		for (const 事件 of 队列) this.派发(事件);
	}

	send(数据) {
		if (this.原生.readyState !== WebSocket.OPEN) throw new Error('WebSocket is not open');
		this.原生.send(数据);
	}

	close(代码 = 1000, 原因 = '') {
		this.readyState = WebSocket.CLOSED;
		try {
			this.原生.close(代码, 原因);
		} catch {
			/* 已关闭 */
		}
	}

	addEventListener(类型, 处理器) {
		this.监听[类型]?.add(处理器);
	}

	removeEventListener(类型, 处理器) {
		this.监听[类型]?.delete(处理器);
	}
}

/**
 * 在 http server 上挂 upgrade 处理：握手交给 ws，门面注入 request 后交给 Hono
 * @param {import('node:http').Server} 服务器
 * @param {(req: Request, env: any, ctx: any) => Promise<Response>} 处理
 */
export function 挂载WebSocket升级(服务器, 处理, 取环境) {
	const wss = new WebSocketServer({ noServer: true });

	服务器.on('upgrade', (请求, 套接字, 头部) => {
		// 非 WebSocket 的 upgrade（比如 HTTP/2）直接拒绝
		if ((请求.headers.upgrade || '').toLowerCase() !== 'websocket') {
			套接字.destroy();
			return;
		}

		wss.handleUpgrade(请求, 套接字, 头部, async (原生ws) => {
			const 地址 = new URL(请求.url, `http://${请求.headers.host || 'localhost'}`);
			const 头 = new Headers();
			for (const [键, 值] of Object.entries(请求.headers)) {
				if (Array.isArray(值)) 值.forEach((单个) => 头.append(键, 单个));
				else if (值 !== undefined) 头.set(键, 值);
			}
			头.set('Upgrade', 'websocket');

			const 门面 = new 服务端WebSocket门面(原生ws);
			const 客户端 = {
				// 客户端这一半只作为 101 响应的载体，引擎不会真的往它写
				readyState: WebSocket.OPEN,
				accept() {},
				send() {},
				close() {},
				addEventListener() {},
				removeEventListener() {},
			};

			globalThis.__平台WebSocket对 = () => ({ 0: 客户端, 1: 门面 });

			const 请求对象 = new Request(地址, { method: 'GET', headers: 头 });
			请求对象.平台TCP = 创建TCP连接;

			try {
				const 响应 = await 处理(请求对象, 取环境(), { waitUntil() {}, passThroughOnException() {} });
				// 101 已经由 ws 完成握手，这里只吞掉响应体；其它状态码说明升级被业务拒绝
				if (!是升级响应(响应) && !门面.已接受) {
					try {
						await 响应.body?.cancel();
					} catch {
						/* ignore */
					}
					原生ws.close(1008, 'rejected');
				}
			} catch (错误) {
				console.error('[ws] 处理异常', 错误);
				try {
					原生ws.close(1011, 'internal error');
				} catch {
					/* ignore */
				}
			} finally {
				globalThis.__平台WebSocket对 = undefined;
			}
		});
	});
}