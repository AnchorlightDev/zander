package dev.anchorlight.zander.velocity.commands;

import com.jayway.jsonpath.JsonPath;
import com.velocitypowered.api.command.CommandSource;
import com.velocitypowered.api.command.SimpleCommand;
import com.velocitypowered.api.proxy.Player;
import dev.dejvokep.boostedyaml.route.Route;
import dev.anchorlight.stonelib.http.Request;
import dev.anchorlight.stonelib.http.Response;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import dev.anchorlight.zander.velocity.ZanderVelocityMain;
import dev.anchorlight.zander.velocity.model.Report;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;
import java.util.regex.Pattern;

import static dev.anchorlight.zander.velocity.ZanderVelocityMain.proxy;

public class report implements SimpleCommand {
    /** Java Edition usernames: 3 to 16 letters, digits or underscores (the API checks the same). */
    static final Pattern MINECRAFT_USERNAME = Pattern.compile("^[A-Za-z0-9_]{3,16}$");
    static final long COOLDOWN_MILLIS = 30_000L;
    private static final long REQUEST_TIMEOUT_SECONDS = 10;
    private static final Map<UUID, Long> lastReportAt = new ConcurrentHashMap<>();

    static boolean isValidUsername(String name) {
        return name != null && MINECRAFT_USERNAME.matcher(name).matches();
    }

    /** Milliseconds left on the cooldown, or 0 when the player may report again. */
    static long cooldownRemaining(Long lastAt, long now) {
        if (lastAt == null) return 0;
        return Math.max(0, COOLDOWN_MILLIS - (now - lastAt));
    }

    @Override
    public void execute(Invocation invocation) {
        CommandSource source = invocation.source();
        String[] args = invocation.arguments();
        String BaseAPIURL = ZanderVelocityMain.getConfig().getString(Route.from("BaseAPIURL"));
        String APIKey = ZanderVelocityMain.getConfig().getString(Route.from("APIKey"));

        if (source instanceof Player) {
            Player player = (Player) source;

            if (args.length < 2) {
                player.sendMessage(Component.text("Usage: /report <username> <reason>").color(NamedTextColor.RED));
                return;
            }

            String reportedUsername = args[0];

            if (!isValidUsername(reportedUsername)) {
                player.sendMessage(Component.text("\"" + (reportedUsername.length() > 32 ? reportedUsername.substring(0, 32) : reportedUsername)
                        + "\" is not a valid Minecraft username.").color(NamedTextColor.RED));
                return;
            }

            // Use the online player's exact name when they are here; the API
            // also checks the name against players who have joined.
            reportedUsername = proxy.getPlayer(reportedUsername).map(Player::getUsername).orElse(reportedUsername);

            // Check if the player is trying to report themselves
            if (reportedUsername.equalsIgnoreCase(player.getUsername())) {
                player.sendMessage(Component.text("You cannot report yourself.").color(NamedTextColor.RED));
                return;
            }

            StringBuilder reasonBuilder = new StringBuilder();
            for (int i = 1; i < args.length; i++) {
                reasonBuilder.append(args[i]).append(" ");
            }
            String reason = reasonBuilder.toString().trim();

            long now = System.currentTimeMillis();
            long wait = cooldownRemaining(lastReportAt.get(player.getUniqueId()), now);
            if (wait > 0) {
                player.sendMessage(Component.text("Please wait " + ((wait + 999) / 1000)
                        + " seconds before sending another report.").color(NamedTextColor.RED));
                return;
            }
            lastReportAt.put(player.getUniqueId(), now);

            String target = reportedUsername;
            // Off the command thread: Velocity runs player commands on its
            // event executor, and the API call can take seconds.
            proxy.getScheduler().buildTask(ZanderVelocityMain.getInstance(),
                    () -> submit(player, target, reason, BaseAPIURL, APIKey)).schedule();
        } else {
            source.sendMessage(Component.text("Only players can use this command.").color(NamedTextColor.RED));
        }
    }

    private void submit(Player player, String reportedUsername, String reason, String BaseAPIURL, String APIKey) {
        {
            try {
                // Build the report object
                Report report = Report.builder()
                        .reportPlatform("INGAME")
                        .reportedUser(reportedUsername)
                        .reporterUser(player.getUsername())
                        .reportReason(reason)
                        .build();

                // Create and send the request
                Request reportReq = Request.builder()
                        .setURL(BaseAPIURL + "/report/create")
                        .setMethod(Request.Method.POST)
                        .addHeader("x-access-token", APIKey)
                        .setRequestBody(report.toString())
                        .build();

                // Get the response from the API (a 400 carries the reason, e.g. unknown player)
                Response reportRes = reportReq.executeAsync().get(REQUEST_TIMEOUT_SECONDS, TimeUnit.SECONDS);
                int status = reportRes.getStatusCode();
                // 2xx is a result and 400 is a rejection with a reason for the
                // player (unknown player, self-report). Anything else (401/403
                // key problems, 5xx) is not the player's to read.
                if (!(status >= 200 && status < 300) && status != 400) {
                    throw new IllegalStateException("Report API returned HTTP " + status);
                }
                String json = reportRes.getBody();
                Boolean success = JsonPath.read(json, "$.success");
                String message = JsonPath.read(json, "$.message");

                if (Boolean.TRUE.equals(success)) {
                    player.sendMessage(Component.text(message).color(NamedTextColor.GREEN));

                    // Send report information to all staff with the permission zander.report.notify
                    for (Player onlinePlayer : proxy.getAllPlayers()) {
                        if (onlinePlayer.hasPermission("zander.report.notify")) {
                            onlinePlayer.sendMessage(Component.text("Report submitted by " + player.getUsername()
                                            + " against " + reportedUsername + ": " + reason)
                                    .color(NamedTextColor.YELLOW));
                        }
                    }
                } else {
                    // Rejected (for example a misspelt name): nothing was filed,
                    // so let them correct it straight away.
                    lastReportAt.remove(player.getUniqueId());
                    player.sendMessage(Component.text(message).color(NamedTextColor.RED));
                }
            } catch (Exception e) {
                // Let them try again straight away; nothing was filed.
                lastReportAt.remove(player.getUniqueId());
                player.sendMessage(Component.text("An error has occurred. Is the API down?").color(NamedTextColor.RED));
                ZanderVelocityMain.getLogger().error("Error submitting report for player {}", player.getUsername(), e);
            }
        }
    }

    // Tab-completion method
    @Override
    public List<String> suggest(Invocation invocation) {
        CommandSource source = invocation.source();
        String[] args = invocation.arguments();
        List<String> completions = new ArrayList<>();

        if (args.length == 1 && source instanceof Player) {
            // Autocomplete the username (first argument)
            for (Player player : proxy.getAllPlayers()) {
                if (player.getUsername().toLowerCase().startsWith(args[0].toLowerCase())) {
                    completions.add(player.getUsername());
                }
            }
        }

        return completions;
    }
}