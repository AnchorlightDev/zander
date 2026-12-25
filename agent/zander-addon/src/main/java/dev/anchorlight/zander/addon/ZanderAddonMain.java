package dev.anchorlight.zander.addon;

import lombok.Getter;
import org.bukkit.plugin.java.JavaPlugin;
import dev.anchorlight.zander.addon.commands.FreezeCommand;
import dev.anchorlight.zander.addon.commands.PolicyCommand;
import dev.anchorlight.zander.addon.commands.SocialCommand;
import dev.anchorlight.zander.addon.events.FreezeEvents;
import dev.anchorlight.zander.addon.events.PlayerEvents;
import dev.anchorlight.zander.addon.events.StoreCommandEvents;
import dev.anchorlight.zander.addon.gui.PolicyGUI;
import dev.anchorlight.zander.addon.gui.SocialGUI;
import dev.anchorlight.zander.addon.hologram.HologramManager;
import dev.anchorlight.zander.addon.service.BridgeService;
import dev.anchorlight.zander.addon.service.FreezeService;
import dev.anchorlight.zander.addon.service.PolicyService;
import dev.anchorlight.zander.addon.service.StoreCommandService;
import dev.anchorlight.zander.addon.service.VoteService;

public class ZanderAddonMain extends JavaPlugin {
    @Getter
    private static ZanderAddonMain instance;
    @Getter
    private PolicyService policyService;
    @Getter
    private FreezeService freezeService;
    @Getter
    private StoreCommandService storeCommandService;
    @Getter
    private BridgeService bridgeService;
    private HologramManager hologramManager;
    private VoteService voteService;

    @Override
    public void onEnable() {
        instance = this;

        saveDefaultConfig();

        this.policyService = new PolicyService(this);
        this.freezeService = new FreezeService();
        this.storeCommandService = new StoreCommandService(this);
        this.bridgeService = new BridgeService(this);
        this.hologramManager = new HologramManager(this);

        PolicyGUI policyGUI = new PolicyGUI();
        SocialGUI socialGUI = new SocialGUI(this);
        getServer().getPluginManager().registerEvents(policyGUI, this);
        getServer().getPluginManager().registerEvents(socialGUI, this);
        getServer().getPluginManager().registerEvents(new PlayerEvents(this, policyGUI, socialGUI), this);
        getServer().getPluginManager().registerEvents(new FreezeEvents(freezeService), this);
        getServer().getPluginManager().registerEvents(hologramManager, this);
        hologramManager.start();

        // Defaults OFF: the web app has no /api/command-bridge/* endpoints, so
        // enabling this only floods the server logs with 404s. Reward/webstore
        // commands are delivered via the Bridge Processor (executorTasks) instead.
        if (getConfig().getBoolean("command-bridge.enabled", false)) {
            storeCommandService.start();
            getServer().getPluginManager().registerEvents(new StoreCommandEvents(storeCommandService), this);
            getLogger().info("Command bridge enabled for server: " + getConfig().getString("server-name", "survival"));
        }

        if (getConfig().getBoolean("bridge.enabled", true)) {
            bridgeService.start();
            getLogger().info("Bridge processor enabled for server: " + getConfig().getString("server-name", "survival"));
        }

        if (getConfig().getBoolean("votes.enabled", true)) {
            voteService = new VoteService(this);
            voteService.start();
        }

        getCommand("policy").setExecutor(new PolicyCommand(this, policyService));
        getCommand("social").setExecutor(new SocialCommand(socialGUI));
        getCommand("freeze").setExecutor(new FreezeCommand(freezeService));
        getCommand("hologram").setExecutor(hologramManager);
        getCommand("hologram").setTabCompleter(hologramManager);

        getLogger().info("Zander Addon has been enabled.");
    }

    @Override
    public void onDisable() {
        if (hologramManager != null) hologramManager.stop();
        if (voteService != null) voteService.stop();
        getLogger().info("Zander Addon has been disabled.");
    }
}
