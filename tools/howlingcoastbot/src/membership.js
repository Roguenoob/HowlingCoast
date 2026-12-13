'use strict';

const { RESTJSONErrorCodes } = require('discord.js');

async function fetchGuildMember(guild, discordId) {
	try {
		return await guild.members.fetch({ user: discordId, force: true });
	} catch (err) {
		if (err.code === RESTJSONErrorCodes.UnknownMember) {
			return null;
		}
		console.error(`[presence] Could not check membership for Discord user ${discordId}:`, err);
		return undefined;
	}
}

module.exports = { fetchGuildMember };
