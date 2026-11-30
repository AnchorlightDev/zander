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
    void cooldownCountsDownFromTheLastReport() {
        assertEquals(0, report.cooldownRemaining(null, 1_000));
        assertEquals(report.COOLDOWN_MILLIS - 1_000, report.cooldownRemaining(0L, 1_000));
        assertEquals(0, report.cooldownRemaining(0L, report.COOLDOWN_MILLIS));
    }
}
