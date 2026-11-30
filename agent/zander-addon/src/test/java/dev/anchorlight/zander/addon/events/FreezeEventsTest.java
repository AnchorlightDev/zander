package dev.anchorlight.zander.addon.events;

import org.bukkit.event.player.PlayerTeleportEvent.TeleportCause;
import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

class FreezeEventsTest {

    @Test
    void blocksTeleportsThePlayerStartsThemselves() {
        assertTrue(FreezeEvents.blocksTeleportWhileFrozen(TeleportCause.ENDER_PEARL));
        assertTrue(FreezeEvents.blocksTeleportWhileFrozen(TeleportCause.CHORUS_FRUIT));
        assertTrue(FreezeEvents.blocksTeleportWhileFrozen(TeleportCause.SPECTATE));
        assertTrue(FreezeEvents.blocksTeleportWhileFrozen(TeleportCause.NETHER_PORTAL));
        assertTrue(FreezeEvents.blocksTeleportWhileFrozen(TeleportCause.END_PORTAL));
        assertTrue(FreezeEvents.blocksTeleportWhileFrozen(TeleportCause.END_GATEWAY));
    }

    @Test
    void allowsStaffPluginAndServerTeleports() {
        // Staff running /tp <frozen> <staff> fires COMMAND for the frozen player.
        assertFalse(FreezeEvents.blocksTeleportWhileFrozen(TeleportCause.COMMAND));
        assertFalse(FreezeEvents.blocksTeleportWhileFrozen(TeleportCause.PLUGIN));
        assertFalse(FreezeEvents.blocksTeleportWhileFrozen(TeleportCause.UNKNOWN));
        assertFalse(FreezeEvents.blocksTeleportWhileFrozen(null));
    }
}
