/**
 * lib/mcp/tools/servers.mjs
 *
 * Server-access tools. Reading the server list and who may join needs
 * zander.web.server; changing access (granting or revoking a player or rank)
 * needs zander.web.server.access. Changes are queued as LuckPerms commands for
 * the servers to pick up, exactly as the dashboard does.
 */

import db from "../../../controllers/databaseController.js";
import {
  listRanks,
  getServerAccess,
  grantPlayer,
  revokePlayer,
  setRankAccess,
  changeRankAccess,
} from "../../../controllers/serverAccessController.js";
import { generateLog } from "../../../api/common.js";
import { ToolError } from "../protocol.mjs";
import { compact, requireAny, parseDateTime } from "./helpers.mjs";

const VIEW = ["zander.web.server"];
const MANAGE = ["zander.web.server.access"];

function query(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.query(sql, params, (error, rows) => (error ? reject(error) : resolve(rows || [])));
  });
}

async function resolveServer(nameOrId) {
  const rows = await query("SELECT serverId, velocityName, displayName, serverType FROM servers", []);
  const needle = String(nameOrId).toLowerCase();
  return (
    rows.find(
      (s) =>
        String(s.velocityName || "").toLowerCase() === needle ||
        String(s.displayName || "").toLowerCase() === needle ||
        String(s.serverId) === needle
    ) || null
  );
}

export const serverTools = [
  {
    name: "servers_list",
    title: "List servers",
    feature: "server",
    permission: VIEW,
    description: "The network's servers, with their velocity name (used to target access changes) and display name.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
    async handler(_args, ctx) {
      requireAny(ctx.user, VIEW, "view servers");
      const rows = await query("SELECT serverId, velocityName, displayName, serverType, position FROM servers ORDER BY position ASC", []);
      return rows.map((s) =>
        compact({
          serverId: s.serverId,
          velocityName: s.velocityName || undefined,
          displayName: s.displayName || undefined,
          type: s.serverType || undefined,
        })
      );
    },
  },
  {
    name: "servers_get_access",
    title: "Who may join a server",
    feature: "server",
    permission: VIEW,
    description: "The ranks and individual players currently allowed to join a server, by its velocity or display name.",
    inputSchema: {
      type: "object",
      properties: { server: { type: "string", description: "Server velocity name, display name or id." } },
      required: ["server"],
    },
    annotations: { readOnlyHint: true },
    async handler({ server }, ctx) {
      requireAny(ctx.user, VIEW, "view server access");
      const found = await resolveServer(server);
      if (!found?.velocityName) throw new ToolError(`No server matches "${server}".`);
      const access = await getServerAccess(found.velocityName);
      return compact({
        server: found.displayName || found.velocityName,
        velocityName: found.velocityName,
        ranks: access.ranks,
        players: (access.players || []).map((p) => p.username || p.id),
        networkWideRanks: (access.wildcardRanks || []).map((r) => r.name),
      });
    },
  },
  {
    name: "servers_list_ranks",
    title: "List ranks",
    feature: "server",
    permission: VIEW,
    description: "Every LuckPerms rank name, for use when granting or revoking rank access.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
    async handler(_args, ctx) {
      requireAny(ctx.user, VIEW, "view ranks");
      return await listRanks();
    },
  },
  {
    name: "servers_grant_player",
    title: "Grant a player server access",
    feature: "server",
    permission: MANAGE,
    description:
      "Let one player join a server, permanently or until an expiry. Queues the LuckPerms command. Confirm with the user first.",
    inputSchema: {
      type: "object",
      properties: {
        server: { type: "string", description: "Server velocity name, display name or id." },
        username: { type: "string", description: "Minecraft username (must have joined the network before)." },
        expiresAt: { type: "string", description: "Optional expiry, ISO 8601 with an offset." },
      },
      required: ["server", "username"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    async handler({ server, username, expiresAt }, ctx) {
      requireAny(ctx.user, MANAGE, "change server access");
      const found = await resolveServer(server);
      if (!found?.velocityName) throw new ToolError(`No server matches "${server}".`);
      if (expiresAt) parseDateTime(expiresAt, "expiresAt");
      const player = await grantPlayer(found.velocityName, username, {
        expiresAt: expiresAt || null,
        actor: ctx.user.username,
      });
      await generateLog(ctx.user.userId, "SUCCESS", "SERVER", `Granted ${player.username} access to ${found.velocityName} (MCP)`).catch(() => {});
      return { message: `Granted ${player.username} access to ${found.displayName || found.velocityName}.` };
    },
  },
  {
    name: "servers_revoke_player",
    title: "Revoke a player's server access",
    feature: "server",
    permission: MANAGE,
    description: "Remove one player's access to a server. Queues the LuckPerms command. Confirm with the user first.",
    inputSchema: {
      type: "object",
      properties: {
        server: { type: "string", description: "Server velocity name, display name or id." },
        username: { type: "string", description: "Minecraft username." },
      },
      required: ["server", "username"],
    },
    annotations: { readOnlyHint: false, destructiveHint: true },
    async handler({ server, username }, ctx) {
      requireAny(ctx.user, MANAGE, "change server access");
      const found = await resolveServer(server);
      if (!found?.velocityName) throw new ToolError(`No server matches "${server}".`);
      await revokePlayer(found.velocityName, username, ctx.user.username);
      await generateLog(ctx.user.userId, "SUCCESS", "SERVER", `Revoked ${username} access to ${found.velocityName} (MCP)`).catch(() => {});
      return { message: `Revoked ${username}'s access to ${found.displayName || found.velocityName}.` };
    },
  },
  {
    name: "servers_set_rank_access",
    title: "Change which ranks may join",
    feature: "server",
    permission: MANAGE,
    description:
      "Change which ranks may join a server. mode 'set' makes the listed ranks the exact allow-list; 'grant' or 'revoke' " +
      "only add or remove the listed ranks. Confirm with the user first.",
    inputSchema: {
      type: "object",
      properties: {
        server: { type: "string", description: "Server velocity name, display name or id." },
        ranks: { type: "array", items: { type: "string" }, description: "Rank slugs." },
        mode: { type: "string", enum: ["set", "grant", "revoke"], description: "Default 'set'." },
      },
      required: ["server", "ranks"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    async handler({ server, ranks, mode }, ctx) {
      requireAny(ctx.user, MANAGE, "change server access");
      const found = await resolveServer(server);
      if (!found?.velocityName) throw new ToolError(`No server matches "${server}".`);
      if (!Array.isArray(ranks) || !ranks.length) throw new ToolError("Provide at least one rank.");
      const result =
        !mode || mode === "set"
          ? await setRankAccess(found.velocityName, ranks, ctx.user.username)
          : await changeRankAccess(found.velocityName, ranks, mode, ctx.user.username);
      await generateLog(ctx.user.userId, "SUCCESS", "SERVER", `Rank access for ${found.velocityName} (${mode || "set"}): ${ranks.join(", ")} (MCP)`).catch(() => {});
      return compact({
        message: `Updated rank access for ${found.displayName || found.velocityName}.`,
        granted: result.grant,
        revoked: result.revoke,
        commandsQueued: result.queued,
      });
    },
  },
];
