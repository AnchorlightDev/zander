package dev.anchorlight.zander.velocity.util;

public class ChatFreezeManager {
    // Written by the /freezechat command thread, read on chat event threads.
    private static volatile boolean chatFrozen = false;

    public static boolean isChatFrozen() {
        return chatFrozen;
    }

    public static void setChatFrozen(boolean frozen) {
        chatFrozen = frozen;
    }
}
