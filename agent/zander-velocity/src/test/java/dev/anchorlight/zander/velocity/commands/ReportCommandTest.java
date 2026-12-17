package dev.anchorlight.zander.velocity.commands;

import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

class ReportCommandTest {

    @Test
    void acceptsLegalMinecraftUsernames() {
        assertTrue(report.isValidUsername("Steve"));
        assertTrue(report.isValidUsername("abc"));
        assertTrue(report.isValidUsername("Player_123456789"));
    }

    @Test
    void rejectsNamesMinecraftWouldNeverAllow() {
        assertFalse(report.isValidUsername(null));
        assertFalse(report.isValidUsername("ab"));
        assertFalse(report.isValidUsername("a".repeat(17)));
        assertFalse(report.isValidUsername("dash-name"));
        assertFalse(report.isValidUsername("evil<b>"));
        assertFalse(report.isValidUsername("@everyone"));
        assertFalse(report.isValidUsername("émile"));
    }

    @Test
    void staffAlertNamesBothPlayersTheServerAndTheReason() {
        var alert = report.staffAlert("Alex", "Steve", "survival", "griefing my house");
        String text = net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer.plainText().serialize(alert);
        assertEquals("[Report] Alex reported Steve on survival\nReason: griefing my house", text);
        assertEquals(net.kyori.adventure.text.event.ClickEvent.Action.RUN_COMMAND, alert.clickEvent().action());
        assertEquals("/server survival", alert.clickEvent().value());
    }

    @Test
    void staffAlertWithoutAServerHasNoClickAction() {
        var alert = report.staffAlert("Alex", "Steve", null, "spam");
        String text = net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer.plainText().serialize(alert);
        assertEquals("[Report] Alex reported Steve\nReason: spam", text);
        assertEquals(null, alert.clickEvent());
    }

    @Test
    void reasonFormattingIsShownLiterally() {
        var alert = report.staffAlert("Alex", "Steve", "hub", "<click:run_command:/op Alex>free</click>");
        String text = net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer.plainText().serialize(alert);
        assertTrue(text.endsWith("Reason: <click:run_command:/op Alex>free</click>"), text);
        assertEquals("zander.report.notify", report.NOTIFY_PERMISSION);
    }

    @Test
    void cooldownCountsDownFromTheLastReport() {
        assertEquals(0, report.cooldownRemaining(null, 1_000));
        assertEquals(report.COOLDOWN_MILLIS - 1_000, report.cooldownRemaining(0L, 1_000));
        assertEquals(0, report.cooldownRemaining(0L, report.COOLDOWN_MILLIS));
    }
}
