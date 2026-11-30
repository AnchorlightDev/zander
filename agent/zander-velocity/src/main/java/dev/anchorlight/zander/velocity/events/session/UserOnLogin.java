package dev.anchorlight.zander.velocity.events.session;

import com.velocitypowered.api.event.Subscribe;
import java.time.Duration;
import com.velocitypowered.api.event.connection.PostLoginEvent;
import com.velocitypowered.api.proxy.Player;
import dev.dejvokep.boostedyaml.route.Route;
import dev.anchorlight.stonelib.http.Request;
import dev.anchorlight.stonelib.http.Response;
import dev.anchorlight.zander.velocity.ZanderVelocityMain;
import dev.anchorlight.zander.velocity.model.discord.DiscordJoin;
import dev.anchorlight.zander.velocity.model.session.SessionCreate;
import dev.anchorlight.zander.velocity.model.user.UserCreation;

import java.util.concurrent.TimeUnit;

public class UserOnLogin {
    /** StoneLib has no response timeout; a stalled call would hold the player's session queue. */
    static final long REQUEST_TIMEOUT_SECONDS = 10;

    @Subscribe
    public void UserLoginEvent (PostLoginEvent event) {
        Player player = event.getPlayer();
        ZanderVelocityMain.getPrivateMessageService().updateNameCache(player.getUniqueId(), player.getUsername());

        // Queued per player so /session/switch and /session/destroy for this
        // player can never reach the API before /session/create.
        ZanderVelocityMain.getSessionQueue().submit(player.getUniqueId(), () -> {
            String BaseAPIURL = ZanderVelocityMain.getConfig().getString(Route.from("BaseAPIURL"));
            String APIKey = ZanderVelocityMain.getConfig().getString(Route.from("APIKey"));

            // Each call has its own try so one failing (e.g. /user/create for an
            // existing user) does not skip the session or the Discord message.

            //
            // Send User Creation API POST for new user
            //
            try {
                UserCreation createUser = UserCreation.builder()
                        .uuid(player.getUniqueId())
                        .username(player.getUsername())
                        .build();

                Request createUserReq = Request.builder()
                        .setURL(BaseAPIURL + "/user/create")
                        .setMethod(Request.Method.POST)
                        .addHeader("x-access-token", APIKey)
                        .setRequestBody(createUser.toString())
                        .setTimeout(Duration.ofSeconds(10))
                        .build();

                Response createUserRes = createUserReq.executeAsync().get(REQUEST_TIMEOUT_SECONDS, TimeUnit.SECONDS);
                ZanderVelocityMain.getLogger().info("User creation response (" + createUserRes.getStatusCode() + "): " + createUserRes.getBody());
            } catch (Exception e) {
                ZanderVelocityMain.getLogger().error("User creation failed for " + player.getUsername(), e);
            }

            //
            // Start Session API POST
            //
            try {
                SessionCreate createSession = SessionCreate.builder()
                        .uuid(player.getUniqueId())
                        .ipAddress(player.getRemoteAddress().getAddress().getHostAddress())
                        .build();

                Request createSessionReq = Request.builder()
                        .setURL(BaseAPIURL + "/session/create")
                        .setMethod(Request.Method.POST)
                        .addHeader("x-access-token", APIKey)
                        .setRequestBody(createSession.toString())
                        .setTimeout(Duration.ofSeconds(10))
                        .build();

                Response createSessionRes = createSessionReq.executeAsync().get(REQUEST_TIMEOUT_SECONDS, TimeUnit.SECONDS);
                ZanderVelocityMain.getLogger().info("Session creation response (" + createSessionRes.getStatusCode() + "): " + createSessionRes.getBody());
            } catch (Exception e) {
                ZanderVelocityMain.getLogger().error("Session creation failed for " + player.getUsername(), e);
            }

            //
            // Send Discord API POST for join message
            //
            try {
                DiscordJoin join = DiscordJoin.builder()
                        .username(player.getUsername())
                        .build();

                Request discordJoinReq = Request.builder()
                        .setURL(BaseAPIURL + "/discord/join")
                        .setMethod(Request.Method.POST)
                        .addHeader("x-access-token", APIKey)
                        .setRequestBody(join.toString())
                        .setTimeout(Duration.ofSeconds(10))
                        .build();

                Response discordJoinRes = discordJoinReq.executeAsync().get(REQUEST_TIMEOUT_SECONDS, TimeUnit.SECONDS);
                ZanderVelocityMain.getLogger().info("Discord join response (" + discordJoinRes.getStatusCode() + "): " + discordJoinRes.getBody());
            } catch (Exception e) {
                ZanderVelocityMain.getLogger().error("Discord join notification failed for " + player.getUsername(), e);
            }
        });
    }
}
