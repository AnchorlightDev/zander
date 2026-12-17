package dev.anchorlight.zander.velocity.events;

import dev.anchorlight.zander.velocity.model.Filter;
import dev.anchorlight.zander.velocity.util.messaging.PrivateMessageService;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.slf4j.helpers.NOPLogger;

import java.nio.file.Path;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

class UserChatEventTest {

    @Test
    void onlyA2xxResponseIsAFilterVerdict() {
        // Caught content comes back 200 with success:false; that is a verdict.
        assertTrue(UserChatEvent.isFilterVerdict(200));
        assertTrue(UserChatEvent.isFilterVerdict(204));
    }

    @Test
    void authAndServerErrorsAreNotVerdicts() {
        // A revoked key or missing scope also says success:false, but must
        // not be shown to the player as if the filter caught them.
        assertFalse(UserChatEvent.isFilterVerdict(401));
        assertFalse(UserChatEvent.isFilterVerdict(403));
        assertFalse(UserChatEvent.isFilterVerdict(404));
        assertFalse(UserChatEvent.isFilterVerdict(500));
    }

    @Test
    void ignoredSendersAreNotDeliveredToTheIgnorer(@TempDir Path dir) {
        PrivateMessageService service = new PrivateMessageService(dir, NOPLogger.NOP_LOGGER);
        UUID sender = UUID.randomUUID();
        UUID ignorer = UUID.randomUUID();
        UUID bystander = UUID.randomUUID();
        service.addIgnore(ignorer, sender);

        assertFalse(UserChatEvent.shouldDeliver(service, sender, ignorer));
        assertTrue(UserChatEvent.shouldDeliver(service, sender, bystander));
        // Ignoring is one way: the sender still sees the ignorer's chat.
        assertTrue(UserChatEvent.shouldDeliver(service, ignorer, sender));
    }

    @Test
    void theSenderAlwaysSeesTheirOwnMessage(@TempDir Path dir) {
        PrivateMessageService service = new PrivateMessageService(dir, NOPLogger.NOP_LOGGER);
        UUID sender = UUID.randomUUID();
        service.addIgnore(sender, sender);

        assertTrue(UserChatEvent.shouldDeliver(service, sender, sender));
    }

    @Test
    void filterRequestCarriesTheUsername() {
        String json = Filter.builder().content("hello").username("Steve").build().toString();
        assertTrue(json.contains("\"username\":\"Steve\""), json);
        assertTrue(json.contains("\"content\":\"hello\""), json);
    }
}
