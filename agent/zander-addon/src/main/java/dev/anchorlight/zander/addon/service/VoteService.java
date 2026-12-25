package dev.anchorlight.zander.addon.service;

import com.google.gson.JsonObject;
import dev.anchorlight.stonelib.http.RetryQueue;
import dev.anchorlight.zander.addon.ZanderAddonMain;
import org.bukkit.event.Event;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;

/**
 * Passes server list votes from a vote receiver plugin (NuVotifier or another
 * Votifier fork) to the website, which decides the rewards. The rewards come
 * back through the Bridge Processor.
 */
public class VoteService implements Listener {

    // Read by name, so no Votifier fork is needed to build or run this plugin.
    private static final String VOTE_EVENT = "com.vexsoftware.votifier.model.VotifierEvent";
    private static final int MAX_PER_CYCLE = 50;
    private static final long SEND_INTERVAL_TICKS = 40L;

    private final ZanderAddonMain plugin;
    private final HttpClient httpClient = HttpClient.newBuilder()
            .connectTimeout(Duration.ofSeconds(5))
            .build();
    // Votes the website has not accepted yet, so an outage does not lose them.
    private final RetryQueue<JsonObject> votes;
    private volatile long pausedUntil = 0L;

    public VoteService(ZanderAddonMain plugin) {
        this.plugin = plugin;
        this.votes = new RetryQueue<>(5000, plugin.getLogger());
    }

    /** Start listening. Does nothing when no vote receiver is installed. */
    public void start() {
        Class<? extends Event> voteEvent;
        try {
            voteEvent = Class.forName(VOTE_EVENT).asSubclass(Event.class);
        } catch (ClassNotFoundException e) {
            return;
        }

        plugin.getServer().getPluginManager().registerEvent(voteEvent, this, EventPriority.MONITOR, (listener, event) -> {
            try {
                votes.offer(readVote(event, System.currentTimeMillis()));
            } catch (ReflectiveOperationException e) {
                plugin.getLogger().warning("[Votes] Could not read a vote: " + e);
            }
        }, plugin);
        plugin.getServer().getScheduler().runTaskTimerAsynchronously(plugin, this::send, SEND_INTERVAL_TICKS, SEND_INTERVAL_TICKS);
        plugin.getLogger().info("Passing server list votes to the website.");
    }

    /** Last try for waiting votes when the server stops. */
    public void stop() {
        send();
        if (!votes.isEmpty()) {
            plugin.getLogger().warning("[Votes] " + votes.size() + " vote(s) could not be sent to the website.");
        }
    }

    /** The website's request body for a VotifierEvent. */
    static JsonObject readVote(Object event, long receivedAt) throws ReflectiveOperationException {
        Object vote = event.getClass().getMethod("getVote").invoke(event);
        JsonObject body = new JsonObject();
        body.addProperty("username", text(vote, "getUsername"));
        body.addProperty("serviceName", text(vote, "getServiceName"));
        body.addProperty("timestamp", text(vote, "getTimeStamp"));
        body.addProperty("receivedAt", receivedAt);
        return body;
    }

    private static String text(Object vote, String getter) throws ReflectiveOperationException {
        return String.valueOf(vote.getClass().getMethod(getter).invoke(vote));
    }

    private synchronized void send() {
        if (System.currentTimeMillis() < pausedUntil) return;
        List<JsonObject> batch = votes.drain(MAX_PER_CYCLE);
        for (int i = 0; i < batch.size(); i++) {
            if (!post(batch.get(i))) {
                // Keep this one and the rest, in order, for later.
                votes.requeueFront(new ArrayList<>(batch.subList(i, batch.size())));
                return;
            }
        }
    }

    /** @return false when it should be sent again later */
    private boolean post(JsonObject vote) {
        try {
            HttpRequest request = HttpRequest.newBuilder()
                    .uri(URI.create(ApiUrl.base(plugin) + "/api/votes"))
                    .timeout(Duration.ofSeconds(10))
                    .header("Content-Type", "application/json")
                    .header("x-access-token", plugin.getConfig().getString("api-key", ""))
                    .POST(HttpRequest.BodyPublishers.ofString(vote.toString()))
                    .build();
            HttpResponse<String> response = httpClient.send(request, HttpResponse.BodyHandlers.ofString());
            int status = response.statusCode();
            if (status >= 200 && status < 300) return true;

            plugin.getLogger().warning("[Votes] The website answered HTTP " + status);
            if (!BridgeService.shouldRetryReport(status)) return true;
            pausedUntil = System.currentTimeMillis()
                    + RetryAfter.millis(response.headers().firstValue("retry-after").orElse(null));
            return false;
        } catch (Exception e) {
            plugin.getLogger().warning("[Votes] Could not reach the website, will retry: " + e.getMessage());
            pausedUntil = System.currentTimeMillis() + RetryAfter.DEFAULT_MILLIS;
            return false;
        }
    }
}
