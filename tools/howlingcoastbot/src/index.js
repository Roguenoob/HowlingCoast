'use strict';
/*
 * Discord half of the bot: presence enforcement + admin commands that talk
 * back to the game over world/Topic (see src/byond.js).
 *
 * Game topics used here (modular_ochrevalley/code/modules/dcbot/):
 *   kickplayer?ckey=          require_comms_key - kicks a client
 *   givebenefits?ckey=        require_comms_key - adds donator rewards
 *   makenote?target=&admin=&severity=&message=  no key, admin must be in-game admin
 *   fetchmanifest / fetchplayers / status / adminwho   read-only queries
 */
const fs = require('node:fs');
const path = require('node:path');
const {
	Client, Events, GatewayIntentBits, REST, Routes, SlashCommandBuilder,
	PermissionFlagsBits, MessageFlags, escapeMarkdown,
} = require('discord.js');
const { sendTopic } = require('./byond');
const { LinkStore } = require('./store');
const { createLinkUpdater } = require('./whitelistRole');
const { fetchGuildMember } = require('./membership');
const { createServer, relayChannel } = require('./server');
const { formatGameStatus, formatPlayers, formatAdmins } = require('./topicReplies');

// Repo root: src/ -> howlingcoastbot/ -> tools/ -> <root>
const ROOT = path.join(__dirname, '..', '..', '..');

// Config lives in the repo's top-level config/ dir, data in top-level data/.
const configPath = path.resolve(process.argv[2] || path.join(ROOT, 'config', 'howlingcoastbot.json'));
const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
// A bundled bot may run from a different directory than the live game config.
const configDir = path.dirname(configPath);
const gameDir = path.basename(configDir) === 'config' ? path.dirname(configDir) : ROOT;
const linksFile = path.resolve(gameDir, config.linksFile);
const store = new LinkStore(linksFile);
const updateLink = createLinkUpdater(store, guild, config.discord.whitelistRoleId);
console.log(`[links] Loaded ${store.byCkey.size} link(s) from ${linksFile}`);

// GuildPresences is a privileged intent; only request it when the config
// actually reads presence data, so membership-only deployments don't need
// it approved in the developer portal.
const intents = [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers];
if (config.presence.kickOfflineSweep || config.presence.requireOnlineForLogin) {
	intents.push(GatewayIntentBits.GuildPresences);
}

const client = new Client({ intents });
client.on(Events.Error, (err) => console.error('[discord] Client error:', err));

function guild() {
	return client.guilds.cache.get(config.discord.guildId) || null;
}

async function topic(params) {
	return sendTopic(config.game.address, config.game.port, params);
}

function keyed(params) {
	return `key=${encodeURIComponent(config.game.commsKey)}&${params}`;
}

async function kickForLeaving(ckey, reason) {
	const response = await topic(`kickplayer=1&${keyed(`ckey=${encodeURIComponent(ckey)}`)}`);
	console.log(`[presence] kicked ${ckey} (${reason}): ${response}`);
}

client.on(Events.ClientReady, () => {
	console.log(`[discord] logged in as ${client.user.tag}`);
	try {
		client.user.setActivity('the Howling Coast');
	} catch (err) {
		console.error('[discord] Could not set activity:', err);
	}
	registerCommands().catch((err) => console.error('[discord] command registration failed:', err));
});

client.on(Events.GuildMemberRemove, async (member) => {
	try {
		if (!config.presence.kickOnLeave || member.guild.id !== config.discord.guildId
			|| !member.guild.available || !store.ckeysFor(member.id).length) {
			return;
		}
		if (await fetchGuildMember(member.guild, member.id) !== null) {
			return;
		}
		for (const ckey of store.ckeysFor(member.id)) {
			await kickForLeaving(ckey, 'left the discord').catch((err) => console.error('[presence]', err));
		}
	} catch (err) {
		console.error('[presence] Member leave handler failed:', err);
	}
});

if (config.presence.kickMissingSweep || config.presence.kickOfflineSweep) {
	let sweepRunning = false;
	setInterval(async () => {
		if (sweepRunning) {
			return;
		}
		sweepRunning = true;
		try {
			const g = guild();
			if (!client.isReady() || !g?.available) {
				return;
			}
			for (const [ckey, discordId] of store.byCkey) {
				const member = g.members.cache.get(discordId) ?? await fetchGuildMember(g, discordId);
				if (store.discordId(ckey) !== discordId) {
					continue;
				}
				if (config.presence.kickMissingSweep && member === null) {
					await kickForLeaving(ckey, 'not in the discord').catch((err) => console.error('[presence]', err));
				} else if (config.presence.kickOfflineSweep && member?.presence?.status === 'offline') {
					await kickForLeaving(ckey, 'offline presence').catch((err) => console.error('[presence]', err));
				}
			}
		} catch (err) {
			console.error('[presence] Membership sweep failed:', err);
		} finally {
			sweepRunning = false;
		}
	}, Math.max(1, config.presence.sweepIntervalMinutes || 5) * 60 * 1000);
}

const isAdmin = (interaction) =>
	interaction.member.roles.cache.some((r) => config.discord.adminRoleIds.includes(r.id))
	|| interaction.member.permissions.has(PermissionFlagsBits.Administrator);

function linkedCkey(interaction) {
	const ckey = store.ckey(interaction.user.id);
	if (!ckey) {
		throw new Error('Your discord account has no linked ckey. Ask an admin to `/link` it.');
	}
	return ckey;
}

async function postLinkAudit(action, actorId, targetId, ckey) {
	if (!config.channels?.ahelps) {
		return;
	}
	try {
		const channel = relayChannel(config, guild, 'ahelps');
		const direction = action === 'linked' ? 'to' : 'from';
		await channel.send({
			content: `<@${actorId}> ${action} <@${targetId}> ${direction} ckey ${escapeMarkdown(ckey)}.`,
			allowedMentions: { parse: [] },
		});
	} catch (err) {
		console.error(`[links] Could not post ${action} audit to channels.ahelps:`, err);
	}
}

async function reply(interaction, text) {
	try {
		const content = text.length > 1900 ? `${text.slice(0, 1898).trimEnd()}…` : text;
		if (interaction.deferred || interaction.replied) {
			await interaction.editReply({ content });
		} else {
			await interaction.reply({ content, flags: MessageFlags.Ephemeral });
		}
	} catch (err) {
		console.error('[discord] Could not send interaction reply:', err);
	}
}

const commands = [
	new SlashCommandBuilder().setName('link')
		.setDescription('Link a ckey to a discord account (enables the server allowlist)')
		.addStringOption((o) => o.setName('ckey').setDescription('BYOND ckey').setRequired(true))
		.addUserOption((o) => o.setName('user').setDescription('Discord user (defaults to yourself)')),
	new SlashCommandBuilder().setName('unlink')
		.setDescription('Remove a ckey link')
		.addStringOption((o) => o.setName('ckey').setDescription('BYOND ckey').setRequired(true)),
	new SlashCommandBuilder().setName('links')
		.setDescription('Show the ckey linked to a user')
		.addUserOption((o) => o.setName('user').setDescription('Discord user (defaults to yourself)')),
	new SlashCommandBuilder().setName('donator')
		.setDescription('Grant donator rewards in-game (givebenefits topic)')
		.addStringOption((o) => o.setName('ckey').setDescription('BYOND ckey').setRequired(true)),
	new SlashCommandBuilder().setName('kick')
		.setDescription('Manually kick a player from the game server')
		.addStringOption((o) => o.setName('ckey').setDescription('BYOND ckey').setRequired(true)),
	new SlashCommandBuilder().setName('note')
		.setDescription('Create an in-game admin note (makenote topic)')
		.addStringOption((o) => o.setName('target').setDescription('Target ckey').setRequired(true))
		.addStringOption((o) => o.setName('severity').setDescription('Severity').setRequired(true))
		.addStringOption((o) => o.setName('message').setDescription('Note text').setRequired(true)),
	new SlashCommandBuilder().setName('manifest').setDescription('Fetch the in-game crew manifest'),
	new SlashCommandBuilder().setName('players').setDescription('List connected ckeys'),
	new SlashCommandBuilder().setName('gamestatus').setDescription('Game server status'),
	new SlashCommandBuilder().setName('namecheck')
		.setDescription('Look up players by name/ckey (ckey, antag flag, admin links)')
		.addStringOption((o) => o.setName('query').setDescription('Name or ckey to search for').setRequired(true)),
	new SlashCommandBuilder().setName('adminwho').setDescription('List admins currently on the server'),
];

async function registerCommands() {
	const rest = new REST({ version: '10' }).setToken(config.discord.token);
	await rest.put(
		Routes.applicationGuildCommands(client.user.id, config.discord.guildId),
		{ body: commands.map((c) => c.toJSON()) },
	);
	console.log('[discord] slash commands registered');
}

client.on(Events.InteractionCreate, async (interaction) => {
	try {
		if (!interaction.isChatInputCommand()) {
			return;
		}
		const { commandName, options } = interaction;
		const adminOnly = ['unlink', 'donator', 'kick', 'note', 'manifest', 'players', 'namecheck', 'adminwho'].includes(commandName);
		if (adminOnly && !isAdmin(interaction)) {
			await reply(interaction, 'You need an admin role for that.');
			return;
		}

		switch (commandName) {
			case 'link': {
				const admin = isAdmin(interaction);
				if (!admin && !config.allowSelfLink) {
					await reply(interaction, 'Self-linking is disabled; open a ticket instead.');
					return;
				}
				const ckey = options.getString('ckey').toLowerCase();
				const user = options.getUser('user') || interaction.user;
				if (!admin && user.id !== interaction.user.id) {
					await reply(interaction, 'Only admins can link a ckey for another Discord user.');
					return;
				}
				await interaction.deferReply({ flags: MessageFlags.Ephemeral });
				await updateLink(ckey, user.id, { allowReassign: admin });
				await reply(interaction, `Linked \`${ckey}\` to ${user}. They can now pass the ${'`CheckWL`'} allowlist.`);
				await postLinkAudit('linked', interaction.user.id, user.id, ckey);
				return;
			}
			case 'unlink': {
				const ckey = options.getString('ckey').toLowerCase();
				await interaction.deferReply({ flags: MessageFlags.Ephemeral });
				const targetId = await updateLink(ckey);
				await reply(interaction, targetId ? `Unlinked \`${ckey}\`.` : `\`${ckey}\` was not linked.`);
				if (targetId) {
					await postLinkAudit('unlinked', interaction.user.id, targetId, ckey);
				}
				return;
			}
			case 'links': {
				const user = options.getUser('user') || interaction.user;
				const ckeys = store.ckeysFor(user.id);
				await reply(interaction, ckeys.length ? `${user} -> ${ckeys.map((c) => `\`${c}\``).join(', ')}` : `${user} has no linked ckey.`);
				return;
			}
			case 'donator': {
				const ckey = options.getString('ckey').toLowerCase();
				const response = await topic(`givebenefits=1&${keyed(`ckey=${encodeURIComponent(ckey)}`)}`);
				await reply(interaction, `**Donator benefits**\n${response ?? 'The game server returned no result.'}`);
				return;
			}
			case 'kick': {
				const ckey = options.getString('ckey').toLowerCase();
				const response = await topic(`kickplayer=1&${keyed(`ckey=${encodeURIComponent(ckey)}`)}`);
				await reply(interaction, `**Kick player**\n${response ?? 'The game server returned no result.'}`);
				return;
			}
			case 'note': {
				const adminCkey = linkedCkey(interaction);
				const params = keyed([
					`target=${encodeURIComponent(options.getString('target').toLowerCase())}`,
					`admin=${encodeURIComponent(adminCkey)}`,
					`severity=${encodeURIComponent(options.getString('severity'))}`,
					`message=${encodeURIComponent(options.getString('message'))}`,
				].join('&'));
				const response = await topic(`makenote=1&${params}`);
				await reply(interaction, `**Admin note**\n${response ?? 'The game server returned no result.'}`);
				return;
			}
			case 'manifest': {
				await interaction.deferReply({ flags: MessageFlags.Ephemeral });
				const manifest = (await topic('fetchmanifest=1'))?.trim();
				const content = manifest?.replace(/\t(?=\*\*Storyteller:\*\*)/, '\n');
				await reply(interaction, `**Crew manifest**\n${content || 'The game server returned no manifest.'}`);
				return;
			}
			case 'players':
				await interaction.deferReply({ flags: MessageFlags.Ephemeral });
				await reply(interaction, formatPlayers(await topic('fetchplayers=1')));
				return;
			case 'gamestatus':
				await interaction.deferReply({ flags: MessageFlags.Ephemeral });
				await reply(interaction, formatGameStatus(await topic('status=1')));
				return;
			case 'namecheck': {
				const query = options.getString('query');
				// game side: world_topic.dm namecheck -> keywords_lookup(query, 1);
				// `sender` shows up in the in-game admin alert and the admin log
				const params = keyed(`namecheck=${encodeURIComponent(query)}&sender=${encodeURIComponent(`Discord:${interaction.user.tag}`)}`);
				await interaction.deferReply({ flags: MessageFlags.Ephemeral });
				await reply(interaction, `**Name check**\n${(await topic(params)) || 'The game server returned no matches.'}`);
				return;
			}
			case 'adminwho':
				await interaction.deferReply({ flags: MessageFlags.Ephemeral });
				await reply(interaction, formatAdmins(await topic(keyed('adminwho=1'))));
				return;
			default:
				await reply(interaction, 'Unknown command.');
		}
	} catch (err) {
		console.error(`[discord] /${interaction.commandName ?? 'unknown'} failed:`, err);
		await reply(interaction, `Error: ${err instanceof Error ? err.message : String(err)}`);
	}
});

client.login(config.discord.token).catch((err) => console.error('[discord] Login failed:', err));

const httpServer = createServer(config, store, guild);
httpServer.on('error', (err) => console.error('[http] Listener error:', err));
httpServer.listen(config.http.port, config.http.host, () => {
	console.log(`[http] HowlingCoastBot endpoint listening on ${config.http.host}:${config.http.port}`);
	console.log(`[http] Relay config ${configPath}, guild ${config.discord.guildId}, ahelps ${config.channels?.ahelps || 'disabled'}, roundStart ${config.channels?.roundStart || 'disabled'}`);
});
