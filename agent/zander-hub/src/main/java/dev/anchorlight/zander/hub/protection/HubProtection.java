package dev.anchorlight.zander.hub.protection;

import org.bukkit.entity.EntityType;
import dev.anchorlight.zander.hub.ZanderHubMain;
import org.bukkit.GameMode;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.block.*;
import org.bukkit.event.entity.*;
import org.bukkit.event.inventory.InventoryClickEvent;
import org.bukkit.event.inventory.InventoryDragEvent;
import org.bukkit.event.player.*;
import org.bukkit.event.weather.WeatherChangeEvent;

public class HubProtection implements Listener {

    // Same node HubInteractionProtection uses for the build bypass.
    static final String BUILD_PERMISSION = "zander.hub.build";

    ZanderHubMain plugin;

    public HubProtection(ZanderHubMain plugin) {
        this.plugin = plugin;
    }

    // Stop Users from changing/modifying Armour Stands
    @EventHandler
    public void pasme(PlayerArmorStandManipulateEvent pasme) {
        pasme.setCancelled(true);
    }

    // Stop Users from dropping items.
    @EventHandler
    public void pcwe(PlayerDropItemEvent pdie) {
        pdie.setCancelled(true);
    }

    // Stop Users from modifying their inventories (builders are exempt).
    // InventoryInteractEvent has no HandlerList of its own, so a handler for it
    // never fires; its concrete subclasses have to be listened to instead.
    // LOW so this runs before the menu handlers (HubCompassItem, StoneLib
    // MenuListener). They do not use ignoreCancelled, so their click callbacks
    // still run, and they cancel their own GUIs anyway.
    @EventHandler(priority = EventPriority.LOW)
    public void inventoryClick(InventoryClickEvent event) {
        if (event.getWhoClicked().hasPermission(BUILD_PERMISSION)) return;
        event.setCancelled(true);
    }

    @EventHandler(priority = EventPriority.LOW)
    public void inventoryDrag(InventoryDragEvent event) {
        if (event.getWhoClicked().hasPermission(BUILD_PERMISSION)) return;
        event.setCancelled(true);
    }

    // When a user joins, sets their Gamemode to Adventure.
    // LOWEST so it runs before HubPlayerJoin (LOW) grants flight: changing
    // gamemode resets allowFlight, so doing it afterwards took fly away.
    @EventHandler(priority = EventPriority.LOWEST)
    public void GamemodeAd(PlayerJoinEvent event) {
        event.getPlayer().setGameMode(GameMode.ADVENTURE);
    }

    // Block natural weather changes. Changes made by a plugin (SeasonalSnow's
    // December rain, or an admin command routed through a plugin) are let
    // through: on Paper, World.setStorm fires this event and does nothing if
    // it is cancelled, so cancelling everything stops the seasonal snow.
    @EventHandler
    public void noWeather(final WeatherChangeEvent event) {
        if (allowWeatherChange(event.getCause())) return;
        event.setCancelled(true);
    }

    static boolean allowWeatherChange(WeatherChangeEvent.Cause cause) {
        return cause == WeatherChangeEvent.Cause.PLUGIN || cause == WeatherChangeEvent.Cause.COMMAND;
    }

    // Cancel out users from taking damage
    @EventHandler(priority = EventPriority.HIGH)
    public void noDamage(final EntityDamageEvent event) {
        event.setCancelled(true);
    }

    // Cancel out users taking damage from others
    @EventHandler(priority = EventPriority.HIGH)
    public void noDamage(final EntityDamageByEntityEvent event) {
        event.setCancelled(true);
    }

    // Stop Chickens from laying eggs
    @EventHandler(priority = EventPriority.HIGH)
    public void noMobDrop(final EntityDropItemEvent event) {
        event.setCancelled(true);
    }

    // Cancel blocks from burning
    @EventHandler(priority = EventPriority.HIGH)
    public void noFire(final BlockBurnEvent event) {
        event.setCancelled(true);
    }

    // Cancel blocks from spreading
    @EventHandler(priority = EventPriority.HIGH)
    public void noSpread(final BlockSpreadEvent event) {
        event.setCancelled(true);
    }

    // Block liquid from flowing
    @EventHandler(priority = EventPriority.HIGH)
    public void noMelt(final BlockFromToEvent event) {
        event.setCancelled(true);
    }

    // Stop blocks from melting and disappearing
    @EventHandler(priority = EventPriority.HIGH)
    public void noFade(final BlockFadeEvent event) {
        event.setCancelled(true);
    }

    // Stops blocks forming or spreading
    @EventHandler(priority = EventPriority.HIGH)
    public void noForm(final BlockFormEvent event) {
        event.setCancelled(true);
    }

    // Blocks leaves from decaying
    @EventHandler(priority = EventPriority.HIGH)
    public void noBucket(final LeavesDecayEvent event) {
        event.setCancelled(true);
    }

    // Blocks buckets from being used
    @EventHandler(priority = EventPriority.HIGH)
    public void noBucket(final PlayerBucketEmptyEvent event) {
        event.setCancelled(true);
    }

    // Blocks buckets from being filled
    @EventHandler(priority = EventPriority.HIGH)
    public void noBucket(final PlayerBucketFillEvent event) {
        event.setCancelled(true);
    }

    // Block user from interacting with entitys
    @EventHandler(priority = EventPriority.HIGH)
    public void interactEntity(PlayerInteractEntityEvent event) {
        event.setCancelled(true);
    }

    // Block users from picking up items
    @EventHandler(priority = EventPriority.HIGH)
    public void pickupItem(EntityPickupItemEvent event) {
        if (event.getEntity().getType() != EntityType.PLAYER)
            return;

        event.setCancelled(true);
    }

    // Block users from dropping items
    @EventHandler(priority = EventPriority.HIGH)
    public void drop(final PlayerDropItemEvent event) {
        event.setCancelled(true);
    }

    // On players death, clear all items
    @EventHandler(priority = EventPriority.HIGH)
    public void death(final PlayerDeathEvent event) {
        event.getDrops().clear();
    }

    // Hide all death messages
    @EventHandler(priority = EventPriority.HIGH)
    public void HideDeathMessage(PlayerDeathEvent event) {
        event.deathMessage(null);
    }

    // If user looses hunger, instantly reset hunger
    @EventHandler(priority = EventPriority.HIGH)
    public void losinghunger(FoodLevelChangeEvent event) {
        event.setCancelled(true);
    }

}
