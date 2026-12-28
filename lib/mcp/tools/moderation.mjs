/**
 * lib/mcp/tools/moderation.mjs
 *
 * Moderation and support tools: punishment and report lookups, and reading and
 * replying to support tickets. Ticket access follows the website's rules
 * (routes/support.js, routes/dashboard/support.js): staff see a category's
 * tickets with zander.web.tickets plus that category's node, and anyone can
 * see tickets they opened or were added to.
 */

import db from "../../../controllers/databaseController.js";
import { client as discordClient } from "../../../controllers/discordController.js";
import { getUserPunishments } from "../../../services/profileService.js";
import { getDiscordPunishmentsForProfile, getWebPunishments } from "../../../controllers/discordPunishmentController.js";
import {
  createSupportTicketMessage,
  getAllTickets,
  getSupportCategories,
  getTicketById,
  getTicketMessages,
  getTicketParticipants,
  syncParticipantsForMessage,
  updateTicketStatus,
  notifyTicketStatusChange,
  deleteTicketChannel,
  recreateTicketChannel,
} from "../../../controllers/supportTicketController.js";
import { createRequire } from "module";
import { MessageBuilder, Webhook } from "discord-webhook-node";
import { sendWebhookMessage } from "../../discord/webhooks.mjs";
import { generateLog } from "../../../api/common.js";
import { ToolError } from "../protocol.mjs";
import { compact, holdsAny, requireAny, siteUrl } from "./helpers.mjs";

const sharedConfig = createRequire(import.meta.url)("../../config/config.cjs");

const PUNISHMENT_VIEW = ["zander.web.punishments", "zander.web.punishment.view"];
const REPORT_VIEW = ["zander.web.reports"];
const REPORT_MANAGE = ["zander.web.reports.manage"];
export const REPORT_STATUSES = ["open", "resolved", "dismissed"];
const REPORT_OUTCOME_LABELS = { open: "Reopened", resolved: "Resolved", dismissed: "Dismissed" };
const TICKETS = ["zander.web.tickets"];

function query(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.query(sql, params, (error, rows) => (error ? reject(error) : resolve(rows || [])));
  });
}

// ── Reports ────────────────────────────────────────────────────────────────

const REPORT_SELECT = `SELECT r.reportId, r.reportedUser, r.reportReason, r.reportReasonEvidence, r.reportPlatform,
                r.reportDateTime, r.status, r.handledAt, r.resolutionNote,
                u.username AS reporter, h.username AS handler
           FROM reports r
           LEFT JOIN users u ON u.userId = r.reporterId
           LEFT JOIN users h ON h.userId = r.handledBy`;

function reportView(r) {
  return compact({
    reportId: r.reportId,
    reportedUser: r.reportedUser,
    reason: r.reportReason,
    evidence: r.reportReasonEvidence || undefined,
    platform: r.reportPlatform,
    reporter: r.reporter || undefined,
    at: r.reportDateTime,
    status: r.status || "open",
    handledBy: r.handler || undefined,
    handledAt: r.handledAt || undefined,
    note: r.resolutionNote || undefined,
  });
}

/** Tell the staff channel a report was handled. Never throws. */
export function notifyReportOutcome({ reports, outcome, note, actor }) {
  try {
    const hookUrl = sharedConfig.discord?.webhooks?.staffChannel;
    if (!hookUrl || !reports?.length) return;
    const list = reports
      .slice(0, 15)
      .map((r) => `#${r.reportId} ${r.reportedUser}: ${String(r.reportReason || "").slice(0, 80)}`)
      .join("\n");
    const more = reports.length > 15 ? `\n...and ${reports.length - 15} more` : "";
    const embed = new MessageBuilder()
      .setTitle(`Report${reports.length > 1 ? "s" : ""} ${REPORT_OUTCOME_LABELS[outcome]}`)
      .setDescription(`${list}${more}`.slice(0, 4000))
      .addField("By", `${actor || "Unknown"} (via MCP)`, true)
      .setColor(outcome === "resolved" ? 0x22c55e : outcome === "dismissed" ? 0x6b7280 : 0xf59e0b)
      .setTimestamp();
    if (note) embed.addField("Note", note.slice(0, 1024));
    sendWebhookMessage(new Webhook(hookUrl), embed, { context: "mcp/reports_handle" });
  } catch (err) {
    console.error("[mcp] report outcome notification failed", err?.message || err);
  }
}

// ── Tickets ────────────────────────────────────────────────────────────────

/** Same slug rule as routes/dashboard/support.js getCategorySlug. */
export function categorySlug(category) {
  if (!category) return "";
  if (category.slug) return category.slug;
  const source = category.name || `category-${category.categoryId}`;
  return String(source)
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9\s-]/g, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/(^-|-$)/g, "");
}

function canSeeCategory(user, category) {
  if (!holdsAny(user, TICKETS)) return false;
  const slug = categorySlug(category);
  return Boolean(slug) && holdsAny(user, [`zander.web.tickets.${slug}`, "zander.web.tickets.*"]);
}

/** Owner, participant, or staff with category access -- the website's rule. */
async function ticketAccess(user, ticket, category) {
  const participants = await getTicketParticipants(ticket.ticketId);
  const rankSlugs = (user.ranks || []).map((r) => r.rankSlug);
  const isOwner = Number(ticket.userId) === Number(user.userId);
  const isParticipant =
    participants.users.some((p) => Number(p.userId) === Number(user.userId)) ||
    rankSlugs.some((slug) => participants.groups.some((g) => g.rankSlug === slug));
  const staffAccess = Boolean(user.isStaff) && canSeeCategory(user, category);
  return { allowed: isOwner || isParticipant || staffAccess, isOwner, rankSlugs, staffAccess };
}

async function loadTicket(user, ticketId) {
  const ticket = await getTicketById(ticketId);
  if (!ticket) throw new ToolError(`Ticket #${ticketId} not found.`);
  const categories = await getSupportCategories();
  const category = categories.find((c) => Number(c.categoryId) === Number(ticket.categoryId));
  const access = await ticketAccess(user, ticket, category);
  if (!access.allowed) throw new ToolError(`You don't have access to ticket #${ticketId}.`);
  return { ticket, category, access };
}

function ticketView(ticket, category) {
  return compact({
    ticketId: ticket.ticketId,
    title: ticket.title,
    status: ticket.status,
    category: category?.name,
    openedBy: ticket.username || undefined,
    escalated: ticket.isEscalated ? true : undefined,
    locked: ticket.isLocked ? true : undefined,
    createdAt: ticket.createdAt,
    updatedAt: ticket.updatedAt,
    url: siteUrl(`/support/ticket/${ticket.ticketId}`),
  });
}

// ── Tools ─────────────────────────────────────────────────────────────────

export const moderationTools = [
  {
    name: "punishments_lookup",
    title: "Look up a player's punishments",
    permission: PUNISHMENT_VIEW,
    description:
      "A player's in-game punishments (bans, mutes, kicks, warnings from LiteBans) and Discord/web punishments, newest first.",
    inputSchema: {
      type: "object",
      properties: { username: { type: "string", description: "Site/Minecraft username." } },
      required: ["username"],
    },
    annotations: { readOnlyHint: true },
    async handler({ username }) {
      const result = await getUserPunishments(username);
      if (!result?.success) throw new ToolError(result?.message || `Couldn't find ${username}.`);

      const game = (result.data || []).map((p) =>
        compact({
          type: p.type,
          active: p.active === null ? undefined : Boolean(Number(p.active)),
          reason: p.reason,
          by: p.bannedByUsername || undefined,
          start: p.dateStart,
          end: p.dateEnd || undefined,
          removedBy: p.removedByUsername || undefined,
          removedReason: p.reasonRemoved || undefined,
        })
      );

      let discord = [];
      try {
        const rows = await getDiscordPunishmentsForProfile({ playerId: result.target?.userId });
        discord = rows.map((p) =>
          compact({
            type: p.type,
            platform: p.platform,
            status: p.status,
            reason: p.reason,
            by: p.actor_name_snapshot || undefined,
            created: p.created_at,
            expires: p.expires_at || undefined,
          })
        );
      } catch {
        // Discord punishments are optional context; the game record still answers.
      }

      return { player: result.target?.username, gamePunishments: game, discordAndWebPunishments: discord };
    },
  },
  {
    name: "reports_list",
    title: "List player reports",
    feature: "report",
    permission: REPORT_VIEW,
    description:
      "Player reports, newest first, with their status (open, resolved or dismissed) and how they were handled. Shows open reports unless status says otherwise.",
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["open", "resolved", "dismissed", "all"], description: "Default open." },
        reportedUser: { type: "string", description: "Only reports about this username." },
        limit: { type: "integer", minimum: 1, maximum: 100, description: "Default 25." },
      },
    },
    annotations: { readOnlyHint: true },
    async handler({ status, reportedUser, limit } = {}) {
      const params = [];
      const where = [];
      const wanted = status || "open";
      if (wanted !== "all") {
        if (!REPORT_STATUSES.includes(wanted)) throw new ToolError("status is open, resolved, dismissed or all.");
        where.push("r.status = ?");
        params.push(wanted);
      }
      if (reportedUser) {
        where.push("r.reportedUser = ?");
        params.push(reportedUser);
      }
      params.push(Math.min(Math.max(Number(limit) || 25, 1), 100));
      const rows = await query(
        `${REPORT_SELECT}
           ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
          ORDER BY r.reportDateTime DESC
          LIMIT ?`,
        params
      );
      return rows.map(reportView);
    },
  },
  {
    name: "reports_handle",
    title: "Resolve, dismiss or reopen reports",
    feature: "report",
    permission: REPORT_MANAGE,
    description:
      "Mark one or more player reports resolved (action was taken) or dismissed (no action needed), with a note, or reopen them. Posts the outcome to the staff channel. Punish separately with the punishment tools.",
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    inputSchema: {
      type: "object",
      properties: {
        reportIds: { type: "array", items: { type: "integer" }, description: "Reports to update (from reports_list)." },
        outcome: { type: "string", enum: ["resolved", "dismissed", "open"], description: "open reopens a handled report." },
        note: { type: "string", description: "What was done or why it was dismissed. Required unless reopening." },
      },
      required: ["reportIds", "outcome"],
    },
    async handler({ reportIds, outcome, note }, ctx) {
      requireAny(ctx.user, REPORT_MANAGE, "handle reports");
      if (!REPORT_STATUSES.includes(outcome)) throw new ToolError("outcome is resolved, dismissed or open.");
      const ids = [...new Set((reportIds || []).map(Number).filter(Number.isInteger))];
      if (!ids.length) throw new ToolError("Give at least one reportId.");
      if (ids.length > 50) throw new ToolError("Handle at most 50 reports at a time.");
      const text = String(note || "").trim();
      if (outcome !== "open" && !text) throw new ToolError("Add a note saying what was done or why it was dismissed.");
      if (text.length > 2000) throw new ToolError("Keep the note under 2000 characters.");

      const found = await query(`SELECT reportId, reportedUser, reportReason, status FROM reports WHERE reportId IN (?)`, [ids]);
      const missing = ids.filter((id) => !found.some((r) => Number(r.reportId) === id));
      if (missing.length) throw new ToolError(`No report ${missing.join(", ")}.`);

      if (outcome === "open") {
        await query(
          `UPDATE reports SET status = 'open', handledBy = NULL, handledAt = NULL, resolutionNote = NULL WHERE reportId IN (?)`,
          [ids]
        );
      } else {
        await query(
          `UPDATE reports SET status = ?, handledBy = ?, handledAt = NOW(3), resolutionNote = ? WHERE reportId IN (?)`,
          [outcome, ctx.user.userId ?? null, text, ids]
        );
      }
      const verb = REPORT_OUTCOME_LABELS[outcome];
      await generateLog(ctx.user.userId, "SUCCESS", "REPORT", `${verb} report(s) ${ids.join(", ")} (MCP)`).catch(() => {});
      notifyReportOutcome({ reports: found, outcome, note: text, actor: ctx.user.username });

      const rows = await query(`${REPORT_SELECT} WHERE r.reportId IN (?) ORDER BY r.reportId`, [ids]);
      return { updated: rows.length, reports: rows.map(reportView) };
    },
  },
  {
    name: "tickets_list",
    title: "List support tickets",
    feature: "support",
    permission: TICKETS,
    description: "Support tickets in the categories you can see, newest first. Filter by status, category or text.",
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["open", "in-progress", "closed"], description: "Default: open and in-progress." },
        category: { type: "string", description: "Category name (e.g. 'Player Report')." },
        search: { type: "string", description: "Text to match in the ticket title or opener's name." },
        limit: { type: "integer", minimum: 1, maximum: 100, description: "Default 25." },
      },
    },
    annotations: { readOnlyHint: true },
    async handler({ status, category, search, limit }, ctx) {
      requireAny(ctx.user, TICKETS, "view support tickets");
      const categories = await getSupportCategories();
      const visible = new Map(
        categories.filter((c) => canSeeCategory(ctx.user, c)).map((c) => [Number(c.categoryId), c])
      );
      if (!visible.size) throw new ToolError("You don't have access to any ticket categories.");

      const wantCategory = category ? String(category).toLowerCase() : null;
      const needle = search ? String(search).toLowerCase() : null;

      const tickets = (await getAllTickets())
        .filter((t) => visible.has(Number(t.categoryId)))
        .filter((t) => (status ? t.status === status : t.status !== "closed"))
        .filter((t) => !wantCategory || visible.get(Number(t.categoryId))?.name?.toLowerCase() === wantCategory)
        .filter(
          (t) =>
            !needle ||
            String(t.title || "").toLowerCase().includes(needle) ||
            String(t.username || "").toLowerCase().includes(needle)
        )
        .sort((a, b) => b.ticketId - a.ticketId)
        .slice(0, limit || 25);

      return tickets.map((t) => ticketView(t, visible.get(Number(t.categoryId))));
    },
  },
  {
    name: "tickets_get",
    title: "Read support ticket",
    feature: "support",
    permission: TICKETS,
    description: "A support ticket and its conversation. Staff also see internal notes (marked internal: true).",
    inputSchema: {
      type: "object",
      properties: {
        ticketId: { type: "integer", minimum: 1 },
        lastMessages: { type: "integer", minimum: 1, maximum: 200, description: "How many recent messages (default 50)." },
      },
      required: ["ticketId"],
    },
    annotations: { readOnlyHint: true },
    async handler({ ticketId, lastMessages }, ctx) {
      const { ticket, category, access } = await loadTicket(ctx.user, ticketId);
      const owner = ticket.userId
        ? (await query("SELECT username FROM users WHERE userId = ? LIMIT 1", [ticket.userId]))[0]?.username
        : `${ticket.guestName || "Guest"} (guest)`;
      // Staff for this ticket, as on the website: a staff member who is only
      // the opener or a participant must not see the internal notes about it.
      const messages = await getTicketMessages(ticketId, access.staffAccess);
      return {
        ticket: { ...ticketView({ ...ticket, username: owner }, category) },
        messages: messages.slice(-(lastMessages || 50)).map((m) =>
          compact({
            from: m.username || (m.userId ? `user ${m.userId}` : "Guest"),
            at: m.createdAt,
            internal: m.isInternal ? true : undefined,
            type: m.messageType && m.messageType !== "message" ? m.messageType : undefined,
            message: m.message,
          })
        ),
      };
    },
  },
  {
    name: "tickets_reply",
    title: "Reply to support ticket",
    feature: "support",
    permission: TICKETS,
    description:
      "Post a reply on a support ticket as you (it is mirrored to the ticket's Discord channel and the opener is " +
      "notified). Set internal=true for a staff-only note. Show the user the exact reply and confirm before sending.",
    inputSchema: {
      type: "object",
      properties: {
        ticketId: { type: "integer", minimum: 1 },
        message: { type: "string", maxLength: 4000 },
        internal: { type: "boolean", description: "Staff-only internal note instead of a public reply." },
      },
      required: ["ticketId", "message"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    async handler({ ticketId, message, internal }, ctx) {
      const { ticket, access } = await loadTicket(ctx.user, ticketId);
      const text = String(message).trim();
      if (!text) throw new ToolError("The reply is empty.");
      if (ticket.status === "closed") throw new ToolError(`Ticket #${ticketId} is closed. Reopen it on the website first.`);
      if (ticket.isLocked && !access.staffAccess) throw new ToolError(`Ticket #${ticketId} is locked.`);
      if (ticket.isEscalated && !access.isOwner && !holdsAny(ctx.user, ["zander.web.ticket.escalate"])) {
        throw new ToolError("This ticket is escalated. Only the opener and escalation staff may reply.");
      }
      if (!ctx.user.uuid) {
        throw new ToolError("Your Minecraft account isn't linked to your site account, which ticket replies require.");
      }
      if (internal && !access.staffAccess) throw new ToolError("Only staff can add internal notes.");

      const messageId = await createSupportTicketMessage(discordClient, ticketId, ctx.user.userId, text, "web", {
        isInternal: Boolean(internal),
      });
      await syncParticipantsForMessage(discordClient, ticket.ticketId, {
        userId: ctx.user.userId,
        rankSlugs: access.rankSlugs,
      });

      return {
        message: internal ? "Internal note added." : "Reply posted.",
        messageId,
        url: siteUrl(`/support/ticket/${ticketId}`),
      };
    },
  },
  {
    name: "tickets_set_status",
    title: "Change a ticket's status",
    feature: "support",
    permission: TICKETS,
    description:
      "Set a ticket to open, in-progress or closed. Closing removes its Discord channel; reopening recreates it. " +
      "Confirm with the user first.",
    inputSchema: {
      type: "object",
      properties: {
        ticketId: { type: "integer", minimum: 1 },
        status: { type: "string", enum: ["open", "in-progress", "closed"] },
      },
      required: ["ticketId", "status"],
    },
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    async handler({ ticketId, status }, ctx) {
      const { ticket, access } = await loadTicket(ctx.user, ticketId);
      if (!access.staffAccess) throw new ToolError("Only staff can change a ticket's status.");
      if (ticket.status === status) return { message: `Ticket #${ticketId} is already ${status}.` };
      await updateTicketStatus(ticket.ticketId, status);
      await notifyTicketStatusChange(ticket.ticketId, status, { userId: ctx.user.userId, name: ctx.user.username });
      if (status === "closed") {
        await deleteTicketChannel(discordClient, ticket.ticketId, "Ticket closed via MCP").catch(() => {});
      } else if (status === "open") {
        let needsChannel = !ticket.discordChannelId;
        if (!needsChannel && discordClient) {
          try {
            await discordClient.channels.fetch(ticket.discordChannelId);
          } catch {
            needsChannel = true;
          }
        }
        if (needsChannel) await recreateTicketChannel(discordClient, ticket.ticketId).catch(() => {});
      }
      return { message: `Ticket #${ticketId} set to ${status}.`, url: siteUrl(`/support/ticket/${ticketId}`) };
    },
  },
  {
    name: "punishments_list_web",
    title: "List web punishments",
    permission: PUNISHMENT_VIEW,
    description: "Web (site and Discord-issued) punishments, newest first.",
    inputSchema: {
      type: "object",
      properties: {
        page: { type: "integer", minimum: 1 },
        limit: { type: "integer", minimum: 1, maximum: 100, description: "Default 25." },
      },
    },
    annotations: { readOnlyHint: true },
    async handler({ page, limit }) {
      const result = await getWebPunishments({ page: page || 1, limit: limit || 25 });
      return {
        total: result.total,
        page: result.page,
        limit: result.limit,
        punishments: (result.punishments || []).map((pn) =>
          compact({
            id: pn.id ?? pn.punishmentId,
            type: pn.type,
            status: pn.status,
            reason: pn.reason || undefined,
            target: pn.target_username || undefined,
            by: pn.actor_name_snapshot || undefined,
            created: pn.created_at,
            expires: pn.expires_at || undefined,
          })
        ),
      };
    },
  },
];
