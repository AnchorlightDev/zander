package dev.anchorlight.zander.velocity.events;

import com.jayway.jsonpath.JsonPath;
import com.velocitypowered.api.event.Subscribe;
import com.velocitypowered.api.event.player.PlayerChatEvent;
import com.velocitypowered.api.proxy.Player;
import dev.dejvokep.boostedyaml.route.Route;
import dev.anchorlight.stonelib.http.Request;
import dev.anchorlight.stonelib.http.Response;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.TextComponent;
import net.kyori.adventure.text.event.HoverEvent;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.text.minimessage.MiniMessage;
import net.kyori.adventure.text.serializer.legacy.LegacyComponentSerializer;
import dev.anchorlight.zander.velocity.ZanderVelocityMain;
import dev.anchorlight.zander.velocity.model.Filter;
import dev.anchorlight.zander.velocity.model.discord.DiscordChat;
import dev.anchorlight.zander.velocity.util.messaging.PrivateMessageService;

import net.luckperms.api.LuckPermsProvider;
import net.luckperms.api.model.user.User;
import net.luckperms.api.cacheddata.CachedMetaData;
import net.luckperms.api.platform.PlayerAdapter;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.TimeUnit;

public class UserChatEvent {

    private final MiniMessage miniMessage = MiniMessage.miniMessage();

    /**
     * Priority for our chat listener. Must stay strictly above
     * {@link Short#MIN_VALUE}, because SignedVelocity registers its proxy
     * chat listener at {@code Short.MIN_VALUE}; sharing that value leaves the
     * order between the two undefined.
     */
    private static final short CHAT_PRIORITY = -32000;

    /** Longest the chat filter call may hold a message before it is rejected. */
    private static final long FILTER_TIMEOUT_SECONDS = 4;

    /** Only a 2xx response carries a filter verdict; anything else is an API or key problem. */
    static boolean isFilterVerdict(int status) {
        return status >= 200 && status < 300;
    }

    /**
     * Whether a public chat line from {@code sender} goes to {@code target}.
     * The sender always sees their own line, even if they somehow ignore themselves.
     */
    static boolean shouldDeliver(PrivateMessageService messageService, UUID sender, UUID target) {
        if (sender.equals(target) || messageService == null) {
            return true;
        }
        return !messageService.isIgnoring(target, sender);
    }

    // NOTE: PlayerChatEvent.setResult is deprecated: on 1.19.1+ a denied
    // result kicks the player instead of dropping the message, unless
    // SignedVelocity is present. This plugin declares SignedVelocity as a
    // dependency for exactly that reason, so the denials below are
    // deliberate. If SignedVelocity is ever removed from the proxy, every
    // filtered message becomes a kick.
    @SuppressWarnings("deprecation")
    // Run late so mute/moderation plugins at default priority can deny the
    // message before we broadcast it ourselves, but strictly before
    // SignedVelocity (which listens at Short.MIN_VALUE) so it sees our denial
    // and cancels the signed message on the backend. Sharing Short.MIN_VALUE
    // with SignedVelocity leaves the order between us undefined; when it runs
    // first it forwards the signed message before we deny, so signed-chat
    // players see their message twice.
    @Subscribe(priority = CHAT_PRIORITY)
    public void onPlayerChat(PlayerChatEvent event) {
        // Another listener (FreezeChatListener, a mute plugin) already blocked
        // this message; broadcasting it ourselves would bypass that.
        if (!event.getResult().isAllowed()) return;

        Player player = event.getPlayer();

        // No backend connection (mid server switch, or just kicked from one):
        // leave the message alone. Denying it here makes SignedVelocity try to
        // send a cancel to a backend that is not there; it throws "Not
        // connected to server!", the deny is never cleared, and Velocity kicks
        // the player with "illegal protocol state". Velocity drops a chat
        // message with no server to forward to anyway.
        if (player.getCurrentServer().isEmpty()) return;
        String rawMessage = event.getMessage();
        Component originalMessage = Component.text(rawMessage);
        String BaseAPIURL = ZanderVelocityMain.getConfig().getString(Route.from("BaseAPIURL"));
        String APIKey = ZanderVelocityMain.getConfig().getString(Route.from("APIKey"));

        // Filter out commands.
        if (rawMessage.startsWith("/")) return;

        // Pass numeric-only messages through without processing (e.g. QuickShop quantity input)
        if (rawMessage.matches("^[0-9]+$")) return;

        // Check chat for blocked content
        try {
            Filter phrase = Filter.builder()
                    .content(rawMessage)
                    .username(player.getUsername())
                    .build();

            Request phraseReq = Request.builder()
                    .setURL(BaseAPIURL + "/filter")
                    .setMethod(Request.Method.POST)
                    .addHeader("x-access-token", APIKey)
                    .setRequestBody(phrase.toString())
                    .build();

            // Bounded wait: StoneLib only sets a connect timeout, so a web app
            // that accepts the connection and then stalls would hold this
            // player's chat (and an event thread) indefinitely. On timeout the
            // catch below rejects the message with the "filter unreachable" note.
            Response phraseRes = phraseReq.executeAsync().get(FILTER_TIMEOUT_SECONDS, TimeUnit.SECONDS);
            int status = phraseRes.getStatusCode();
            // A 401/403 body is also {success:false, message}; without this
            // check a revoked key or missing filter scope showed every player
            // the auth error in red as if the filter had caught their message.
            // Treat any non-2xx as "filter unreachable" instead (catch below).
            if (!isFilterVerdict(status)) {
                throw new IllegalStateException("Chat filter returned HTTP " + status
                        + (status == 401 || status == 403
                                ? "; check the proxy APIKey and that it has the filter scope (/dashboard/apikeys)"
                                : ""));
            }
            String phraseJson = phraseRes.getBody();

            Boolean success = JsonPath.parse(phraseJson).read("$.success");
            String phraseCaughtMessage = JsonPath.read(phraseJson, "$.message");

            if (!success) {
                Component builder = Component.text(phraseCaughtMessage).color(NamedTextColor.RED);
                player.sendMessage(builder);
                event.setResult(PlayerChatEvent.ChatResult.denied());
                return;
            }
        } catch (Exception e) {
            Component builder = Component.text("The chat filter could not be reached at this time, there maybe an issue with the API.").color(NamedTextColor.YELLOW);
            player.sendMessage(builder);
            event.setResult(PlayerChatEvent.ChatResult.denied());
            ZanderVelocityMain.getLogger().error("Chat filter error for player {}", player.getUsername(), e);
            return;
        }

        // The filter approved the message: deliver it in-game first, then
        // relay to Discord off the event thread so a slow or failing relay
        // can neither delay nor drop the chat line.
        String serverName = player.getCurrentServer()
                .map(serverConnection -> serverConnection.getServer().getServerInfo().getName())
                .orElse("unknown");
        Component formattedMessage = formatChatMessage(player, originalMessage);
        // Honour /ignore: the same lookup /msg and /r use (target ignoring sender).
        PrivateMessageService messageService = ZanderVelocityMain.getPrivateMessageService();
        player.getCurrentServer()
                .map(serverConnection -> serverConnection.getServer())
                .ifPresentOrElse(
                        server -> server.getPlayersConnected().forEach(target -> {
                            if (shouldDeliver(messageService, player.getUniqueId(), target.getUniqueId())) {
                                target.sendMessage(formattedMessage);
                            }
                        }),
                        () -> player.sendMessage(formattedMessage)
                );
        event.setResult(PlayerChatEvent.ChatResult.denied());

        ZanderVelocityMain.getProxy().getScheduler().buildTask(ZanderVelocityMain.getInstance(), () -> {
            try {
                DiscordChat chat = DiscordChat.builder()
                        .username(player.getUsername())
                        .server(serverName)
                        .content(rawMessage)
                        .build();

                Request discordChatReq = Request.builder()
                        .setURL(BaseAPIURL + "/discord/chat")
                        .setMethod(Request.Method.POST)
                        .addHeader("x-access-token", String.valueOf(APIKey))
                        .setRequestBody(chat.toString())
                        .build();

                discordChatReq.execute();
            } catch (Exception e) {
                ZanderVelocityMain.getLogger().warn("Discord chat relay failed for player {}: {}", player.getUsername(), e.getMessage());
            }
        }).schedule();
    }

    private Component formatChatMessage(Player player, Component originalMessage) {
        LuckPermsMeta metaData = resolveLuckPermsMeta(player).orElse(null);
        String prefix = metaData != null ? metaData.prefix : null;

        TextComponent.Builder builder = Component.text();
        if (prefix != null && !prefix.isBlank()) {
            builder.append(buildRankPrefix(metaData)).append(Component.space());
        }

        return builder
                .append(Component.text(player.getUsername()))
                .append(Component.text(": "))
                .append(originalMessage)
                .build();
    }

    private Component buildRankPrefix(LuckPermsMeta metaData) {
        String prefix = metaData != null ? metaData.prefix : null;
        String rankNameMeta = getMetaValue(metaData, "displayname");
        String rankDescriptionMeta = getMetaValue(metaData, "rank_description");

        String rankName = (rankNameMeta != null && !rankNameMeta.isBlank())
                ? rankNameMeta
                : (prefix != null && !prefix.isBlank() ? prefix : "Member");
        String rankDescription = (rankDescriptionMeta != null && !rankDescriptionMeta.isBlank())
                ? rankDescriptionMeta
                : "No description set for this rank.";

        rankName = stripLegacy(rankName);
        rankDescription = stripLegacy(rankDescription);

        Component prefixComponent = buildPrefixComponent(prefix, rankName);
        Component hoverText = Component.text()
                .append(prefixComponent)
                .append(Component.space())
                .append(Component.text(rankName).color(NamedTextColor.GOLD))
                .append(Component.newline())
                .append(Component.text(rankDescription).color(NamedTextColor.GRAY))
                .build();

        return prefixComponent.hoverEvent(HoverEvent.showText(hoverText));
    }

    private String getMetaValue(LuckPermsMeta metaData, String baseKey) {
        if (metaData == null) {
            return null;
        }
        String scopedKey = null;
        if (metaData.primaryGroup != null && !metaData.primaryGroup.isBlank()) {
            scopedKey = baseKey + "." + metaData.primaryGroup;
        }
        if (scopedKey != null) {
            String scopedValue = metaData.metaValues.get(scopedKey);
            if (scopedValue != null && !scopedValue.isBlank()) {
                return scopedValue;
            }
        }
        String directValue = metaData.metaValues.get(baseKey);
        if (directValue != null && !directValue.isBlank()) {
            return directValue;
        }
        return null;
    }

    private Component buildPrefixComponent(String prefix, String rankName) {
        if (prefix != null && !prefix.isBlank()) {
            return LegacyComponentSerializer.legacyAmpersand().deserialize(prefix);
        }

        String miniMessagePrefix = "<dark_gray>[</dark_gray><yellow>"
                + escapeMiniMessageContent(rankName)
                + "</yellow><dark_gray>]</dark_gray>";
        return miniMessage.deserialize(miniMessagePrefix);
    }

    private String escapeMiniMessageContent(String input) {
        return input.replace("<", "\\<").replace(">", "\\>");
    }

    private String stripLegacy(String input) {
        return input.replaceAll("§.", "").replaceAll("&.", "");
    }

    private Optional<LuckPermsMeta> resolveLuckPermsMeta(Player player) {
        try {
            PlayerAdapter<Player> adapter = LuckPermsProvider.get().getPlayerAdapter(Player.class);
            User user = adapter.getUser(player);
            CachedMetaData metaData = adapter.getMetaData(player);

            String prefix = metaData.getPrefix();
            String primaryGroup = user != null ? user.getPrimaryGroup() : null;
            Map<String, String> flatMeta = flattenMeta(metaData.getMeta());

            return Optional.of(new LuckPermsMeta(prefix, primaryGroup, flatMeta));
        } catch (IllegalStateException ignored) {
            // LuckPerms not installed on this proxy
            return Optional.empty();
        } catch (Exception e) {
            ZanderVelocityMain.getLogger().warn("Failed to resolve LuckPerms meta for {}: {}", player.getUsername(), e.getMessage());
            return Optional.empty();
        }
    }

    private Map<String, String> flattenMeta(Map<String, List<String>> metaMap) {
        Map<String, String> flattened = new java.util.HashMap<>();
        for (Map.Entry<String, List<String>> entry : metaMap.entrySet()) {
            List<String> values = entry.getValue();
            if (values == null) continue;
            for (String value : values) {
                if (value != null && !value.isBlank()) {
                    flattened.put(entry.getKey(), value);
                    break;
                }
            }
        }
        return flattened;
    }

    private static class LuckPermsMeta {
        private final String prefix;
        private final String primaryGroup;
        private final Map<String, String> metaValues;

        private LuckPermsMeta(String prefix, String primaryGroup, Map<String, String> metaValues) {
            this.prefix = prefix;
            this.primaryGroup = primaryGroup;
            this.metaValues = metaValues;
        }
    }
}
