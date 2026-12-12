/**
 * Deno 端平台能力实现
 *
 * Deno 原生就有对应 API，比 Node 还省事：
 *   · 出站 TCP —— Deno.connect({hostname, port})
 *   · WebSocket —— Deno.upgradeWebSocket(request)，返回 { socket, response }
 *
 * 差别只在形状：Deno.Conn 是 read()/write() 方法，CF 要 readable/writable 流；
 * Deno 的 socket 在 upgrade 时就活了，而 CF 还要显式 accept()。
 */

/** undici/WHATWG 的 Response 不接受 101，降级成带标记的 200 */
export function 安装101兼容() {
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
export function 创建TCP连接({ hostname, port }) {
	const 连接 = Deno.connect({ hostname, port, transport: 'tcp' });

	const opened = 连接.then((conn) => ({
		remoteAddress: conn.remoteAddr?.hostname,
		localAddress: conn.localAddr?.hostname,
		remotePort: conn.remoteAddr?.port,
		localPort: conn.localAddr?.port,
	}));
	opened.catch(() => {});

	let 已关 = false;
	let 标记已关;
	const closed = new Promise((resolve) => {
		标记已关 = resolve;
	});

	const readable = new ReadableStream({
		async start(控制器) {
			let conn;
			try {
				conn = await 连接;
			} catch (错误) {
				控制器.error(错误);
				return;
			}
			const 缓冲 = new Uint8Array(32 * 1024);
			try {
				while (!已关) {
					const n = await conn.read(缓冲);
					if (n === null) break;
					控制器.enqueue(缓冲.slice(0, n));
				}
				控制器.close();
			} catch (错误) {
				if (!已关) 控制器.error(错误);
			} finally {
				已关 = true;
				标记已关();
			}
		},
		cancel() {
			关闭();
		},
	});

	const writable = new WritableStream({
		async write(块) {
			const conn = await 连接;
			const 数据 = 块 instanceof Uint8Array ? 块 : new Uint8Array(块);
			let 已写 = 0;
			while (已写 < 数据.byteLength) 已写 += await conn.write(数据.subarray(已写));
		},
		close() {
			关闭();
		},
		abort() {
			关闭();
		},
	});

	function 关闭() {
		if (已关) return;
		已关 = true;
		标记已关();
		连接.then((conn) => {
				try {
					conn.close();
				} catch {
					/* 已关闭 */
				}
			}).catch(() => {});
	}

	return {
		readable,
		writable,
		opened,
		closed,
		close: 关闭,
	};
}

/** CF 风格的服务端 WebSocket 门面（Deno 的 socket 在升级时已活，accept 只补派发） */
class 服务端WebSocket门面 {
	constructor(原生) {
		this.原生 = 原生;
		this.已关闭 = false;
		this.监听 = { message: new Set(), close: new Set(), error: new Set(), open: new Set() };
		this.已接受 = false;
		this.待派发 = [];

		原生.addEventListener('message', (事件) => {
			const 数据 = 事件.data;
			this.投递({ data: typeof 数据 === 'string' ? 数据 : new Uint8Array( 数据 instanceof ArrayBuffer ? 数据 : 数据.buffer ?? 数据) });
		});
		原生.addEventListener('close', (事件) => {
			this.已关闭 = true;
			this.投递({ type: 'close', code: 事件.code, reason: 事件.reason || '' });
		});
		原生.addEventListener('error', (事件) => {
			// 正常关闭后 Deno 还会补一个 error 事件，别往上抛
			if (this.已关闭) return;
			const 错误 = 事件?.error instanceof Error
				? 事件.error
				: new Error(事件?.message || 事件?.reason || 'websocket error');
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
		this.原生.send(数据);
	}

	/** Deno 的 socket 在握手响应发出前是 CONNECTING(0)，对引擎来说都算可用 */
	get readyState() {
		return this.已关闭 ? 3 : 1;
	}

	close(代码 = 1000, 原因 = '') {
		this.已关闭 = true;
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
 * 处理一次 WebSocket 升级：先跟 Deno 握手拿到 socket 和 101 response，
 * 再把门面交给 Hono，最后把引擎的 101 换回 Deno 认的那个 response。
 */
export async function 处理WebSocket请求(request, app, env, ctx) {
	// Deno.upgradeWebSocket 之后原 request 就废了（再读 header 会 Request closed），
	// 所以先把 url / header 抄一份出来给引擎用。
	const 快照头 = new Headers();
	for (const [键, 值] of request.headers) 快照头.set(键, 值);
	const 引擎请求 = new Request(request.url, { method: 'GET', headers: 快照头 });
	引擎请求.平台TCP = 创建TCP连接;

	const { socket, response: 升级响应 } = Deno.upgradeWebSocket(request);

	const 门面 = new 服务端WebSocket门面(socket);
	const 客户端壳 = {
		readyState: 1,
		accept() {},
		send() {},
		close() {},
		addEventListener() {},
		removeEventListener() {},
	};

	let 已用掉 = false;
	globalThis.__平台WebSocket对 = () => {
		已用掉 = true;
		return { 0: 客户端壳, 1: 门面 };
	};

	try {
		const 结果 = await app.fetch(引擎请求, env, ctx);
		try {
			await 结果?.body?.cancel();
		} catch {
			/* ignore */
		}
		if (!已用掉) {
			// 引擎没建对，说明这次升级被业务拒绝
			try {
				socket.close(1008, 'rejected');
			} catch {
				/* ignore */
			}
		}
		return 升级响应;
	} catch (错误) {
		console.error('[ws] 处理异常', 错误);
		try {
			socket.close(1011, 'internal error');
		} catch {
			/* ignore */
		}
		return 升级响应;
	} finally {
		globalThis.__平台WebSocket对 = undefined;
	}
}