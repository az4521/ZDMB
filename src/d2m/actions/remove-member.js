// @ts-check

const passthrough = require("../../passthrough")
const {discord, sync, db, select, from} = passthrough
/** @type {import("../../matrix/api")} */
const api = sync.require("../../matrix/api")
/** @type {import("../converters/remove-member-mxids")} */
const removeMemberMxids = sync.require("../converters/remove-member-mxids")

/**
 * Find out whether a member who left the guild was banned.
 * Needs the bot to have the Ban Members permission; without it, every removal is treated as a plain leave.
 * @param {string} userID
 * @param {string} guildID
 * @returns {Promise<string | null>} the reason to show on Matrix if they were banned, otherwise null
 */
async function getBanReason(userID, guildID) {
	try {
		const ban = await discord.snow.guild.getGuildBan(guildID, userID)
		return ban.reason ? `Banned on Discord: ${ban.reason}` : "Banned on Discord"
	} catch (e) {
		return null // 404 = not banned, 403 = can't tell
	}
}

/**
 * @param {string} userID discord user ID that left
 * @param {string} guildID discord guild ID that they left
 */
async function removeMember(userID, guildID) {
	const {userAppDeletions, membership} = removeMemberMxids.removeMemberMxids(userID, guildID)
	db.transaction(() => {
		for (const d of userAppDeletions) {
			db.prepare("DELETE FROM app_user_install WHERE guild_id = ? and user_id = ?").run(guildID, d)
		}
	})()
	const userMxid = select("sim", "mxid", {user_id: userID}).pluck().get()
	const banReason = membership.length ? await getBanReason(userID, guildID) : null
	for (const m of membership) {
		try {
			if (banReason != null && m.mxid === userMxid) { // user-installed apps leaving alongside them weren't banned
				// Banned on Discord: ban the sim too, so the Matrix side sees a ban rather than a leave.
				// If the ban can't be placed (e.g. the sim outranks the bridge bot), fall back to leaving.
				try {
					await api.banFromRoom(m.room_id, m.mxid, banReason)
				} catch (e) {
					await api.leaveRoom(m.room_id, m.mxid)
				}
			} else {
				await api.leaveRoom(m.room_id, m.mxid)
			}
		} catch (e) {
			if (String(e).includes("not in room")) {
				// no further action needed
			} else {
				throw e
			}
		}
		// Update cache to say that the member isn't in the room any more
		// You'd think this would happen automatically when the leave event arrives at Matrix's event dispatcher, but that isn't 100% reliable.
		db.prepare("DELETE FROM sim_member WHERE room_id = ? AND mxid = ?").run(m.room_id, m.mxid)
	}
}

module.exports.removeMember = removeMember
