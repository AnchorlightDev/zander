package dev.anchorlight.zander.velocity.util.notification;

import com.velocitypowered.api.proxy.Player;
import dev.anchorlight.zander.velocity.ZanderVelocityMain;
import dev.anchorlight.zander.velocity.commands.alerts;
import dev.dejvokep.boostedyaml.route.Route;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.event.HoverEvent;
import net.kyori.adventure.text.format.NamedTextColor;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.stream.Collectors;

/**
 * Tells online players about new notifications. Ones that arrived while a
 * player was away are picked up by the first poll after they join.
 */
public final class NotificationPoller {

    /** More than this at once becomes a single "you have 5 new alerts" line. */
    static final int MAX_LINES = 3;
    private static final long PAUSE_AFTER_ERROR_MILLIS = 60_000L;

    private static final AtomicBoolean polling = new AtomicBoolean(false);
    private static volatile long pausedUntil = 0L;

    private NotificationPoller() {
    }

    public static void start() {
        if (!ZanderVelocityMain.getConfig().getBoolean(Route.from("notifications", "enabled"), true)) return;
        long interval = Math.max(5L, ZanderVelocityMain.getConfig()
                .getLong(Route.from("notifications", "poll-interval-seconds"), 15L));
        ZanderVelocityMain.getProxy().getScheduler()
                .buildTask(ZanderVelocityMain.getInstance(), NotificationPoller::tick)
                .repeat(interval, TimeUnit.SECONDS)
                .schedule();
    }

    private static void tick() {
        if (System.currentTimeMillis() < pausedUntil || !polling.compareAndSet(false, true)) return;
        try {
            // A player still connecting to their first server would not see the message.
            List<UUID> online = ZanderVelocityMain.getProxy().getAllPlayers().stream()
                    .filter(player -> player.getCurrentServer().isPresent())
                    .map(Player::getUniqueId)
                    .toList();
            if (online.isEmpty()) return;

            Map<UUID, List<String>> titles = NotificationClient.pending(online).stream()
                    .collect(Collectors.groupingBy(NotificationClient.Pending::player, LinkedHashMap::new,
                            Collectors.mapping(NotificationClient.Pending::title, Collectors.toList())));
            titles.forEach((uuid, playerTitles) -> ZanderVelocityMain.getProxy().getPlayer(uuid)
                    .ifPresent(player -> player.sendMessage(message(playerTitles))));
        } catch (NotificationClient.RateLimitedException e) {
            pausedUntil = System.currentTimeMillis() + e.retryAfterMillis;
            ZanderVelocityMain.getLogger().warn("[Alerts] Over this proxy's API rate limit; pausing for {}s.",
                    e.retryAfterMillis / 1000);
        } catch (Exception e) {
            pausedUntil = System.currentTimeMillis() + PAUSE_AFTER_ERROR_MILLIS;
            ZanderVelocityMain.getLogger().warn("[Alerts] Could not check for new alerts, trying again in a minute: {}",
                    e.getMessage() != null ? e.getMessage() : e.getClass().getSimpleName());
        } finally {
            polling.set(false);
        }
    }

    /** What a player sees when these arrive. Titles are inserted as plain text. */
    static Component message(List<String> titles) {
        List<String> lines = titles.size() > MAX_LINES
                ? List.of("You have " + titles.size() + " new alerts.")
                : titles;
        Component message = Component.empty();
        for (int i = 0; i < lines.size(); i++) {
            if (i > 0) message = message.append(Component.newline());
            message = message.append(alerts.prefix()).append(Component.text(alerts.clean(lines.get(i)), NamedTextColor.WHITE));
        }
        return message
                .append(Component.text(" [View]", NamedTextColor.AQUA))
                .clickEvent(ClickEvent.runCommand("/alerts"))
                .hoverEvent(HoverEvent.showText(Component.text("Click to see your alerts", NamedTextColor.GRAY)));
    }
}
