package dev.anchorlight.zander.velocity.util.messaging;

import java.util.Locale;
import java.util.Set;

/**
 * Decides whether a command line is a private message, shared by the command
 * spy (which must never log DM content) and the social spy (which logs it).
 * Matching on the bare first word let {@code /minecraft:msg Bob secret} and
 * {@code /MSG Bob secret} slip past the command spy filter, so the name is
 * normalised first.
 */
public final class DirectMessageCommands {

    /** DM commands whose first argument is the target player. */
    private static final Set<String> TARGETED = Set.of(
            "msg", "tell", "w", "message", "m", "whisper", "t"
    );

    /** DM commands that go to the sender's last conversation partner. */
    private static final Set<String> REPLY = Set.of("r", "reply");

    private DirectMessageCommands() {
    }

    /**
     * The command name of a command line: first word, leading slash and any
     * {@code namespace:} prefix removed, lowercased. Empty for a blank line.
     */
    public static String commandName(String commandLine) {
        if (commandLine == null) {
            return "";
        }
        String trimmed = commandLine.strip();
        if (trimmed.startsWith("/")) {
            trimmed = trimmed.substring(1);
        }
        int space = trimmed.indexOf(' ');
        String name = space < 0 ? trimmed : trimmed.substring(0, space);
        int colon = name.lastIndexOf(':');
        if (colon >= 0) {
            name = name.substring(colon + 1);
        }
        return name.toLowerCase(Locale.ROOT);
    }

    public static boolean isTargetedMessage(String commandLine) {
        return TARGETED.contains(commandName(commandLine));
    }

    public static boolean isReply(String commandLine) {
        return REPLY.contains(commandName(commandLine));
    }

    /** True for any command that carries private message content. */
    public static boolean isDirectMessage(String commandLine) {
        return isTargetedMessage(commandLine) || isReply(commandLine);
    }
}
