package dev.anchorlight.zander.velocity.util;

import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executor;

/**
 * Runs tasks one at a time per key, in submission order, while tasks for
 * different keys still run in parallel. Used so a player's session API calls
 * (create, switch, destroy) reach the web app in the order they happened:
 * scheduling each on its own independent task let /session/destroy overtake
 * /session/create.
 *
 * Each key holds only the tail of its chain, and the entry is removed as soon
 * as that tail finishes with nothing queued behind it, so idle keys (players
 * who have left) never accumulate.
 */
public final class PerKeySerialExecutor<K> {

    private final Executor executor;
    private final Map<K, CompletableFuture<Void>> tails = new ConcurrentHashMap<>();

    public PerKeySerialExecutor(Executor executor) {
        this.executor = executor;
    }

    /**
     * Queues {@code task} to run after every task previously submitted for
     * {@code key}. A task that throws does not stop the ones behind it.
     */
    public CompletableFuture<Void> submit(K key, Runnable task) {
        CompletableFuture<Void> next = tails.compute(key, (k, previous) -> {
            CompletableFuture<Void> base = previous == null
                    ? CompletableFuture.completedFuture(null)
                    // Swallow the previous task's failure so the chain keeps going.
                    : previous.handle((ignored, error) -> null);
            return base.thenRunAsync(task, executor);
        });
        // Only removes the entry if nothing was queued behind this task.
        next.whenComplete((ignored, error) -> tails.remove(key, next));
        return next;
    }

    /** Number of keys with work queued or running; for tests. */
    int activeKeys() {
        return tails.size();
    }
}
