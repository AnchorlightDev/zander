package dev.anchorlight.zander.velocity.util;

import com.google.gson.Gson;
import dev.anchorlight.stonelib.http.Request;
import dev.anchorlight.stonelib.http.Response;
import dev.anchorlight.zander.velocity.ZanderVelocityMain;
import dev.dejvokep.boostedyaml.route.Route;

import java.time.Duration;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.concurrent.atomic.AtomicLong;

/**
 * Sends network chat-log entries (chat, joins, leaves, switches, command spy
 * and private-message spy) to the web app's one general route,
 * POST /api/discord/log, which formats them for the staff chat-log channel.
 *
 * <p>Blocking for at most {@link #TIMEOUT}: call it from a scheduler task,
 * never an event or command thread.
 */
public final class ChatLogClient {

    static final String PATH = "/discord/log";
    static final Duration TIMEOUT = Duration.ofSeconds(10);
    private static final Gson GSON = new Gson();

    private ChatLogClient() {
    }

    public static boolean chat(String username, String server, String content) {
        return send(entry("chat", "username", username, "server", server, "content", content));
    }

    public static boolean join(String username) {
        return send(entry("join", "username", username));
    }

    public static boolean leave(String username) {
        return send(entry("leave", "username", username));
    }

    public static boolean switched(String username, String server) {
        return send(entry("switch", "username", username, "server", server));
    }

    public static boolean command(String username, String server, String command) {
        return send(entry("command", "username", username, "server", server, "command", command));
    }

    public static boolean directMessage(String from, String to, String server, String content) {
        return send(entry("directMessage", "username", from, "target", to, "server", server, "content", content));
    }

    /** The JSON body for an entry: {"type": ..., then the field pairs in order}. */
    static String entry(String type, String... fieldPairs) {
        if (fieldPairs.length % 2 != 0) {
            throw new IllegalArgumentException("fields must be name/value pairs");
        }
        Map<String, String> body = new LinkedHashMap<>();
        body.put("type", type);
        for (int i = 0; i < fieldPairs.length; i += 2) {
            body.put(fieldPairs[i], fieldPairs[i + 1]);
        }
        return GSON.toJson(body);
    }

    /**
     * Epoch millis until which sends are skipped after a 429. While paused,
     * entries are dropped (and not logged one by one) instead of piling more
     * requests onto a client that is already over its limit.
     */
    private static final AtomicLong pausedUntil = new AtomicLong();

    /** Whether sending is paused at {@code now}. */
    static boolean isPaused(long now) {
        return now < pausedUntil.get();
    }

    /**
     * Start a backoff after a 429. Returns true for the 429 that started this
     * pause, so it is logged once per backoff window.
     */
    static boolean pause(long now, long millis) {
        long until = now + millis;
        long previous = pausedUntil.getAndUpdate(current -> Math.max(current, until));
        return previous <= now;
    }

    /** Test seam: clears any backoff. */
    static void resetPause() {
        pausedUntil.set(0);
    }

    /** @return true when the web app accepted the entry; failures are logged, never thrown. */
    private static boolean send(String json) {
        if (isPaused(System.currentTimeMillis())) {
            return false;
        }
        try {
            String baseUrl = ZanderVelocityMain.getConfig().getString(Route.from("BaseAPIURL"));
            String apiKey = ZanderVelocityMain.getConfig().getString(Route.from("APIKey"));
            Response response = Request.builder()
                    .setURL(baseUrl + PATH)
                    .setMethod(Request.Method.POST)
                    .addHeader("x-access-token", String.valueOf(apiKey))
                    .setRequestBody(json)
                    .setTimeout(TIMEOUT)
                    .build()
                    .execute();
            int status = response.getStatusCode();
            if (status >= 200 && status < 300) {
                return true;
            }
            if (status == 429) {
                long wait = RetryAfter.millis(RetryAfter.header(response.getHeaders(), "Retry-After"));
                if (pause(System.currentTimeMillis(), wait)) {
                    ZanderVelocityMain.getLogger().warn(
                            "Chat log is over this proxy's API rate limit; pausing chat log entries for {}s.",
                            wait / 1000);
                }
                return false;
            }
            ZanderVelocityMain.getLogger().warn("Chat log entry rejected with HTTP {}: {}", status, response.getBody());
        } catch (Exception e) {
            ZanderVelocityMain.getLogger().warn("Chat log entry could not be sent: {}", e.getMessage());
        }
        return false;
    }
}
