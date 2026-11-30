package dev.anchorlight.zander.addon.service;

import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertEquals;

class ApiUrlTest {

    @Test
    void stripsTrailingSlashesAndApiSuffix() {
        assertEquals("https://example.com", ApiUrl.normalise("https://example.com"));
        assertEquals("https://example.com", ApiUrl.normalise("https://example.com/"));
        assertEquals("https://example.com", ApiUrl.normalise("https://example.com//"));
        assertEquals("https://example.com", ApiUrl.normalise("https://example.com/api"));
        assertEquals("https://example.com", ApiUrl.normalise("  https://example.com/api/  "));
    }

    @Test
    void keepsOtherPathsAndHandlesEmpty() {
        assertEquals("https://example.com/apis", ApiUrl.normalise("https://example.com/apis"));
        assertEquals("", ApiUrl.normalise(""));
        assertEquals("", ApiUrl.normalise(null));
    }
}
