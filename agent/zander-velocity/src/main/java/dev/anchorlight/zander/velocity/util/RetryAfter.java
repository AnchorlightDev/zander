package dev.anchorlight.zander.velocity.util;

import java.util.List;
import java.util.Map;

/**
 * Reads a 429 response's Retry-After header so callers can back off for as
 * long as the web app asks instead of retrying straight away.
 */
public final class RetryAfter {

    /** Used when the header is missing or is not a number of seconds. */
    public static final long DEFAULT_MILLIS = 60_000L;
    static final long MIN_MILLIS = 1_000L;
    static final long MAX_MILLIS = 3_600_000L;

    private RetryAfter() {
    }

    /** The first value of a header, matched case-insensitively, or null. */
    public static String header(Map<String, List<String>> headers, String name) {
        if (headers == null) return null;
        for (Map.Entry<String, List<String>> entry : headers.entrySet()) {
            if (entry.getKey() != null && entry.getKey().equalsIgnoreCase(name)
                    && entry.getValue() != null && !entry.getValue().isEmpty()) {
                return entry.getValue().get(0);
            }
        }
        return null;
    }

    /**
     * How long to wait, from a Retry-After value in seconds. Missing or
     * unparseable values (including the HTTP-date form, which the web app
     * never sends) fall back to {@link #DEFAULT_MILLIS}; the result is kept
     * between 1 second and 1 hour.
     */
    public static long millis(String retryAfter) {
        if (retryAfter == null) return DEFAULT_MILLIS;
        try {
            long seconds = Long.parseLong(retryAfter.trim());
            return Math.max(MIN_MILLIS, Math.min(MAX_MILLIS, seconds * 1000L));
        } catch (NumberFormatException e) {
            return DEFAULT_MILLIS;
        }
    }
}
