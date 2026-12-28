import { Command } from "@sapphire/framework";
import {Colors, EmbedBuilder, MessageFlags, SlashCommandBuilder, InteractionContextType } from "discord.js";
import { hasPermission } from "../lib/discord/permissions.mjs";
import { describeRankRoleSync, syncMemberRankRoles, stripAllTrackedRankRoles } from "../lib/discord/rankRoleSync.mjs";
import { syncLinkedRoleForDiscordId } from "../lib/discord/linkedRoleSync.mjs";
import { UserGetter, getUserPermissions, linkDiscordAccount, mergePlaceholderUser, resolveDiscordLinkConflict, unlinkDiscordAccount } from "../controllers/userController.js";
import { retryDeferredDiscordRoles } from "../controllers/webstoreController.js";
import db from "../controllers/databaseController.js";

const PERMISSION_NODE = "zander.discord.forcelink";

export class ForceLinkCommand extends Command {
  constructor(context, options) {
    super(context, { ...options });
  }

  registerApplicationCommands(registry) {
    registry.registerChatInputCommand((builder) =>
      builder
        .setName("forcelink")
        .setContexts(InteractionContextType.Guild)
        .setDescription("Force-link a Discord user to a Minecraft player account.")
        .addUserOption((option) =>
          option
            .setName("discord_user")
            .setDescription("The Discord user to link")
            .setRequired(true),
        )
        .addStringOption((option) =>
          option
            .setName("minecraft_username")
            .setDescription("The Minecraft username to link them to")
            .setRequired(true),
        )
    );
  }

  async chatInputRun(interaction) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    // Permission gate — executor must be linked and have the node
    const userGetter = new UserGetter();
    const executorAccount = await userGetter.byDiscordId(interaction.user.id);

    if (!executorAccount) {
      return interaction.editReply({
        embeds: [
          new EmbedBuilder()
            .setTitle("No Linked Account")
            .setDescription("You must have a linked Minecraft account to use this command.")
            .setColor(Colors.Red),
        ],
      });
    }

    const userPermissions = await getUserPermissions(executorAccount);
    if (!hasPermission(userPermissions, PERMISSION_NODE)) {
      return interaction.editReply({
        embeds: [
          new EmbedBuilder()
            .setTitle("No Permission")
            .setDescription("You do not have permission to force-link accounts.")
            .setColor(Colors.Red),
        ],
      });
    }

    const targetDiscordUser = interaction.options.getUser("discord_user");
    const minecraftUsername = interaction.options.getString("minecraft_username").trim();

    // Look up the Minecraft user
    const mcUser = await userGetter.byUsername(minecraftUsername);
    if (!mcUser || Number(mcUser.is_placeholder) === 1) {
      return interaction.editReply({
        embeds: [
          new EmbedBuilder()
            .setTitle("Minecraft User Not Found")
            .setDescription(
              `No player named \`${minecraftUsername}\` exists in the database.\n` +
              `They must have joined the server at least once before they can be linked.`,
            )
            .setColor(Colors.Red),
        ],
      });
    }

    // Linking a Discord account to a website account lets that Discord account
    // act as it, here and through "sign in with Discord". So nobody may point
    // their own Discord at someone else's account, or link an account that
    // holds permissions they do not.
    const refuse = (description) =>
      interaction.editReply({
        embeds: [new EmbedBuilder().setTitle("Cannot Force-Link").setDescription(description).setColor(Colors.Red)],
      });
    if (targetDiscordUser.id === interaction.user.id && Number(mcUser.userId) !== Number(executorAccount.userId)) {
      return refuse("You cannot link your own Discord account to another player's account.");
    }
    const targetPermissions = await getUserPermissions(mcUser);
    if (
      targetPermissions?.lookupFailed ||
      !(targetPermissions || []).every((node) => hasPermission(userPermissions, node))
    ) {
      return refuse(`You cannot link \`${mcUser.username}\`: that account holds permissions you do not.`);
    }

    // Check for existing links that will be displaced
    const existingDiscordLink = await userGetter.byDiscordId(targetDiscordUser.id);

    const warnings = [];

    const linkConflict = resolveDiscordLinkConflict(existingDiscordLink, mcUser.userId);

    if (linkConflict !== "none") {
      if (linkConflict === "absorb") {
        // A placeholder row is not "another account" — it is the same person,
        // created from Discord before they had a Minecraft account attached.
        // Fold it in (tickets and all) rather than orphaning it, matching the
        // Discord-link flow in routes/profileRoutes.js.
        const mergeSummary = await mergePlaceholderUser(existingDiscordLink.userId, mcUser.userId);
        warnings.push(
          `ℹ️ Absorbed a placeholder account (\`${existingDiscordLink.username}\`) created from Discord — its ticket history now belongs to \`${mcUser.username}\`.`,
        );
        console.log(
          `[forcelink] Absorbed placeholder userId=${existingDiscordLink.userId} into userId=${mcUser.userId}`,
          mergeSummary,
        );
      } else {
        warnings.push(
          `⚠️ <@${targetDiscordUser.id}> was previously linked to \`${existingDiscordLink.username}\` — that link will be cleared.`,
        );
        // Clear the old link from the Discord user's previous MC account
        await unlinkDiscordAccount(existingDiscordLink.userId);
        await stripAllTrackedRankRoles(targetDiscordUser.id);
      }
    }

    if (mcUser.discordId && mcUser.discordId !== targetDiscordUser.id) {
      warnings.push(
        `⚠️ \`${minecraftUsername}\` was previously linked to <@${mcUser.discordId}> — that link will be replaced.`,
      );
      await stripAllTrackedRankRoles(mcUser.discordId);
    }

    // Execute the force link
    const discordHandle = targetDiscordUser.username;
    await linkDiscordAccount(mcUser.userId, targetDiscordUser.id, discordHandle);
    const syncResult = await syncMemberRankRoles(mcUser.userId);
    await syncLinkedRoleForDiscordId(targetDiscordUser.id);
    if (mcUser.discordId && mcUser.discordId !== targetDiscordUser.id) {
      await syncLinkedRoleForDiscordId(mcUser.discordId);
    }

    // Grant any webstore Discord roles that were deferred while unlinked.
    try {
      await retryDeferredDiscordRoles({
        userId: mcUser.userId,
        discordClient: this.container.client,
        guildId: interaction.guildId,
      });
    } catch (roleErr) {
      warnings.push(`⚠️ Could not re-run deferred webstore roles: ${roleErr.message}`);
    }

    // Mark account as registered if not already, and clean up any pending verify codes
    if (!mcUser.account_registered) {
      await new Promise((resolve, reject) =>
        // As in UserLinkGetter.link: an email and password on a row that was
        // never registered may be someone else's, so they are cleared.
        db.query("UPDATE users SET password_hash=NULL, email=NULL, email_verified=0, email_verified_at=NULL, account_registered=? WHERE userId=? AND account_registered IS NULL", [new Date(), mcUser.userId], (err) =>
          err ? reject(err) : resolve()
        )
      );
    }
    await new Promise((resolve, reject) =>
      db.query("DELETE FROM userVerifyLink WHERE uuid=?", [mcUser.uuid], (err) =>
        err ? reject(err) : resolve()
      )
    );

    const embed = new EmbedBuilder()
      .setTitle("Account Force-Linked")
      .setColor(Colors.Green)
      .addFields(
        { name: "Discord User", value: `<@${targetDiscordUser.id}> (${targetDiscordUser.tag ?? targetDiscordUser.username})`, inline: true },
        { name: "Minecraft Player", value: `\`${mcUser.username}\``, inline: true },
        { name: "UUID", value: `\`${mcUser.uuid}\``, inline: false },
        { name: "Linked By", value: `<@${interaction.user.id}>`, inline: true },
      )
      .setFooter({ text: `User ID: ${mcUser.userId}` })
      .setTimestamp();

    if (warnings.length > 0) {
      embed.addFields({ name: "Warnings", value: warnings.join("\n"), inline: false });
    }

    const syncSummary = describeRankRoleSync(syncResult, { mentionRoles: true });

    embed.addFields({
      name: syncSummary.ok ? "Role Sync" : "⚠️ Role Sync Skipped",
      value: syncSummary.message,
      inline: false,
    });

    return interaction.editReply({ embeds: [embed] });
  }
}
