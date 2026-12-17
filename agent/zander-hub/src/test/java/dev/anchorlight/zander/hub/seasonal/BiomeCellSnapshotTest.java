package dev.anchorlight.zander.hub.seasonal;

import org.junit.jupiter.api.Test;

import java.util.Arrays;
import java.util.List;

import static org.junit.jupiter.api.Assertions.*;

class BiomeCellSnapshotTest {

    private static final int MIN_Y = -64;
    private static final int BANDS = BiomeCellSnapshot.bandCount(-64, 320);

    @Test
    void bandCountCoversTheWholeHeight() {
        assertEquals(96, BANDS);
        assertEquals(1, BiomeCellSnapshot.bandCount(0, 1));
    }

    @Test
    void roundTripsMixedColumnsAndCaveBands() {
        String[] cells = new String[BANDS * BiomeCellSnapshot.CELLS_PER_BAND];
        Arrays.fill(cells, "minecraft:plains");
        // Half the chunk is forest, and the lower bands are a cave biome.
        for (int band = 0; band < BANDS; band++) {
            for (int cz = 0; cz < 4; cz++) {
                for (int cx = 0; cx < 4; cx++) {
                    String key = band < 10 ? "minecraft:lush_caves" : cx < 2 ? "minecraft:forest" : "minecraft:plains";
                    cells[BiomeCellSnapshot.index(cx, cz, band)] = key;
                }
            }
        }

        BiomeCellSnapshot snapshot = BiomeCellSnapshot.decode(BiomeCellSnapshot.encode(MIN_Y, BANDS, cells));

        assertFalse(snapshot.isLegacy());
        assertEquals(MIN_Y, snapshot.minY());
        assertEquals(BANDS, snapshot.bands());
        assertEquals(List.of("minecraft:lush_caves", "minecraft:forest", "minecraft:plains"), snapshot.palette());
        assertEquals("minecraft:lush_caves", snapshot.biomeAt(3, 3, -60));
        assertEquals("minecraft:lush_caves", snapshot.biomeAt(0, 0, -25)); // band 9
        assertEquals("minecraft:forest", snapshot.biomeAt(1, 2, 64));
        assertEquals("minecraft:plains", snapshot.biomeAt(2, 2, 64));
        assertEquals("minecraft:plains", snapshot.biomeAt(3, 0, 319));
    }

    @Test
    void paletteStoresEachBiomeOnceAndStaysCompact() {
        String[] cells = new String[BANDS * BiomeCellSnapshot.CELLS_PER_BAND];
        Arrays.fill(cells, "minecraft:plains");
        String encoded = BiomeCellSnapshot.encode(MIN_Y, BANDS, cells);
        assertEquals(1, encoded.split("minecraft:plains", -1).length - 1);
        assertTrue(encoded.length() < 2200, "one byte per cell, base64: " + encoded.length());
        assertEquals(List.of("minecraft:plains"), BiomeCellSnapshot.decode(encoded).palette());
    }

    @Test
    void outOfRangeHeightsUseTheNearestBand() {
        String[] cells = new String[2 * BiomeCellSnapshot.CELLS_PER_BAND];
        Arrays.fill(cells, 0, BiomeCellSnapshot.CELLS_PER_BAND, "minecraft:deep_dark");
        Arrays.fill(cells, BiomeCellSnapshot.CELLS_PER_BAND, cells.length, "minecraft:plains");
        BiomeCellSnapshot snapshot = BiomeCellSnapshot.decode(BiomeCellSnapshot.encode(0, 2, cells));
        assertEquals("minecraft:deep_dark", snapshot.biomeAt(0, 0, -100));
        assertEquals("minecraft:plains", snapshot.biomeAt(0, 0, 500));
    }

    @Test
    void largePalettesUseTwoByteIndices() {
        int bands = 20; // 320 cells, more than 256 distinct biomes
        String[] cells = new String[bands * BiomeCellSnapshot.CELLS_PER_BAND];
        for (int i = 0; i < cells.length; i++) cells[i] = "test:biome_" + i;
        BiomeCellSnapshot snapshot = BiomeCellSnapshot.decode(BiomeCellSnapshot.encode(0, bands, cells));
        assertEquals(cells.length, snapshot.palette().size());
        assertEquals("test:biome_" + BiomeCellSnapshot.index(3, 2, 19), snapshot.biomeAt(3, 2, 76));
    }

    @Test
    void legacySingleValueDecodesAsLegacy() {
        BiomeCellSnapshot snapshot = BiomeCellSnapshot.decode("minecraft:plains");
        assertTrue(snapshot.isLegacy());
        assertEquals("minecraft:plains", snapshot.legacyBiome());
        assertEquals("minecraft:plains", snapshot.biomeAt(2, 1, 40));
    }

    @Test
    void corruptValuesAreRejected() {
        assertThrows(IllegalArgumentException.class, () -> BiomeCellSnapshot.decode("v2|0|1|minecraft:plains|AAAA"));
        assertThrows(IllegalArgumentException.class, () -> BiomeCellSnapshot.decode("v2|0|1|minecraft:plains"));
        assertThrows(IllegalArgumentException.class, () -> BiomeCellSnapshot.encode(0, 1, new String[3]));
    }
}
