package dev.anchorlight.zander.hub.portal;

import dev.anchorlight.stonelib.region.Cuboid;
import dev.anchorlight.stonelib.region.RegionIndex;
import dev.anchorlight.stonelib.region.RegionTracker;
import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

class PortalMovementListenerTest {

    private static Portal portal(String id, int x) {
        return new Portal(id, id, true, new Cuboid("world", x, 60, 0, x + 2, 63, 0),
                new ServerPortalDestination("survival"), null, 0L, null, "s", "d");
    }

    @Test
    void arrivingInsideAPortalByTeleportIsNotAnEntry() {
        RegionIndex<Portal> index = new RegionIndex<>(Portal::region);
        Portal target = portal("target", 100);
        index.rebuild(List.of(portal("source", 0), target));
        RegionTracker<Portal> tracker = new RegionTracker<>(index, Portal::id, Portal::enabled);
        UUID player = UUID.randomUUID();

        // Player walks into the source portal, then is teleported into the target portal.
        assertTrue(tracker.update(player, "world", 1, 61, 0).entered().isPresent());
        PortalMovementListener.syncToLocation(tracker, player, "world", 101, 61, 0);
        assertEquals(target, tracker.currentRegion(player).orElseThrow());

        // Their first step inside the destination portal must not trigger it.
        assertTrue(tracker.update(player, "world", 101, 62, 0).entered().isEmpty());
    }

    @Test
    void walkingIntoAPortalAfterATeleportStillTriggers() {
        RegionIndex<Portal> index = new RegionIndex<>(Portal::region);
        index.rebuild(List.of(portal("target", 100)));
        RegionTracker<Portal> tracker = new RegionTracker<>(index, Portal::id, Portal::enabled);
        UUID player = UUID.randomUUID();

        PortalMovementListener.syncToLocation(tracker, player, "world", 95, 61, 0);
        assertTrue(tracker.update(player, "world", 100, 61, 0).entered().isPresent());
    }
}
