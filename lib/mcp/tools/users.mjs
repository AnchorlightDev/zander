/**
 * lib/mcp/tools/users.mjs
 *
 * User-directory tools, behind zander.web.users. Read-only lookups of members
 * by name, Discord or Minecraft handle. Revealing a login email needs the
 * extra zander.web.users.email node (same rule as the dashboard).
 */

import {
  getUsersList,
  getUserDetailById,
  getUserEmailById,
} from "../../../controllers/usersAdminController.js";
import { ToolError } from "../protocol.mjs";
import { compact, holdsAny, requireAny, siteUrl } from "./helpers.mjs";

const NODE = ["zander.web.users"];
const EMAIL_NODE = ["zander.web.users.email"];

function userView(u) {
  return compact({
    userId: u.userId,
    username: u.username || undefined,
    uuid: u.uuid || undefined,
    discordId: u.discordId || undefined,
    discordHandle: u.discordHandle || u.discord_handle || undefined,
    joined: u.joined || undefined,
    disabled: u.account_disabled ? true : undefined,
    url: u.username ? siteUrl(`/profile/${u.username}`) : undefined,
  });
}

export const userTools = [
  {
    name: "users_search",
    title: "Search members",
    permission: NODE,
    description:
      "Find members by username, Minecraft or Discord handle. Returns a page of matches, newest join first.",
    inputSchema: {
      type: "object",
      properties: {
        search: { type: "string", description: "Name, Minecraft or Discord handle to match." },
        page: { type: "integer", minimum: 1 },
        limit: { type: "integer", minimum: 1, maximum: 100, description: "Default 25." },
      },
    },
    annotations: { readOnlyHint: true },
    async handler({ search, page, limit }, ctx) {
      requireAny(ctx.user, NODE, "look up members");
      const { rows, total, page: p, limit: l } = await getUsersList({ search, page, limit, searchEmail: holdsAny(ctx.user, EMAIL_NODE) });
      return { total, page: p, limit: l, users: rows.map(userView) };
    },
  },
  {
    name: "users_get",
    title: "Get a member",
    permission: NODE,
    description: "A single member's profile detail and any accounts linked by the same Discord id.",
    inputSchema: {
      type: "object",
      properties: { userId: { type: "integer", minimum: 1 } },
      required: ["userId"],
    },
    annotations: { readOnlyHint: true },
    async handler({ userId }, ctx) {
      requireAny(ctx.user, NODE, "look up members");
      const user = await getUserDetailById(userId);
      if (!user) throw new ToolError(`No member with id ${userId}.`);
      return {
        user: userView(user),
        // email stays behind zander.web.users.email (users_get_email).
        detail: compact({ ...user, email: undefined, relatedAccounts: undefined }),
        relatedAccounts: (user.relatedAccounts || []).map(userView),
      };
    },
  },
  {
    name: "users_get_email",
    title: "Reveal a member's email",
    permission: EMAIL_NODE,
    description:
      "Reveal a member's login/recovery email. Needs the zander.web.users.email permission. Handle it carefully; it is private.",
    inputSchema: {
      type: "object",
      properties: { userId: { type: "integer", minimum: 1 } },
      required: ["userId"],
    },
    annotations: { readOnlyHint: true },
    async handler({ userId }, ctx) {
      requireAny(ctx.user, EMAIL_NODE, "reveal member emails");
      const email = await getUserEmailById(userId);
      if (email === null) throw new ToolError(`No member with id ${userId}, or no email on file.`);
      return { userId, email };
    },
  },
];
