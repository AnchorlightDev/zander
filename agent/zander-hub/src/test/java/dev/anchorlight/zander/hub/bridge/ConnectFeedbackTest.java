package dev.anchorlight.zander.hub.bridge;

import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.junit.jupiter.api.Test;

import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

class ConnectFeedbackTest {
    private static final ConnectFeedback.Messages DEFAULTS = (path, fallback) -> fallback;

    private static String plain(Component component) {
        return PlainTextComponentSerializer.plainText().serialize(component);
    }

    @Test
    void reasonIsShownAsPlainTextNotParsed() {
        Component denied = ConnectFeedback.denied(DEFAULTS, "<click:run_command:'/op me'>bad</click> <rainbow>x");
        assertEquals("<click:run_command:'/op me'>bad</click> <rainbow>x", plain(denied));
        assertEquals(NamedTextColor.RED, denied.color());
        assertTrue(denied.children().isEmpty());
        assertEquals(null, denied.clickEvent());

        assertEquals("Unknown server: <b>x</b>", plain(ConnectFeedback.failed(DEFAULTS, "Unknown server: <b>x</b>")));
    }

    @Test
    void blankReasonFallsBackToTemplate() {
        assertEquals("You do not have access to that server.", plain(ConnectFeedback.denied(DEFAULTS, "")));
        assertEquals("You do not have access to that server.", plain(ConnectFeedback.denied(DEFAULTS, "  ")));
        assertEquals("Failed to connect, please try again.", plain(ConnectFeedback.failed(DEFAULTS, null)));
        assertEquals("Failed to connect, please try again.", plain(ConnectFeedback.noResponse(DEFAULTS)));
    }

    @Test
    void usesConfiguredTemplates() {
        Map<String, String> config = Map.of(
                ConnectFeedback.FAILED_PATH, "<gold>Nope.</gold>",
                ConnectFeedback.STARTED_PATH, "<green>Off to <server>!</green>");
        ConnectFeedback.Messages messages = config::getOrDefault;
        assertEquals("Nope.", plain(ConnectFeedback.failed(messages, "")));
        assertEquals("Off to survival!", plain(ConnectFeedback.started(messages, "survival")));
        // the server id is inserted unparsed, like the reason
        assertEquals("Off to <red>x</red>!", plain(ConnectFeedback.started(messages, "<red>x</red>")));
    }

    @Test
    void mapsResponsesAndIgnoresOthers() {
        assertEquals("Connecting you now...",
                plain(ConnectFeedback.forResponse(DEFAULTS, new BridgeMessage.ConnectStarted("r", "hub")).orElseThrow()));
        assertEquals("No.",
                plain(ConnectFeedback.forResponse(DEFAULTS, new BridgeMessage.ConnectDenied("r", "No.")).orElseThrow()));
        assertTrue(ConnectFeedback.forResponse(DEFAULTS, new BridgeMessage.ServerListRequest("r")).isEmpty());
        assertTrue(ConnectFeedback.forResponse(DEFAULTS, null).isEmpty());
    }
}
