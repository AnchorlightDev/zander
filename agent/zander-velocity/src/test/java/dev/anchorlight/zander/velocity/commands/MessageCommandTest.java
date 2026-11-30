package dev.anchorlight.zander.velocity.commands;

import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

class MessageCommandTest {

    @Test
    void visiblePlayersCanAlwaysBeMessaged() {
        assertTrue(message.canTarget(false, false));
        assertTrue(message.canTarget(false, true));
    }

    @Test
    void vanishedPlayersLookOfflineUnlessTheSenderHasTheBypass() {
        assertFalse(message.canTarget(true, false));
        assertTrue(message.canTarget(true, true));
        assertEquals("zander.command.message.vanished", message.SEE_VANISHED_PERMISSION);
    }
}
