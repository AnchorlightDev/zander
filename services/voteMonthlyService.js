/**
 * services/voteMonthlyService.js
 *
 * Month end for server list votes: picks last month's top voters, gives them
 * their prizes, and posts the winners in Discord.
 */
import { EmbedBuilder, escapeMarkdown } from "discord.js";
import { createRequire } from "module";
import { client } from "../controllers/discordController.js";
import {
  claimWinnerAnnouncement,
  closeVoteMonth,
  deliverVoteRewards,
  listMonthWinners,
  releaseWinnerAnnouncement,
} from "../controllers/voteController.js";
import { previousMonth } from "../lib/votes.mjs";

const require = createRequire(import.meta.url);
const config = require("../lib/config/config.cjs");

const HOUR_MS = 60 * 60 * 1000;
const MAX_NAMES = 30;

/**
 * Finish last month, if that has not been done yet. Safe to call often: each
 * month gives its prizes and is posted once.
 */
export async function processVoteMonth(now = new Date()) {
  const month = previousMonth(now);
  // Leaves servers an hour to send votes from just before midnight.
  if (now.getTime() < month.end.getTime() + HOUR_MS) return;

  for (const { username } of await closeVoteMonth(month)) {
    // Anyone offline gets theirs when they next join.
    await deliverVoteRewards(username).catch((error) => console.error("[votes] Could not deliver a prize:", error.message));
  }
  await announceWinners(month);
}

export function buildWinnersEmbed(month, winners) {
  const names = winners.slice(0, MAX_NAMES).map((winner) => `**${escapeMarkdown(winner.username)}**`);
  if (winners.length > MAX_NAMES) names.push(`${winners.length - MAX_NAMES} more`);
  const { total } = winners[0];
  const list = new Intl.ListFormat("en", { type: "conjunction" }).format(names);

  const embed = new EmbedBuilder()
    .setTitle(`Top voter${winners.length === 1 ? "" : "s"} of ${month.name}`)
    .setDescription(
      `Congratulations to ${list} with ${total} vote${total === 1 ? "" : "s"}${winners.length === 1 ? "" : " each"}!\n\nThank you to everyone who voted.`
    )
    .setColor(0xffd700);
  if (process.env.siteAddress) embed.setURL(`${process.env.siteAddress.replace(/\/+$/, "")}/vote`);
  return embed;
}

async function announceWinners(month) {
  const channelId = config.votes?.announcementChannelId;
  // With no channel the month still counts as handled, so choosing one later
  // does not post old results.
  if (channelId && !client?.isReady?.()) return;

  const winners = await listMonthWinners(month.key);
  if (!winners.length || !(await claimWinnerAnnouncement(month.key)) || !channelId) return;
  try {
    const channel = await client.channels.fetch(channelId);
    if (!channel?.isTextBased?.()) throw new Error("it is not a text channel");
    await channel.send({ embeds: [buildWinnersEmbed(month, winners)], allowedMentions: { parse: [] } });
  } catch (error) {
    await releaseWinnerAnnouncement(month.key);
    console.error(`[votes] Could not post the top voters in channel ${channelId}, will retry:`, error.message);
  }
}
