package dev.anchorlight.zander.hub.commands.portal;

import dev.anchorlight.stonelib.region.Cuboid;
import dev.anchorlight.zander.hub.portal.LocationPortalDestination;
import dev.anchorlight.zander.hub.portal.Portal;
import dev.anchorlight.zander.hub.portal.PortalAppearance;
import dev.anchorlight.zander.hub.portal.ServerPortalDestination;
import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertEquals;

class PortalCommandTest {

    @Test
    void withDestinationKeepsEveryOtherField() {
        PortalAppearance appearance = new PortalAppearance(PortalAppearance.Style.NETHER, 0x6633CCFF);
        Portal existing = new Portal("hub", "The Hub", true, new Cuboid("world", 0, 60, 0, 2, 63, 0),
                new ServerPortalDestination("survival"), "zander.portal.hub", 1500L,
                "minecraft:entity.enderman.teleport", "<green>Welcome</green>", "<red>No</red>", appearance);

        LocationPortalDestination destination = new LocationPortalDestination("world", 10.5, 64, -3.5, 90f, 0f);
        Portal updated = PortalCommand.withDestination(existing, destination);

        assertEquals(destination, updated.destination());
        assertEquals(appearance, updated.appearance());
        assertEquals(existing.id(), updated.id());
        assertEquals(existing.displayName(), updated.displayName());
        assertEquals(existing.enabled(), updated.enabled());
        assertEquals(existing.region(), updated.region());
        assertEquals("zander.portal.hub", updated.permission());
        assertEquals(1500L, updated.cooldownMs());
        assertEquals("minecraft:entity.enderman.teleport", updated.sound());
        assertEquals("<green>Welcome</green>", updated.successMessage());
        assertEquals("<red>No</red>", updated.deniedMessage());
    }
}
