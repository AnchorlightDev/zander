package dev.anchorlight.zander.velocity.events;

import com.velocitypowered.api.event.Subscribe;
import java.time.Duration;
import com.velocitypowered.api.event.command.CommandExecuteEvent;
import com.velocitypowered.api.proxy.Player;
import com.velocitypowered.api.proxy.ServerConnection;
import dev.dejvokep.boostedyaml.route.Route;
import dev.anchorlight.stonelib.http.Request;
import dev.anchorlight.zander.velocity.ZanderVelocityMain;
import dev.anchorlight.zander.velocity.model.discord.spy.DiscordSocialSpy;
import dev.anchorlight.zander.velocity.util.messaging.DirectMessageCommands;
import dev.anchorlight.zander.velocity.util.messaging.PrivateMessageService;
import org.slf4j.Logger;

import java.util.Arrays;
import java.util.Optional;

public class UserSocialSpyEvent {

    private static final Logger logger = ZanderVelocityMain.getLogger();

    @Subscribe
    public void onUserChatDMEvent(CommandExecuteEvent event) {
        // Ensure the command source is a player
        if (!(event.getCommandSource() instanceof Player)) {
            return;
        }

        Player player = (Player) event.getCommandSource();
        String command = event.getCommand();

        // Normalised match (namespace: prefix and case stripped), shared with
        // the command spy so every DM it skips is logged here instead.
        String[] commandParts = command.strip().split("\\s+");
        String targetPlayer;
        String directMessage;
        if (DirectMessageCommands.isTargetedMessage(command)) {
            // Require at least: command + target + message
            if (commandParts.length < 3) {
                logger.warn("Invalid direct message format from player: {}", player.getUsername());
                return;
            }
            targetPlayer = commandParts[1];
            directMessage = String.join(" ", Arrays.copyOfRange(commandParts, 2, commandParts.length));
        } else if (DirectMessageCommands.isReply(command)) {
            if (commandParts.length < 2) {
                return;
            }
            // CommandExecuteEvent fires before /r runs, so this is the same
            // partner reply.java is about to resolve. No partner means /r will
            // refuse to send, so there is nothing to log.
            Optional<String> replyTarget = resolveReplyTarget(player);
            if (replyTarget.isEmpty()) {
                return;
            }
            targetPlayer = replyTarget.get();
            directMessage = String.join(" ", Arrays.copyOfRange(commandParts, 1, commandParts.length));
        } else {
            return;
        }

        // Ensure the player is connected to a server
        Optional<ServerConnection> currentServerOpt = player.getCurrentServer();
        if (currentServerOpt.isEmpty()) {
            logger.warn("Player {} is not connected to any server", player.getUsername());
            return;
        }

        String serverName = currentServerOpt.get().getServerInfo().getName();
        String BaseAPIURL = ZanderVelocityMain.getConfig().getString(Route.from("BaseAPIURL"));
        String APIKey = ZanderVelocityMain.getConfig().getString(Route.from("APIKey"));

        ZanderVelocityMain.getProxy().getScheduler().buildTask(ZanderVelocityMain.getInstance(), () -> {
            try {
                DiscordSocialSpy socialSpy = DiscordSocialSpy.builder()
                        .usernameFrom(player.getUsername())
                        .usernameTo(targetPlayer)
                        .directMessage(directMessage)
                        .server(serverName)
                        .build();

                Request socialSpyReq = Request.builder()
                        .setURL(BaseAPIURL + "/discord/spy/directMessage")
                        .setMethod(Request.Method.POST)
                        .addHeader("x-access-token", APIKey)
                        .setRequestBody(socialSpy.toString())
                        .setTimeout(Duration.ofSeconds(10))
                        .build();

                socialSpyReq.execute();
            } catch (Exception e) {
                logger.error("Error occurred while handling social spy request for player {}", player.getUsername(), e);
            }
        }).schedule();
    }

    /**
     * The reply partner's name, resolved the way reply.java does. reply.java
     * refuses when the partner is offline, so an offline partner gives empty.
     */
    private static Optional<String> resolveReplyTarget(Player player) {
        PrivateMessageService messageService = ZanderVelocityMain.getPrivateMessageService();
        return messageService.getLastConversation(player.getUniqueId())
                .flatMap(uuid -> ZanderVelocityMain.getProxy().getPlayer(uuid))
                .map(Player::getUsername);
    }

}

