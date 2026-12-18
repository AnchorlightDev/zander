/**
 * lib/mcp/tools/index.mjs
 *
 * Every MCP tool, and the rule for which ones a given staff member sees: a
 * tool appears only when its module is switched on and the caller holds one of
 * its permission nodes. Each write tool re-checks inside its handler and the
 * underlying Zander route checks again, so hiding is a convenience, not the
 * security boundary.
 */

import { filterVisibleTools } from "../visibility.mjs";
import { eventTools } from "./events.mjs";
import { rankTools } from "./ranks.mjs";
import { announcementTools } from "./announcements.mjs";
import { moderationTools } from "./moderation.mjs";
import { schedulerTools } from "./scheduler.mjs";
import { forumTools } from "./forums.mjs";
import { userTools } from "./users.mjs";
import { serverTools } from "./servers.mjs";
import { financeTools } from "./finance.mjs";
import { webstoreTools } from "./webstore.mjs";
import { bridgeTools } from "./bridge.mjs";
import { badgeTools } from "./badges.mjs";
import { punishmentTools } from "./punishments.mjs";
import { formTools } from "./forms.mjs";
import { auditLogTools } from "./auditLogs.mjs";
import { resourceTools } from "./resources.mjs";
import { uploadTools } from "./uploads.mjs";
import { discordTools } from "./discord.mjs";

const whoamiTool = {
  name: "whoami",
  title: "Who am I signed in as",
  description:
    "The CFC account Claude is acting as, its ranks, which Zander areas it can use, and which capabilities it has " +
    "(e.g. publish events, post to Discord, manage ranks). Check this before attempting an action to avoid a permission error.",
  inputSchema: { type: "object", properties: {} },
  annotations: { readOnlyHint: true },
  async handler(_args, ctx) {
    const tools = visibleTools(ctx);
    const areas = [...new Set(tools.map((t) => t.name.split("_")[0]))].filter((a) => a !== "whoami");
    const toolNames = tools.map((t) => t.name);

    const has = (name) => toolNames.includes(name);
    const capabilities = [];
    if (has("events_create")) capabilities.push("create_events");
    if (has("events_publish")) capabilities.push("publish_events");
    if (has("events_approve")) capabilities.push("approve_events");
    if (has("events_create_series")) capabilities.push("create_event_series");
    if (has("events_bulk_update")) capabilities.push("bulk_update_events");
    if (has("events_set_hosts")) capabilities.push("set_event_hosts");
    if (has("forums_create_discussion")) capabilities.push("create_forum_discussions");
    if (has("forums_publish")) capabilities.push("publish_forum_drafts");
    if (has("forums_reply")) capabilities.push("reply_to_forum_discussions");
    if (has("forums_edit_post")) capabilities.push("edit_forum_posts");
    if (has("forums_set_flags")) capabilities.push("moderate_forum_discussions");
    if (has("forums_delete")) capabilities.push("delete_forum_discussions");
    if (has("announcements_create")) capabilities.push("create_announcements");
    if (has("discord_post_message")) capabilities.push("post_to_discord");
    if (has("discord_list_channels")) capabilities.push("list_discord_channels");
    if (has("upload_image")) capabilities.push("upload_images");
    if (has("ranks_assign")) capabilities.push("manage_ranks");
    if (has("bridge_run_command")) capabilities.push("run_server_commands");
    if (has("scheduler_create_job")) capabilities.push("create_scheduled_jobs");
    if (has("webstore_create_product")) capabilities.push("manage_webstore");
    if (has("badges_assign")) capabilities.push("manage_badges");
    if (has("punishments_web_issue")) capabilities.push("issue_punishments");
    if (has("reports_handle")) capabilities.push("handle_reports");
    if (has("tickets_reply")) capabilities.push("reply_to_tickets");
    if (has("tickets_set_status")) capabilities.push("manage_ticket_status");
    if (has("forms_review_submission")) capabilities.push("review_form_submissions");
    if (has("servers_grant_player")) capabilities.push("manage_server_access");
    if (has("servers_set_rank_access")) capabilities.push("manage_rank_server_access");
    if (has("resources_decide")) capabilities.push("decide_resource_suggestions");
    if (has("resources_suggest")) capabilities.push("suggest_resources");

    return {
      username: ctx.user.username,
      userId: ctx.user.userId,
      ranks: (ctx.user.ranks || []).map((r) => r.rankSlug),
      isStaff: Boolean(ctx.user.isStaff),
      areas,
      capabilities,
    };
  },
};

export const ALL_TOOLS = [whoamiTool, ...eventTools, ...rankTools, ...announcementTools, ...moderationTools, ...schedulerTools, ...forumTools, ...userTools, ...serverTools, ...financeTools, ...webstoreTools, ...bridgeTools, ...badgeTools, ...punishmentTools, ...formTools, ...auditLogTools, ...resourceTools, ...uploadTools, ...discordTools];

/** Tools the caller may see, given their permissions and the module switches. */
export function visibleTools(ctx) {
  return filterVisibleTools(ALL_TOOLS, ctx);
}
