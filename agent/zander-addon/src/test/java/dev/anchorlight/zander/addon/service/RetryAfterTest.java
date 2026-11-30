package dev.anchorlight.zander.addon.service;

import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

class RetryAfterTest {

    @Test
    void usesTheSecondsTheWebAppAsksFor() {
        assertEquals(42_000L, RetryAfter.millis("42"));
        assertEquals(5_000L, RetryAfter.millis(" 5 "));
    }

    @Test
    void fallsBackAndClampsUnusableValues() {
        assertEquals(RetryAfter.DEFAULT_MILLIS, RetryAfter.millis(null));
        assertEquals(RetryAfter.DEFAULT_MILLIS, RetryAfter.millis("Wed, 21 Oct 2015 07:28:00 GMT"));
        assertEquals(RetryAfter.MIN_MILLIS, RetryAfter.millis("0"));
        assertEquals(RetryAfter.MAX_MILLIS, RetryAfter.millis("999999"));
    }

    @Test
    void bridgeStaysPausedUntilTheBackoffEnds() {
        assertTrue(BridgeService.isPaused(10_000L, 9_999L));
        assertFalse(BridgeService.isPaused(10_000L, 10_000L));
        assertFalse(BridgeService.isPaused(0L, 5_000L));
    }
}
