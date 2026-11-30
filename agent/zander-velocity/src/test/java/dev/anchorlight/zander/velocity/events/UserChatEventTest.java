package dev.anchorlight.zander.velocity.events;

import org.junit.jupiter.api.Test;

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
}
