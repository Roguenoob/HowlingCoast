'use strict';
/*
 * Persistent ckey <-> discord id store, backed by a JSON file.
 * Mirrors the player.discord_id column the stock SSdiscord subsystem uses,
 * but owned by the bot so /CheckWL can answer without the game DB.
 */
const fs = require('node:fs');
const path = require('node:path');

class LinkStore {
	constructor(filePath) {
		this.filePath = filePath;
		this.byCkey = new Map(); // ckey -> discordId
		this.load();
	}

	load() {
		fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
		if (fs.existsSync(this.filePath)) {
			const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
			for (const [ckey, discordId] of Object.entries(raw)) {
				this.byCkey.set(ckey, discordId);
			}
		}
	}

	save() {
		const tmp = `${this.filePath}.tmp`;
		fs.writeFileSync(tmp, JSON.stringify(Object.fromEntries(this.byCkey), null, '\t'));
		fs.renameSync(tmp, this.filePath);
	}

	ckey(discordId) {
		for (const [ckey, id] of this.byCkey) {
			if (id === discordId) {
				return ckey;
			}
		}
		return null;
	}

	ckeysFor(discordId) {
		return [...this.byCkey.entries()].filter(([, id]) => id === discordId).map(([ckey]) => ckey);
	}

	discordId(ckey) {
		return this.byCkey.get(ckey) || null;
	}

	link(ckey, discordId) {
		for (const [other, id] of this.byCkey) {
			if (id === discordId && other !== ckey) {
				this.byCkey.delete(other);
			}
		}
		this.byCkey.set(ckey, discordId);
		this.save();
	}

	unlink(ckey) {
		const had = this.byCkey.delete(ckey);
		if (had) {
			this.save();
		}
		return had;
	}
}

module.exports = { LinkStore };
