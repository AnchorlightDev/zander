package dev.anchorlight.zander.hub.seasonal;

import java.time.DateTimeException;
import java.time.ZoneId;
import java.util.Optional;

/**
 * Resolves {@code seasonal-snow.timezone}. Shared by the seasonal snow and the Christmas
 * greeting so both follow the same calendar, even when the configured value is bad.
 */
public final class SeasonalZone {
    public static final ZoneId DEFAULT_ZONE = ZoneId.of("Australia/Sydney");

    private SeasonalZone() {
    }

    /** The configured zone, or empty when it is missing, blank or not a real zone. */
    public static Optional<ZoneId> parse(String id) {
        if (id == null || id.isBlank()) return Optional.empty();
        try {
            return Optional.of(ZoneId.of(id.trim()));
        } catch (DateTimeException e) {
            return Optional.empty();
        }
    }

    /** The configured zone, or Sydney when it is missing, blank or not a real zone. */
    public static ZoneId zoneFor(String id) {
        return parse(id).orElse(DEFAULT_ZONE);
    }
}
