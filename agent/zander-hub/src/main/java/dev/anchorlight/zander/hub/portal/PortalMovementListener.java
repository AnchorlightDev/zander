package dev.anchorlight.zander.hub.portal;

import dev.anchorlight.stonelib.region.RegionTracker;
import dev.anchorlight.zander.hub.ZanderHubMain;
import org.bukkit.GameMode;
import org.bukkit.Location;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerMoveEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.event.player.PlayerTeleportEvent;

import java.util.UUID;

/**
 * Bukkit-side glue: only re-evaluates portal membership when the player crosses a block
 * boundary, delegating enter/exit detection to StoneLib's {@link RegionTracker}.
 */
public class PortalMovementListener implements Listener {
    private final ZanderHubMain plugin;
    private final RegionTracker<Portal> tracker;
    private final PortalSessionManager sessions;
    private final PortalActivationHandler activationHandler;

    public PortalMovementListener(ZanderHubMain plugin, RegionTracker<Portal> tracker,
            PortalSessionManager sessions, PortalActivationHandler activationHandler) {
        this.plugin = plugin;
        this.tracker = tracker;
        this.sessions = sessions;
        this.activationHandler = activationHandler;
    }

    @EventHandler
    public void onMove(PlayerMoveEvent event) {
        Location from = event.getFrom();
        Location to = event.getTo();
        if (to == null) {
            return;
        }
        if (from.getBlockX() == to.getBlockX() && from.getBlockY() == to.getBlockY()
                && from.getBlockZ() == to.getBlockZ()) {
            return; // only re-check on block-coordinate change
        }

        Player player = event.getPlayer();
        if (!player.isValid() || !player.isOnline()) {
            return;
        }
        if (plugin.getConfig().getBoolean("portals.ignore-spectators", true)
                && player.getGameMode() == GameMode.SPECTATOR) {
            return;
        }

        handleBlockMove(player, to);
    }

    private void handleBlockMove(Player player, Location to) {
        tracker.update(player.getUniqueId(), to.getWorld().getName(),
                to.getBlockX(), to.getBlockY(), to.getBlockZ()).entered().ifPresent(portal -> {
            if (sessions.isSuppressed(player.getUniqueId(), System.currentTimeMillis())) {
                return; // just teleported here by another portal; don't chain-trigger
            }
            activationHandler.activate(player, portal);
        });
    }

    /// PlayerTeleportEvent has its own HandlerList, so onMove never sees teleports and the
    /// tracker kept the pre-teleport region. Arriving inside a portal (a local portal whose
    /// destination is in another portal, or /zportal tp) then counted as entering it on the
    /// first step and bounced the player straight back. Recording the destination region
    /// here, without acting on the transition, means arrival is never an "entry".
    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onTeleport(PlayerTeleportEvent event) {
        Location to = event.getTo();
        if (to == null || to.getWorld() == null) {
            return;
        }
        syncToLocation(tracker, event.getPlayer().getUniqueId(), to.getWorld().getName(),
                to.getBlockX(), to.getBlockY(), to.getBlockZ());
    }

    /// Moves the player's tracked region to the given block and discards the transition.
    static void syncToLocation(RegionTracker<Portal> tracker, UUID player, String world, int x, int y, int z) {
        tracker.update(player, world, x, y, z);
    }

    @EventHandler
    public void onQuit(PlayerQuitEvent event) {
        tracker.clear(event.getPlayer().getUniqueId());
        sessions.clear(event.getPlayer().getUniqueId());
    }
}
