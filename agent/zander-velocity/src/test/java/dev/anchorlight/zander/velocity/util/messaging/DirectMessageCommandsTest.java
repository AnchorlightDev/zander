package dev.anchorlight.zander.velocity.util.messaging;

import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

class DirectMessageCommandsTest {

    @Test
    void namespacedCommandsAreStillDirectMessages() {
        assertEquals("msg", DirectMessageCommands.commandName("minecraft:msg Bob secret"));
        assertTrue(DirectMessageCommands.isDirectMessage("minecraft:msg Bob secret"));
        assertTrue(DirectMessageCommands.isDirectMessage("essentials:tell Bob secret"));
        assertTrue(DirectMessageCommands.isReply("someplugin:r secret"));
    }

    @Test
    void mixedCaseAndLeadingSlashAreNormalised() {
        assertTrue(DirectMessageCommands.isDirectMessage("MSG Bob secret"));
        assertTrue(DirectMessageCommands.isDirectMessage("/Whisper Bob secret"));
        assertTrue(DirectMessageCommands.isDirectMessage("Minecraft:Tell Bob hi"));
        assertTrue(DirectMessageCommands.isReply("Reply hi"));
    }

    @Test
    void everyAliasIsCovered() {
        for (String alias : new String[]{"msg", "tell", "w", "message", "m", "whisper", "t"}) {
            assertTrue(DirectMessageCommands.isTargetedMessage(alias + " Bob hi"), alias);
            assertFalse(DirectMessageCommands.isReply(alias + " Bob hi"), alias);
        }
        for (String alias : new String[]{"r", "reply"}) {
            assertTrue(DirectMessageCommands.isReply(alias + " hi"), alias);
            assertFalse(DirectMessageCommands.isTargetedMessage(alias + " hi"), alias);
        }
    }

    @Test
    void otherCommandsAreNotDirectMessages() {
        assertFalse(DirectMessageCommands.isDirectMessage("spawn"));
        assertFalse(DirectMessageCommands.isDirectMessage("msgtoggle"));
        assertFalse(DirectMessageCommands.isDirectMessage("minecraft:give Bob diamond"));
        assertFalse(DirectMessageCommands.isDirectMessage(""));
        assertFalse(DirectMessageCommands.isDirectMessage(null));
    }
}
