package dev.anchorlight.zander.addon.hologram;

import org.bukkit.Bukkit;
import org.bukkit.Location;
import org.bukkit.World;

/**
 * A named in-world anchor connected to a dashboard frame group.
 *
 * <p>The world name is kept alongside the location because {@link Location#getWorld()} throws
 * once its world unloads; listing and saving must still work for such holograms.
 */
public record PlacedHologram(String name, String group, String worldName, Location location) {

    public PlacedHologram(String name, String group, Location location) {
        this(name, group, location.getWorld().getName(), location);
    }

    /**
     * The anchor in its currently loaded world, or null while that world is unloaded. If the world
     * was unloaded and loaded again, the stored location still points at the old world object, so
     * the coordinates are rebound to the live world by name.
     */
    public Location liveLocation() {
        if (location.isWorldLoaded()) return location;
        World world = Bukkit.getWorld(worldName);
        if (world == null) return null;
        return new Location(world, location.getX(), location.getY(), location.getZ(),
                location.getYaw(), location.getPitch());
    }
}
