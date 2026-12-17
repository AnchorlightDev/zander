package dev.anchorlight.zander.velocity.util.api;

import com.jayway.jsonpath.JsonPath;
import java.time.Duration;
import dev.dejvokep.boostedyaml.route.Route;
import dev.anchorlight.stonelib.http.Request;
import dev.anchorlight.stonelib.http.Response;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import dev.anchorlight.zander.velocity.ZanderVelocityMain;

import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

public class Heartbeat {
    // A single failed beat (web deploy restart, DNS blip, timeout) must not
    // kick the whole network; only a sustained outage does.
    static final int FAILURE_THRESHOLD = 3;
    private static final AtomicInteger consecutiveFailures = new AtomicInteger();
    // StoneLib's execute() has no response timeout, so a stalled API would
    // hang this repeating task forever without ever counting a failure.
    static final long REQUEST_TIMEOUT_SECONDS = 10;

    public static void startHeartbeatTask() {
        String BaseAPIURL = ZanderVelocityMain.getConfig().getString(Route.from("BaseAPIURL"));
        String APIKey = ZanderVelocityMain.getConfig().getString(Route.from("APIKey"));

        ZanderVelocityMain.getProxy().getScheduler().buildTask(ZanderVelocityMain.getInstance(), () -> {
            try {
                Request req = Request.builder()
                        .setURL(BaseAPIURL + "/heartbeat")
                        .setMethod(Request.Method.GET)
                        .addHeader("x-access-token", APIKey)
                        .setTimeout(Duration.ofSeconds(10))
                        .build();

                // A TimeoutException lands in the catch below and counts as a failure.
                Response res = req.executeAsync().get(REQUEST_TIMEOUT_SECONDS, TimeUnit.SECONDS);
                int status = res.getStatusCode();

                // A 4xx is this proxy's configuration (revoked key, missing
                // heartbeat scope, wrong URL), not the API being down. Kicking
                // every player for it would turn a key change into a network
                // outage, so log it loudly and keep players connected.
                if (!countsAsOutage(status)) {
                    consecutiveFailures.set(0);
                    ZanderVelocityMain.getLogger().error(
                            "API Heartbeat was rejected with HTTP {}. Check BaseAPIURL and that the APIKey is valid and "
                                    + "has the heartbeat scope (/dashboard/apikeys). Players are not being kicked for this.",
                            status);
                    return;
                }

                if (status >= 500) {
                    recordFailure("API Heartbeat returned HTTP " + status + ".", null);
                    return;
                }

                Boolean heartbeat = JsonPath.read(res.getBody(), "$.success");
                if (Boolean.TRUE.equals(heartbeat)) {
                    consecutiveFailures.set(0);
                } else {
                    recordFailure("API Heartbeat returned success=false.", null);
                }
            } catch (Exception e) {
                recordFailure("API Heartbeat request failed.", e);
            }
        }).repeat(60, TimeUnit.SECONDS).schedule();
    }

    private static void recordFailure(String reason, Exception e) {
        int failures = consecutiveFailures.incrementAndGet();
        if (!shouldKick(failures)) {
            ZanderVelocityMain.getLogger().warn("{} ({}/{} consecutive failures before kicking players)",
                    reason, failures, FAILURE_THRESHOLD, e);
            return;
        }

        ZanderVelocityMain.getLogger().error("{} {} consecutive failures, kicking all players until back online.",
                reason, failures, e);
        ZanderVelocityMain.getProxy().getAllPlayers().forEach(player -> {
            Component message = Component.text("API Heartbeat Failed, the server is temporarily offline.")
                    .color(NamedTextColor.RED);
            player.disconnect(message);
        });
    }

    static boolean shouldKick(int consecutiveFailures) {
        return consecutiveFailures >= FAILURE_THRESHOLD;
    }

    /**
     * Whether an HTTP status means the API may be down (and so counts toward
     * the kick threshold). 2xx is checked further by its body; 5xx counts;
     * 4xx is a configuration problem on this proxy and never kicks anyone.
     */
    static boolean countsAsOutage(int status) {
        return status < 400 || status >= 500;
    }
}
