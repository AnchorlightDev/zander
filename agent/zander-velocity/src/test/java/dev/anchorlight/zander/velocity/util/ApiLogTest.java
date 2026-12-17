package dev.anchorlight.zander.velocity.util;

import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertEquals;

class ApiLogTest {

    @Test
    void routineSuccessesAreQuiet() {
        assertEquals(ApiLog.Outcome.OK, ApiLog.classify(200, "{\"success\":true}"));
        assertEquals(ApiLog.Outcome.OK, ApiLog.classify(200, "{\"success\":true,\"message\":\"All sessions closed.\"}"));
        // A returning player: /user/create answers success:null, "user already exists".
        assertEquals(ApiLog.Outcome.OK, ApiLog.classify(200,
                "{\"success\":null,\"message\":\"The requested user already exists in the database.\"}"));
        assertEquals(ApiLog.Outcome.OK, ApiLog.classify(204, ""));
        assertEquals(ApiLog.Outcome.OK, ApiLog.classify(200, "not json"));
    }

    @Test
    void refusalsAndErrorsAreReported() {
        assertEquals(ApiLog.Outcome.REJECTED, ApiLog.classify(200, "{\"success\":false,\"message\":\"nope\"}"));
        assertEquals(ApiLog.Outcome.REJECTED, ApiLog.classify(401, "{\"success\":false}"));
        assertEquals(ApiLog.Outcome.REJECTED, ApiLog.classify(500, "boom"));
        assertEquals(ApiLog.Outcome.REJECTED, ApiLog.classify(429, ""));
    }

    @Test
    void reasonPrefersTheMessageField() {
        assertEquals("nope", ApiLog.reason("{\"success\":false,\"message\":\"nope\"}"));
        assertEquals("plain error", ApiLog.reason("plain error"));
        assertEquals(203, ApiLog.reason("x".repeat(500)).length());
    }
}
