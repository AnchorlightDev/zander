package dev.anchorlight.zander.velocity.util;

import org.junit.jupiter.api.Test;

import java.time.Duration;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

class ChatLogClientTest {

    @Test
    void entriesCarryTheTypeAndFieldsTheWebRouteExpects() {
        // Field names must match CHAT_LOG_TYPES in lib/chatLog.mjs.
        assertEquals("{\"type\":\"chat\",\"username\":\"Steve\",\"server\":\"hub\",\"content\":\"hi\"}",
                ChatLogClient.entry("chat", "username", "Steve", "server", "hub", "content", "hi"));
        assertEquals("{\"type\":\"directMessage\",\"username\":\"Steve\",\"target\":\"Alex\",\"server\":\"hub\",\"content\":\"yo\"}",
                ChatLogClient.entry("directMessage", "username", "Steve", "target", "Alex", "server", "hub", "content", "yo"));
        assertEquals("{\"type\":\"join\",\"username\":\"Steve\"}", ChatLogClient.entry("join", "username", "Steve"));
    }

    @Test
    void playerTextIsJsonEscaped() {
        assertEquals("{\"type\":\"chat\",\"username\":\"Steve\",\"server\":\"hub\",\"content\":\"say \\\"hi\\\"\"}",
                ChatLogClient.entry("chat", "username", "Steve", "server", "hub", "content", "say \"hi\""));
    }

    @Test
    void oneGeneralRouteWithABoundedWait() {
        assertEquals("/discord/log", ChatLogClient.PATH);
        assertEquals(Duration.ofSeconds(10), ChatLogClient.TIMEOUT);
        assertThrows(IllegalArgumentException.class, () -> ChatLogClient.entry("chat", "username"));
    }
}
