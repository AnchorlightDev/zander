import { UserGetter } from "../../controllers/userController.js";
import {
  clearNotifications,
  getNotificationSettings,
  NOTIFICATION_SETTINGS,
  saveNotificationSettings,
  takePendingInGame,
  viewNotifications,
} from "../../controllers/inGameNotificationController.js";

const BASE = "/api/user/notifications";
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const MAX_PLAYERS = 1000;

/**
 * Notifications in game, called by zander-velocity (API scope `user`).
 *
 *   POST /pending   { uuids }                   new ones to show online players, each handed out once
 *   POST /view      { uuid, page? }             a page for /alerts; marks what it returns as read
 *   POST /clear     { uuid }                    delete them all
 *   POST /settings  { uuid, setting?, enabled? } read the settings, changing one first if given
 */
export default function userNotificationsApiRoute(app) {
  /** Register a route for one player: finds them, then sends what `handler` returns. */
  function playerRoute(path, handler) {
    app.post(`${BASE}/${path}`, async function (req, res) {
      const uuid = req.body?.uuid;
      if (!UUID.test(uuid)) {
        return res.status(400).send({ success: false, message: "A valid uuid is required." });
      }
      try {
        const user = await new UserGetter().byUUID(uuid);
        if (!user) return res.status(404).send({ success: false, message: "Player not found." });
        return res.send({ success: true, data: await handler(user.userId, req.body) });
      } catch (error) {
        console.error(`[notifications] ${path} failed:`, error);
        return res.status(500).send({ success: false, message: "Could not reach your alerts." });
      }
    });
  }

  app.post(`${BASE}/pending`, async function (req, res) {
    const uuids = req.body?.uuids;
    if (!Array.isArray(uuids) || uuids.length > MAX_PLAYERS || !uuids.every((uuid) => UUID.test(uuid))) {
      return res.status(400).send({ success: false, message: "uuids must be a list of player UUIDs." });
    }
    try {
      return res.send({ success: true, data: await takePendingInGame(uuids) });
    } catch (error) {
      console.error("[notifications] pending failed:", error);
      return res.status(500).send({ success: false, message: "Could not load notifications." });
    }
  });

  playerRoute("view", async (userId, body) => {
    const { items, ...rest } = await viewNotifications(userId, body.page);
    return {
      ...rest,
      items: items.map((item) => ({
        title: item.title,
        message: item.message,
        isNew: !item.isRead,
        ageSeconds: item.ageSeconds,
        url: `${process.env.siteAddress || ""}/notifications/visit/${item.notificationId}`,
      })),
    };
  });

  playerRoute("clear", async (userId) => ({ cleared: await clearNotifications(userId) }));

  playerRoute("settings", async (userId, { setting, enabled }) => {
    if (NOTIFICATION_SETTINGS.includes(setting) && typeof enabled === "boolean") {
      await saveNotificationSettings(userId, { [setting]: enabled });
    }
    return getNotificationSettings(userId);
  });
}
