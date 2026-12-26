'use strict';

const { fetchGuildMember } = require('./membership');

function createLinkUpdater(store, getGuild, roleId) {
	let pending = Promise.resolve();
	return (ckey, discordId = null, { allowReassign = true } = {}) => {
		const update = pending.then(() => updateLink(store, getGuild, roleId, ckey, discordId, allowReassign));
		pending = update.catch(() => {});
		return update;
	};
}

async function updateLink(store, getGuild, roleId, ckey, discordId, allowReassign) {
	const previousId = store.discordId(ckey);
	if (!allowReassign && previousId && previousId !== discordId) {
		throw new Error('That ckey is already linked to another Discord user. Open a ticket for help.');
	}
	if (!discordId && !previousId) {
		return null;
	}
	const saveLink = () => discordId ? store.link(ckey, discordId) : store.unlink(ckey);
	if (!roleId) {
		saveLink();
		return discordId ?? previousId;
	}

	const guild = getGuild();
	const role = guild?.roles.cache.get(roleId);
	if (!role?.editable) {
		throw new Error('The bot cannot manage the configured whitelist role. Check the role ID, Manage Roles permission, and role order.');
	}

	const target = discordId ? await fetchGuildMember(guild, discordId) : null;
	if (discordId && !target) {
		throw new Error('Could not find that Discord account in the configured server.');
	}
	const removePreviousRole = previousId && previousId !== discordId
		&& store.ckeysFor(previousId).every((linked) => linked === ckey);
	const previous = removePreviousRole ? await fetchGuildMember(guild, previousId) : null;
	if (previous === undefined) {
		throw new Error('Could not verify the previously linked Discord account. Try again.');
	}

	let removedPreviousRole = false;
	let addedTargetRole = false;
	try {
		if (previous?.roles.cache.has(roleId)) {
			await previous.roles.remove(role, 'ckey link removed');
			removedPreviousRole = true;
		}
		if (target && !target.roles.cache.has(roleId)) {
			await target.roles.add(role, 'ckey linked');
			addedTargetRole = true;
		}
		saveLink();
		return discordId ?? previousId;
	} catch (err) {
		const rollback = [];
		if (addedTargetRole) {
			rollback.push(Promise.resolve().then(() => target.roles.remove(role, 'restore whitelist role after link update failed')));
		}
		if (removedPreviousRole) {
			rollback.push(Promise.resolve().then(() => previous.roles.add(role, 'restore whitelist role after link update failed')));
		}
		const results = await Promise.allSettled(rollback);
		for (const result of results) {
			if (result.status === 'rejected') {
				console.error('[links] Could not restore whitelist role:', result.reason);
			}
		}
		throw err;
	}
}

module.exports = { createLinkUpdater };
