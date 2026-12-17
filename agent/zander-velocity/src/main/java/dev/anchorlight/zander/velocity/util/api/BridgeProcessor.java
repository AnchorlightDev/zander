package dev.anchorlight.zander.velocity.util.api;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.velocitypowered.api.command.CommandSource;
import dev.anchorlight.stonelib.http.Request;
import dev.anchorlight.stonelib.http.Response;
import dev.anchorlight.zander.velocity.ZanderVelocityMain;
import dev.anchorlight.zander.velocity.util.RetryAfter;
import dev.dejvokep.boostedyaml.route.Route;

import java.time.Duration;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Drains the web app's executor-task queue for the proxy.
 *
 * <p>The backend Paper servers each run their own poller (zander-addon's
 * BridgeService); the proxy had none, so every task queued with slug "proxy" -
 * network broadcasts (/alert) and any proxy-run command such as a network-wide
 * LuckPerms edit - sat pending forever. This polls
 * {@code GET /api/bridge/processor/get?slug=proxy&claim=true}, runs each claimed
 * command on the proxy console, and reports the outcome to
 * {@code POST /api/bridge/processor/task/{id}/report}, mirroring the addon.</p>
 */
public final class BridgeProcessor {

    private BridgeProcessor() {
    }

    /** A command already run here, kept so a re-handed-out task is re-reported, not re-run. */
    private record Outcome(boolean success, String reason, long at) {}

    /** A result waiting to be accepted by the API. */
    private record Report(int taskId, boolean success, String reason) {}

    private static final Duration REQUEST_TIMEOUT = Duration.ofSeconds(10);
    private static final long REQUEST_TIMEOUT_SECONDS = 10L;
    private static final long LEDGER_TTL_MILLIS = 5L * 60_000L;
    private static final int MAX_TASKS_PER_POLL = 50;

    // Skip a cycle while the previous one is still running (scheduler ticks can overlap).
    private static final AtomicBoolean polling = new AtomicBoolean(false);
    // Epoch millis until which polling is skipped after the web app answered 429.
    private static volatile long pausedUntil = 0L;
    // Tasks already run here: one handed out again after a lost report (the web
    // cron resets stale "processing" rows) is re-reported, never run twice.
    private static final Map<Integer, Outcome> ledger = new ConcurrentHashMap<>();
    // Results the API has not accepted yet. Only touched inside a single guarded
    // cycle, so a plain deque is safe.
    private static final Deque<Report> pendingReports = new ArrayDeque<>();

    public static void start() {
        boolean enabled = ZanderVelocityMain.getConfig()
                .getBoolean(Route.from("executor-bridge", "enabled"), true);
        if (!enabled) {
            ZanderVelocityMain.getLogger().info(
                    "Executor bridge poller is disabled in config; proxy tasks (broadcasts, proxy commands) will not run.");
            return;
        }
        long interval = Math.max(1L, ZanderVelocityMain.getConfig()
                .getLong(Route.from("executor-bridge", "poll-interval-seconds"), 4L));

        ZanderVelocityMain.getProxy().getScheduler()
                .buildTask(ZanderVelocityMain.getInstance(), BridgeProcessor::tick)
                .repeat(interval, TimeUnit.SECONDS)
                .schedule();

        ZanderVelocityMain.getLogger().info(
                "Executor bridge poller started (slug '{}', every {}s).", slug(), interval);
    }

    private static void tick() {
        if (!polling.compareAndSet(false, true)) return;
        try {
            if (now() < pausedUntil) return;
            flushReports();
            pruneLedger();

            for (JsonObject task : pollTasks()) {
                int id = task.get("executorTaskId").getAsInt();
                Outcome done = ledger.get(id);
                if (done != null) {
                    pendingReports.offer(new Report(id, done.success(), done.reason()));
                    continue;
                }
                if (!task.has("command") || task.get("command").isJsonNull()) {
                    record(id, false, "Task has no command");
                    continue;
                }
                runCommand(id, task.get("command").getAsString());
            }
            flushReports();
        } catch (Exception e) {
            ZanderVelocityMain.getLogger().warn("[Bridge] Poll cycle error: {}", e.getMessage());
        } finally {
            polling.set(false);
        }
    }

    private static void runCommand(int taskId, String rawCommand) {
        String command = rawCommand.replaceFirst("^/", "");
        boolean success;
        String reason = null;
        try {
            CommandSource console = ZanderVelocityMain.getProxy().getConsoleCommandSource();
            success = ZanderVelocityMain.getProxy().getCommandManager()
                    .executeAsync(console, command)
                    .get(REQUEST_TIMEOUT_SECONDS, TimeUnit.SECONDS);
            if (!success) reason = "Unknown command or refused by the proxy";
        } catch (Exception e) {
            success = false;
            reason = e.getMessage() != null ? e.getMessage() : "Unknown error";
        }
        if (!success) {
            ZanderVelocityMain.getLogger().warn("[Bridge] Task {} failed: {}", taskId, reason);
        }
        record(taskId, success, reason);
    }

    private static void record(int taskId, boolean success, String reason) {
        ledger.put(taskId, new Outcome(success, reason, now()));
        pendingReports.offer(new Report(taskId, success, reason));
    }

    /** Sends queued results in order; stops at the first the API will not accept, keeping the rest. */
    private static void flushReports() {
        while (!pendingReports.isEmpty()) {
            Report report = pendingReports.peek();
            if (!reportTask(report.taskId(), report.success(), report.reason())) {
                return;
            }
            pendingReports.poll();
        }
    }

    private static List<JsonObject> pollTasks() {
        String url = baseUrl() + "/bridge/processor/get?slug=" + slug()
                + "&claim=true&limit=" + MAX_TASKS_PER_POLL;
        try {
            Response res = Request.builder()
                    .setURL(url)
                    .setMethod(Request.Method.GET)
                    .addHeader("x-access-token", apiKey())
                    .setTimeout(REQUEST_TIMEOUT)
                    .build()
                    .executeAsync()
                    .get(REQUEST_TIMEOUT_SECONDS, TimeUnit.SECONDS);

            int status = res.getStatusCode();
            if (status == 429) {
                long wait = RetryAfter.millis(RetryAfter.header(res.getHeaders(), "Retry-After"));
                pausedUntil = now() + wait;
                ZanderVelocityMain.getLogger().warn(
                        "[Bridge] Over this proxy's API rate limit; pausing the bridge for {}s.", wait / 1000);
                return List.of();
            }
            if (status < 200 || status >= 300) {
                ZanderVelocityMain.getLogger().warn("[Bridge] Poll returned HTTP {}.", status);
                return List.of();
            }

            JsonObject json = JsonParser.parseString(res.getBody()).getAsJsonObject();
            if (!json.has("success") || !json.get("success").getAsBoolean()) {
                String msg = json.has("message") ? json.get("message").getAsString() : "no message";
                ZanderVelocityMain.getLogger().warn("[Bridge] Poll rejected: {}", msg);
                return List.of();
            }

            JsonArray data = json.getAsJsonArray("data");
            if (data == null || data.isEmpty()) return List.of();

            List<JsonObject> tasks = new ArrayList<>(data.size());
            for (var element : data) {
                try {
                    tasks.add(element.getAsJsonObject());
                } catch (RuntimeException e) {
                    ZanderVelocityMain.getLogger().warn("[Bridge] Skipping malformed task row: {}", element);
                }
            }
            return tasks;
        } catch (Exception e) {
            ZanderVelocityMain.getLogger().warn("[Bridge] Poll error: {}", e.getMessage());
            return List.of();
        }
    }

    /** @return true once the API has accepted the report, or rejected it for good (a non-retryable 4xx). */
    private static boolean reportTask(int taskId, boolean success, String reason) {
        String url = baseUrl() + "/bridge/processor/task/" + taskId + "/report";
        JsonObject body = new JsonObject();
        body.addProperty("status", success ? "completed" : "failed");
        body.addProperty("result",
                success ? "Command executed successfully" : (reason != null ? reason : "Unknown error"));
        body.addProperty("executedBy", slug());
        try {
            Response res = Request.builder()
                    .setURL(url)
                    .setMethod(Request.Method.POST)
                    .addHeader("Content-Type", "application/json")
                    .addHeader("x-access-token", apiKey())
                    .setRequestBody(body.toString())
                    .setTimeout(REQUEST_TIMEOUT)
                    .build()
                    .executeAsync()
                    .get(REQUEST_TIMEOUT_SECONDS, TimeUnit.SECONDS);
            int status = res.getStatusCode();
            if (status >= 200 && status < 300) return true;
            ZanderVelocityMain.getLogger().warn("[Bridge] Report for task {} returned HTTP {}.", taskId, status);
            // 5xx, 408 and 429 may succeed later; any other 4xx never will, so drop it.
            return !(status >= 500 || status == 408 || status == 429);
        } catch (Exception e) {
            ZanderVelocityMain.getLogger().warn(
                    "[Bridge] Report for task {} failed, will retry: {}", taskId, e.getMessage());
            return false;
        }
    }

    private static void pruneLedger() {
        long cutoff = now() - LEDGER_TTL_MILLIS;
        ledger.values().removeIf(outcome -> outcome.at() < cutoff);
    }

    private static long now() {
        return System.currentTimeMillis();
    }

    private static String baseUrl() {
        return ZanderVelocityMain.getConfig().getString(Route.from("BaseAPIURL"));
    }

    private static String apiKey() {
        return ZanderVelocityMain.getConfig().getString(Route.from("APIKey"));
    }

    private static String slug() {
        String slug = ZanderVelocityMain.getConfig().getString(Route.from("executor-bridge", "slug"));
        return (slug == null || slug.isBlank()) ? "proxy" : slug;
    }
}
