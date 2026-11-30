package dev.anchorlight.zander.addon.service;

/**
 * Reads a 429 response's Retry-After header (seconds) so the bridge backs off
 * for as long as the web app asks instead of polling straight back into the
 * limit.
 */
final class RetryAfter {

    /** Used when the header is missing or is not a number of seconds. */
    static final long DEFAULT_MILLIS = 60_000L;
    static final long MIN_MILLIS = 1_000L;
    static final long MAX_MILLIS = 3_600_000L;

    private RetryAfter() {
    }

    /** Wait in millis, kept between 1 second and 1 hour. */
    static long millis(String retryAfter) {
        if (retryAfter == null) return DEFAULT_MILLIS;
        try {
            long seconds = Long.parseLong(retryAfter.trim());
            return Math.max(MIN_MILLIS, Math.min(MAX_MILLIS, seconds * 1000L));
        } catch (NumberFormatException e) {
            return DEFAULT_MILLIS;
        }
    }
}
