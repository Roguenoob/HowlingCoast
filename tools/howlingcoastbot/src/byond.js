'use strict';
/*
 * BYOND world/Topic client.
 *
 * Wire format (reverse engineered from BYOND's protocol; the same layout is
 * used by every public SS13 bot):
 *   request : 0x00 0x83 <uint16 BE = len(payload)+6> 0x00 0x00 0x00 0x00 0x00 0x01 <payload>
 *   response: 0x00 0x06 <uint16 BE = len(rest)> <1 byte type> <data>
 *             type 0x2A = ASCII string, 0x3F = 4 byte BE float, 0x00 = none
 *
 * Payload is a BYOND params string: "kickplayer=1&ckey=foo&key=secret".
 * The game parses it with params2list() and dispatches on the keyword key
 * (code/datums/world_topic.dm). Topics with require_comms_key need `key`
 * to match COMMS_KEY in config/comms.txt.
 */
const net = require('node:net');

function sendTopic(host, port, params, timeoutMs = 5000) {
	return new Promise((resolve, reject) => {
		const payload = Buffer.from(params, 'utf8');
		const header = Buffer.alloc(4);
		header[0] = 0x00;
		header[1] = 0x83;
		header.writeUInt16BE(payload.length + 6, 2);
		const queryType = Buffer.from([0x00, 0x00, 0x00, 0x00, 0x00, 0x01]);

		const socket = net.connect({ host, port });
		const timer = setTimeout(() => {
			socket.destroy();
			reject(new Error(`topic timeout (${host}:${port})`));
		}, timeoutMs);

		const chunks = [];
		socket.on('connect', () => socket.write(Buffer.concat([header, queryType, payload])));
		socket.on('data', (d) => chunks.push(d));
		socket.on('error', (err) => {
			clearTimeout(timer);
			reject(err);
		});
		socket.on('close', () => {
			clearTimeout(timer);
			const resp = Buffer.concat(chunks);
			try {
				resolve(parseResponse(resp));
			} catch (err) {
				reject(err);
			}
		});
	});
}

function parseResponse(resp) {
	if (resp.length < 5 || resp[1] !== 0x06) {
		return null;
	}
	const bodyLen = resp.readUInt16BE(2);
	const body = resp.subarray(4, 4 + bodyLen);
	if (!body.length) {
		return null;
	}
	switch (body[0]) {
		case 0x2a: // string
			return body.subarray(1).toString('utf8');
		case 0x3f: // float
			return body.length >= 5 ? body.readFloatBE(1) : null;
		default:
			return null;
	}
}

module.exports = { sendTopic };
