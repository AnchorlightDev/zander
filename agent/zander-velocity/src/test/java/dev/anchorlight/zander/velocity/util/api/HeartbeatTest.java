package dev.anchorlight.zander.velocity.util.api;

import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

class HeartbeatTest {

    @Test
    void authAndConfigErrorsNeverCountTowardKicking() {
        assertFalse(Heartbeat.countsAsOutage(401));
        assertFalse(Heartbeat.countsAsOutage(403));
        assertFalse(Heartbeat.countsAsOutage(404));
    }

    @Test
    void serverErrorsAndSuccessResponsesAreEvaluated() {
        assertTrue(Heartbeat.countsAsOutage(200));
        assertTrue(Heartbeat.countsAsOutage(500));
        assertTrue(Heartbeat.countsAsOutage(503));
    }

    @Test
    void kicksOnlyAfterThreshold() {
        assertFalse(Heartbeat.shouldKick(Heartbeat.FAILURE_THRESHOLD - 1));
        assertTrue(Heartbeat.shouldKick(Heartbeat.FAILURE_THRESHOLD));
    }
}
