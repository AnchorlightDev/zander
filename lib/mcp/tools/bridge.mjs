/**
 * lib/mcp/tools/bridge.mjs
 *
 * Command-bridge tools, behind zander.web.bridge. They queue console commands
 * (or a saved routine) for the game servers to run, through the same executor
 * task queue the dashboard and scheduler use, and read what is pending. Running
 * arbitrary commands is powerful, so every run is confirmed first.
 */

import db from "../../../controllers/databaseController.js";
import { queueCommandTask, queueRoutineTasks } from "../../../lib/scheduler/executor.mjs";
import { generateLog } from "../../../api/common.js";
import { ToolError } from "../protocol.mjs";
import { compact, requireAny } from "./helpers.mjs";

const NODE = ["zander.web.bridge"];

function query(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.query(sql, params, (error, rows) => (error ? reject(error) : resolve(rows || [])));
  });
}

export const bridgeTools = [
  {
    name: "bridge_run_command",
    title: "Run a server console command",
    feature: "bridge",
    permission: NODE,
    description:
      "Queue one console command for a server to run (no leading slash). slug 'any' lets whichever server claims it first " +
      "run it, or name a server slug to pin it. This runs a real command on a live server, so show the user the exact " +
      "command and confirm before calling.",
    inputSchema: {
      type: "object",
      properties: {
        command: { type: "string", description: "The console command, e.g. 'say Server back up'. No leading slash." },
        slug: { type: "string", description: "Target server slug, or 'any' (default)." },
        priority: { type: "integer", description: "Higher runs sooner. Default 0." },
      },
      required: ["command"],
    },
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    async handler({ command, slug, priority }, ctx) {
      requireAny(ctx.user, NODE, "run bridge commands");
      if (!String(command || "").trim()) throw new ToolError("A command is required.");
      let taskId;
      try {
        taskId = await queueCommandTask({
          slug: slug || "any",
          command,
          metadata: { source: "mcp", actor: ctx.user.username },
          priority: priority || 0,
        });
      } catch (error) {
        throw new ToolError(error?.message || "Couldn't queue the command.");
      }
      await generateLog(ctx.user.userId, "WARNING", "BRIDGE", `Queued command on '${slug || "any"}': ${command} (MCP)`).catch(() => {});
      return { message: "Command queued.", taskId, slug: slug || "any" };
    },
  },
  {
    name: "bridge_run_routine",
    title: "Run a saved command routine",
    feature: "bridge",
    permission: NODE,
    description: "Queue every step of a saved executor routine by its slug. Confirm with the user first.",
    inputSchema: {
      type: "object",
      properties: {
        routineSlug: { type: "string" },
        priority: { type: "integer", description: "Higher runs sooner. Default 0." },
      },
      required: ["routineSlug"],
    },
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    async handler({ routineSlug, priority }, ctx) {
      requireAny(ctx.user, NODE, "run bridge routines");
      let ids;
      try {
        ids = await queueRoutineTasks(routineSlug, { priority: priority || 0 });
      } catch (error) {
        throw new ToolError(error?.message || "Couldn't queue the routine.");
      }
      await generateLog(ctx.user.userId, "WARNING", "BRIDGE", `Queued routine '${routineSlug}' (${ids.length} steps, MCP)`).catch(() => {});
      return { message: `Queued ${ids.length} step(s) from '${routineSlug}'.`, taskIds: ids };
    },
  },
  {
    name: "bridge_queue_status",
    title: "Command queue status",
    feature: "bridge",
    permission: NODE,
    description: "The most recent commands in the bridge queue, newest first, with their status. Optional filter by status.",
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string", description: "e.g. pending, running, done, failed." },
        limit: { type: "integer", minimum: 1, maximum: 100, description: "Default 25." },
      },
    },
    annotations: { readOnlyHint: true },
    async handler({ status, limit }, ctx) {
      requireAny(ctx.user, NODE, "view the bridge queue");
      const params = [];
      let where = "";
      if (status) {
        where = "WHERE status = ?";
        params.push(status);
      }
      params.push(Math.min(Math.max(Number(limit) || 25, 1), 100));
      const rows = await query(
        `SELECT * FROM executorTasks ${where} ORDER BY createdAt DESC LIMIT ?`,
        params
      );
      return rows.map((t) =>
        compact({
          taskId: t.taskId ?? t.id ?? t.executorTaskId,
          slug: t.slug,
          command: t.command,
          status: t.status,
          priority: t.priority,
          routineSlug: t.routineSlug || undefined,
          createdAt: t.createdAt,
          updatedAt: t.updatedAt || undefined,
        })
      );
    },
  },
];
