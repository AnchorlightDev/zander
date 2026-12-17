import { Listener } from "@sapphire/framework";
import { createRequire } from "module";
const require = createRequire(import.meta.url);
const config = require("../lib/config/config.cjs");
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, Colors, EmbedBuilder, WebhookClient } from "discord.js";
import { sendWebhookMessage } from "../lib/discord/webhooks.mjs";
import { isRealEdit } from "../lib/discord/messageEdits.mjs";

export class GuildMessageUpdateListener extends Listener {
  constructor(context, options) {
    super(context, {
      ...options,
      once: false,
      event: "messageUpdate",
    });
  }

  async run(oldMessage, newMessage) {
    // Uncached messages arrive as partials (the client enables message
    // partials for the forum bridge). There is no "before" to log for them.
    if (oldMessage.partial || !oldMessage.author) return;
    // Check if the author is a bot and stop if true.
    if (newMessage.author?.bot) return;
    // Discord also fires messageUpdate when a link preview (embed) resolves,
    // or a message is pinned or has its embeds suppressed. Only a real edit
    // sets a new editedTimestamp, so require both that and a content change.
    if (!isRealEdit(oldMessage, newMessage)) return;

    const webhookUrl = config.discord.webhooks.adminLog;
    if (!webhookUrl) return;

    const webhook = new WebhookClient({ url: webhookUrl });
    try {

    const embed = new EmbedBuilder()
      .setTitle("Message Edit")
      .setColor(Colors.Yellow)
      .setDescription(
        `Message edit from \`${oldMessage.author.username}\` in \`#${oldMessage.channel.name}\``
      )
      .addFields(
        { name: "Old Message", value: (oldMessage.content || "[empty]").slice(0, 1024), inline: false },
        { name: "Edited Message", value: (newMessage.content || "[empty]").slice(0, 1024), inline: false }
      );

    const jumpButton = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setLabel("Jump to Message")
        .setStyle(ButtonStyle.Link)
        .setURL(newMessage.url)
    );

    await sendWebhookMessage(webhook, { embeds: [embed], components: [jumpButton] }, {
      context: "listeners/messageUpdate",
    });
    } finally {
      // Each client owns a REST instance with its own timers; without this
      // every logged message leaked one for the life of the process.
      webhook.destroy();
    }
  }
}
