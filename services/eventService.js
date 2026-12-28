import { isAllowedUrl } from "../lib/navigation/menus.mjs";
/**
 * Event Service
 * Core CRUD operations and lifecycle management for the Events Calendar module.
 */

import { resetReminders } from "../controllers/eventAttendeeController.js";
import { prisma } from "../controllers/databaseController.js";
import { sanitizeForumHtml } from "../lib/htmlSanitize.js";
import { EVENT_VISIBILITY, normaliseRankSlugs } from "../lib/eventAccess.js";
import {
  SITE_ANNOUNCEMENT_PLATFORMS,
  announcementKey,
  announcementSendTime,
  discordScheduledFor,
  missingDefaults,
  parseOffsetMinutes,
  siteAnnouncementWindow,
} from "../lib/eventAnnouncements.js";

// Valid status transitions
const STATUS_TRANSITIONS = {
  draft: ["pending_review", "cancelled"],
  pending_review: ["approved", "rejected", "draft"],
  approved: ["published", "rejected", "draft"],
  published: ["cancelled", "archived"],
  rejected: ["draft"],
  cancelled: ["archived"],
  archived: [],
};

/**
 * Generate a URL-safe slug from a title + date, ensuring uniqueness.
 */
async function generateSlug(title, startAt, existingSlug = null) {
  const base = title
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .substring(0, 80);

  const datePart = new Date(startAt).toISOString().slice(0, 10);
  let candidate = `${base}-${datePart}`;

  if (existingSlug && existingSlug === candidate) return candidate;

  let suffix = 0;
  const MAX_ITERATIONS = 100;
  while (suffix <= MAX_ITERATIONS) {
    const slug = suffix === 0 ? candidate : `${candidate}-${suffix}`;
    const existing = await prisma.events.findUnique({ where: { slug } });
    if (!existing || (existingSlug && existing.slug === existingSlug)) {
      return slug;
    }
    suffix++;
  }
  return `${candidate}-${Date.now()}`;
}

/**
 * Keep an event's announcements in step with its start and end time. Called
 * whenever either changes, and after announcements are added.
 *
 * Every unsent announcement carries its planned send time in scheduledFor --
 * on unpublished events too, so the event page shows when each one will go
 * out. Only published events are ever sent (getDueAnnouncements), so a time
 * on a draft is a plan, not a send. On a published event, site announcements
 * already put up (MOTD, tip, web, popup) have their display window moved.
 *
 * `previous` is the event's start/end before the change, used to find site
 * announcements created before they were linked to their event.
 */
async function recalculateAnnouncementSchedules(eventId, previous = null) {
  const event = await prisma.events.findUnique({ where: { eventId } });
  if (!event) return;
  const published = event.status === "published";

  if (published) {
    await linkLegacySiteAnnouncements(eventId, previous || event);
    await cancelDuplicatesOfSent(eventId);
  }

  const announcements = await prisma.event_announcements.findMany({ where: { eventId } });

  for (const ann of announcements) {
    const platform = ann.platform || "discord";

    if (ann.status === "pending") {
      // on_publish has no time of its own until the event is published
      if (ann.triggerType === "on_publish") {
        if (!published && ann.scheduledFor) {
          await prisma.event_announcements.update({ where: { id: ann.id }, data: { scheduledFor: null } });
        }
        continue;
      }
      const scheduledFor = published && platform === "discord"
        ? discordScheduledFor(ann, event.startAt, event.endAt)
        : announcementSendTime(ann, event.startAt, event.endAt);
      await prisma.event_announcements.update({ where: { id: ann.id }, data: { scheduledFor } });
    } else if (published && ann.status === "sent" && ann.linkedAnnouncementId) {
      const window = siteAnnouncementWindow(ann, event.startAt, event.endAt);
      await prisma.announcements.updateMany({
        where: { announcementId: ann.linkedAnnouncementId },
        data: { ...window, updatedDate: new Date() },
      });
      if (ann.triggerType !== "on_publish" && window.startDate) {
        await prisma.event_announcements.update({ where: { id: ann.id }, data: { scheduledFor: window.startDate } });
      }
    }
  }

  if (!published) return;

  for (const ann of await legacyQueuedDiscordAnnouncements(eventId)) {
    if (ann.triggerType === "on_publish") continue;
    const scheduledFor = discordScheduledFor(ann, event.startAt, event.endAt);
    if (!scheduledFor) continue;
    // The pre-cron Discord queue (scheduledDiscordMessages) was migrated into the
    // unified scheduler and dropped in 0082, so there is no longer a queue row to
    // reschedule here; we still keep event_announcements in sync.
    await prisma.event_announcements.update({ where: { id: ann.id }, data: { scheduledFor } });
  }
}

/**
 * Discord announcements of events published before announcements were sent by
 * the event announcement cron: they were copied into scheduledDiscordMessages
 * and marked "sent" at publish time without a sentAt. Matched back to their
 * queue entry by channel and send time, so cancel and reschedule reach them.
 */
async function legacyQueuedDiscordAnnouncements(eventId) {
  return prisma.event_announcements.findMany({
    where: {
      eventId,
      platform: "discord",
      status: "sent",
      sentAt: null,
      scheduledFor: { gt: new Date() },
      channelId: { not: null },
    },
  });
}

/**
 * Site announcements created at publish before they were linked to their
 * event (no linkedAnnouncementId). Found by what they were created with --
 * type, body and the display window worked out from the event's times at the
 * time (`times`) -- and linked, so moving or cancelling the event reaches
 * them from now on.
 */
async function linkLegacySiteAnnouncements(eventId, times) {
  const unlinked = await prisma.event_announcements.findMany({
    where: {
      eventId,
      status: "sent",
      linkedAnnouncementId: null,
      platform: { in: SITE_ANNOUNCEMENT_PLATFORMS },
    },
  });

  for (const ann of unlinked) {
    const window = siteAnnouncementWindow(ann, times.startAt, times.endAt);
    const match = await prisma.announcements.findFirst({
      where: {
        announcementType: ann.platform,
        body: ann.body || null,
        startDate: window.startDate,
        endDate: window.endDate,
      },
      orderBy: { announcementId: "desc" },
    });
    if (match) {
      await prisma.event_announcements.update({
        where: { id: ann.id },
        data: { linkedAnnouncementId: match.announcementId },
      });
    }
  }
}

/**
 * Stop everything an event still has queued: unsent Discord announcements are
 * cancelled and site announcements it created are switched off.
 */
async function stopEventAnnouncements(eventId) {
  const event = await prisma.events.findUnique({ where: { eventId } });
  if (event) await linkLegacySiteAnnouncements(eventId, event);

  await prisma.event_announcements.updateMany({
    where: { eventId, status: "pending" },
    data: { status: "cancelled" },
  });

  for (const ann of await legacyQueuedDiscordAnnouncements(eventId)) {
    // scheduledDiscordMessages was migrated into the unified scheduler and
    // dropped in 0082; only the event_announcements record is updated now.
    await prisma.event_announcements.update({ where: { id: ann.id }, data: { status: "cancelled" } });
  }

  const linked = await prisma.event_announcements.findMany({
    where: { eventId, linkedAnnouncementId: { not: null } },
    select: { linkedAnnouncementId: true },
  });
  if (linked.length > 0) {
    await prisma.announcements.updateMany({
      where: { announcementId: { in: linked.map((l) => l.linkedAnnouncementId) } },
      data: { enabled: false, updatedDate: new Date() },
    });
  }
}

/**
 * Write an audit log entry for an event.
 */
export async function logEventAudit(eventId, actorId, actorName, action, details = null, before = null, after = null) {
  await prisma.event_audit_logs.create({
    data: {
      eventId,
      actorId: actorId || null,
      actorName: actorName || null,
      action,
      details: details || null,
      beforeSnapshot: before || undefined,
      afterSnapshot: after || undefined,
    },
  });
}

/**
 * Replace an event's allowed-rank list.
 *
 * Delete-then-insert rather than a diff: the list is a handful of rows edited
 * by hand in the dashboard, so the simpler form is worth more than the saved
 * writes.
 */
async function syncRankAccess(eventId, slugs) {
  const rankSlugs = normaliseRankSlugs(slugs);

  // One transaction: a rank event with no rankAccess rows is treated as
  // public (publicVisibilityWhere), so a failed insert or a read between the
  // delete and the insert must never see the list empty.
  await prisma.$transaction(async (tx) => {
    await tx.event_rank_access.deleteMany({ where: { eventId: parseInt(eventId) } });
    if (rankSlugs.length > 0) {
      await tx.event_rank_access.createMany({
        data: rankSlugs.map((rankSlug) => ({ eventId: parseInt(eventId), rankSlug })),
      });
    }
  });

  return rankSlugs;
}

/** Fall back to "public" for anything not in the known set, so a bad payload cannot invent a visibility. */
function coerceVisibility(value, fallback = "public") {
  const v = String(value ?? "").trim().toLowerCase();
  return EVENT_VISIBILITY.includes(v) ? v : fallback;
}

/**
 * Get a list of events with optional filters.
 */
export async function getEvents({
  status = null,
  statuses = null,
  eventType = null,
  visibility = null,
  search = null,
  templateId = null,
  includeDeleted = false,
  hidePast = false,
  page = 1,
  limit = 50,
} = {}) {
  const where = {};

  if (!includeDeleted) where.deletedAt = null;
  if (statuses && statuses.length > 0) {
    where.status = { in: statuses };
  } else if (status) {
    where.status = status;
  }
  if (hidePast) where.endAt = { gte: new Date() };
  if (eventType) where.eventType = eventType;
  if (visibility) where.visibility = visibility;
  if (templateId) where.templateId = templateId;

  if (search) {
    where.OR = [
      { title: { contains: search } },
      { description: { contains: search } },
    ];
  }

  const [total, events] = await Promise.all([
    prisma.events.count({ where }),
    prisma.events.findMany({
      where,
      include: {
        hosts: true,
        template: { select: { templateId: true, title: true } },
        rankAccess: true,
      },
      orderBy: { startAt: "asc" },
      skip: (page - 1) * limit,
      take: limit,
    }),
  ]);

  return { total, events, page, limit };
}

/**
 * Get events within a date range for calendar view.
 */
export async function getEventsInRange(startDate, endDate, includeDeleted = false) {
  const start = new Date(startDate);
  const end = new Date(endDate);
  if (isNaN(start.getTime()) || isNaN(end.getTime())) {
    throw new Error(`Invalid date range: start=${startDate}, end=${endDate}`);
  }

  const where = {
    startAt: { lt: end },
    endAt: { gt: start },
  };
  if (!includeDeleted) where.deletedAt = null;

  return prisma.events.findMany({
    where,
    include: { hosts: true, rankAccess: true },
    orderBy: { startAt: "asc" },
  });
}

/**
 * Get a single event by ID with full relations.
 */
export async function getEventById(eventId, includeDeleted = false) {
  const event = await prisma.events.findUnique({
    where: { eventId: parseInt(eventId) },
    include: {
      hosts: true,
      actions: true,
      announcements: { orderBy: { scheduledFor: "asc" } },
      auditLogs: { orderBy: { createdAt: "desc" }, take: 50 },
      template: { select: { templateId: true, title: true } },
      rankAccess: true,
    },
  });

  if (!event) return null;
  if (!includeDeleted && event.deletedAt) return null;

  return event;
}

/**
 * The `where` fragment describing which published events a given visitor is
 * allowed to see *at all* (they may still only get a locked teaser).
 *
 * Done in SQL rather than by filtering the result set in JS so pagination
 * counts stay correct — post-filtering would hand the listing page a short
 * page and a total that includes events the visitor can never see.
 *
 * @param viewerRanks Normalised rank slugs from lib/eventAccess.js.
 * @param isStaff     Staff see rank-locked and private events unredacted.
 */
function publicVisibilityWhere(viewerRanks = [], isStaff = false) {
  if (isStaff) return {};

  const clauses = [
    { visibility: "public" },
    // Locked but advertised — rendered as a teaser with an unlock prompt.
    { visibility: "rank", teaserPublic: true },
    // A rank-locked event with no ranks chosen locks out the people it was
    // built for, so it falls back to public rather than vanishing.
    { visibility: "rank", rankAccess: { none: {} } },
  ];

  if (viewerRanks.length > 0) {
    clauses.push({
      visibility: "rank",
      rankAccess: { some: { rankSlug: { in: viewerRanks } } },
    });
  }

  return { OR: clauses };
}

/**
 * Get a single published event by slug (public-facing).
 *
 * Returns rank-locked events too — deciding whether to redact them is the
 * route's job, via resolveEventAccess() — but still withholds 'private' ones
 * from non-staff.
 */
export async function getPublishedEventBySlug(slug, viewerRanks = [], isStaff = false) {
  return prisma.events.findFirst({
    where: {
      slug,
      status: "published",
      deletedAt: null,
      ...publicVisibilityWhere(viewerRanks, isStaff),
    },
    include: { hosts: true, rankAccess: true },
  });
}

/**
 * Get upcoming published events for the public listing.
 */
export async function getUpcomingPublishedEvents(limit = 20, viewerRanks = [], isStaff = false) {
  return prisma.events.findMany({
    where: {
      status: "published",
      deletedAt: null,
      endAt: { gte: new Date() },
      ...publicVisibilityWhere(viewerRanks, isStaff),
    },
    include: { hosts: true, rankAccess: true },
    orderBy: { startAt: "asc" },
    take: limit,
  });
}

/**
 * Get all published events for listing (past + upcoming).
 */
export async function getAllPublishedEvents(page = 1, limit = 20, viewerRanks = [], isStaff = false) {
  const where = {
    status: "published",
    deletedAt: null,
    ...publicVisibilityWhere(viewerRanks, isStaff),
  };
  const [total, events] = await Promise.all([
    prisma.events.count({ where }),
    prisma.events.findMany({
      where,
      include: { hosts: true, rankAccess: true },
      orderBy: { startAt: "desc" },
      skip: (page - 1) * limit,
      take: limit,
    }),
  ]);
  return { total, events, page, limit };
}

/**
 * Create a new event draft.
 */
export async function createEvent(data, actorId, actorName) {
  const slug = await generateSlug(data.title, data.startAt);

  const event = await prisma.events.create({
    data: {
      title: data.title,
      slug,
      description: data.description ? sanitizeForumHtml(data.description) : null,
      teaserDescription: data.teaserDescription ? sanitizeForumHtml(data.teaserDescription) : null,
      eventType: data.eventType || "once",
      startAt: new Date(data.startAt),
      endAt: new Date(data.endAt),
      timezone: data.timezone || "UTC",
      status: "draft",
      visibility: coerceVisibility(data.visibility),
      teaserPublic: data.teaserPublic !== undefined ? Boolean(data.teaserPublic) : true,
      locationLabel: data.locationLabel || null,
      locationType: data.locationType || null,
      locationDiscordChannelId: data.locationDiscordChannelId || null,
      serverName: data.serverName || null,
      serverIp: data.serverIp || null,
      externalLinks: sanitiseExternalLinks(data.externalLinks),
      bannerUrl: data.bannerUrl || null,
      logoUrl: data.logoUrl || null,
      tags: data.tags || undefined,
      featured: data.featured || false,
      creatorId: actorId,
      // Form posts send the template's ID as a string ("3"); the column is an Int.
      templateId: Number.parseInt(data.templateId, 10) || null,
    },
  });

  // Allowed ranks (only meaningful for visibility === "rank", but stored
  // either way so switching visibility back and forth keeps the selection)
  if (data.allowedRanks !== undefined) {
    await syncRankAccess(event.eventId, data.allowedRanks);
  }

  // Create hosts
  if (Array.isArray(data.hosts) && data.hosts.length > 0) {
    await prisma.event_hosts.createMany({
      data: data.hosts.map((h) => ({
        eventId: event.eventId,
        userId: h.userId ? parseInt(h.userId) : null,
        discordUserId: h.discordUserId || null,
        displayName: h.displayName || null,
        role: h.role || "host",
      })),
    });
  }

  // Create default actions
  const defaultActions = [
    { actionType: "discord_message", trigger: "on_publish", enabled: true, config: {} },
    { actionType: "discord_guild_event", trigger: "on_publish", enabled: true, config: {} },
    { actionType: "website_page", trigger: "on_publish", enabled: true, config: {} },
    { actionType: "discord_message", trigger: "on_update", enabled: true, config: {} },
    { actionType: "discord_guild_event", trigger: "on_update", enabled: true, config: {} },
    { actionType: "discord_message", trigger: "on_cancel", enabled: true, config: {} },
    { actionType: "discord_guild_event", trigger: "on_cancel", enabled: true, config: {} },
  ];
  await prisma.event_actions.createMany({
    data: defaultActions.map((a) => ({ ...a, eventId: event.eventId })),
  });

  await logEventAudit(event.eventId, actorId, actorName, "created", "Event draft created");

  return event;
}

/**
 * Update an event draft (allowed for draft/rejected status).
 */
export async function updateEvent(eventId, data, actorId, actorName) {
  const existing = await getEventById(eventId);
  if (!existing) throw new Error("Event not found");

  const updateData = {};

  if (data.title !== undefined) {
    updateData.title = data.title;
    updateData.slug = await generateSlug(data.title, data.startAt || existing.startAt, existing.slug);
  }
  // Summernote rich text — sanitized on write because events-view.ejs renders
  // it unescaped (<%- ev.description %>).
  if (data.description !== undefined)
    updateData.description = data.description ? sanitizeForumHtml(data.description) : null;
  // Rendered unescaped wherever a locked event is shown, so sanitized on write
  // for the same reason as description.
  if (data.teaserDescription !== undefined)
    updateData.teaserDescription = data.teaserDescription
      ? sanitizeForumHtml(data.teaserDescription)
      : null;
  if (data.eventType !== undefined) updateData.eventType = data.eventType;
  if (data.startAt !== undefined) updateData.startAt = new Date(data.startAt);
  if (data.endAt !== undefined) updateData.endAt = new Date(data.endAt);
  if (data.timezone !== undefined) updateData.timezone = data.timezone;
  if (data.visibility !== undefined)
    updateData.visibility = coerceVisibility(data.visibility, existing.visibility);
  if (data.teaserPublic !== undefined) updateData.teaserPublic = Boolean(data.teaserPublic);
  if (data.locationLabel !== undefined) updateData.locationLabel = data.locationLabel;
  if (data.locationType !== undefined) updateData.locationType = data.locationType || null;
  if (data.locationDiscordChannelId !== undefined) updateData.locationDiscordChannelId = data.locationDiscordChannelId || null;
  if (data.serverName !== undefined) updateData.serverName = data.serverName;
  if (data.serverIp !== undefined) updateData.serverIp = data.serverIp;
  if (data.externalLinks !== undefined) updateData.externalLinks = sanitiseExternalLinks(data.externalLinks) ?? [];
  if (data.bannerUrl !== undefined) updateData.bannerUrl = data.bannerUrl;
  if (data.logoUrl !== undefined) updateData.logoUrl = data.logoUrl;
  if (data.tags !== undefined) updateData.tags = data.tags;
  if (data.featured !== undefined) updateData.featured = data.featured;

  const updated = await prisma.events.update({
    where: { eventId: parseInt(eventId) },
    data: updateData,
  });

  // Update allowed ranks if provided
  if (data.allowedRanks !== undefined) {
    await syncRankAccess(eventId, data.allowedRanks);
  }

  // Update hosts if provided
  if (Array.isArray(data.hosts)) {
    // Replace the host list atomically so a failed insert cannot leave the
    // event with no hosts.
    await prisma.$transaction(async (tx) => {
      await tx.event_hosts.deleteMany({ where: { eventId: parseInt(eventId) } });
      if (data.hosts.length > 0) {
        await tx.event_hosts.createMany({
          data: data.hosts.map((h) => ({
            eventId: parseInt(eventId),
            userId: h.userId ? parseInt(h.userId) : null,
            discordUserId: h.discordUserId || null,
            displayName: h.displayName || null,
            role: h.role || "host",
          })),
        });
      }
    });
  }

  if (updateData.startAt && updateData.startAt.getTime() !== new Date(existing.startAt).getTime()) {
    await resetReminders(parseInt(eventId));
  }

  // Move the announcements with the event -- whichever end moved, since
  // after_event ones hang off the end time.
  const timeChanged =
    (updateData.startAt && updateData.startAt.getTime() !== new Date(existing.startAt).getTime()) ||
    (updateData.endAt && updateData.endAt.getTime() !== new Date(existing.endAt).getTime());
  if (timeChanged) {
    await recalculateAnnouncementSchedules(parseInt(eventId), { startAt: existing.startAt, endAt: existing.endAt });
  }

  await logEventAudit(
    parseInt(eventId),
    actorId,
    actorName,
    "updated",
    "Event details updated",
    { title: existing.title, status: existing.status },
    { title: updated.title, status: updated.status }
  );

  return updated;
}

/**
 * Submit a draft event for review.
 */
export async function submitForReview(eventId, actorId, actorName) {
  const event = await getEventById(eventId);
  if (!event) throw new Error("Event not found");

  // Conditional update so two concurrent submits (double-click, stale tab)
  // can't both pass the status check and both notify reviewers.
  const { count } = await prisma.events.updateMany({
    where: { eventId: parseInt(eventId), status: { in: ["draft", "rejected"] } },
    data: { status: "pending_review" },
  });

  if (count === 0) {
    const current = await getEventById(eventId);
    // Already submitted -- the caller's intent is satisfied, so not an error.
    if (current?.status === "pending_review") return { ...current, alreadySubmitted: true };
    throw new Error(`Cannot submit event in status '${current?.status ?? event.status}' for review`);
  }

  await logEventAudit(parseInt(eventId), actorId, actorName, "submitted_for_review", "Event submitted for review");

  return getEventById(eventId);
}

/**
 * Approve an event (admin action).
 */
/**
 * Refuse to approve or publish an event that has already started: its
 * announcements would all be in the past and Discord will not schedule it.
 */
function assertStartsInFuture(event, action) {
  const start = new Date(event.startAt);
  if (!Number.isNaN(start.getTime()) && start.getTime() <= Date.now()) {
    throw new Error(
      `Cannot ${action} an event whose start time has already passed. Change the date and time first.`
    );
  }
}

export async function approveEvent(eventId, reviewerId, reviewerName) {
  const id = parseInt(eventId);
  const event = await getEventById(eventId);
  if (!event) throw new Error("Event not found");
  if (event.status !== "pending_review") {
    throw new Error(`Cannot approve event in status '${event.status}'`);
  }
  assertStartsInFuture(event, "approve");

  const { count } = await prisma.events.updateMany({
    where: { eventId: id, status: "pending_review" },
    data: {
      status: "approved",
      reviewerId,
      approvedAt: new Date(),
      rejectionNote: null,
    },
  });

  if (count === 0) {
    const current = await getEventById(eventId);
    if (current?.status === "approved" || current?.status === "published") return current;
    throw new Error(`Cannot approve event in status '${current?.status ?? event.status}'`);
  }

  await logEventAudit(id, reviewerId, reviewerName, "approved", "Event approved");

  return publishEvent(eventId, reviewerId, reviewerName);
}

/**
 * Revert a pending_review event back to draft (reviewer action).
 */
export async function revertToDraft(eventId, actorId, actorName) {
  const event = await getEventById(eventId);
  if (!event) throw new Error("Event not found");
  if (event.status !== "pending_review") {
    throw new Error(`Cannot revert event in status '${event.status}' to draft`);
  }

  const updated = await prisma.events.update({
    where: { eventId: parseInt(eventId) },
    data: { status: "draft" },
  });

  await logEventAudit(
    parseInt(eventId),
    actorId,
    actorName,
    "reverted_to_draft",
    "Event reverted from review back to draft"
  );

  return updated;
}

/**
 * Reject an event (admin action).
 */
export async function rejectEvent(eventId, reviewerId, reviewerName, rejectionNote) {
  const id = parseInt(eventId);
  const event = await getEventById(eventId);
  if (!event) throw new Error("Event not found");
  if (event.status !== "pending_review") {
    throw new Error(`Cannot reject event in status '${event.status}'`);
  }

  const { count } = await prisma.events.updateMany({
    where: { eventId: id, status: "pending_review" },
    data: {
      status: "rejected",
      reviewerId,
      rejectionNote: rejectionNote || null,
    },
  });

  if (count === 0) {
    const current = await getEventById(eventId);
    if (current?.status === "rejected") return current;
    throw new Error(`Cannot reject event in status '${current?.status ?? event.status}'`);
  }

  await logEventAudit(
    id,
    reviewerId,
    reviewerName,
    "rejected",
    `Event rejected: ${rejectionNote || "No reason provided"}`
  );

  return prisma.events.findUnique({ where: { eventId: id } });
}

/**
 * Revert an approved or pending-review event back to draft so the creator
 * can make further changes before resubmitting.
 */
export async function revertEventToDraft(eventId, reviewerId, reviewerName) {
  const event = await getEventById(eventId);
  if (!event) throw new Error("Event not found");
  if (!["pending_review", "approved"].includes(event.status)) {
    throw new Error(`Cannot revert event in status '${event.status}' to draft`);
  }

  const updated = await prisma.events.update({
    where: { eventId: parseInt(eventId) },
    data: {
      status: "draft",
      reviewerId: null,
      rejectionNote: null,
    },
  });

  await logEventAudit(
    parseInt(eventId),
    reviewerId,
    reviewerName,
    "reverted_to_draft",
    `Event reverted to draft from '${event.status}'`
  );

  return updated;
}

/**
 * Publish an event (transitions approved → published).
 * Triggers downstream sync actions.
 */

/**
 * External links are rendered as plain hrefs on the public event page, so a
 * `javascript:` URL entered by an editor would run for every visitor. Keep
 * only entries whose url is a site path, http(s) or mailto.
 */
function sanitiseExternalLinks(links) {
  if (links === undefined || links === null) return undefined;
  let list = links;
  if (typeof list === "string") {
    try { list = JSON.parse(list); } catch { return []; }
  }
  if (!Array.isArray(list)) return [];
  return list
    .filter((l) => l && typeof l === "object" && isAllowedUrl(l.url))
    .map((l) => ({ ...l, url: String(l.url).trim() }));
}

export async function publishEvent(eventId, actorId, actorName) {
  const id = parseInt(eventId);
  const event = await getEventById(eventId);
  if (!event) throw new Error("Event not found");
  if (event.status !== "approved") {
    throw new Error(`Cannot publish event in status '${event.status}'`);
  }
  assertStartsInFuture(event, "publish");

  const { count } = await prisma.events.updateMany({
    where: { eventId: id, status: "approved" },
    data: { status: "published", publishedAt: new Date() },
  });

  if (count === 0) {
    const current = await getEventById(eventId);
    if (current?.status === "published") return current;
    throw new Error(`Cannot publish event in status '${current?.status ?? event.status}'`);
  }

  await scheduleAnnouncementsForEvent(event.eventId);

  await logEventAudit(id, actorId, actorName, "published", "Event published");

  return prisma.events.findUnique({ where: { eventId: id } });
}

/**
 * Update a published event and mark it for downstream re-sync.
 */
export async function updatePublishedEvent(eventId, data, actorId, actorName) {
  const existing = await getEventById(eventId);
  if (!existing) throw new Error("Event not found");
  if (existing.status !== "published") {
    throw new Error(`Event is not published (status: ${existing.status})`);
  }

  // updateEvent moves the announcements if the time changed
  const updated = await updateEvent(eventId, data, actorId, actorName);

  await logEventAudit(
    parseInt(eventId),
    actorId,
    actorName,
    "updated_published",
    "Published event updated — downstream sync required"
  );

  return updated;
}

/**
 * Cancel an event.
 */
export async function cancelEvent(eventId, actorId, actorName, reason = null) {
  const event = await getEventById(eventId);
  if (!event) throw new Error("Event not found");

  const allowed = ["draft", "pending_review", "approved", "published"];
  if (!allowed.includes(event.status)) {
    throw new Error(`Cannot cancel event in status '${event.status}'`);
  }

  const updated = await prisma.events.update({
    where: { eventId: parseInt(eventId) },
    data: { status: "cancelled", cancelledAt: new Date() },
  });

  await stopEventAnnouncements(parseInt(eventId));

  await logEventAudit(
    parseInt(eventId),
    actorId,
    actorName,
    "cancelled",
    reason ? `Event cancelled: ${reason}` : "Event cancelled"
  );

  return updated;
}

/**
 * Soft-delete an event.
 */
export async function deleteEvent(eventId, actorId, actorName) {
  const event = await getEventById(eventId, true);
  if (!event) throw new Error("Event not found");

  const updated = await prisma.events.update({
    where: { eventId: parseInt(eventId) },
    data: { deletedAt: new Date() },
  });

  await stopEventAnnouncements(parseInt(eventId));

  await logEventAudit(parseInt(eventId), actorId, actorName, "deleted", "Event soft-deleted");

  return updated;
}

/**
 * Archive an event.
 */
export async function archiveEvent(eventId, actorId, actorName) {
  const event = await getEventById(eventId);
  if (!event) throw new Error("Event not found");

  const updated = await prisma.events.update({
    where: { eventId: parseInt(eventId) },
    data: { status: "archived" },
  });

  await logEventAudit(parseInt(eventId), actorId, actorName, "archived", "Event archived");

  return updated;
}

/**
 * Update event sync status after Discord/website operations.
 */
export async function updateSyncStatus(eventId, platform, status, error = null, externalIds = {}) {
  const data = {};

  if (platform === "discord") {
    data.discordSyncStatus = status;
    data.discordSyncError = error || null;
    if (externalIds.discordMessageId !== undefined) data.discordMessageId = externalIds.discordMessageId;
    if (externalIds.discordGuildEventId !== undefined) data.discordGuildEventId = externalIds.discordGuildEventId;
    if (externalIds.discordChannelId !== undefined) data.discordChannelId = externalIds.discordChannelId;
  } else if (platform === "website") {
    data.websiteSyncStatus = status;
    data.websiteSyncError = error || null;
  }

  return prisma.events.update({ where: { eventId: parseInt(eventId) }, data });
}

/**
 * Upsert event actions (replace all actions for the event).
 */
export async function upsertEventActions(eventId, actions, actorId, actorName) {
  const id = parseInt(eventId);

  await prisma.$transaction(async (tx) => {
    await tx.event_actions.deleteMany({ where: { eventId: id } });

    if (Array.isArray(actions) && actions.length > 0) {
      await tx.event_actions.createMany({
        data: actions.map((a) => ({
          eventId: id,
          actionType: a.actionType,
          trigger: a.trigger || "on_publish",
          enabled: a.enabled !== undefined ? a.enabled : true,
          config: a.config || undefined,
        })),
      });
    }
  });

  await logEventAudit(id, actorId, actorName, "actions_updated", "Event actions updated");
}

/** Announcement fields as stored, from an editor/API payload. */
function announcementRowData(eventId, a) {
  return {
    eventId,
    label: a.label || null,
    announcementType: a.announcementType || "reminder",
    platform: a.platform || "discord",
    channelId: a.channelId || null,
    contentTemplate: a.contentTemplate || null,
    body: a.body || null,
    colourMessageFormat: a.colourMessageFormat || null,
    link: a.link || null,
    popupButtonText: a.popupButtonText || null,
    popupImageUrl: a.popupImageUrl || null,
    triggerType: a.triggerType || "before_event",
    offsetMinutes: parseOffsetMinutes(a.offsetMinutes),
    enabled: a.enabled !== undefined ? a.enabled : true,
    status: "pending",
  };
}

/**
 * Replace an event's announcements with the submitted list.
 *
 * Announcements already sent are history and cannot be edited: a submitted
 * row carrying a sent row's `id` keeps it unchanged, and a sent row left out
 * of the list is removed (switching off any site announcement it created).
 * Everything else -- pending, failed, cancelled -- is replaced by the
 * submitted rows, so saving again retries a failed one. Before this, every
 * save of a published event re-created its sent rows as new, never-sent
 * duplicates.
 *
 * On a published event the new rows are scheduled straight away; otherwise
 * that happens when it is published.
 */
export async function upsertEventAnnouncements(eventId, announcements, actorId, actorName) {
  const id = parseInt(eventId);
  const list = Array.isArray(announcements) ? announcements : [];

  const sent = await prisma.event_announcements.findMany({ where: { eventId: id, status: "sent" } });
  const keepIds = new Set(list.map((a) => parseInt(a.id, 10)).filter((n) => sent.some((s) => s.id === n)));
  const dropped = sent.filter((s) => !keepIds.has(s.id));

  // The pre-cron Discord queue (scheduledDiscordMessages) was migrated into the
  // unified scheduler and dropped in 0082, so there is nothing to cancel here.

  const droppedLinks = dropped.map((s) => s.linkedAnnouncementId).filter(Boolean);
  if (droppedLinks.length > 0) {
    await prisma.announcements.updateMany({
      where: { announcementId: { in: droppedLinks } },
      data: { enabled: false, updatedDate: new Date() },
    });
  }

  await prisma.event_announcements.deleteMany({
    where: {
      eventId: id,
      OR: [{ status: { not: "sent" } }, { id: { in: dropped.map((s) => s.id) } }],
    },
  });

  const event = await prisma.events.findUnique({ where: { eventId: id }, select: { status: true } });

  // On a live event, a row repeating one already sent is a leftover copy from
  // the old save bug, not a new announcement -- don't bring it back.
  const keptSentKeys = event?.status === "published"
    ? new Set(sent.filter((s) => keepIds.has(s.id)).map(announcementKey))
    : new Set();

  const created = [];
  for (const a of list) {
    if (keepIds.has(parseInt(a.id, 10))) continue;
    if (keptSentKeys.has(announcementKey(a))) continue;
    created.push(await prisma.event_announcements.create({ data: announcementRowData(id, a) }));
  }

  if (event?.status === "published") {
    if (created.length > 0) await scheduleAnnouncementsForEvent(id, created.map((c) => c.id));
  } else if (event) {
    await recalculateAnnouncementSchedules(id);
  }

  await logEventAudit(id, actorId, actorName, "announcements_updated", "Event announcements updated");
}

export const DUPLICATE_OF_SENT = "Duplicate of an announcement already sent";

/**
 * Cancel pending announcements that repeat one this event already sent (same
 * platform, trigger, offset and channel -- announcementKey()).
 *
 * Before upsertEventAnnouncements kept sent rows, every save of a published
 * event re-created its sent announcements as new pending copies. Those never
 * sent then, but would once given a send time, so they are cancelled before
 * anything is scheduled. Returns how many were cancelled.
 */
export async function cancelDuplicatesOfSent(eventId) {
  const rows = await prisma.event_announcements.findMany({
    where: { eventId, status: { in: ["sent", "pending"] } },
  });
  const sentKeys = new Set(rows.filter((r) => r.status === "sent").map(announcementKey));
  const dupes = rows.filter((r) => r.status === "pending" && sentKeys.has(announcementKey(r)));
  if (dupes.length === 0) return 0;

  await prisma.event_announcements.updateMany({
    where: { id: { in: dupes.map((d) => d.id) } },
    data: { status: "cancelled", lastError: DUPLICATE_OF_SENT },
  });
  return dupes.length;
}

/**
 * Schedule a published event's pending announcements.
 *
 * Discord announcements stay pending with a send time; the event announcement
 * cron (cron/eventAnnouncementCron.js) sends them when due, using the event's
 * details at that moment and skipping it if the event is no longer published.
 * Site announcements (MOTD, tip, web, popup) are created now with a display
 * window, and linked so a later cancel or reschedule can reach them.
 *
 * `onlyIds` limits it to those rows (ones added after publishing).
 */
async function scheduleAnnouncementsForEvent(eventId, onlyIds = null) {
  const event = await prisma.events.findUnique({ where: { eventId } });
  if (!event) return;

  await cancelDuplicatesOfSent(eventId);

  const announcements = await prisma.event_announcements.findMany({
    where: { eventId, enabled: true, status: "pending", ...(onlyIds ? { id: { in: onlyIds } } : {}) },
  });

  for (const ann of announcements) {
    const platform = ann.platform || "discord";

    if (platform === "discord") {
      if (!ann.channelId) {
        await prisma.event_announcements.update({
          where: { id: ann.id },
          data: { status: "failed", lastError: "No channel selected" },
        });
        continue;
      }
      const scheduledFor = discordScheduledFor(ann, event.startAt, event.endAt);
      if (!scheduledFor) continue;
      await prisma.event_announcements.update({ where: { id: ann.id }, data: { scheduledFor } });
    } else if (SITE_ANNOUNCEMENT_PLATFORMS.includes(platform)) {
      const now = new Date();
      const window = siteAnnouncementWindow(ann, event.startAt, event.endAt);
      // Every announcements row now belongs to a parent post (postId NOT NULL).
      // An event's site announcement is a single-platform post.
      const site = await prisma.$transaction(async (tx) => {
        const post = await tx.announcement_posts.create({
          data: {
            title: (ann.body && String(ann.body).slice(0, 120)) || "Event announcement",
            createdAt: now,
            updatedAt: now,
          },
        });
        return tx.announcements.create({
          data: {
            postId: post.postId,
            enabled: true,
            announcementType: platform,
            body: ann.body || null,
            colourMessageFormat: ann.colourMessageFormat || null,
            link: ann.link || null,
            popupButtonText: ann.popupButtonText || null,
            popupImageUrl: ann.popupImageUrl || null,
            ...window,
            createdAt: now,
            updatedDate: now,
          },
        });
      });

      await prisma.event_announcements.update({
        where: { id: ann.id },
        data: {
          status: "sent",
          sentAt: now,
          scheduledFor: window.startDate || now,
          linkedAnnouncementId: site.announcementId,
        },
      });
    }
  }
}

/** Statuses whose events can still take new announcements. */
const DEFAULTS_APPLY_STATUSES = ["draft", "pending_review", "approved", "rejected", "published"];

/**
 * Add the site-wide default announcements to every upcoming event that does
 * not already have them. On published events the added ones are queued
 * straight away (they would otherwise never send); see missingDefaults() for
 * which defaults a published event skips.
 *
 * With `dryRun` nothing is written; the counts say what would happen.
 * Returns { events, announcements, publishedEvents }.
 */
export async function applyDefaultAnnouncementsToEvents(defaults, { dryRun = false, actorId = null, actorName = "System" } = {}) {
  const now = new Date();
  const events = await prisma.events.findMany({
    where: { deletedAt: null, status: { in: DEFAULTS_APPLY_STATUSES }, startAt: { gt: now } },
    select: {
      eventId: true,
      status: true,
      startAt: true,
      endAt: true,
      announcements: { where: { status: { not: "cancelled" } } },
    },
  });

  const result = { events: 0, announcements: 0, publishedEvents: 0 };

  for (const event of events) {
    const published = event.status === "published";
    const toAdd = missingDefaults(event.announcements, defaults, {
      published,
      startAt: event.startAt,
      endAt: event.endAt,
      now,
    });
    if (toAdd.length === 0) continue;

    result.events++;
    result.announcements += toAdd.length;
    if (published) result.publishedEvents++;
    if (dryRun) continue;

    const created = [];
    for (const a of toAdd) {
      created.push(
        await prisma.event_announcements.create({ data: announcementRowData(event.eventId, a) })
      );
    }

    if (published) {
      await scheduleAnnouncementsForEvent(event.eventId, created.map((c) => c.id));
    } else {
      await recalculateAnnouncementSchedules(event.eventId);
    }

    await logEventAudit(
      event.eventId,
      actorId,
      actorName,
      "announcements_updated",
      `Added ${toAdd.length} default announcement${toAdd.length === 1 ? "" : "s"}`
    );
  }

  return result;
}

/**
 * Get events pending review (for admin queue).
 */
export async function getPendingReviewEvents() {
  return prisma.events.findMany({
    where: { status: "pending_review", deletedAt: null },
    include: { hosts: true },
    orderBy: { updatedAt: "asc" },
  });
}

/**
 * Duplicate an event into a new draft.
 */
export async function duplicateEvent(eventId, actorId, actorName) {
  const source = await getEventById(eventId);
  if (!source) throw new Error("Event not found");

  const newStartAt = source.startAt;
  const slug = await generateSlug(`${source.title}-copy`, newStartAt);

  const newEvent = await prisma.events.create({
    data: {
      title: `${source.title} (Copy)`,
      slug,
      description: source.description,
      teaserDescription: source.teaserDescription,
      eventType: source.eventType,
      startAt: source.startAt,
      endAt: source.endAt,
      timezone: source.timezone,
      status: "draft",
      visibility: source.visibility,
      teaserPublic: source.teaserPublic,
      locationType: source.locationType,
      locationDiscordChannelId: source.locationDiscordChannelId,
      locationLabel: source.locationLabel,
      serverName: source.serverName,
      serverIp: source.serverIp,
      externalLinks: source.externalLinks || undefined,
      bannerUrl: source.bannerUrl,
      logoUrl: source.logoUrl,
      tags: source.tags || undefined,
      featured: false,
      creatorId: actorId,
      templateId: source.templateId,
    },
  });

  // Copy the rank lock — a duplicated supporter event that silently went
  // public would leak the original.
  if (source.rankAccess?.length > 0) {
    await syncRankAccess(newEvent.eventId, source.rankAccess);
  }

  // Copy hosts
  if (source.hosts.length > 0) {
    await prisma.event_hosts.createMany({
      data: source.hosts.map((h) => ({
        eventId: newEvent.eventId,
        userId: h.userId ? parseInt(h.userId) : null,
        discordUserId: h.discordUserId,
        displayName: h.displayName,
        role: h.role,
      })),
    });
  }

  // Copy actions (reset run state)
  if (source.actions.length > 0) {
    await prisma.event_actions.createMany({
      data: source.actions.map((a) => ({
        eventId: newEvent.eventId,
        actionType: a.actionType,
        trigger: a.trigger,
        enabled: a.enabled,
        config: a.config || undefined,
      })),
    });
  }

  // Copy announcements as fresh, unsent ones (dropping cancelled leftovers)
  const announcements = (source.announcements || []).filter((a) => a.status !== "cancelled");
  if (announcements.length > 0) {
    await prisma.event_announcements.createMany({
      data: announcements.map((a) => announcementRowData(newEvent.eventId, a)),
    });
    await recalculateAnnouncementSchedules(newEvent.eventId);
  }

  await logEventAudit(newEvent.eventId, actorId, actorName, "created", `Duplicated from event #${eventId}`);

  return newEvent;
}
