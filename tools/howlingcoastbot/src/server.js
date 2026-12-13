'use strict';
/*
 * HTTP half of the HowlingCoastBot protocol. The game calls these endpoints with
 * world.Export() (GET, url-encoded query params):
 *
 *   /CheckWL?ckey=            -> {"ok": bool}   login allowlist gate (IsBanned.dm)
 *   /noterelay                -> admin note / watchlist / note-removal relay
 *   /banrelay                 -> ban relay
 *   /ahelprelay               -> admin help relay (admins param is a JSON list)
 *   /ahelphandled             -> a ticket was picked up
 *   /sendfax                  -> IC missive from a player to a job role
 *   /newround                 -> round lobby created (IC date + holidays)
 *   /newroundstarted          -> round actually started (actors + pop)
 */
const http = require('node:http');
const { fetchGuildMember } = require('./membership');

const loggedRelays = new Set(['/newround', '/newroundstarted', '/ahelprelay', '/ahelphandled']);

function createServer(config, store, getGuild) {
	const server = http.Server((req, res) => {
		let url;
		try {
			url = new URL(req.url, 'http://localhost');
		} catch (err) {
			console.error('[http] Invalid request URL:', err.message);
			json(res, 400, { ok: false, error: 'invalid request URL' });
			return;
		}
		if (loggedRelays.has(url.pathname)) {
			console.log(`[http] Received ${url.pathname}`);
		}
		handle(url).catch((err) => {
			console.error(`[http] ${url.pathname} failed:`, err);
			if (res.headersSent) {
				res.destroy();
			} else if (!res.destroyed) {
				json(res, 500, { ok: false, error: String(err) });
			}
		});

		async function handle(url) {
			const q = url.searchParams;
			switch (url.pathname) {
				case '/CheckWL': {
					const ckey = (q.get('ckey') || '').toLowerCase();
					const ok = await isWhitelisted(ckey);
					json(res, 200, { ok });
					return;
				}
				case '/noterelay': {
					const severity = q.get('severity');
					const title = severity === 'removed'
						? 'Note/watchlist removed'
						: severity === 'watchlisted'
							? 'Player watchlisted'
							: 'Note created';
					await postTo('notes', {
						title,
						fields: [
							['Round', q.get('roundid')],
							['Target', q.get('target')],
							['Admin', q.get('admin')],
							['Severity', severity === 'null' ? 'none' : severity],
							['Text', q.get('text')],
						],
					});
					json(res, 200, { ok: true });
					return;
				}
				case '/banrelay': {
					await postTo('bans', {
						title: 'Ban issued',
						fields: [
							['Round', q.get('roundid')],
							['Target', q.get('target')],
							['Admin', q.get('admin')],
							['Role', q.get('role')],
							['Duration', q.get('time')],
							['Reason', q.get('text')],
						],
					});
					json(res, 200, { ok: true });
					return;
				}
				case '/ahelprelay': {
					await relayAhelp(q);
					json(res, 200, { ok: true });
					return;
				}
				case '/ahelphandled': {
					await announceHandled(q);
					json(res, 200, { ok: true });
					return;
				}
				case '/sendfax': {
					await postTo('fax', {
						title: `Missive for ${q.get('role') || 'unknown role'}`,
						fields: [['Message', q.get('msg')]],
					});
					json(res, 200, { ok: true });
					return;
				}
				case '/newround': {
					let holidays = q.get('holidays');
					try {
						holidays = JSON.parse(holidays).join('');
					} catch {
						// keep raw
					}
					await postTo('roundStart', {
						title: 'A new round is starting',
						fields: [
							['IC Date', q.get('date')],
							['This week', holidays || 'no holidays'],
						],
						mentionRoleIds: roundStartRoleIds(),
					});
					json(res, 200, { ok: true });
					return;
				}
				case '/newroundstarted': {
					let actors = q.get('actors');
					try {
						actors = JSON.parse(actors).join('');
					} catch {
						// keep raw
					}
					await postTo('roundStart', {
						title: 'Round started',
						fields: [
							['Players', q.get('totalplayers')],
							['Cast', actors],
						],
					});
					json(res, 200, { ok: true });
					return;
				}
				default:
					json(res, 404, { ok: false, error: 'unknown endpoint' });
			}
		}
	});

	async function isWhitelisted(ckey) {
		if (!ckey) {
			return false;
		}
		const discordId = store.discordId(ckey);
		if (!discordId) {
			return false;
		}
		const guild = getGuild();
		if (!guild) {
			return false;
		}
		const member = guild.members.cache.get(discordId) ?? await fetchGuildMember(guild, discordId);
		if (!member || store.discordId(ckey) !== discordId) {
			return false;
		}
		if (config.presence.requireOnlineForLogin) {
			const status = member.presence?.status || 'offline';
			if (status === 'offline') {
				return false;
			}
		}
		return true;
	}

	const ahelpMessages = new Map(); // ticketid -> discord message id

	async function relayAhelp(q) {
		const channel = relayChannel(config, getGuild, 'ahelps');
		if (!channel) {
			return;
		}
		let admins = q.get('admins');
		try {
			admins = JSON.parse(admins).flat().filter(Boolean).join(', ');
		} catch {
			// keep raw
		}
		const msg = await channel.send({
			...roleMentions(config.discord?.adminRoleIds),
			embeds: [{
				title: `Adminhelp #${q.get('ticketid')}`,
				color: 0xd0342c,
				description: q.get('msg')?.slice(0, 4096),
				fields: embedFields([
					['Round', q.get('roundid')],
					['Round time', q.get('roundtime')],
					['Player', q.get('ckey')],
					['Admins online', admins || 'none'],
				]),
			}],
		});
		console.log(`[http] Posted /ahelprelay to channels.ahelps (${channel.id}) as ${msg.id}`);
		if (q.get('ticketid')) {
			ahelpMessages.set(q.get('ticketid'), msg.id);
		}
	}

	async function announceHandled(q) {
		const channel = relayChannel(config, getGuild, 'ahelps');
		if (!channel) {
			return;
		}
		const ticketId = q.get('ticketid');
		const messageId = ahelpMessages.get(ticketId);
		ahelpMessages.delete(ticketId);
		const text = `Ticket #${ticketId} handled by ${q.get('handler')}`;
		if (messageId) {
			const msg = await channel.messages.fetch(messageId).catch(() => null);
			if (msg) {
				await msg.reply(text);
				return;
			}
		}
		await channel.send(text);
	}

	// discord.roundStartRoleId: single role id or array of role ids to ping on
	// the lobby announcement; absent/empty means no ping.
	function roundStartRoleIds() {
		const raw = config.discord.roundStartRoleId;
		if (Array.isArray(raw)) {
			return raw.filter(Boolean);
		}
		return raw ? [raw] : [];
	}

	async function postTo(name, { title, fields, mentionRoleIds = [] }) {
		const channel = relayChannel(config, getGuild, name);
		if (!channel) {
			return;
		}
		const payload = {
			...roleMentions(mentionRoleIds),
			embeds: [{
				title,
				color: 0x8f5b2a,
				fields: embedFields(fields),
			}],
		};
		const message = await channel.send(payload);
		if (name === 'roundStart') {
			console.log(`[http] Posted round announcement to channels.roundStart (${channel.id}) as ${message.id}`);
		}
	}

	function roleMentions(roleIds) {
		if (!Array.isArray(roleIds) || !roleIds.length) {
			return {};
		}
		return {
			content: roleIds.map((id) => `<@&${id}>`).join(' '),
			allowedMentions: { parse: [], roles: roleIds },
		};
	}

	function embedFields(fields) {
		return fields
			.filter(([, value]) => value !== undefined && value !== null && value !== '')
			.map(([name, value]) => ({ name, value: String(value).slice(0, 1024) || '\u200b' }));
	}

	function json(res, status, body) {
		const data = JSON.stringify(body);
		res.writeHead(status, { 'Content-Type': 'application/json' });
		res.end(data);
	}

	return server;
}

function relayChannel(config, getGuild, name) {
	const id = config.channels?.[name];
	if (!id) {
		if (name === 'ahelps' || name === 'roundStart') {
			console.log(`[http] Skipped Discord relay because channels.${name} is unset`);
		}
		return null;
	}
	const guild = getGuild();
	if (!guild) {
		throw new Error(`Discord server ${config.discord.guildId} is unavailable for channels.${name}`);
	}
	const channel = guild.channels.cache.get(id);
	if (typeof channel?.send !== 'function') {
		throw new Error(`channels.${name} (${id}) is unavailable or cannot receive messages in Discord server ${guild.id}`);
	}
	return channel;
}

module.exports = { createServer, relayChannel };
