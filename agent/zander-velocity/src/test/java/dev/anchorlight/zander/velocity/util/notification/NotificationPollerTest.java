package dev.anchorlight.zander.velocity.util.notification;

import com.google.gson.JsonParser;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.junit.jupiter.api.Test;

import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;

class NotificationPollerTest {

    private static String plain(List<String> titles) {
        return PlainTextComponentSerializer.plainText().serialize(NotificationPoller.message(titles));
    }

    @Test
    void showsAFewByTitleAndCountsTheRest() {
        assertEquals("[Alerts] One\n[Alerts] Two [View]", plain(List.of("One", "Two")));
        assertEquals("[Alerts] You have 4 new alerts. [View]", plain(List.of("1", "2", "3", "4")));
        assertEquals("/alerts", NotificationPoller.message(List.of("One")).clickEvent().value());
    }

    @Test
    void readsAPageFromTheWebApp() {
        var page = NotificationClient.parsePage(JsonParser.parseString("""
                {"total":1,"page":1,"pages":1,"items":[
                  {"title":"T","message":"M","isNew":true,"ageSeconds":5,"url":"https://site.test/x"}]}""").getAsJsonObject());
        assertEquals(new NotificationClient.Page(1, 1, 1,
                List.of(new NotificationClient.Item("T", "M", true, 5, "https://site.test/x"))), page);
    }
}
