'use strict';

/*
 * BYOND world/Topic frames use a 0x0083 packet ID and a big-endian uint16
 * body length. A request body is five zero bytes and a NUL-terminated
 * query string. A response body starts with its value type.
 */
const net = require('node:net');

function sendTopic(host, port, params, timeoutMs = 5000) {
	return new Promise((resolve, reject) => {
		const query = Buffer.from(params.startsWith('?') ? params : `?${params}`, 'utf8');
		const bodyLength = query.length + 6;
		const request = Buffer.alloc(4 + bodyLength);
		request.writeUInt16BE(0x0083, 0);
		request.writeUInt16BE(bodyLength, 2);
		query.copy(request, 9);

		const socket = net.connect({ host, port });
		const timer = setTimeout(() => {
			const stage = socket.connecting ? 'connecting' : 'waiting for a response';
			socket.destroy(new Error(`topic timeout ${stage} (${host}:${port})`));
		}, timeoutMs);

		let chunks = [];
		let received = 0;
		let frameLength;
		socket.once('connect', () => socket.write(request));
		socket.once('error', reject);
		socket.once('close', () => clearTimeout(timer));
		socket.once('end', () => {
			socket.destroy(new Error(`topic connection closed before a complete reply (${host}:${port})`));
		});
		socket.on('data', (chunk) => {
			chunks.push(chunk);
			received += chunk.length;
			if (frameLength === undefined && received >= 4) {
				const header = chunks.length === 1 ? chunk : Buffer.concat(chunks, received);
				if (header.readUInt16BE(0) !== 0x0083) {
					socket.destroy(new Error(`invalid BYOND topic response header (${host}:${port})`));
					return;
				}
				frameLength = 4 + header.readUInt16BE(2);
				chunks = [header];
			}
			if (frameLength === undefined || received < frameLength) {
				return;
			}

			const frame = Buffer.concat(chunks, received);
			try {
				resolve(parseResponse(frame.subarray(4, frameLength)));
				socket.destroy();
			} catch (err) {
				socket.destroy(err);
			}
		});
	});
}

function parseResponse(body) {
	switch (body[0]) {
		case 0x06: // NUL-terminated string
			if (body.length < 2 || body[body.length - 1] !== 0) {
				throw new Error('invalid BYOND topic string response');
			}
			return body.toString('utf8', 1, body.length - 1);
		case 0x2a: // little-endian float
			return body.readFloatLE(1);
		default:
			return null;
	}
}

module.exports = { sendTopic };
