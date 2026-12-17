package dev.anchorlight.zander.velocity.util;

import com.jayway.jsonpath.JsonPath;
import java.time.Duration;
import dev.anchorlight.stonelib.http.Request;
import dev.anchorlight.stonelib.http.Response;
import dev.anchorlight.zander.velocity.ZanderVelocityMain;
import dev.anchorlight.zander.velocity.model.Filter;
import dev.dejvokep.boostedyaml.route.Route;

import java.util.concurrent.TimeUnit;

/**
 * One call to the web app's /api/filter, shared by public chat and private
 * messages so both are judged the same way.
 *
 * <p>Blocking for at most {@link #TIMEOUT_SECONDS}: callers on an event or
 * command thread should run it from a scheduler task.
 */
public final class ChatFilterClient {

    public static final long TIMEOUT_SECONDS = 4;

    public enum Outcome { ALLOWED, BLOCKED, UNREACHABLE }

    /**
     * @param message for BLOCKED, the reason to show the player; otherwise null
     * @param error   for UNREACHABLE, what went wrong (for the log); otherwise null
     */
    public record Verdict(Outcome outcome, String message, Exception error) {
        public static Verdict allowed() {
            return new Verdict(Outcome.ALLOWED, null, null);
        }
    }

    public static final String UNREACHABLE_MESSAGE =
            "The chat filter could not be reached at this time, there may be an issue with the API.";

    private ChatFilterClient() {
    }

    /** Only a 2xx response carries a filter verdict; anything else is an API or key problem. */
    public static boolean isFilterVerdict(int status) {
        return status >= 200 && status < 300;
    }

    /** Asks the web app whether {@code content} from {@code username} may be sent. */
    public static Verdict check(String username, String content) {
        try {
            String baseUrl = ZanderVelocityMain.getConfig().getString(Route.from("BaseAPIURL"));
            String apiKey = ZanderVelocityMain.getConfig().getString(Route.from("APIKey"));

            Request request = Request.builder()
                    .setURL(baseUrl + "/filter")
                    .setMethod(Request.Method.POST)
                    .addHeader("x-access-token", apiKey)
                    .setRequestBody(Filter.builder().content(content).username(username).build().toString())
                    .setTimeout(Duration.ofSeconds(TIMEOUT_SECONDS))
                    .build();

            // Bounded wait: StoneLib only sets a connect timeout, so a web app
            // that accepts the connection and then stalls would otherwise hold
            // the message (and a thread) indefinitely.
            Response response = request.executeAsync().get(TIMEOUT_SECONDS, TimeUnit.SECONDS);
            int status = response.getStatusCode();
            // A 401/403 body is also {success:false, message}; without this
            // check a revoked key or missing filter scope showed every player
            // the auth error as if the filter had caught their message.
            if (!isFilterVerdict(status)) {
                throw new IllegalStateException("Chat filter returned HTTP " + status
                        + (status == 401 || status == 403
                                ? "; check the proxy APIKey and that it has the filter scope (/dashboard/apikeys)"
                                : ""));
            }

            String json = response.getBody();
            Boolean success = JsonPath.parse(json).read("$.success");
            if (Boolean.TRUE.equals(success)) {
                return Verdict.allowed();
            }
            String reason = JsonPath.read(json, "$.message");
            return new Verdict(Outcome.BLOCKED, reason, null);
        } catch (Exception e) {
            return new Verdict(Outcome.UNREACHABLE, null, e);
        }
    }
}
