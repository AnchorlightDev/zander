package dev.anchorlight.zander.velocity.util;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import dev.anchorlight.stonelib.http.Response;
import dev.anchorlight.zander.velocity.ZanderVelocityMain;

/**
 * Logging for the proxy's routine API calls (user create, session create and
 * close). Every join, switch and leave makes several of them, so a successful
 * one is only logged at DEBUG; the console shows a line only when the web app
 * did not accept a call, with the reason it gave.
 */
public final class ApiLog {

    private ApiLog() {
    }

    /** Outcome of a routine call, from its status code and JSON body. */
    public enum Outcome { OK, REJECTED }

    /**
     * A 2xx is OK unless the body explicitly says {"success": false}. A null
     * success counts as OK: /user/create answers {"success": null} for a
     * returning player ("user already exists"), which is the normal case.
     */
    static Outcome classify(int status, String body) {
        if (status < 200 || status >= 300) return Outcome.REJECTED;
        JsonObject json = parseObject(body);
        if (json == null) return Outcome.OK;
        JsonElement success = json.get("success");
        if (success != null && success.isJsonPrimitive() && success.getAsJsonPrimitive().isBoolean()
                && !success.getAsBoolean()) {
            return Outcome.REJECTED;
        }
        return Outcome.OK;
    }

    /** The body's "message", or a short excerpt of the body when it has none. */
    static String reason(String body) {
        JsonObject json = parseObject(body);
        if (json != null && json.has("message") && json.get("message").isJsonPrimitive()) {
            return json.get("message").getAsString();
        }
        String text = body == null ? "" : body.trim();
        return text.length() > 200 ? text.substring(0, 200) + "..." : text;
    }

    private static JsonObject parseObject(String body) {
        if (body == null || body.isBlank()) return null;
        try {
            JsonElement element = JsonParser.parseString(body);
            return element.isJsonObject() ? element.getAsJsonObject() : null;
        } catch (RuntimeException e) {
            return null;
        }
    }

    /** Log a routine call's response: DEBUG when accepted, WARN with the reason otherwise. */
    public static void result(String action, String player, Response response) {
        int status = response.getStatusCode();
        String body = response.getBody();
        if (classify(status, body) == Outcome.OK) {
            ZanderVelocityMain.getLogger().debug("{} for {}: HTTP {}", action, player, status);
        } else {
            ZanderVelocityMain.getLogger().warn("{} for {} was not accepted (HTTP {}): {}", action, player, status, reason(body));
        }
    }

    /** Log a routine call that never got a response (timeout, connection refused): one line, no stack trace. */
    public static void failed(String action, String player, Exception e) {
        Throwable cause = e.getCause() != null ? e.getCause() : e;
        String message = cause.getMessage() != null ? cause.getMessage() : cause.getClass().getSimpleName();
        ZanderVelocityMain.getLogger().warn("{} for {} failed: {}", action, player, message);
    }
}
