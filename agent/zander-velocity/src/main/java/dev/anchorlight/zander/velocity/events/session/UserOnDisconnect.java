package dev.anchorlight.zander.velocity.events.session;

import com.velocitypowered.api.event.Subscribe;
import java.time.Duration;
import com.velocitypowered.api.event.connection.DisconnectEvent;
import com.velocitypowered.api.proxy.Player;
import com.velocitypowered.api.proxy.ProxyServer;
import dev.dejvokep.boostedyaml.route.Route;
import dev.anchorlight.stonelib.http.Request;
import dev.anchorlight.stonelib.http.Response;
import dev.anchorlight.zander.velocity.ZanderVelocityMain;
import dev.anchorlight.zander.velocity.model.discord.DiscordLeave;
import dev.anchorlight.zander.velocity.model.session.SessionDestroy;

import java.util.concurrent.TimeUnit;

public class UserOnDisconnect {
    @Subscribe
    public void UserDisconnectEvent(DisconnectEvent event) {
        // Connections denied or abandoned before PostLoginEvent never got a
        // session or a Discord join message, so there is nothing to close.
        // PRE_SERVER_JOIN is after PostLoginEvent but before reaching a backend.
        DisconnectEvent.LoginStatus status = event.getLoginStatus();
        if (status != DisconnectEvent.LoginStatus.SUCCESSFUL_LOGIN
                && status != DisconnectEvent.LoginStatus.PRE_SERVER_JOIN) return;

        Player player = event.getPlayer();
        String BaseAPIURL = ZanderVelocityMain.getConfig().getString(Route.from("BaseAPIURL"));
        String APIKey = ZanderVelocityMain.getConfig().getString(Route.from("APIKey"));

        boolean isConnected = isConnected(ZanderVelocityMain.getProxy(), player.getUsername());
        if (isConnected) return;

        // Same per-player queue as UserOnLogin, so this never overtakes /session/create.
        ZanderVelocityMain.getSessionQueue().submit(player.getUniqueId(), () -> {
            //
            // Destroy Session API POST
            //
            try {
                SessionDestroy destroySession = SessionDestroy.builder()
                        .uuid(player.getUniqueId())
                        .build();

                Request destroySessionReq = Request.builder()
                        .setURL(BaseAPIURL + "/session/destroy")
                        .setMethod(Request.Method.POST)
                        .addHeader("x-access-token", APIKey)
                        .setRequestBody(destroySession.toString())
                        .setTimeout(Duration.ofSeconds(10))
                        .build();

                Response destroySessionRes = destroySessionReq.executeAsync().get(UserOnLogin.REQUEST_TIMEOUT_SECONDS, TimeUnit.SECONDS);
                ZanderVelocityMain.getLogger().info("Response (" + destroySessionRes.getStatusCode() + "): " + destroySessionRes.getBody());
            } catch (Exception e) {
                ZanderVelocityMain.getLogger().error("Error destroying session for " + player.getUsername(), e);
            }

            //
            // Send Discord API POST for disconnect message
            //
            try {
                DiscordLeave leave = DiscordLeave.builder()
                        .username(player.getUsername())
                        .build();

                Request discordLeaveReq = Request.builder()
                        .setURL(BaseAPIURL + "/discord/leave")
                        .setMethod(Request.Method.POST)
                        .addHeader("x-access-token", APIKey)
                        .setRequestBody(leave.toString())
                        .setTimeout(Duration.ofSeconds(10))
                        .build();

                Response discordLeaveRes = discordLeaveReq.executeAsync().get(UserOnLogin.REQUEST_TIMEOUT_SECONDS, TimeUnit.SECONDS);
                ZanderVelocityMain.getLogger().info("Response (" + discordLeaveRes.getStatusCode() + "): " + discordLeaveRes.getBody());
            } catch (Exception e) {
                ZanderVelocityMain.getLogger().error("Error sending Discord leave notification for " + player.getUsername(), e);
            }
        });
    }

    public static boolean isConnected(ProxyServer proxy, String playerName) {
        Player player = proxy.getPlayer(playerName).orElse(null);
        return player != null;
    }
}
