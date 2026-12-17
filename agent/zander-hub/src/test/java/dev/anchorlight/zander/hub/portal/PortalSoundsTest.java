package dev.anchorlight.zander.hub.portal;

import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

class PortalSoundsTest {

    @Test
    void acceptsEnumAndNamespacedShapes() {
        assertTrue(PortalSounds.isWellFormedName("ENTITY_ENDERMAN_TELEPORT"));
        assertTrue(PortalSounds.isWellFormedName("entity_enderman_teleport"));
        assertTrue(PortalSounds.isWellFormedName("minecraft:block.portal.travel"));
        assertTrue(PortalSounds.isWellFormedName("minecraft:block.note_block.pling"));
        assertTrue(PortalSounds.isWellFormedName(" MINECRAFT:BLOCK.PORTAL.TRAVEL "));
    }

    @Test
    void rejectsNamesNoSoundCouldHave() {
        assertFalse(PortalSounds.isWellFormedName(null));
        assertFalse(PortalSounds.isWellFormedName("  "));
        assertFalse(PortalSounds.isWellFormedName("foo!"));
        assertFalse(PortalSounds.isWellFormedName("<red>x"));
        assertFalse(PortalSounds.isWellFormedName("minecraft:"));
        assertFalse(PortalSounds.isWellFormedName("a b"));
    }

    @Test
    void enumStyleMatchesKeysThatContainUnderscores() {
        // The old '_' -> '.' swap could never reach block.note_block.pling.
        assertEquals("BLOCK_NOTE_BLOCK_PLING", PortalSounds.enumStyleOf("block.note_block.pling"));
        assertEquals("ENTITY_EXPERIENCE_ORB_PICKUP", PortalSounds.enumStyleOf("entity.experience_orb.pickup"));
    }
}
