import {
  updateAudit_lastMinecraftLogin,
  updateAudit_lastMinecraftMessage,
} from "../../controllers/auditController.js";
import { Webhook } from "discord-webhook-node";
import { sendWebhookMessage } from "../../lib/discord/webhooks.mjs";
import { isFeatureEnabled } from "../common.js";
import { checkRateLimit } from "../../lib/rateLimiter.mjs";
import {
  formatChatLogEntry,
  legacyBodyToEntry,
  parseChatLogEntry,
} from "../../lib/chatLog.mjs";

// Every message here carries player-supplied text, so nothing may ping.
const NO_MENTIONS = Object.freeze({ parse: [] });

export default function discordApiRoute(
  app,
  client,
  config,
  db,
  features,
  lang
) {
  const baseEndpoint = "/api/discord";

  /**
   * One handler for every network chat-log entry (see lib/chatLog.mjs):
   * validates, records the audit side effects, and posts the line to the
   * network chat-log webhook.
   */
  async function handleChatLog(req, res, rawEntry) {
    const parsed = parseChatLogEntry(rawEntry);
    if (!parsed.ok) {
      return res.status(400).send({ success: false, message: parsed.message });
    }
    const { entry } = parsed;

    // Leaves come in bursts (a restart drops everyone at once), so bucket per
    // player: one shared per-IP bucket would drop leave audits. Chat, command
    // and DM entries are a staff audit trail and are never rate limited, or a
    // player could spam harmless lines until their sensitive ones go unlogged.
    if (entry.type === "leave"
        && !checkRateLimit(req, res, { windowMs: 60_000, max: 60, key: entry.username })) {
      return;
    }

    try {
      if (entry.type === "chat") {
        await updateAudit_lastMinecraftMessage(new Date(), entry.username);
      } else if (entry.type === "leave") {
        await updateAudit_lastMinecraftLogin(new Date(), entry.username);
      }
    } catch (error) {
      // The log line still matters if the audit write fails.
      console.error(`[api/discord#log] audit update failed for ${entry.type}:`, error);
    }

    try {
      const webhookSent = await sendWebhookMessage(
        new Webhook(config.discord.webhooks.networkChatLog),
        formatChatLogEntry(entry),
        { context: `api/discord#log-${entry.type}`, allowedMentions: NO_MENTIONS }
      );

      if (!webhookSent) {
        return res.send({
          success: false,
          message: "Unable to deliver Discord notification right now.",
        });
      }
      return res.send({ success: true });
    } catch (error) {
      console.error(error);
      if (!res.sent) {
        return res.status(500).send({ success: false, message: `${error}` });
      }
    }
  }

  // The general route: { type: chat|join|leave|switch|command|directMessage, ...fields }.
  app.post(baseEndpoint + "/log", async function (req, res) {
    if (!isFeatureEnabled(features.discord, res, lang)) return;
    return handleChatLog(req, res, req.body);
  });

  // Older per-type routes, kept so proxies on an older plugin jar keep
  // logging. Each maps its body onto the general entry shape.
  const legacyRoutes = {
    "/chat": "chat",
    "/join": "join",
    "/leave": "leave",
    "/switch": "switch",
    "/spy/command": "command",
    "/spy/directMessage": "directMessage",
  };
  for (const [path, type] of Object.entries(legacyRoutes)) {
    app.post(baseEndpoint + path, async function (req, res) {
      if (!isFeatureEnabled(features.discord, res, lang)) return;
      return handleChatLog(req, res, legacyBodyToEntry(type, req.body));
    });
  }
}
