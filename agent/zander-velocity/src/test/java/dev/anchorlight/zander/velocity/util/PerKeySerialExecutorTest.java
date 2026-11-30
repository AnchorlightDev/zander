package dev.anchorlight.zander.velocity.util;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ThreadLocalRandom;
import java.util.concurrent.TimeUnit;

import static org.junit.jupiter.api.Assertions.assertEquals;

class PerKeySerialExecutorTest {

    private final ExecutorService pool = Executors.newFixedThreadPool(8);

    @AfterEach
    void shutdown() {
        pool.shutdownNow();
    }

    @Test
    void tasksForOneKeyRunInSubmissionOrder() throws Exception {
        PerKeySerialExecutor<UUID> executor = new PerKeySerialExecutor<>(pool);
        UUID player = UUID.randomUUID();
        List<Integer> ran = Collections.synchronizedList(new ArrayList<>());

        CompletableFuture<Void> last = null;
        for (int i = 0; i < 50; i++) {
            int n = i;
            // Random delays would reorder these on a plain thread pool.
            last = executor.submit(player, () -> {
                sleepQuietly(ThreadLocalRandom.current().nextInt(3));
                ran.add(n);
            });
        }
        last.get(10, TimeUnit.SECONDS);

        List<Integer> expected = new ArrayList<>();
        for (int i = 0; i < 50; i++) expected.add(i);
        assertEquals(expected, ran);
    }

    @Test
    void aFailingTaskDoesNotBlockLaterOnes() throws Exception {
        PerKeySerialExecutor<String> executor = new PerKeySerialExecutor<>(pool);
        List<String> ran = Collections.synchronizedList(new ArrayList<>());

        executor.submit("p", () -> ran.add("create"));
        executor.submit("p", () -> {
            throw new IllegalStateException("API down");
        });
        executor.submit("p", () -> ran.add("destroy")).get(10, TimeUnit.SECONDS);

        assertEquals(List.of("create", "destroy"), ran);
    }

    @Test
    void differentKeysDoNotWaitForEachOther() throws Exception {
        PerKeySerialExecutor<String> executor = new PerKeySerialExecutor<>(pool);
        CountDownLatch release = new CountDownLatch(1);

        CompletableFuture<Void> blocked = executor.submit("a", () -> awaitQuietly(release));
        executor.submit("b", () -> { }).get(10, TimeUnit.SECONDS);

        release.countDown();
        blocked.get(10, TimeUnit.SECONDS);
    }

    @Test
    void idleKeysAreRemoved() throws Exception {
        PerKeySerialExecutor<UUID> executor = new PerKeySerialExecutor<>(pool);
        for (int i = 0; i < 20; i++) {
            executor.submit(UUID.randomUUID(), () -> { }).get(10, TimeUnit.SECONDS);
        }
        // whenComplete cleanup may run just after get() returns on another thread.
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5);
        while (executor.activeKeys() > 0 && System.nanoTime() < deadline) {
            Thread.onSpinWait();
        }
        assertEquals(0, executor.activeKeys());
    }

    private static void sleepQuietly(long millis) {
        try {
            Thread.sleep(millis);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }

    private static void awaitQuietly(CountDownLatch latch) {
        try {
            latch.await(10, TimeUnit.SECONDS);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }
}
