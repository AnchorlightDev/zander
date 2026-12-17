package dev.anchorlight.zander.addon.service;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import org.bukkit.Bukkit;
import org.bukkit.scheduler.BukkitRunnable;
import dev.anchorlight.stonelib.http.RetryQueue;
import dev.anchorlight.zander.addon.ZanderAddonMain;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.atomic.AtomicBoolean;

public class BridgeService {

    private record BridgeTask(int executorTaskId, String command) {}

    /** A result waiting to be sent to the API. */
    private record PendingReport(int taskId, boolean success, String reason) {}

    private static final int MAX_REPORTS_PER_CYCLE = 100;

    private final ZanderAddonMain plugin;
    // Without timeouts a half-open connection blocks send() forever, which
    // stalls reward/command delivery and strands async scheduler workers.
    private static final Duration CONNECT_TIMEOUT = Duration.ofSeconds(5);
    private static final Duration REQUEST_TIMEOUT = Duration.ofSeconds(10);

    private final HttpClient httpClient = HttpClient.newBuilder()
            .connectTimeout(CONNECT_TIMEOUT)
            .build();
    // Bukkit async repeating tasks can overlap; skip a tick while a poll is still running.
    private final AtomicBoolean polling = new AtomicBoolean(false);

    // Epoch millis until which polling and reporting are skipped after the web
    // app answered 429 (this server's API key is over its rate limit).
    private volatile long pausedUntil = 0L;

    /** Whether a 429 backoff is still running at {@code now}. */
    static boolean isPaused(long pausedUntil, long now) {
        return now < pausedUntil;
    }

    // Tasks already run here, so a task handed out again after a lost report
    // is never run twice (see BridgeTaskLedger).
    private final BridgeTaskLedger ledger = new BridgeTaskLedger();
    // Results not yet accepted by the API. Sent from the poll thread at the
    // start of every cycle, so a failed report is retried instead of lost.
    private final RetryQueue<PendingReport> reports;

    public BridgeService(ZanderAddonMain plugin) {
        this.plugin = plugin;
        this.reports = new RetryQueue<>(5000, plugin.getLogger());
    }

    public void start() {
        new BukkitRunnable() {
            @Override
            public void run() {
                if (!polling.compareAndSet(false, true)) return;
                try {
                    pollAndExecute();
                } finally {
                    polling.set(false);
                }
            }
        }.runTaskTimerAsynchronously(plugin, 0L, pollIntervalSeconds() * 20L);
    }

    private void pollAndExecute() {
        // Rate limited: wait out Retry-After. Claimed tasks and queued reports
        // are kept and picked up once the pause ends.
        if (isPaused(pausedUntil, System.currentTimeMillis())) return;

        flushReports();
        ledger.prune(System.currentTimeMillis());

        List<BridgeTask> tasks;
        try {
            tasks = pollTasks();
        } catch (Exception e) {
            plugin.getLogger().warning("[Bridge] Poll error: " + e.getMessage());
            return;
        }

        if (tasks.isEmpty()) {
            flushReports();
            return;
        }

        List<BridgeTask> toRun = new ArrayList<>(tasks.size());
        for (BridgeTask task : tasks) {
            var previous = ledger.outcome(task.executorTaskId());
            if (previous.isPresent()) {
                // Already ran here; only the report was lost. Re-send it.
                plugin.getLogger().info("[Bridge] Task " + task.executorTaskId()
                        + " was already run on this server; re-reporting instead of running it again.");
                reports.offer(new PendingReport(task.executorTaskId(), previous.get().success(), previous.get().reason()));
            } else {
                toRun.add(task);
            }
        }
        if (toRun.isEmpty()) {
            flushReports();
            return;
        }

        if (!plugin.isEnabled()) return; // claimed tasks go back to pending via the web cron
        Bukkit.getScheduler().runTask(plugin, () -> {
            for (BridgeTask task : toRun) {
                if (ledger.outcome(task.executorTaskId()).isPresent()) continue;
                boolean success;
                String reason = null;
                String command = task.command().replaceFirst("^/", "");
                try {
                    success = Bukkit.dispatchCommand(Bukkit.getConsoleSender(), command);
                    if (!success) reason = "Unknown command or refused by the server";
                } catch (Exception e) {
                    success = false;
                    reason = e.getMessage() != null ? e.getMessage() : "Unknown error";
                }
                if (!success) {
                    plugin.getLogger().warning("[Bridge] Task " + task.executorTaskId() + " failed: " + reason);
                }
                // Record before reporting: from here on this task is never run again.
                ledger.record(task.executorTaskId(), success, reason, System.currentTimeMillis());
                reports.offer(new PendingReport(task.executorTaskId(), success, reason));
            }
        });
    }

    /** Sends queued results; any the API does not accept are kept for the next cycle. */
    private void flushReports() {
        List<PendingReport> batch = reports.drain(MAX_REPORTS_PER_CYCLE);
        for (int i = 0; i < batch.size(); i++) {
            PendingReport report = batch.get(i);
            if (!reportTask(report.taskId(), report.success(), report.reason())) {
                // API unreachable: keep this and the rest, in order, and stop for now.
                reports.requeueFront(new ArrayList<>(batch.subList(i, batch.size())));
                return;
            }
        }
    }

    private List<BridgeTask> pollTasks() throws Exception {
        String url = apiBase() + "/api/bridge/processor/get?slug=" + serverSlug() + "&claim=true&limit=50";

        HttpRequest req = HttpRequest.newBuilder()
                .uri(URI.create(url))
                .timeout(REQUEST_TIMEOUT)
                .header("x-access-token", token())
                .GET()
                .build();

        HttpResponse<String> res = httpClient.send(req, HttpResponse.BodyHandlers.ofString());

        if (res.statusCode() == 429) {
            long wait = RetryAfter.millis(res.headers().firstValue("retry-after").orElse(null));
            pausedUntil = System.currentTimeMillis() + wait;
            plugin.getLogger().warning("[Bridge] Over this server's API rate limit; pausing the bridge for "
                    + (wait / 1000) + "s.");
            return Collections.emptyList();
        }

        if (res.statusCode() != 200) {
            plugin.getLogger().warning("[Bridge] Poll returned HTTP " + res.statusCode());
            return Collections.emptyList();
        }

        JsonObject json = JsonParser.parseString(res.body()).getAsJsonObject();
        if (!json.get("success").getAsBoolean()) {
            String msg = json.has("message") ? json.get("message").getAsString() : "no message";
            plugin.getLogger().warning("[Bridge] Poll rejected: " + msg);
            return Collections.emptyList();
        }

        JsonArray data = json.getAsJsonArray("data");
        if (data == null || data.isEmpty()) return Collections.emptyList();

        List<BridgeTask> tasks = new ArrayList<>(data.size());
        for (var element : data) {
            // One bad row must not abort the batch: every task in it is already claimed.
            try {
                JsonObject obj = element.getAsJsonObject();
                int id = obj.get("executorTaskId").getAsInt();
                if (!obj.has("command") || obj.get("command").isJsonNull()) {
                    plugin.getLogger().warning("[Bridge] Task " + id + " has no command; reporting it as failed.");
                    reports.offer(new PendingReport(id, false, "Task has no command"));
                    continue;
                }
                tasks.add(new BridgeTask(id, obj.get("command").getAsString()));
            } catch (RuntimeException e) {
                plugin.getLogger().warning("[Bridge] Skipping malformed task row: " + element);
            }
        }
        return tasks;
    }

    /** @return true once the API has accepted the report, or rejected it for good (a 4xx such as 404). */
    private boolean reportTask(int taskId, boolean success, String reason) {
        String url = apiBase() + "/api/bridge/processor/task/" + taskId + "/report";

        JsonObject body = new JsonObject();
        body.addProperty("status", success ? "completed" : "failed");
        body.addProperty("result", success ? "Command executed successfully" : (reason != null ? reason : "Unknown error"));
        body.addProperty("executedBy", serverSlug());

        try {
            HttpRequest req = HttpRequest.newBuilder()
                    .uri(URI.create(url))
                    .timeout(REQUEST_TIMEOUT)
                    .header("Content-Type", "application/json")
                    .header("x-access-token", token())
                    .POST(HttpRequest.BodyPublishers.ofString(body.toString()))
                    .build();

            HttpResponse<String> res = httpClient.send(req, HttpResponse.BodyHandlers.ofString());
            int status = res.statusCode();
            if (status >= 200 && status < 300) return true;
            plugin.getLogger().warning("[Bridge] Report for task " + taskId + " returned HTTP " + status);
            return !shouldRetryReport(status);
        } catch (Exception e) {
            plugin.getLogger().warning("[Bridge] Report for task " + taskId + " failed, will retry: " + e.getMessage());
            return false;
        }
    }

    /** 5xx, 408 and 429 may succeed later; any other 4xx never will. */
    static boolean shouldRetryReport(int status) {
        return status >= 500 || status == 408 || status == 429;
    }

    private String apiBase() {
        return ApiUrl.base(plugin);
    }

    /// `bridge.poll-interval-seconds`, falling back to the older `executor-bridge` key.
    private long pollIntervalSeconds() {
        long seconds = plugin.getConfig().getLong("bridge.poll-interval-seconds",
                plugin.getConfig().getLong("executor-bridge.poll-interval-seconds", 4L));
        return Math.max(1L, seconds);
    }

    private String token() {
        return plugin.getConfig().getString("api-key", "");
    }

    private String serverSlug() {
        return plugin.getConfig().getString("server-name", "survival");
    }
}
