package dev.anchorlight.zander.velocity.events;

import com.velocitypowered.api.event.Subscribe;
import java.time.Duration;
import com.velocitypowered.api.event.command.CommandExecuteEvent;
import com.velocitypowered.api.proxy.Player;
import dev.dejvokep.boostedyaml.route.Route;
import dev.anchorlight.stonelib.http.Request;
import dev.anchorlight.zander.velocity.ZanderVelocityMain;
import dev.anchorlight.zander.velocity.model.discord.spy.DiscordCommandSpy;
import dev.anchorlight.zander.velocity.util.messaging.DirectMessageCommands;
import org.slf4j.Logger;

public class UserCommandSpyEvent {

    private static final Logger logger = ZanderVelocityMain.getLogger();

    @Subscribe
    public void onPlayerCommand(CommandExecuteEvent event) {
        // Ensure the command source is a player
        if (!(event.getCommandSource() instanceof Player)) {
            return;
        }

        Player player = (Player) event.getCommandSource();
        String command = event.getCommand();

        // Skip DM commands to avoid logging sensitive content. The helper
        // strips any namespace: prefix and case, so /minecraft:msg is caught too.
        if (DirectMessageCommands.isDirectMessage(command)) {
            return;
        }

        String BaseAPIURL = ZanderVelocityMain.getConfig().getString(Route.from("BaseAPIURL"));
        String APIKey = ZanderVelocityMain.getConfig().getString(Route.from("APIKey"));
        String server = player.getCurrentServer()
                .map(conn -> conn.getServer().getServerInfo().getName())
                .orElse("unknown");

        ZanderVelocityMain.getProxy().getScheduler().buildTask(ZanderVelocityMain.getInstance(), () -> {
            try {
                DiscordCommandSpy commandSpy = DiscordCommandSpy.builder()
                        .username(player.getUsername())
                        .command(command)
                        .server(server)
                        .build();

                Request commandSpyReq = Request.builder()
                        .setURL(BaseAPIURL + "/discord/spy/command")
                        .setMethod(Request.Method.POST)
                        .addHeader("x-access-token", String.valueOf(APIKey))
                        .setRequestBody(commandSpy.toString())
                        .setTimeout(Duration.ofSeconds(10))
                        .build();

                commandSpyReq.execute();
            } catch (Exception e) {
                logger.error("Error sending command spy event for player {}", player.getUsername(), e);
            }
        }).schedule();
    }

}
