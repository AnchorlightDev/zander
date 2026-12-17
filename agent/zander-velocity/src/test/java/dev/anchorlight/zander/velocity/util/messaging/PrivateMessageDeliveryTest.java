package dev.anchorlight.zander.velocity.util.messaging;

import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

class PrivateMessageDeliveryTest {

    @Test
    void chatFreezeStopsPrivateMessagesForNormalPlayers() {
        assertTrue(PrivateMessageDelivery.blockedByFreeze(true, false));
    }

    @Test
    void staffWithTheFreezeBypassCanStillMessage() {
        assertFalse(PrivateMessageDelivery.blockedByFreeze(true, true));
        assertEquals("zander.moderation.chat.freeze", PrivateMessageDelivery.FREEZE_BYPASS_PERMISSION);
    }

    @Test
    void nothingIsBlockedWhenChatIsNotFrozen() {
        assertFalse(PrivateMessageDelivery.blockedByFreeze(false, false));
        assertFalse(PrivateMessageDelivery.blockedByFreeze(false, true));
    }
}
