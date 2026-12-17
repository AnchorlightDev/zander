package dev.anchorlight.zander.hub.events;

import dev.anchorlight.zander.hub.seasonal.SeasonalZone;
import org.junit.jupiter.api.Test;

import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

class HubPlayerJoinChristmasTest {

    @Test
    void greetsOnChristmasEveAndChristmasDayOnly() {
        assertTrue(HubPlayerJoinChristmas.isChristmasDay(LocalDate.of(2026, 12, 24)));
        assertTrue(HubPlayerJoinChristmas.isChristmasDay(LocalDate.of(2026, 12, 25)));
        assertFalse(HubPlayerJoinChristmas.isChristmasDay(LocalDate.of(2026, 12, 23)));
        assertFalse(HubPlayerJoinChristmas.isChristmasDay(LocalDate.of(2026, 12, 26)));
        assertFalse(HubPlayerJoinChristmas.isChristmasDay(LocalDate.of(2026, 11, 25)));
    }

    @Test
    void usesConfiguredZoneAndFallsBackToSydney() {
        assertEquals(ZoneId.of("Europe/London"), SeasonalZone.zoneFor("Europe/London"));
        assertEquals(ZoneId.of("Europe/London"), SeasonalZone.zoneFor(" Europe/London "));
        assertEquals(SeasonalZone.DEFAULT_ZONE, SeasonalZone.zoneFor(null));
        assertEquals(SeasonalZone.DEFAULT_ZONE, SeasonalZone.zoneFor(""));
        assertEquals(SeasonalZone.DEFAULT_ZONE, SeasonalZone.zoneFor("Not/AZone"));
        assertEquals(ZoneId.of("Australia/Sydney"), SeasonalZone.DEFAULT_ZONE);
        assertTrue(SeasonalZone.parse("Not/AZone").isEmpty());
        assertTrue(SeasonalZone.parse("  ").isEmpty());
    }

    @Test
    void sydneyReachesChristmasBeforeAUtcHost() {
        // 23 Dec 14:00 UTC is already 24 Dec 01:00 in Sydney (AEDT, UTC+11).
        Instant moment = Instant.parse("2026-12-23T14:00:00Z");
        LocalDate sydney = LocalDate.ofInstant(moment, SeasonalZone.zoneFor("Australia/Sydney"));
        LocalDate utc = LocalDate.ofInstant(moment, ZoneId.of("UTC"));
        assertTrue(HubPlayerJoinChristmas.isChristmasDay(sydney));
        assertFalse(HubPlayerJoinChristmas.isChristmasDay(utc));
    }
}
