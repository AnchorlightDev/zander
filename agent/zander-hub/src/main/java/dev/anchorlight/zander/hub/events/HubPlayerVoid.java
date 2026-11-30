package dev.anchorlight.zander.hub.events;

import dev.anchorlight.zander.hub.ConfigurationManager;
import dev.anchorlight.zander.hub.ZanderHubMain;
import org.bukkit.Location;
import org.bukkit.World;
import org.bukkit.event.EventHandler;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerMoveEvent;

public class HubPlayerVoid implements Listener {

    ZanderHubMain plugin;

    public HubPlayerVoid(ZanderHubMain plugin) {
        this.plugin = plugin;
    }

    // Only the hub world: other worlds on this server handle their own void.
    // The floor is the world's min height rather than Y 0, since 1.18+ worlds
    // extend down to -64 and Y 0 can be solid ground there.
    @EventHandler(ignoreCancelled = true)
    public void onPlayerMove(PlayerMoveEvent event) {
        Location to = event.getTo();
        if (to.getBlockY() == event.getFrom().getBlockY()) {
            return; // cheap early out: only vertical block changes matter
        }
        Location spawn = ConfigurationManager.getHubLocations().getSpawn();
        if (spawn == null) {
            return;
        }
        World hubWorld = spawn.getWorld();
        World world = to.getWorld();
        if (hubWorld == null || world == null || !world.equals(hubWorld)) {
            return;
        }
        if (to.getBlockY() <= world.getMinHeight()) {
            event.getPlayer().teleport(spawn);
        }
    }
}
