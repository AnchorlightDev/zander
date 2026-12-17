package dev.anchorlight.zander.addon.service;

import java.util.Map;
import java.util.Optional;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Remembers which bridge tasks this server has already run, and how they went.
 *
 * <p>A task is claimed by the poll, run on the main thread, then reported. If
 * the report never reaches the API (deploy restart, network blip), the task
 * stays "processing" and the web cleanup cron puts it back to "pending" after
 * 10 minutes, so it is handed out again. Without this ledger the server would
 * run the same webstore or reward command a second time. With it, a task seen
 * again is not dispatched; its saved outcome is simply re-reported.
 *
 * <p>Entries are kept long enough to outlast the cron's reset window and then
 * pruned. The ledger is in memory, so it does not cover a Minecraft server
 * restart between running a command and reporting it.
 */
final class BridgeTaskLedger {

    /** How a task went on this server. */
    record Outcome(boolean success, String reason, long recordedAtMillis) {}

    /** The cron resets after 10 minutes and runs every 15; keep well past that. */
    static final long RETAIN_MILLIS = 6L * 60 * 60 * 1000;

    private final Map<Integer, Outcome> outcomes = new ConcurrentHashMap<>();

    Optional<Outcome> outcome(int taskId) {
        return Optional.ofNullable(outcomes.get(taskId));
    }

    void record(int taskId, boolean success, String reason, long nowMillis) {
        outcomes.put(taskId, new Outcome(success, reason, nowMillis));
    }

    /** Drops entries older than {@link #RETAIN_MILLIS}. */
    void prune(long nowMillis) {
        outcomes.values().removeIf(o -> nowMillis - o.recordedAtMillis() > RETAIN_MILLIS);
    }

    int size() {
        return outcomes.size();
    }
}
