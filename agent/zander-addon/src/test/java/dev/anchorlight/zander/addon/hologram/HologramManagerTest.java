package dev.anchorlight.zander.addon.hologram;

import org.junit.jupiter.api.Test;

import java.time.Instant;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;

class HologramManagerTest {
    private static final Instant NOW = Instant.parse("2026-01-01T00:00:00Z");

    private static HologramFrame frame(String message, String countdownTo, String finished) {
        return new HologramFrame("g", message, null, countdownTo, finished);
    }

    @Test
    void formatLeavesPlainMessagesAlone() {
        assertEquals("Hello {countdown}", HologramManager.format(frame("Hello {countdown}", null, null), NOW));
        assertEquals("Hi", HologramManager.format(frame("Hi", "not a timestamp", null), NOW));
    }

    @Test
    void formatFillsCountdownPlaceholders() {
        String target = "2026-01-02T03:04:05Z";
        assertEquals("1d 3h 4m 5s", HologramManager.format(frame("{countdown}", target, null), NOW));
        assertEquals("1/3/4/5", HologramManager.format(frame("{days}/{hours}/{minutes}/{seconds}", target, null), NOW));
    }

    @Test
    void formatAfterTheTargetUsesFinishedTextOrZeros() {
        String past = "2025-12-31T00:00:00Z";
        assertEquals("Live now", HologramManager.format(frame("{countdown}", past, "Live now"), NOW));
        assertEquals("0d 0h 0m 0s", HologramManager.format(frame("{countdown}", past, null), NOW));
    }

    @Test
    void sanitiseNormalisesLineEndingsAndStripsInvisibleGlyphs() {
        assertEquals("a\nb\nc", HologramManager.sanitise("a\r\nb\rc"));
        assertEquals("ok", HologramManager.sanitise("o️k‍﻿"));
        assertEquals("", HologramManager.sanitise(null));
    }

    @Test
    void parseFramesGroupsByLowerCaseGroupAndSkipsEmptyRows() {
        String body = "{\"success\":true,\"data\":["
                + "{\"group\":\"Lobby\",\"message\":\"one\",\"link\":\"https://x.test\"},"
                + "{\"group\":\"lobby\",\"message\":\"two\",\"link\":\"  \"},"
                + "{\"group\":\"spawn\",\"message\":\"\"},"
                + "{\"message\":\"three\",\"countdownTo\":null}]}";
        Map<String, List<HologramFrame>> frames = HologramManager.parseFrames(body);
        assertEquals(2, frames.get("lobby").size());
        assertEquals("https://x.test", frames.get("lobby").get(0).link());
        assertNull(frames.get("lobby").get(1).link());
        assertNull(frames.get("spawn"));
        assertEquals("three", frames.get("default").get(0).message());
    }

    @Test
    void parseFramesReturnsNullWhenTheApiReportsFailure() {
        assertNull(HologramManager.parseFrames("{\"success\":false,\"message\":\"nope\"}"));
        assertNull(HologramManager.parseFrames("{\"data\":[]}"));
    }

    @Test
    void parseFramesThrowsOnMalformedBodies() {
        assertThrows(RuntimeException.class, () -> HologramManager.parseFrames("not json"));
    }
}
