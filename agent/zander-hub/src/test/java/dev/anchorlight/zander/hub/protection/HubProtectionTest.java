package dev.anchorlight.zander.hub.protection;

import org.bukkit.event.weather.WeatherChangeEvent;
import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

class HubProtectionTest {

    @Test
    void pluginAndCommandWeatherChangesAreAllowed() {
        // SeasonalSnow calls World.setStorm, which arrives here as PLUGIN.
        assertTrue(HubProtection.allowWeatherChange(WeatherChangeEvent.Cause.PLUGIN));
        assertTrue(HubProtection.allowWeatherChange(WeatherChangeEvent.Cause.COMMAND));
    }

    @Test
    void naturalWeatherChangesAreBlocked() {
        assertFalse(HubProtection.allowWeatherChange(WeatherChangeEvent.Cause.NATURAL));
        assertFalse(HubProtection.allowWeatherChange(WeatherChangeEvent.Cause.SLEEP));
    }
}
