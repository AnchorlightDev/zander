package dev.anchorlight.zander.velocity.util.notification;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import dev.anchorlight.stonelib.http.Request;
import dev.anchorlight.stonelib.http.Response;
import dev.anchorlight.zander.velocity.ZanderVelocityMain;
import dev.anchorlight.zander.velocity.util.RetryAfter;
import dev.dejvokep.boostedyaml.route.Route;

import java.io.IOException;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Collection;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.TimeUnit;

/**
 * Calls the web app's /user/notifications endpoints. Every method blocks, so
 * call them from a scheduler task.
 */
public final class NotificationClient {

    private static final long TIMEOUT_SECONDS = 10;

    private NotificationClient() {
    }

    /** A new notification to tell a player about. */
    public record Pending(UUID player, String title) {}

    /** One notification in the /alerts list. */
    public record Item(String title, String message, boolean isNew, long ageSeconds, String url) {}

    public record Page(int page, int pages, int total, List<Item> items) {}

    /** What the player wants to be told about in game. */
    public record Settings(boolean inGame, boolean tickets, boolean forums, boolean events) {}

    /** The web app is limiting this proxy's API key. */
    public static final class RateLimitedException extends IOException {
        public final long retryAfterMillis;

        RateLimitedException(long retryAfterMillis) {
            super("rate limited");
            this.retryAfterMillis = retryAfterMillis;
        }
    }

    public static List<Pending> pending(Collection<UUID> players) throws Exception {
        JsonArray uuids = new JsonArray();
        players.forEach(uuid -> uuids.add(uuid.toString()));
        JsonObject body = new JsonObject();
        body.add("uuids", uuids);

        List<Pending> pending = new ArrayList<>();
        for (JsonElement element : post("pending", body).getAsJsonArray()) {
            JsonObject row = element.getAsJsonObject();
            pending.add(new Pending(UUID.fromString(row.get("uuid").getAsString()), row.get("title").getAsString()));
        }
        return pending;
    }

    public static Page view(UUID player, int page) throws Exception {
        JsonObject body = forPlayer(player);
        body.addProperty("page", page);
        return parsePage(post("view", body).getAsJsonObject());
    }

    /** @return how many were removed */
    public static int clear(UUID player) throws Exception {
        return post("clear", forPlayer(player)).getAsJsonObject().get("cleared").getAsInt();
    }

    public static Settings settings(UUID player) throws Exception {
        return parseSettings(post("settings", forPlayer(player)).getAsJsonObject());
    }

    /** Turn one setting on or off, returning them all. */
    public static Settings changeSetting(UUID player, String setting, boolean enabled) throws Exception {
        JsonObject body = forPlayer(player);
        body.addProperty("setting", setting);
        body.addProperty("enabled", enabled);
        return parseSettings(post("settings", body).getAsJsonObject());
    }

    static Page parsePage(JsonObject data) {
        List<Item> items = new ArrayList<>();
        for (JsonElement element : data.getAsJsonArray("items")) {
            JsonObject item = element.getAsJsonObject();
            items.add(new Item(
                    item.get("title").getAsString(),
                    item.get("message").getAsString(),
                    item.get("isNew").getAsBoolean(),
                    item.get("ageSeconds").getAsLong(),
                    item.get("url").getAsString()));
        }
        return new Page(data.get("page").getAsInt(), data.get("pages").getAsInt(), data.get("total").getAsInt(), items);
    }

    private static Settings parseSettings(JsonObject data) {
        return new Settings(
                data.get("inGame").getAsBoolean(),
                data.get("tickets").getAsBoolean(),
                data.get("forums").getAsBoolean(),
                data.get("events").getAsBoolean());
    }

    private static JsonObject forPlayer(UUID player) {
        JsonObject body = new JsonObject();
        body.addProperty("uuid", player.toString());
        return body;
    }

    /** POST and return the reply's "data". Throws for anything but a success. */
    private static JsonElement post(String path, JsonObject body) throws Exception {
        Response res = Request.builder()
                .setURL(ZanderVelocityMain.getConfig().getString(Route.from("BaseAPIURL")) + "/user/notifications/" + path)
                .setMethod(Request.Method.POST)
                .addHeader("Content-Type", "application/json")
                .addHeader("x-access-token", ZanderVelocityMain.getConfig().getString(Route.from("APIKey")))
                .setRequestBody(body.toString())
                .setTimeout(Duration.ofSeconds(TIMEOUT_SECONDS))
                .build()
                .executeAsync()
                .get(TIMEOUT_SECONDS, TimeUnit.SECONDS);

        int status = res.getStatusCode();
        if (status == 429) {
            throw new RateLimitedException(RetryAfter.millis(RetryAfter.header(res.getHeaders(), "Retry-After")));
        }
        if (status < 200 || status >= 300) throw new IOException("HTTP " + status);
        JsonObject json = JsonParser.parseString(res.getBody()).getAsJsonObject();
        if (!json.has("success") || !json.get("success").getAsBoolean()) {
            throw new IOException("rejected: " + (json.has("message") ? json.get("message").getAsString() : "no reason given"));
        }
        return json.get("data");
    }
}
