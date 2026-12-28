/**
 * lib/mcp/tools/events.mjs
 *
 * Event tools. Reads go straight to services/eventService.js; every change
 * goes through the same /api/events/* route the dashboard editor uses, called
 * as the signed-in staff member (lib/mcp/principal.mjs), so the editor /
 * reviewer rules, status transitions, audit log and Discord posts all apply.
 */

import { getEvents, getEventById } from "../../../services/eventService.js";
import { getTemplates, getDefaultAnnouncements } from "../../../services/eventTemplateService.js";
import { findUserByIdentifier } from "../../../controllers/supportTicketController.js";
import { ToolError } from "../protocol.mjs";
import { api, compact, parseDateTime, requireAny, siteUrl, checkIdempotency, storeIdempotency, idempotencyScope } from "./helpers.mjs";

const VIEW = ["zander.web.events", "zander.web.events.edit", "zander.web.events.review"];
const EDIT = ["zander.web.events.edit", "zander.web.events.review"];
const REVIEW = ["zander.web.events.review"];

const STATUSES = ["draft", "pending_review", "approved", "published", "rejected", "cancelled", "archived"];

const escapeHtml = (text) =>
  String(text).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

/** Plain text → simple paragraphs; anything that already looks like HTML is kept. */
function toHtml(text) {
  if (text === undefined || text === null) return text;
  if (/<[a-z][\s\S]*>/i.test(text)) return text;
  return String(text)
    .split(/\n{2,}/)
    .map((para) => `<p>${escapeHtml(para.trim()).replace(/\n/g, "<br>")}</p>`)
    .join("");
}

function summarise(ev) {
  return compact({
    eventId: ev.eventId,
    title: ev.title,
    status: ev.status,
    startAt: ev.startAt,
    endAt: ev.endAt,
    timezone: ev.timezone,
    visibility: ev.visibility,
    locationType: ev.locationType || undefined,
    locationLabel: ev.locationLabel || undefined,
    locationDiscordChannelId: ev.locationDiscordChannelId || undefined,
    serverName: ev.serverName || undefined,
    serverIp: ev.serverIp || undefined,
    bannerUrl: ev.bannerUrl || undefined,
    logoUrl: ev.logoUrl || undefined,
    featured: ev.featured ? true : undefined,
    template: ev.template?.title || undefined,
    dashboardUrl: siteUrl(`/dashboard/events/view?eventId=${ev.eventId}`),
    publicUrl: ev.status === "published" && ev.slug ? siteUrl(`/events/${ev.slug}`) : undefined,
  });
}

/**
 * Resolve an array of host entries (username strings, user id numbers, or
 * { username, role } / { userId, role } objects) into the shape the events
 * API expects: [{ userId, displayName, role }].
 */
async function resolveHosts(hosts) {
  if (!Array.isArray(hosts) || !hosts.length) return undefined;
  const resolved = [];
  for (const entry of hosts) {
    const isString = typeof entry === "string";
    const identifier = isString ? entry : entry.username || entry.userId;
    const role = isString ? "host" : entry.role || "host";
    if (!identifier) throw new ToolError("Each host must have a username or userId.");
    const user = await findUserByIdentifier(String(identifier));
    if (!user) throw new ToolError(`User "${identifier}" not found.`);
    resolved.push({ userId: user.userId, displayName: user.username, role });
  }
  return resolved;
}

const EVENT_FIELDS = {
  title: { type: "string", maxLength: 255, description: "Event title." },
  description: {
    type: "string",
    description: "Full description. Plain text (blank lines separate paragraphs) or simple HTML.",
  },
  teaserDescription: {
    type: "string",
    description: "Shown instead of the description to people who can't see a rank-locked event.",
  },
  startAt: {
    type: "string",
    description: "Start time, ISO 8601 with an offset, e.g. 2026-11-20T19:30:00+11:00.",
  },
  endAt: { type: "string", description: "End time, ISO 8601 with an offset." },
  timezone: {
    type: "string",
    description: "IANA time zone the event is shown in, e.g. Australia/Sydney.",
  },
  visibility: {
    type: "string",
    enum: ["public", "private", "rank"],
    description: "public, private (staff only), or rank (only the ranks in allowedRanks).",
  },
  allowedRanks: {
    type: "array",
    items: { type: "string" },
    description: "Rank slugs that can see the event when visibility is 'rank'.",
  },
  teaserPublic: {
    type: "boolean",
    description: "Rank-locked events only: show a locked teaser publicly (true) or hide it entirely (false).",
  },
  locationType: { type: "string", enum: ["discord", "minecraft", "other"], description: "Where the event happens." },
  locationLabel: { type: "string", description: "Location shown to players (for 'other', or a label for the server)." },
  locationDiscordChannelId: { type: "string", description: "Discord voice channel ID when locationType is 'discord'." },
  serverName: { type: "string", description: "Minecraft server name when locationType is 'minecraft'." },
  serverIp: { type: "string", description: "Minecraft server address when locationType is 'minecraft'." },
  tags: { type: "array", items: { type: "string" }, description: "Tags, e.g. ['pvp', 'community']." },
  bannerUrl: { type: "string", description: "Banner image URL." },
  logoUrl: { type: "string", description: "Logo image URL." },
  featured: { type: "boolean", description: "Feature the event on the site." },
  hosts: {
    type: "array",
    items: {
      oneOf: [
        { type: "string", description: "Username or user id." },
        {
          type: "object",
          properties: {
            username: { type: "string" },
            userId: { type: "integer" },
            role: { type: "string", description: "e.g. host, cohost, guest (default host)." },
          },
        },
      ],
    },
    description: "Event hosts. Each entry is a username/userId string, or an object with username/userId and optional role.",
  },
};

async function eventBody(args) {
  const body = compact({
    title: args.title,
    description: toHtml(args.description),
    teaserDescription: toHtml(args.teaserDescription),
    timezone: args.timezone,
    visibility: args.visibility,
    allowedRanks: args.allowedRanks,
    teaserPublic: args.teaserPublic,
    locationType: args.locationType,
    locationLabel: args.locationLabel ?? (args.locationType === "minecraft" ? args.serverName : undefined),
    locationDiscordChannelId: args.locationDiscordChannelId,
    serverName: args.serverName,
    serverIp: args.serverIp,
    tags: args.tags,
    bannerUrl: args.bannerUrl,
    logoUrl: args.logoUrl,
    featured: args.featured,
  });
  if (args.startAt !== undefined) body.startAt = parseDateTime(args.startAt, "startAt").toISOString();
  if (args.endAt !== undefined) body.endAt = parseDateTime(args.endAt, "endAt").toISOString();
  if (body.startAt && body.endAt && new Date(body.endAt) <= new Date(body.startAt)) {
    throw new ToolError("endAt must be after startAt.");
  }
  const hosts = await resolveHosts(args.hosts);
  if (hosts !== undefined) body.hosts = hosts;
  return body;
}

async function loadEvent(eventId) {
  const ev = await getEventById(eventId);
  if (!ev) throw new ToolError(`Event ${eventId} not found.`);
  return ev;
}

const eventIdArg = { eventId: { type: "integer", minimum: 1, description: "Event ID." } };

export const eventTools = [
  {
    name: "events_list",
    title: "List events",
    feature: "events",
    permission: VIEW,
    description:
      "List Zander events, soonest first. Filter by status or search text. By default only shows events that haven't ended.",
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string", enum: STATUSES, description: "Only events in this status." },
        search: { type: "string", description: "Text to match in the title or description." },
        includePast: { type: "boolean", description: "Include events that have already ended (default false)." },
        page: { type: "integer", minimum: 1 },
        limit: { type: "integer", minimum: 1, maximum: 50, description: "Default 20." },
      },
    },
    annotations: { readOnlyHint: true },
    async handler(args) {
      const result = await getEvents({
        status: args.status || null,
        search: args.search || null,
        hidePast: !args.includePast,
        page: args.page || 1,
        limit: args.limit || 20,
      });
      return { total: result.total, page: result.page, events: result.events.map(summarise) };
    },
  },
  {
    name: "events_get",
    title: "Get event",
    feature: "events",
    permission: VIEW,
    description: "Full details of one event, including hosts, rank access, actions and scheduled announcements.",
    inputSchema: { type: "object", properties: eventIdArg, required: ["eventId"] },
    annotations: { readOnlyHint: true },
    async handler({ eventId }) {
      const ev = await loadEvent(eventId);
      return compact({
        ...summarise(ev),
        description: ev.description,
        teaserDescription: ev.teaserDescription || undefined,
        teaserPublic: ev.teaserPublic,
        allowedRanks: (ev.rankAccess || []).map((r) => r.rankSlug),
        tags: ev.tags,
        rejectionNote: ev.rejectionNote || undefined,
        hosts: (ev.hosts || []).map((h) => ({ userId: h.userId, displayName: h.displayName, role: h.role })),
        actions: (ev.actions || []).map((a) => ({ type: a.actionType, trigger: a.trigger, enabled: a.enabled })),
        announcements: (ev.announcements || []).map((a) => ({
          label: a.label,
          platform: a.platform,
          triggerType: a.triggerType,
          offsetMinutes: a.offsetMinutes,
          status: a.status,
          scheduledFor: a.scheduledFor,
        })),
        discordSyncStatus: ev.discordSyncStatus || undefined,
        discordSyncError: ev.discordSyncError || undefined,
      });
    },
  },
  {
    name: "events_create",
    title: "Create event draft",
    feature: "events",
    permission: EDIT,
    description:
      "Create a new event as a draft (nothing is posted publicly). Gets the site's default announcements unless " +
      "useDefaultAnnouncements is false. Submit it for review with events_submit_for_review when it's ready.",
    inputSchema: {
      type: "object",
      properties: {
        ...EVENT_FIELDS,
        useDefaultAnnouncements: {
          type: "boolean",
          description: "Attach the site-wide default event announcements (default true), as the dashboard does.",
        },
        idempotencyKey: {
          type: "string",
          description: "Optional client key: if the same key is sent again within 10 minutes, the original result is returned instead of creating a duplicate.",
        },
      },
      required: ["title", "startAt", "endAt", "timezone"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
    async handler(args, ctx) {
      requireAny(ctx.user, EDIT, "create events");
      const idempotency = idempotencyScope(ctx, "events_create");
      const prior = checkIdempotency(args.idempotencyKey, idempotency);
      if (prior) return prior;
      const body = await eventBody(args);
      const created = await api(ctx, { method: "POST", url: "/api/events/create", body, user: ctx.user });
      const eventId = created.data?.eventId;

      let announcementNote = "No default announcements attached.";
      if (eventId && args.useDefaultAnnouncements !== false) {
        const defaults = await getDefaultAnnouncements();
        if (defaults.length) {
          await api(ctx, {
            method: "POST",
            url: "/api/events/announcements/update",
            body: { eventId, announcements: defaults },
            user: ctx.user,
          });
          announcementNote = `Attached ${defaults.length} default announcement(s).`;
        }
      }

      const result = { message: `Draft created. ${announcementNote}`, event: summarise(await loadEvent(eventId)) };
      storeIdempotency(args.idempotencyKey, result, idempotency);
      return result;
    },
  },
  {
    name: "events_update",
    title: "Update event",
    feature: "events",
    permission: EDIT,
    description:
      "Change an event's details. Only the fields given are changed. Approved and published events can only be " +
      "changed by reviewers; editing a published event also updates its Discord post and scheduled event.",
    inputSchema: {
      type: "object",
      properties: { ...eventIdArg, ...EVENT_FIELDS },
      required: ["eventId"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
    async handler(args, ctx) {
      requireAny(ctx.user, EDIT, "edit events");
      const existing = await loadEvent(args.eventId);
      const body = { eventId: args.eventId, ...(await eventBody(args)) };
      if (Object.keys(body).length === 1) throw new ToolError("Nothing to change: give at least one field.");

      const url = existing.status === "published" ? "/api/events/update-published" : "/api/events/update";
      const result = await api(ctx, { method: "POST", url, body, user: ctx.user });
      return { message: result.message, event: summarise(await loadEvent(args.eventId)) };
    },
  },
  {
    name: "events_submit_for_review",
    title: "Submit event for review",
    feature: "events",
    permission: EDIT,
    description: "Send a draft event to the reviewers. Posts a review request in the review channel.",
    inputSchema: { type: "object", properties: eventIdArg, required: ["eventId"] },
    annotations: { readOnlyHint: false, destructiveHint: false },
    async handler({ eventId }, ctx) {
      requireAny(ctx.user, EDIT, "submit events for review");
      const result = await api(ctx, { method: "POST", url: "/api/events/submit-review", body: { eventId }, user: ctx.user });
      return { message: result.message, event: summarise(await loadEvent(eventId)) };
    },
  },
  {
    name: "events_approve",
    title: "Approve and publish event",
    feature: "events",
    permission: REVIEW,
    description:
      "Approve an event that is awaiting review. This publishes it immediately: it goes live on the website and " +
      "its Discord announcement and scheduled event are posted.",
    inputSchema: { type: "object", properties: eventIdArg, required: ["eventId"] },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    async handler({ eventId }, ctx) {
      requireAny(ctx.user, REVIEW, "approve events");
      const result = await api(ctx, { method: "POST", url: "/api/events/approve", body: { eventId }, user: ctx.user });
      return { message: result.message, event: summarise(await loadEvent(eventId)) };
    },
  },
  {
    name: "events_reject",
    title: "Reject event",
    feature: "events",
    permission: REVIEW,
    description: "Send an event awaiting review back to its creator with a note.",
    inputSchema: {
      type: "object",
      properties: { ...eventIdArg, note: { type: "string", description: "What needs changing." } },
      required: ["eventId", "note"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
    async handler({ eventId, note }, ctx) {
      requireAny(ctx.user, REVIEW, "reject events");
      const result = await api(ctx, {
        method: "POST",
        url: "/api/events/reject",
        body: { eventId, rejectionNote: note },
        user: ctx.user,
      });
      return { message: result.message, event: summarise(await loadEvent(eventId)) };
    },
  },
  {
    name: "events_publish",
    title: "Publish event",
    feature: "events",
    permission: REVIEW,
    description:
      "Publish an event (puts it live on the website and Discord). Accepts draft, pending_review or approved events: " +
      "a draft or pending_review event is approved and published in one step, so a reviewer does not need to call " +
      "events_submit_for_review and events_approve separately.",
    inputSchema: { type: "object", properties: eventIdArg, required: ["eventId"] },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    async handler({ eventId }, ctx) {
      requireAny(ctx.user, REVIEW, "publish events");
      const existing = await loadEvent(eventId);
      if (["published", "cancelled", "archived", "rejected"].includes(existing.status)) {
        throw new ToolError(`Event #${eventId} is ${existing.status}; ${existing.status === "rejected" ? "edit and resubmit it instead" : "it cannot be published"}.`);
      }
      if (existing.status === "draft") {
        await api(ctx, { method: "POST", url: "/api/events/submit-review", body: { eventId }, user: ctx.user });
      }
      if (existing.status === "draft" || existing.status === "pending_review") {
        const result = await api(ctx, { method: "POST", url: "/api/events/approve", body: { eventId }, user: ctx.user });
        return { message: result.message || "Event approved and published.", event: summarise(await loadEvent(eventId)) };
      }
      const result = await api(ctx, { method: "POST", url: "/api/events/publish", body: { eventId }, user: ctx.user });
      return { message: result.message, event: summarise(await loadEvent(eventId)) };
    },
  },
  {
    name: "events_schedule_publish",
    title: "Schedule an event to publish",
    feature: "events",
    permission: REVIEW,
    description:
      "Schedule an event to go live at a set time, so nobody has to be online to press Publish. Creates a one-off " +
      "scheduler job with an event_publish action: at publishAt the event is approved if it still needs it, published, " +
      "and its on-publish actions run (Discord announcement, Discord scheduled event, website page). Set " +
      "suppressDiscordMessage when a separate scheduled announcement already covers the Discord post. publishAt must be " +
      "at least 15 minutes away and before the event starts. Pass addToJobId to add the publish step to an existing " +
      "launch job instead of creating a new one (it then runs at that job's time). To add more launch steps (unlock a " +
      "forum post, a broadcast), use scheduler_add_actions or forums_schedule_change. Confirm with the user first.",
    inputSchema: {
      type: "object",
      properties: {
        ...eventIdArg,
        publishAt: { type: "string", description: "ISO 8601 date-time with offset, e.g. 2026-12-01T09:00:00+11:00." },
        suppressDiscordMessage: { type: "boolean", description: "Skip the event's own Discord announcement message (default false)." },
        timezone: { type: "string", description: "IANA time zone for the job (default the event's, else Australia/Sydney)." },
        addToJobId: { type: "integer", minimum: 1, description: "Add the publish step to this existing scheduler job instead of creating one." },
      },
      required: ["eventId"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    async handler({ eventId, publishAt, suppressDiscordMessage = false, timezone, addToJobId }, ctx) {
      requireAny(ctx.user, REVIEW, "schedule events to publish");
      const event = await loadEvent(eventId);
      if (["published", "cancelled", "archived"].includes(event.status)) {
        throw new ToolError(`Event #${eventId} is ${event.status}; there is nothing to publish.`);
      }
      const action = { actionType: "event_publish", payload: { eventId: Number(eventId), suppressDiscordMessage: Boolean(suppressDiscordMessage) } };
      if (addToJobId) {
        const { getJob } = await import("../../../services/schedulerJobService.mjs");
        const job = await getJob(addToJobId);
        if (!job) throw new ToolError(`Job ${addToJobId} not found.`);
        if (event.startAt && job.nextRunAt && new Date(job.nextRunAt).getTime() >= new Date(event.startAt).getTime()) {
          throw new ToolError(`Job ${addToJobId} next runs at ${new Date(job.nextRunAt).toISOString()}, which is not before the event starts.`);
        }
        const { schedulerTools } = await import("./scheduler.mjs");
        const add = schedulerTools.find((t) => t.name === "scheduler_add_actions");
        const out = await add.handler({ id: addToJobId, actions: [action] }, ctx);
        return {
          message: `Event #${eventId} will be published when job ${addToJobId} runs.`,
          jobId: addToJobId,
          nextRunAt: out.job?.nextRunAt,
          event: summarise(event),
          steps: out.steps,
          manage: siteUrl(`/dashboard/scheduler/edit?id=${addToJobId}`),
        };
      }
      if (!publishAt) throw new ToolError("Pass publishAt, or addToJobId to add the step to an existing job.");
      const at = parseDateTime(publishAt, "publishAt");
      if (event.startAt && at.getTime() >= new Date(event.startAt).getTime()) {
        throw new ToolError("publishAt must be before the event starts.");
      }
      const { createJob, getJob } = await import("../../../services/schedulerJobService.mjs");
      let jobId;
      try {
        jobId = await createJob(
          {
            title: `Publish event #${eventId}: ${event.title}`.slice(0, 190),
            description: "Created by events_schedule_publish.",
            enabled: true,
            scheduleType: "once",
            runAt: at.toISOString(),
            timezone: timezone || event.timezone || "Australia/Sydney",
            actions: [action],
          },
          ctx.user.userId,
          { minLeadMinutes: 15 }
        );
      } catch (error) {
        throw new ToolError(error?.errors?.join(" ") || error?.message || String(error));
      }
      const job = await getJob(jobId);
      return {
        message: `Event #${eventId} will be published at ${at.toISOString()}.`,
        jobId,
        nextRunAt: job?.nextRunAt || at.toISOString(),
        event: summarise(event),
        manage: siteUrl(`/dashboard/scheduler/edit?id=${jobId}`),
      };
    },
  },
  {
    name: "events_cancel",
    title: "Cancel event",
    feature: "events",
    permission: EDIT,
    description:
      "Cancel an event. For a published event this posts a cancellation in Discord and cancels the Discord " +
      "scheduled event, so confirm with the user first. Only reviewers can cancel approved or published events.",
    inputSchema: {
      type: "object",
      properties: { ...eventIdArg, reason: { type: "string", description: "Reason shown with the cancellation." } },
      required: ["eventId"],
    },
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    async handler({ eventId, reason }, ctx) {
      requireAny(ctx.user, EDIT, "cancel events");
      const result = await api(ctx, {
        method: "POST",
        url: "/api/events/cancel",
        body: compact({ eventId, reason }),
        user: ctx.user,
      });
      return { message: result.message, event: summarise(await loadEvent(eventId)) };
    },
  },
  {
    name: "events_list_templates",
    title: "List event templates",
    feature: "events",
    permission: VIEW,
    description: "List the event templates (recurring or master events) that drafts can be generated from.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
    async handler() {
      const templates = await getTemplates();
      return templates.map((t) => ({
        templateId: t.templateId,
        title: t.title,
        recurrenceType: t.recurrenceType,
        recurrenceDays: t.recurrenceDays,
        defaultStartTime: t.defaultStartTime,
        defaultEndTime: t.defaultEndTime,
        timezone: t.timezone,
        active: t.isActive,
      }));
    },
  },
  {
    name: "events_create_from_template",
    title: "Create event from template",
    feature: "events",
    permission: EDIT,
    description:
      "Generate a draft event from a template. Give a date (YYYY-MM-DD), or leave it out to use the template's next scheduled date.",
    inputSchema: {
      type: "object",
      properties: {
        templateId: { type: "integer", minimum: 1 },
        date: { type: "string", description: "Event date as YYYY-MM-DD. Required for master (one-off) templates." },
      },
      required: ["templateId"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
    async handler({ templateId, date }, ctx) {
      requireAny(ctx.user, EDIT, "create events");
      if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new ToolError('"date" must look like 2026-11-20.');
      const result = await api(ctx, {
        method: "POST",
        url: "/api/events/templates/generate-draft",
        body: compact({ templateId, targetDate: date }),
        user: ctx.user,
      });
      const eventId = result.data?.eventId;
      return { message: result.message, event: eventId ? summarise(await loadEvent(eventId)) : result.data };
    },
  },
  {
    name: "events_create_series",
    title: "Create a series of event drafts",
    feature: "events",
    permission: EDIT,
    description:
      "Create multiple event drafts at once from a list of dates and times, sharing the same title, description and " +
      "settings. Each entry in `dates` has a startAt and endAt; all other fields come from the shared properties. " +
      "Returns all created drafts. Title may include {n} for the event number (1-based). Useful for multi-part series " +
      "like a seven-week Bible study.",
    inputSchema: {
      type: "object",
      properties: {
        ...EVENT_FIELDS,
        dates: {
          type: "array",
          items: {
            type: "object",
            properties: {
              startAt: { type: "string", description: "ISO 8601 start time." },
              endAt: { type: "string", description: "ISO 8601 end time." },
              title: { type: "string", description: "Override the shared title for this event." },
            },
            required: ["startAt", "endAt"],
          },
          minItems: 1,
          maxItems: 52,
          description: "One entry per event in the series.",
        },
        useDefaultAnnouncements: {
          type: "boolean",
          description: "Attach default announcements to each event (default true).",
        },
        idempotencyKey: {
          type: "string",
          description: "Optional client key: if the same key is sent again within 10 minutes, the original result is returned.",
        },
      },
      required: ["title", "timezone", "dates"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
    async handler(args, ctx) {
      requireAny(ctx.user, EDIT, "create events");
      const idempotency = idempotencyScope(ctx, "events_create_series");
      const prior = checkIdempotency(args.idempotencyKey, idempotency);
      if (prior) return prior;
      if (!args.dates?.length) throw new ToolError("dates must have at least one entry.");
      const defaults = args.useDefaultAnnouncements !== false
        ? await getDefaultAnnouncements()
        : [];

      const created = [];
      for (let i = 0; i < args.dates.length; i++) {
        const entry = args.dates[i];
        const title = (entry.title || args.title).replace(/\{n\}/g, String(i + 1));
        const body = await eventBody({
          ...args,
          title,
          startAt: entry.startAt,
          endAt: entry.endAt,
        });
        const result = await api(ctx, { method: "POST", url: "/api/events/create", body, user: ctx.user });
        const eventId = result.data?.eventId;
        if (eventId && defaults.length) {
          await api(ctx, {
            method: "POST",
            url: "/api/events/announcements/update",
            body: { eventId, announcements: defaults },
            user: ctx.user,
          }).catch(() => {});
        }
        if (eventId) created.push(summarise(await loadEvent(eventId)));
      }
      const result = { message: `Created ${created.length} draft event(s).`, events: created };
      storeIdempotency(args.idempotencyKey, result, idempotency);
      return result;
    },
  },
  {
    name: "events_bulk_update",
    title: "Update multiple events",
    feature: "events",
    permission: EDIT,
    description:
      "Update the same field(s) across multiple events at once. Give an array of eventIds and the fields to set on all " +
      "of them. Only the fields given are changed, same as events_update. Useful for setting a shared banner, title " +
      "prefix, or location across a series.",
    inputSchema: {
      type: "object",
      properties: {
        eventIds: {
          type: "array",
          items: { type: "integer", minimum: 1 },
          minItems: 1,
          maxItems: 52,
          description: "Events to update.",
        },
        ...EVENT_FIELDS,
      },
      required: ["eventIds"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
    async handler(args, ctx) {
      requireAny(ctx.user, EDIT, "edit events");
      const { eventIds, ...fields } = args;
      const body = await eventBody(fields);
      if (Object.keys(body).length === 0) throw new ToolError("Nothing to change: give at least one field.");

      const results = [];
      for (const eventId of eventIds) {
        const existing = await loadEvent(eventId);
        const url = existing.status === "published" ? "/api/events/update-published" : "/api/events/update";
        await api(ctx, { method: "POST", url, body: { eventId, ...body }, user: ctx.user });
        results.push(summarise(await loadEvent(eventId)));
      }
      return { message: `Updated ${results.length} event(s).`, events: results };
    },
  },
  {
    name: "events_set_hosts",
    title: "Set hosts on one or more events",
    feature: "events",
    permission: EDIT,
    description:
      "Replace the host list on one or more events. Accepts usernames, user ids, or objects with username/userId and " +
      "an optional role. Useful for setting or changing hosts across a whole series in one call.",
    inputSchema: {
      type: "object",
      properties: {
        eventIds: {
          type: "array",
          items: { type: "integer", minimum: 1 },
          minItems: 1,
          maxItems: 52,
          description: "Events to update.",
        },
        hosts: {
          type: "array",
          items: {
            oneOf: [
              { type: "string", description: "Username or user id." },
              {
                type: "object",
                properties: {
                  username: { type: "string" },
                  userId: { type: "integer" },
                  role: { type: "string", description: "e.g. host, cohost, guest (default host)." },
                },
              },
            ],
          },
          description: "The hosts to set on every event in eventIds.",
        },
      },
      required: ["eventIds", "hosts"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
    async handler({ eventIds, hosts }, ctx) {
      requireAny(ctx.user, EDIT, "edit events");
      const resolved = await resolveHosts(hosts);
      if (!resolved || !resolved.length) throw new ToolError("At least one host is required.");

      const results = [];
      for (const eventId of eventIds) {
        const existing = await loadEvent(eventId);
        const url = existing.status === "published" ? "/api/events/update-published" : "/api/events/update";
        await api(ctx, { method: "POST", url, body: { eventId, hosts: resolved }, user: ctx.user });
        results.push(summarise(await loadEvent(eventId)));
      }
      return { message: `Set hosts on ${results.length} event(s).`, events: results };
    },
  },
];
