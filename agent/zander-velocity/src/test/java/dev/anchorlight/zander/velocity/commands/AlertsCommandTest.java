package dev.anchorlight.zander.velocity.commands;

import dev.anchorlight.zander.velocity.util.notification.NotificationClient.Item;
import dev.anchorlight.zander.velocity.util.notification.NotificationClient.Page;
import dev.anchorlight.zander.velocity.util.notification.NotificationClient.Settings;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.junit.jupiter.api.Test;

import java.util.ArrayList;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

class AlertsCommandTest {

    private static String plain(Component component) {
        return PlainTextComponentSerializer.plainText().serialize(component);
    }

    private static List<String> clicks(Component component) {
        List<String> found = new ArrayList<>();
        ClickEvent click = component.clickEvent();
        if (click != null) found.add(click.value());
        component.children().forEach(child -> found.addAll(clicks(child)));
        return found;
    }

    @Test
    void listsAlertsWithTheirAgeAndLinks() {
        Component list = alerts.list(new Page(2, 3, 11, List.of(
                new Item("New reply: Builds", "Alex replied", true, 300, "https://site.test/notifications/visit/1"),
                new Item("Ticket #4", "Closed", false, 90_000, "/notifications/visit/2"))));
        assertEquals("""
                [Alerts] 11 alerts (page 2 of 3)
                * New reply: Builds 5m ago
                  Alex replied
                - Ticket #4 1d ago
                  Closed
                [Previous] [Next] [Clear all] [Settings]""", plain(list));
        assertEquals(List.of("https://site.test/notifications/visit/1", "/alerts 1", "/alerts 3", "/alerts clear", "/alerts settings"), clicks(list));
    }

    @Test
    void saysSoWhenThereIsNothing() {
        assertEquals("[Alerts] You're all caught up.", plain(alerts.list(new Page(1, 1, 0, List.of()))));
        assertEquals("[Alerts] You have no alerts to clear.", plain(alerts.cleared(0)));
        assertEquals("[Alerts] Cleared 1 alert.", plain(alerts.cleared(1)));
    }

    @Test
    void settingsToggleOnClickAndHideTypesWhenAllAreOff() {
        assertEquals(List.of("/alerts off", "/alerts off tickets", "/alerts on forums", "/alerts off events"),
                clicks(alerts.settings(new Settings(true, true, false, true))));
        String off = plain(alerts.settings(new Settings(false, true, true, true)));
        assertTrue(off.endsWith("OFF"), off);
        assertFalse(off.contains("Forum"), off);
    }

    @Test
    void websiteTextCannotAddColoursOrLines() {
        assertEquals("Free ranks <b>here</b>", alerts.clean("\u00A7cFree\nranks  <b>here</b>\u00A7"));
    }
}
