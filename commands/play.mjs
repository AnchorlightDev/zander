import { Command, RegisterBehavior } from "@sapphire/framework";
import { Colors, EmbedBuilder } from "discord.js";
import fetch from "node-fetch";

import { internalApiHeaders } from "../api/common.js";
export class PlayCommand extends Command {
  constructor(context, options) {
    super(context, { ...options });
  }

  registerApplicationCommands(registry) {
    registry.registerChatInputCommand((builder) =>
      builder
        .setName("play")
        .setDescription("Display all Network servers to play on.")
    );
  }

  async chatInputRun(interaction) {
    // Acknowledge first: the site API call below can take longer than
    // Discord's 3-second window.
    try {
      await interaction.deferReply();
    } catch (error) {
      console.error("Failed to defer play command reply:", error);
      return;
    }

    let apiData = {};
    try {
      const fetchURL = `${process.env.siteAddress}/api/server/get?type=EXTERNAL`;
      const response = await fetch(fetchURL, {
        headers: internalApiHeaders(),
      });
      apiData = (await response.json()) || {};
    } catch (error) {
      console.error("Failed to load servers for the play command:", error?.message || error);
    }

    if (!Array.isArray(apiData.data) || !apiData.data.length) {
      const noServersEmbed = new EmbedBuilder()
        .setTitle(`No Servers`)
        .setDescription(apiData.message || "No servers are available.")
        .setColor(Colors.Red);

      await interaction.editReply({
        embeds: [noServersEmbed],
      });
    } else {
      const embed = new EmbedBuilder()
        .setTitle(`Network Servers`)
        .setDescription(`Get started! Jump on and play with our community!`)
        .setColor(Colors.DarkGold);

      // Loop through the server data and add them to the embed
      // An embed holds at most 25 fields.
      apiData.data.slice(0, 25).forEach((server) => {
        embed.addFields({
          name: server.displayName,
          value: server.serverConnectionAddress,
          inline: true,
        });
      });

      await interaction.editReply({
        embeds: [embed],
      });
    }
  }
}
