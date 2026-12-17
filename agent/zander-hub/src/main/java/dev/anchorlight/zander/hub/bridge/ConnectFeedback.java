package dev.anchorlight.zander.hub.bridge;

import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.text.minimessage.MiniMessage;
import net.kyori.adventure.text.minimessage.tag.resolver.Placeholder;
import org.bukkit.configuration.Configuration;

import java.util.Optional;

/**
 * Turns a connect request's outcome into the message a player sees, so /connect, the compass,
 * portals and /zportal send all word it the same way.
 *
 * The denial/failure reason comes from the proxy and can contain anything (server ids typed by
 * players, for one), so it is always inserted as plain text, never parsed as MiniMessage.
 * Only the staff-configured {@code messages.portal.*} templates are parsed.
 */
public final class ConnectFeedback {
    public static final String STARTED_PATH = "messages.portal.connection-started";
    public static final String FAILED_PATH = "messages.portal.connection-failed";
    public static final String DENIED_PATH = "messages.portal.server-permission-denied";

    static final String STARTED_DEFAULT = "<yellow>Connecting you now...</yellow>";
    static final String FAILED_DEFAULT = "<red>Failed to connect, please try again.</red>";
    static final String DENIED_DEFAULT = "<red>You do not have access to that server.</red>";

    private static final MiniMessage MM = MiniMessage.miniMessage();

    /** Looks up a message template by config path, returning {@code fallback} when it is unset. */
    @FunctionalInterface
    public interface Messages {
        String get(String path, String fallback);
    }

    private ConnectFeedback() {
    }

    public static Messages from(Configuration config) {
        return config::getString;
    }

    /** Shown when the bridge itself is not running (plugin disabled or still starting). */
    public static Component bridgeUnavailable() {
        return Component.text("Server switching is unavailable right now.", NamedTextColor.RED);
    }

    /** The connect request was accepted. Templates may use {@code <server>} for the target id. */
    public static Component started(Messages messages, String serverId) {
        return MM.deserialize(template(messages, STARTED_PATH, STARTED_DEFAULT),
                Placeholder.unparsed("server", serverId == null ? "" : serverId));
    }

    /** No reply from the proxy (timeout, bridge cancelled). */
    public static Component noResponse(Messages messages) {
        return MM.deserialize(template(messages, FAILED_PATH, FAILED_DEFAULT));
    }

    public static Component denied(Messages messages, String reason) {
        return reasonOr(reason, messages, DENIED_PATH, DENIED_DEFAULT);
    }

    public static Component failed(Messages messages, String reason) {
        return reasonOr(reason, messages, FAILED_PATH, FAILED_DEFAULT);
    }

    /** The message for a connect reply, or empty for a reply that is not a connect outcome. */
    public static Optional<Component> forResponse(Messages messages, BridgeMessage response) {
        return Optional.ofNullable(switch (response) {
            case BridgeMessage.ConnectStarted started -> started(messages, started.serverId());
            case BridgeMessage.ConnectDenied denied -> denied(messages, denied.reason());
            case BridgeMessage.ConnectFailed failed -> failed(messages, failed.reason());
            case null, default -> null;
        });
    }

    // A blank reason would otherwise show the player an empty red line.
    private static Component reasonOr(String reason, Messages messages, String path, String fallback) {
        if (reason == null || reason.isBlank()) {
            return MM.deserialize(template(messages, path, fallback));
        }
        return Component.text(reason, NamedTextColor.RED);
    }

    private static String template(Messages messages, String path, String fallback) {
        String value = messages == null ? null : messages.get(path, fallback);
        return value == null ? fallback : value;
    }
}
