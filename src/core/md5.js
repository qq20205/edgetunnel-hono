/**
 * 纯 JS 的 MD5
 *
 * Node 和 Deno 的 WebCrypto 都不提供 MD5（只有 Cloudflare Workers 实现了这个非标准算法），
 * 而引擎里 UUID 派生、订阅 token、登录 cookie 全靠 MD5MD5，所以这里补一份。
 * 只在 crypto.subtle.digest('MD5') 抛错时才会走到。
 */

const 位移表 = [
	7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
	5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
	4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
	6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
];

// K[i] = floor(abs(sin(i + 1)) * 2^32)
const 常量表 = new Uint32Array(64);
for (let i = 0; i < 64; i++) 常量表[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296);

function 循环左移(值, 位数) {
	return ((值 << 位数) | (值 >>> (32 - 位数))) >>> 0;
}

/**
 * @param {Uint8Array|string} 输入
 * @returns {Uint8Array} 16 字节摘要
 */
export function md5(输入) {
	const 原始 = typeof 输入 === 'string' ? new TextEncoder().encode(输入) : 输入;
	const 长度 = 原始.length;

	// 补位：0x80 + 若干 0，最后 8 字节放比特长度（小端）
	const 填充长度 = ((长度 + 8) >>> 6 << 6) + 64;
	const 缓冲 = new Uint8Array(填充长度);
	缓冲.set(原始);
	缓冲[长度] = 0x80;

	const 视图 = new DataView(缓冲.buffer);
	视图.setUint32(填充长度 - 8, (长度 << 3) >>> 0, true);
	视图.setUint32(填充长度 - 4, Math.floor(长度 / 536870912), true);

	let a0 = 0x67452301;
	let b0 = 0xefcdab89;
	let c0 = 0x98badcfe;
	let d0 = 0x10325476;

	for (let 偏移 = 0; 偏移 < 填充长度; 偏移 += 64) {
		const M = new Uint32Array(16);
		for (let i = 0; i < 16; i++) M[i] = 视图.getUint32(偏移 + i * 4, true);

		let A = a0, B = b0, C = c0, D = d0;

		for (let i = 0; i < 64; i++) {
			let F, g;
			if (i < 16) {
				F = (B & C) | (~B & D);
				g = i;
			} else if (i < 32) {
				F = (D & B) | (~D & C);
				g = (5 * i + 1) % 16;
			} else if (i < 48) {
				F = B ^ C ^ D;
				g = (3 * i + 5) % 16;
			} else {
				F = C ^ (B | ~D);
				g = (7 * i) % 16;
			}
			F = (F + A + 常量表[i] + M[g]) >>> 0;
			A = D;
			D = C;
			C = B;
			B = (B + 循环左移(F, 位移表[i])) >>> 0;
		}

		a0 = (a0 + A) >>> 0;
		b0 = (b0 + B) >>> 0;
		c0 = (c0 + C) >>> 0;
		d0 = (d0 + D) >>> 0;
	}

	const 结果 = new Uint8Array(16);
	const 结果视图 = new DataView(结果.buffer);
	结果视图.setUint32(0, a0, true);
	结果视图.setUint32(4, b0, true);
	结果视图.setUint32(8, c0, true);
	结果视图.setUint32(12, d0, true);
	return 结果;
}

export default md5;