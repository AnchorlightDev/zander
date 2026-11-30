package dev.anchorlight.zander.addon.hologram;

import org.bukkit.Bukkit;
import org.bukkit.Location;
import org.bukkit.World;
import org.bukkit.configuration.ConfigurationSection;
import org.bukkit.configuration.file.YamlConfiguration;

import java.io.File;
import java.io.IOException;
import java.util.Collection;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;
import java.util.logging.Logger;

/** Stores placement anchors locally; message content remains managed by the web dashboard. */
public final class HologramRepository {
    private final File file;
    private final Logger logger;
    /// Raw sections of entries the last load() skipped (typically a world that loads after
    /// this plugin enables), keyed by name. save() writes them back so they aren't erased.
    private final Map<String, ConfigurationSection> unparsed = new LinkedHashMap<>();

    public HologramRepository(File file, Logger logger) {
        this.file = file;
        this.logger = logger;
    }

    public Map<String, PlacedHologram> load() {
        Map<String, PlacedHologram> result = new LinkedHashMap<>();
        unparsed.clear();
        File source = file.exists() ? file : legacyHubFile();
        if (source == null || !source.exists()) return result;
        YamlConfiguration yaml = YamlConfiguration.loadConfiguration(source);
        ConfigurationSection section = yaml.getConfigurationSection("holograms");
        if (section == null) return result;
        for (String name : section.getKeys(false)) {
            try {
                ConfigurationSection entry = section.getConfigurationSection(name);
                if (entry == null) continue;
                PlacedHologram hologram = parse(name, entry);
                if (hologram == null) {
                    logger.warning("Skipping hologram '" + name + "': missing world or group"
                            + " (it is retried when its world loads)");
                    unparsed.put(name, entry);
                    continue;
                }
                result.put(name.toLowerCase(java.util.Locale.ROOT), hologram);
            } catch (RuntimeException e) {
                logger.warning("Skipping malformed hologram '" + name + "': " + e.getMessage());
                ConfigurationSection raw = section.getConfigurationSection(name);
                if (raw != null) unparsed.put(name, raw);
            }
        }
        if (!file.exists() && !result.isEmpty()) {
            save(result.values());
            logger.info("Migrated " + result.size() + " hologram placement(s) from zander-hub to zander-addon.");
        }
        return result;
    }

    /// The hologram an entry describes, or null when its world is not loaded or its group is blank.
    private static PlacedHologram parse(String name, ConfigurationSection entry) {
        String worldName = entry.getString("world");
        World world = worldName == null ? null : Bukkit.getWorld(worldName);
        String group = entry.getString("group", "default");
        if (world == null || group.isBlank()) return null;
        Location location = new Location(world, entry.getDouble("x"), entry.getDouble("y"),
                entry.getDouble("z"), (float) entry.getDouble("yaw"), (float) entry.getDouble("pitch"));
        return new PlacedHologram(name, group, worldName, location);
    }

    /**
     * Parses the entries load() set aside because {@code world} was not loaded yet (Multiverse and
     * similar plugins load worlds after this plugin enables). Returned holograms are no longer kept
     * as raw sections, keyed by lower-case name like load().
     */
    public Map<String, PlacedHologram> loadPendingFor(World world) {
        Map<String, PlacedHologram> result = new LinkedHashMap<>();
        java.util.Iterator<Map.Entry<String, ConfigurationSection>> it = unparsed.entrySet().iterator();
        while (it.hasNext()) {
            Map.Entry<String, ConfigurationSection> pending = it.next();
            if (!world.getName().equals(pending.getValue().getString("world"))) continue;
            try {
                PlacedHologram hologram = parse(pending.getKey(), pending.getValue());
                if (hologram == null) continue;
                result.put(pending.getKey().toLowerCase(java.util.Locale.ROOT), hologram);
                it.remove();
            } catch (RuntimeException e) {
                logger.warning("Skipping malformed hologram '" + pending.getKey() + "': " + e.getMessage());
            }
        }
        return result;
    }

    private File legacyHubFile() {
        File pluginDirectory = file.getParentFile();
        File pluginsDirectory = pluginDirectory == null ? null : pluginDirectory.getParentFile();
        return pluginsDirectory == null ? null : new File(new File(pluginsDirectory, "zander-hub"), "holograms.yml");
    }

    public void save(Collection<PlacedHologram> holograms) {
        YamlConfiguration yaml = new YamlConfiguration();
        for (PlacedHologram hologram : holograms) {
            Location location = hologram.location();
            String key = "holograms." + hologram.name();
            yaml.set(key + ".group", hologram.group());
            // Not location.getWorld(): it throws once the world unloads.
            yaml.set(key + ".world", hologram.worldName());
            yaml.set(key + ".x", location.getX());
            yaml.set(key + ".y", location.getY());
            yaml.set(key + ".z", location.getZ());
            yaml.set(key + ".yaw", location.getYaw());
            yaml.set(key + ".pitch", location.getPitch());
        }
        Set<String> savedNames = new HashSet<>();
        for (PlacedHologram hologram : holograms) {
            savedNames.add(hologram.name().toLowerCase(java.util.Locale.ROOT));
        }
        for (Map.Entry<String, ConfigurationSection> entry : unparsed.entrySet()) {
            // A hologram since created under the same name replaces the skipped one.
            if (savedNames.contains(entry.getKey().toLowerCase(java.util.Locale.ROOT))) continue;
            String key = "holograms." + entry.getKey();
            ConfigurationSection raw = entry.getValue();
            for (String path : raw.getKeys(true)) {
                if (!raw.isConfigurationSection(path)) {
                    yaml.set(key + "." + path, raw.get(path));
                }
            }
        }
        try {
            File parent = file.getParentFile();
            if (parent != null) parent.mkdirs();
            yaml.save(file);
        } catch (IOException e) {
            throw new IllegalStateException("Could not save holograms.yml", e);
        }
    }
}
