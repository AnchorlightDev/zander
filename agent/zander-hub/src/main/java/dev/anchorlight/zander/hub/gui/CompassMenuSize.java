package dev.anchorlight.zander.hub.gui;

/**
 * Sizes the server selector. Kept free of Bukkit so it can be unit tested; StoneLib's
 * SlotLayout throws when there are more entries than slots, which used to stop the compass
 * opening at all once a tenth server was configured.
 */
final class CompassMenuSize {
    static final int ROW = 9;
    static final int MAX_SLOTS = 6 * ROW; // largest chest inventory

    private CompassMenuSize() {
    }

    /** Whole rows of 9, at least one, at most six. */
    static int forEntries(int entries) {
        int rows = Math.max(1, (entries + ROW - 1) / ROW);
        return Math.min(rows, MAX_SLOTS / ROW) * ROW;
    }
}
