import { Listener } from "@sapphire/framework";
import { createRequire } from "module";
const require = createRequire(import.meta.url);
const config = require("../lib/config/config.cjs");
import { syncBoosterRewardsForMember } from "../controllers/boosterRewardController.js";

/**
 * Booster rewards, live: when a member starts or stops boosting the server,
 * grant or revoke the configured rank(s) straight away.
 * cron/boosterRewardSyncCron.js sweeps every 30 minutes for anything missed
 * (members leaving the server, restarts, the rank list changing).
 */
export class BoosterRewardsListener extends Listener {
  constructor(context, options) {
    super(context, {
      ...options,
      once: false,
      event: "guildMemberUpdate",
    });
  }

  async run(oldMember, newMember) {
    if (!newMember?.guild || newMember.user?.bot) return;
    // Boosting another guild the bot is in earns nothing here.
    const guildId = config.discord?.guildId;
    if (guildId && newMember.guild.id !== guildId) return;
    if (Boolean(oldMember?.premiumSince) === Boolean(newMember.premiumSince)) return;

    try {
      await syncBoosterRewardsForMember(newMember);
    } catch (error) {
      console.error("[boosterRewards] Live sync failed:", error.message);
    }
  }
}
