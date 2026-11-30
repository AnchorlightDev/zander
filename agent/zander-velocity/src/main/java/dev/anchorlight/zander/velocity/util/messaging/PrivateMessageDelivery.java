package dev.anchorlight.zander.velocity.util.messaging;

import com.velocitypowered.api.proxy.Player;
import dev.anchorlight.zander.velocity.ZanderVelocityMain;
import dev.anchorlight.zander.velocity.util.ChatFilterClient;
import dev.anchorlight.zander.velocity.util.ChatFreezeManager;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;

/**
 * Sends a private message (/msg, /r) under the same rules as public chat:
 * blocked while chat is frozen (unless the sender has the freeze bypass), and
 * checked by the chat filter before delivery. Shared so the two commands
 * cannot drift apart.
 */
public final class PrivateMessageDelivery {

    /** Same node FreezeChatListener uses to let staff talk during a freeze. */
    public static final String FREEZE_BYPASS_PERMISSION = "zander.moderation.chat.freeze";

    private PrivateMessageDelivery() {
    }

    /** Whether a chat freeze stops this sender. */
    static boolean blockedByFreeze(boolean chatFrozen, boolean senderBypasses) {
        return chatFrozen && !senderBypasses;
    }

    /**
     * Checks freeze and filter, then delivers. The filter call can take a few
     * seconds, so it runs on a scheduler task instead of the command thread.
     */
    public static void send(Player sender, Player target, String message, PrivateMessageService messageService) {
        if (blockedByFreeze(ChatFreezeManager.isChatFrozen(), sender.hasPermission(FREEZE_BYPASS_PERMISSION))) {
            sender.sendMessage(Component.text("Chat is currently frozen by staff.").color(NamedTextColor.RED));
            return;
        }

        ZanderVelocityMain.getProxy().getScheduler().buildTask(ZanderVelocityMain.getInstance(), () -> {
            ChatFilterClient.Verdict verdict = ChatFilterClient.check(sender.getUsername(), message);
            switch (verdict.outcome()) {
                case BLOCKED -> {
                    sender.sendMessage(Component.text(verdict.message()).color(NamedTextColor.RED));
                    return;
                }
                case UNREACHABLE -> {
                    sender.sendMessage(Component.text(ChatFilterClient.UNREACHABLE_MESSAGE).color(NamedTextColor.YELLOW));
                    ZanderVelocityMain.getLogger().error("Chat filter error for private message from {}",
                            sender.getUsername(), verdict.error());
                    return;
                }
                case ALLOWED -> {
                    // deliver below
                }
            }

            // The target may have left while the filter was checking.
            if (!target.isActive()) {
                sender.sendMessage(Component.text("That player is offline or not found.").color(NamedTextColor.RED));
                return;
            }

            Component senderMessage = Component.text("To ").color(NamedTextColor.GRAY)
                    .append(MessageDisplayNameResolver.resolve(target))
                    .append(Component.text(": ").color(NamedTextColor.GRAY))
                    .append(Component.text(message).color(NamedTextColor.WHITE));
            Component targetMessage = Component.text("From ").color(NamedTextColor.GRAY)
                    .append(MessageDisplayNameResolver.resolve(sender))
                    .append(Component.text(": ").color(NamedTextColor.GRAY))
                    .append(Component.text(message).color(NamedTextColor.WHITE));

            sender.sendMessage(senderMessage);
            target.sendMessage(targetMessage);

            messageService.updateNameCache(sender.getUniqueId(), sender.getUsername());
            messageService.updateNameCache(target.getUniqueId(), target.getUsername());
            messageService.setLastConversation(sender.getUniqueId(), target.getUniqueId());
        }).schedule();
    }
}
