package dev.anchorlight.zander.velocity.commands;

import com.velocitypowered.api.command.SimpleCommand;
import com.velocitypowered.api.proxy.Player;
import dev.anchorlight.stonelib.cooldown.RateLimiter;
import dev.anchorlight.zander.velocity.ZanderVelocityMain;
import dev.anchorlight.zander.velocity.util.notification.NotificationClient;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.event.HoverEvent;
import net.kyori.adventure.text.format.NamedTextColor;

import java.time.Duration;
import java.util.List;
import java.util.Locale;
import java.util.stream.Stream;

/**
 * A player's notifications (the website's bell) in game:
 * /alerts [page], /alerts clear, /alerts settings, /alerts on|off [type].
 */
public class alerts implements SimpleCommand {

    private static final List<String> TYPES = List.of("tickets", "forums", "events");
    private static final Component USAGE = Component.text(
            "Usage: /alerts [page], /alerts clear, /alerts settings, /alerts <on|off> [tickets|forums|events]",
            NamedTextColor.RED);

    // Each use is an API call on the key the proxy also uses for logins.
    private final RateLimiter rateLimiter = new RateLimiter(Duration.ofSeconds(1));

    /** Something that calls the web app and says what to show the player. */
    private interface Action {
        Component run() throws Exception;
    }

    @Override
    public void execute(Invocation invocation) {
        if (!(invocation.source() instanceof Player player)) {
            invocation.source().sendMessage(Component.text("Only players can use this command.", NamedTextColor.RED));
            return;
        }
        Action action = parse(player, invocation.arguments());
        if (action == null) {
            player.sendMessage(USAGE);
            return;
        }
        if (!rateLimiter.tryAcquire(player.getUniqueId())) {
            player.sendMessage(Component.text("Please wait a moment and try again.", NamedTextColor.RED));
            return;
        }
        ZanderVelocityMain.getProxy().getScheduler().buildTask(ZanderVelocityMain.getInstance(), () -> {
            try {
                player.sendMessage(action.run());
            } catch (Exception e) {
                player.sendMessage(Component.text("Could not reach your alerts. Please try again soon.", NamedTextColor.RED));
                ZanderVelocityMain.getLogger().warn("[Alerts] /alerts for {} failed: {}", player.getUsername(),
                        e.getMessage() != null ? e.getMessage() : e.getClass().getSimpleName());
            }
        }).schedule();
    }

    /** What the arguments ask for, or null when they make no sense. */
    private static Action parse(Player player, String[] args) {
        var uuid = player.getUniqueId();
        if (args.length == 0) return () -> list(NotificationClient.view(uuid, 1));

        String first = args[0].toLowerCase(Locale.ROOT);
        if (first.equals("on") || first.equals("off")) {
            if (args.length > 2) return null;
            String type = args.length == 2 ? args[1].toLowerCase(Locale.ROOT) : "inGame";
            if (args.length == 2 && !TYPES.contains(type)) return null;
            return () -> settings(NotificationClient.changeSetting(uuid, type, first.equals("on")));
        }
        if (args.length > 1) return null;
        if (first.equals("clear")) return () -> cleared(NotificationClient.clear(uuid));
        if (first.equals("settings")) return () -> settings(NotificationClient.settings(uuid));
        if (first.matches("[1-9][0-9]{0,4}")) return () -> list(NotificationClient.view(uuid, Integer.parseInt(first)));
        return null;
    }

    @Override
    public List<String> suggest(Invocation invocation) {
        String[] args = invocation.arguments();
        if (args.length <= 1) {
            return startingWith(Stream.of("clear", "off", "on", "settings"), args.length == 1 ? args[0] : "");
        }
        if (args.length == 2 && (args[0].equalsIgnoreCase("on") || args[0].equalsIgnoreCase("off"))) {
            return startingWith(TYPES.stream(), args[1]);
        }
        return List.of();
    }

    private static List<String> startingWith(Stream<String> options, String typed) {
        return options.filter(option -> option.startsWith(typed.toLowerCase(Locale.ROOT))).toList();
    }

    public static Component prefix() {
        return Component.text("[Alerts] ", NamedTextColor.GOLD);
    }

    /** Text from the website on one line, without colour codes. */
    public static String clean(String text) {
        return text.replaceAll("\u00A7.?", "").replaceAll("\\s+", " ").trim();
    }

    static Component cleared(int count) {
        String text = count == 0 ? "You have no alerts to clear."
                : "Cleared " + count + (count == 1 ? " alert." : " alerts.");
        return prefix().append(Component.text(text, NamedTextColor.GREEN));
    }

    static Component list(NotificationClient.Page page) {
        if (page.items().isEmpty()) {
            return prefix().append(Component.text("You're all caught up.", NamedTextColor.GREEN));
        }
        Component out = prefix().append(Component.text(
                page.total() + (page.total() == 1 ? " alert" : " alerts")
                        + (page.pages() > 1 ? " (page " + page.page() + " of " + page.pages() + ")" : ""),
                NamedTextColor.YELLOW));
        for (NotificationClient.Item item : page.items()) {
            out = out.append(Component.newline()).append(line(item));
        }
        out = out.append(Component.newline());
        if (page.page() > 1) out = out.append(button("[Previous] ", "/alerts " + (page.page() - 1)));
        if (page.page() < page.pages()) out = out.append(button("[Next] ", "/alerts " + (page.page() + 1)));
        return out.append(button("[Clear all] ", "/alerts clear")).append(button("[Settings]", "/alerts settings"));
    }

    private static Component line(NotificationClient.Item item) {
        Component line = Component.text(item.isNew() ? "* " : "- ", item.isNew() ? NamedTextColor.GOLD : NamedTextColor.DARK_GRAY)
                .append(Component.text(clean(item.title()), item.isNew() ? NamedTextColor.WHITE : NamedTextColor.GRAY))
                .append(Component.text(" " + age(item.ageSeconds()), NamedTextColor.DARK_GRAY))
                .append(Component.newline())
                .append(Component.text("  " + clean(item.message()), NamedTextColor.GRAY));
        // Without the site address configured on the web app there is nothing to open.
        if (!item.url().startsWith("http://") && !item.url().startsWith("https://")) return line;
        return line.clickEvent(ClickEvent.openUrl(item.url()))
                .hoverEvent(HoverEvent.showText(Component.text("Click to open on the website", NamedTextColor.GRAY)));
    }

    static Component settings(NotificationClient.Settings settings) {
        Component out = prefix().append(Component.text("New alerts in chat: ", NamedTextColor.YELLOW))
                .append(toggle("", settings.inGame()));
        if (settings.inGame()) {
            out = out.append(Component.newline()).append(Component.text("  Support tickets: ", NamedTextColor.GRAY)).append(toggle(" tickets", settings.tickets()))
                    .append(Component.newline()).append(Component.text("  Forum replies: ", NamedTextColor.GRAY)).append(toggle(" forums", settings.forums()))
                    .append(Component.newline()).append(Component.text("  Event reminders: ", NamedTextColor.GRAY)).append(toggle(" events", settings.events()));
        }
        return out;
    }

    /** ON or OFF; clicking switches it. */
    private static Component toggle(String argument, boolean on) {
        return Component.text(on ? "ON" : "OFF", on ? NamedTextColor.GREEN : NamedTextColor.RED)
                .clickEvent(ClickEvent.runCommand("/alerts " + (on ? "off" : "on") + argument))
                .hoverEvent(HoverEvent.showText(Component.text("Click to turn " + (on ? "off" : "on"), NamedTextColor.GRAY)));
    }

    private static Component button(String label, String command) {
        return Component.text(label, NamedTextColor.AQUA)
                .clickEvent(ClickEvent.runCommand(command))
                .hoverEvent(HoverEvent.showText(Component.text(command, NamedTextColor.GRAY)));
    }

    static String age(long seconds) {
        if (seconds < 60) return "just now";
        if (seconds < 3_600) return seconds / 60 + "m ago";
        if (seconds < 86_400) return seconds / 3_600 + "h ago";
        return seconds / 86_400 + "d ago";
    }
}
