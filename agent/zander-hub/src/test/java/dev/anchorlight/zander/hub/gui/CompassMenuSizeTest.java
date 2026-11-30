package dev.anchorlight.zander.hub.gui;

import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertEquals;

class CompassMenuSizeTest {

    @Test
    void growsByWholeRowsUpToSix() {
        assertEquals(9, CompassMenuSize.forEntries(0));
        assertEquals(9, CompassMenuSize.forEntries(5));
        assertEquals(9, CompassMenuSize.forEntries(9));
        assertEquals(18, CompassMenuSize.forEntries(10));
        assertEquals(54, CompassMenuSize.forEntries(54));
        assertEquals(54, CompassMenuSize.forEntries(200));
    }
}
