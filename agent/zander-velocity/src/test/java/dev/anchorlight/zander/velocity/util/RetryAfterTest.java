package dev.anchorlight.zander.velocity.util;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

class RetryAfterTest {

    @AfterEach
    void clearBackoff() {
        ChatLogClient.resetPause();
    }

    @Test
    void readsTheHeaderCaseInsensitively() {
        Map<String, List<String>> headers = Map.of("retry-after", List.of("30"));
        assertEquals("30", RetryAfter.header(headers, "Retry-After"));
        assertNull(RetryAfter.header(headers, "RateLimit-Reset"));
        assertNull(RetryAfter.header(null, "Retry-After"));
    }

    @Test
    void convertsSecondsAndClampsUnusableValues() {
        assertEquals(30_000L, RetryAfter.millis("30"));
        assertEquals(RetryAfter.DEFAULT_MILLIS, RetryAfter.millis(null));
        assertEquals(RetryAfter.DEFAULT_MILLIS, RetryAfter.millis("soon"));
        assertEquals(RetryAfter.MIN_MILLIS, RetryAfter.millis("0"));
        assertEquals(RetryAfter.MAX_MILLIS, RetryAfter.millis("86400"));
    }

    @Test
    void chatLogPausesAfterA429AndLogsOncePerWindow() {
        assertFalse(ChatLogClient.isPaused(1_000L));

        // The first 429 starts the pause and is the one that gets logged.
        assertTrue(ChatLogClient.pause(1_000L, 30_000L));
        assertTrue(ChatLogClient.isPaused(1_000L));
        assertTrue(ChatLogClient.isPaused(30_999L));

        // A second 429 inside the window extends it without logging again.
        assertFalse(ChatLogClient.pause(2_000L, 30_000L));
        assertTrue(ChatLogClient.isPaused(31_999L));

        assertFalse(ChatLogClient.isPaused(32_000L));
        // After the window ends, a new 429 is logged again.
        assertTrue(ChatLogClient.pause(40_000L, 10_000L));
    }
}
