package dev.anchorlight.zander.hub.seasonal;

import java.util.ArrayList;
import java.util.Base64;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;

/**
 * The original biomes of one chunk, recorded per 4x4x4 biome cell so SeasonalSnow can
 * restore mixed-biome chunks and cave biomes exactly.
 *
 * Kept free of Bukkit types (biomes are handled as their key strings) so it is unit
 * testable. Stored as a single string in the chunk's persistent data:
 * {@code v2|<minY>|<bands>|<palette keys, comma separated>|<base64 cell indices>}.
 * Each cell holds an index into the palette (one byte, or two when the palette has more
 * than 256 entries). Chunks converted by the old code hold a bare biome key such as
 * {@code minecraft:plains} under the same key; {@link #decode} reports those as legacy.
 */
final class BiomeCellSnapshot {
    /** Biome cells per chunk along X and Z (16 blocks / 4). */
    static final int CELLS = 4;
    /** Cells in one Y band of a chunk. */
    static final int CELLS_PER_BAND = CELLS * CELLS;

    private static final String PREFIX = "v2";
    private static final String SEP = "|";

    private final int minY;
    private final int bands;
    private final List<String> palette;
    private final int[] indices; // palette index per cell, ordered by index(cellX, cellZ, band)
    private final String legacyBiome;

    private BiomeCellSnapshot(int minY, int bands, List<String> palette, int[] indices, String legacyBiome) {
        this.minY = minY;
        this.bands = bands;
        this.palette = palette;
        this.indices = indices;
        this.legacyBiome = legacyBiome;
    }

    /** Position of a cell in the flat cell array. cellX/cellZ are 0..3 within the chunk. */
    static int index(int cellX, int cellZ, int band) {
        return (band * CELLS + cellZ) * CELLS + cellX;
    }

    /** Number of 4-block Y bands between minY (inclusive) and maxY (exclusive). */
    static int bandCount(int minY, int maxY) {
        return Math.max(1, Math.ceilDiv(maxY - minY, 4));
    }

    /**
     * Encodes one biome key per cell. {@code cellKeys} must hold {@code bands * 16} keys,
     * ordered by {@link #index(int, int, int)}.
     */
    static String encode(int minY, int bands, String[] cellKeys) {
        if (bands < 1 || cellKeys.length != bands * CELLS_PER_BAND) {
            throw new IllegalArgumentException("Expected " + (bands * CELLS_PER_BAND) + " cells, got " + cellKeys.length);
        }
        List<String> palette = new ArrayList<>();
        Map<String, Integer> lookup = new HashMap<>();
        int[] idx = new int[cellKeys.length];
        for (int i = 0; i < cellKeys.length; i++) {
            String key = Objects.requireNonNull(cellKeys[i], "cell biome");
            if (key.contains(SEP) || key.contains(",")) {
                throw new IllegalArgumentException("Invalid biome key: " + key);
            }
            Integer at = lookup.get(key);
            if (at == null) {
                at = palette.size();
                palette.add(key);
                lookup.put(key, at);
            }
            idx[i] = at;
        }

        boolean wide = palette.size() > 256;
        byte[] bytes = new byte[idx.length * (wide ? 2 : 1)];
        for (int i = 0; i < idx.length; i++) {
            if (wide) {
                bytes[i * 2] = (byte) (idx[i] >> 8);
                bytes[i * 2 + 1] = (byte) idx[i];
            } else {
                bytes[i] = (byte) idx[i];
            }
        }
        return PREFIX + SEP + minY + SEP + bands + SEP + String.join(",", palette) + SEP
                + Base64.getEncoder().encodeToString(bytes);
    }

    /**
     * Decodes a stored value. A value that is not in the v2 format is taken to be a legacy
     * single biome key. Throws IllegalArgumentException for a corrupt v2 value.
     */
    static BiomeCellSnapshot decode(String stored) {
        Objects.requireNonNull(stored, "stored");
        if (!stored.startsWith(PREFIX + SEP)) {
            return new BiomeCellSnapshot(0, 0, List.of(stored), new int[0], stored);
        }
        String[] parts = stored.split("\\|", -1);
        if (parts.length != 5) {
            throw new IllegalArgumentException("Corrupt biome snapshot");
        }
        int minY = Integer.parseInt(parts[1]);
        int bands = Integer.parseInt(parts[2]);
        List<String> palette = List.of(parts[3].split(","));
        byte[] bytes = Base64.getDecoder().decode(parts[4]);
        int cells = bands * CELLS_PER_BAND;
        boolean wide = palette.size() > 256;
        if (bands < 1 || bytes.length != cells * (wide ? 2 : 1)) {
            throw new IllegalArgumentException("Corrupt biome snapshot");
        }
        int[] idx = new int[cells];
        for (int i = 0; i < cells; i++) {
            idx[i] = wide ? ((bytes[i * 2] & 0xFF) << 8) | (bytes[i * 2 + 1] & 0xFF) : bytes[i] & 0xFF;
            if (idx[i] >= palette.size()) {
                throw new IllegalArgumentException("Corrupt biome snapshot");
            }
        }
        return new BiomeCellSnapshot(minY, bands, palette, idx, null);
    }

    /** True for a value written by the old code: one biome for the whole chunk. */
    boolean isLegacy() {
        return legacyBiome != null;
    }

    /** The single stored biome of a legacy value, or null for a per-cell snapshot. */
    String legacyBiome() {
        return legacyBiome;
    }

    /** Distinct biome keys in this snapshot, so callers can resolve each one once. */
    List<String> palette() {
        return palette;
    }

    int minY() {
        return minY;
    }

    int bands() {
        return bands;
    }

    /**
     * The original biome key of the cell holding block Y {@code y}. Heights outside the
     * recorded range (the world's height changed since) use the nearest recorded band.
     */
    String biomeAt(int cellX, int cellZ, int y) {
        if (legacyBiome != null) {
            return legacyBiome;
        }
        int band = Math.floorDiv(y - minY, 4);
        band = Math.max(0, Math.min(bands - 1, band));
        return palette.get(indices[index(cellX, cellZ, band)]);
    }
}
