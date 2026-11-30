package dev.anchorlight.zander.hub.portal;

import org.bukkit.NamespacedKey;
import org.bukkit.Registry;
import org.bukkit.Sound;

import java.util.Locale;
import java.util.regex.Pattern;

/**
 * Sound lookup by name.
 *
 * Sound.valueOf(String) is deprecated and marked for removal: Sound is no
 * longer an enum but a registry-backed interface. Resolving through
 * Registry.SOUNDS keeps name-based configuration working without the
 * scheduled-for-deletion API.
 *
 * One syntax check ({@link #isWellFormedName}) is shared by /zportal setsound
 * and by loading portals.yml, so a sound that can be saved can always be
 * loaded again (a mismatch used to drop the whole portal on restart).
 */
public final class PortalSounds {

    /** ENTITY_ENDERMAN_TELEPORT style (any case). */
    private static final Pattern ENUM_STYLE = Pattern.compile("^[A-Za-z0-9_]+$");
    /** minecraft:entity.enderman.teleport style. */
    private static final Pattern NAMESPACED = Pattern.compile("^[a-z0-9_.-]+:[a-z0-9_./-]+$");

    private PortalSounds() {
    }

    /**
     * Whether a name has a shape a sound could have. Purely syntactic, so it
     * works without a running server (the registry only exists on one).
     */
    public static boolean isWellFormedName(String name) {
        if (name == null) return false;
        String trimmed = name.trim();
        if (trimmed.isEmpty()) return false;
        return ENUM_STYLE.matcher(trimmed).matches()
                || NAMESPACED.matcher(trimmed.toLowerCase(Locale.ROOT)).matches();
    }

    /** ENTITY_ENDERMAN_TELEPORT for minecraft:entity.enderman.teleport (path only). */
    static String enumStyleOf(String keyPath) {
        return keyPath.replace('.', '_').toUpperCase(Locale.ROOT);
    }

    /**
     * Resolve a configured sound name, accepting either the enum-style
     * ENTITY_ENDERMAN_TELEPORT that existing configs use or a namespaced
     * minecraft:entity.enderman.teleport key.
     *
     * @return the sound, or null when the name matches nothing
     */
    public static Sound resolve(String name) {
        if (!isWellFormedName(name)) {
            return null;
        }

        String trimmed = name.trim();
        if (trimmed.indexOf(':') >= 0) {
            NamespacedKey key = NamespacedKey.fromString(trimmed.toLowerCase(Locale.ROOT));
            return key == null ? null : Registry.SOUNDS.get(key);
        }

        // Fast path: ENTITY_ENDERMAN_TELEPORT -> entity.enderman.teleport.
        Sound direct = Registry.SOUNDS.get(NamespacedKey.minecraft(trimmed.toLowerCase(Locale.ROOT).replace('_', '.')));
        if (direct != null) return direct;

        // Names whose key path itself has underscores (BLOCK_NOTE_BLOCK_PLING
        // is block.note_block.pling) cannot be rebuilt by swapping every '_';
        // match against each registered sound's enum-style name instead.
        String wanted = trimmed.toUpperCase(Locale.ROOT);
        for (Sound sound : Registry.SOUNDS) {
            NamespacedKey key = Registry.SOUNDS.getKey(sound);
            if (key != null && NamespacedKey.MINECRAFT.equals(key.getNamespace())
                    && enumStyleOf(key.getKey()).equals(wanted)) {
                return sound;
            }
        }
        return null;
    }

    /** The sound's namespaced key, which is what gets saved; null if unregistered. */
    public static String canonicalName(Sound sound) {
        NamespacedKey key = sound == null ? null : Registry.SOUNDS.getKey(sound);
        return key == null ? null : key.toString();
    }

    /** True when the name resolves to a real sound. */
    public static boolean isValid(String name) {
        return resolve(name) != null;
    }
}
