'use strict';

const { escapeMarkdown } = require('discord.js');

// State IDs from code/__DEFINES/misc.dm.
const roundStates = new Map([
	['0', 'Starting up'],
	['1', 'Lobby'],
	['2', 'Setting up'],
	['3', 'In progress'],
	['4', 'Finished'],
]);

function formatDuration(value) {
	const seconds = Number(value);
	if (!Number.isSafeInteger(seconds) || seconds < 0) {
		return value;
	}
	const hours = Math.floor(seconds / 3600);
	const minutes = Math.floor(seconds / 60) % 60;
	return [hours && `${hours}h`, minutes && `${minutes}m`, `${seconds % 60}s`].filter(Boolean).join(' ');
}

function formatGameStatus(response) {
	if (response == null || response === '') {
		return 'The game server returned no status.';
	}
	if (typeof response !== 'string' || !response.includes('=')) {
		return String(response);
	}

	const status = new URLSearchParams(response);
	const fields = [
		['Map', 'map_name'],
		['Round state', 'gamestate', (value) => roundStates.get(value) ?? value],
		['Round ID', 'round_id'],
		['Round duration', 'round_duration', formatDuration],
		['Players online', 'players'],
		['Admins online', 'admins'],
		['Population cap', 'popcap'],
		['Mode', 'mode'],
		['Time dilation', 'time_dilation_current', (value) => `${value}%`],
		['Host', 'host'],
		['Version', 'version'],
		['Revision', 'revision', (value) => value.slice(0, 8)],
	];
	const lines = ['**Game server status**'];
	for (const [label, key, format = (value) => value] of fields) {
		const value = status.get(key)?.trim();
		if (value) {
			lines.push(`**${label}** · ${escapeMarkdown(format(value))}`);
		}
	}
	return lines.length > 1 ? lines.join('\n') : response;
}

function formatPlayers(response) {
	if (response == null) {
		return 'The game server returned no player list.';
	}
	const players = String(response).split(/\r?\n/).map((player) => player.trim()).filter(Boolean);
	return players.length
		? `**Connected players (${players.length})**\n${players.map((player) => `- ${escapeMarkdown(player)}`).join('\n')}`
		: '**Connected players**\nNo players online.';
}

function formatAdmins(response) {
	if (typeof response !== 'string' || !response.startsWith('Admins:')) {
		return response || 'The game server returned no admin list.';
	}
	const admins = response.slice('Admins:'.length).trim();
	return admins
		? `**Admins online**\n${admins.split(/,\s*/).map((admin) => `- ${escapeMarkdown(admin)}`).join('\n')}`
		: '**Admins online**\nNo admins online.';
}

module.exports = { formatGameStatus, formatPlayers, formatAdmins };
