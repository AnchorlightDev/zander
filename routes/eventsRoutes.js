/**
 * Public Events Routes
 * Provides the public-facing events listing and event detail pages.
 */

import { getGlobalImage, isFeatureWebRouteEnabled, setBannerCookie } from "../api/common.js";
import { allowUserAction } from "../lib/userRateLimit.mjs";
import { addAttendee, getAttendance, getAttendeeList, removeAttendee } from "../controllers/eventAttendeeController.js";
import { hasActiveWebBan } from "../controllers/discordPunishmentController.js";
import { getWebAnnouncement } from "../controllers/announcementController.js";
import { getUpcomingPublishedEvents, getAllPublishedEvents, getPublishedEventBySlug } from "../services/eventService.js";
import { renderSingleEvent, renderEventFeed } from "../lib/ical.mjs";
import { enrichHostsWithAvatars } from "../lib/avatarHelpers.js";
import { renderDiscordTimestamps } from "../lib/discordTimestamps.js";
import { getRankMetaMap, getDonatorRankSlugs } from "../services/rankMetaService.js";
import {
  viewerRankSlugs,
  resolveEventAccess,
  redactLockedEvent,
  isSupporterEvent,
  buildLockCopy,
} from "../lib/eventAccess.js";

/**
 * Decide, for one event and one visitor, whether the detail must be redacted
 * and what the unlock panel should say.
 *
 * The listing and the detail page both need this, and they must agree: a card
 * that promises "Supporter event" must not open onto a page that says
 * something else.
 */
function describeAccess(event, viewerRanks, isStaff, rankMeta, donatorSlugs, isLoggedIn) {
  const access = resolveEventAccess(event, viewerRanks, { isStaff });
  if (!access.locked) return { access, lock: null, event };

  const supporter = isSupporterEvent(access.requiredRanks, donatorSlugs);
  return {
    access,
    lock: buildLockCopy(access.requiredRanks, rankMeta, supporter, isLoggedIn),
    event: redactLockedEvent(event),
  };
}

/** Who is going, for the event page. The names are only for staff and the event's own hosts. */
async function loadAttendance(event, user, isStaff) {
  try {
    const isHost = Boolean(user) && (event.hosts || []).some((host) => host.userId === user.userId);
    const [attendance, attendees] = await Promise.all([
      getAttendance(event.eventId, user?.userId),
      isStaff || isHost ? getAttendeeList(event.eventId) : null,
    ]);
    return { ...attendance, attendees, hasEnded: new Date(event.endAt) <= new Date() };
  } catch (error) {
    // The event page is still worth showing without it.
    console.error("[Events] attendance error:", error);
    return null;
  }
}

export default function eventsRoutes(app, config, features) {
  // ============================================================================
  // Events Listing Page
  // ============================================================================
  app.get("/events", async (req, res) => {
    if (!await isFeatureWebRouteEnabled(app, features.events, req, res, features)) return;

    try {
      const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
      const viewerRanks = viewerRankSlugs(req);
      const isStaff = Boolean(req.session?.user?.isStaff);
      const isLoggedIn = Boolean(req.session?.user);

      const [upcomingResult, allResult, rankMeta, donatorSlugs] = await Promise.all([
        getUpcomingPublishedEvents(6, viewerRanks, isStaff),
        getAllPublishedEvents(page, 12, viewerRanks, isStaff),
        getRankMetaMap(),
        getDonatorRankSlugs(),
      ]);

      // Redact before the template sees them — a locked card must not be one
      // stray <%= %> away from leaking the description it is selling.
      const decorate = (ev) => {
        const { lock, event } = describeAccess(ev, viewerRanks, isStaff, rankMeta, donatorSlugs, isLoggedIn);
        return { ...event, lock };
      };

      const upcomingEvents = upcomingResult.map(decorate);
      allResult.events = (allResult.events || []).map(decorate);

      res.header("content-type", "text/html; charset=utf-8").send(
        await app.view("modules/events/events-index", {
          pageTitle: "Events",
          pageDescription: `Upcoming and past community events for ${config.siteConfiguration.siteName}.`,
          config,
          req,
          features,
          upcomingEvents,
          allEvents: allResult,
          currentPage: page,
          globalImage: await getGlobalImage(),
          announcementWeb: await getWebAnnouncement(),
        })
      );
    } catch (err) {
      console.error("[Events] listing error:", err);
      res.header("content-type", "text/html; charset=utf-8").send(
        await app.view("session/error", {
          pageTitle: "Error",
          pageDescription: "Error loading events",
          config,
          req,
          error: err,
          features,
          globalImage: await getGlobalImage(),
          announcementWeb: await getWebAnnouncement(),
        })
      );
    }
  });

  // ============================================================================
  // Event Detail Page
  // ============================================================================
  app.get("/events/:slug", async (req, res) => {
    if (!await isFeatureWebRouteEnabled(app, features.events, req, res, features)) return;

    try {
      const viewerRanks = viewerRankSlugs(req);
      const isStaff = Boolean(req.session?.user?.isStaff);
      const isLoggedIn = Boolean(req.session?.user);

      const [rawEvent, rankMeta, donatorSlugs] = await Promise.all([
        getPublishedEventBySlug(req.params.slug, viewerRanks, isStaff),
        getRankMetaMap(),
        getDonatorRankSlugs(),
      ]);

      if (!rawEvent) {
        res.status(404);
        res.header("content-type", "text/html; charset=utf-8").send(
          await app.view("session/notFound", {
            pageTitle: "Event Not Found",
            config,
            req,
            features,
            globalImage: await getGlobalImage(),
            announcementWeb: await getWebAnnouncement(),
          })
        );
        return;
      }

      const { lock, event } = describeAccess(
        rawEvent, viewerRanks, isStaff, rankMeta, donatorSlugs, isLoggedIn
      );

      // Enrich hosts with avatar URLs (empty on a locked teaser)
      event.hosts = await enrichHostsWithAvatars(event.hosts || []);

      // Descriptions are authored once for both Discord and the web, so they
      // carry Discord's <t:...> timestamp tokens.  Substitute them at render
      // time only -- the stored copy keeps the raw tokens for Discord.
      event.description = renderDiscordTimestamps(event.description);

      // Build ICS/calendar data
      const startTs = Math.floor(new Date(event.startAt).getTime() / 1000);
      const endTs = Math.floor(new Date(event.endAt).getTime() / 1000);

      // Google Calendar link
      const gcalStart = new Date(event.startAt).toISOString().replace(/[-:]/g, "").replace(".000", "");
      const gcalEnd = new Date(event.endAt).toISOString().replace(/[-:]/g, "").replace(".000", "");
      const gcalUrl = `https://calendar.google.com/calendar/render?action=TEMPLATE&text=${encodeURIComponent(event.title)}&dates=${gcalStart}/${gcalEnd}&details=${encodeURIComponent((event.description || "").slice(0, 500))}&location=${encodeURIComponent(event.locationLabel || event.serverIp || "")}`;

      // Parse tags
      let tags = [];
      try {
        tags = Array.isArray(event.tags) ? event.tags : (event.tags ? JSON.parse(event.tags) : []);
      } catch { tags = []; }

      // Parse external links
      let externalLinks = [];
      try {
        externalLinks = Array.isArray(event.externalLinks) ? event.externalLinks : (event.externalLinks ? JSON.parse(event.externalLinks) : []);
      } catch { externalLinks = []; }

      res.header("content-type", "text/html; charset=utf-8").send(
        await app.view("modules/events/events-detail", {
          pageTitle: event.title,
          pageDescription: event.description
            ? event.description.replace(/<[^>]+>/g, "").slice(0, 200)
            : `${event.title} — Community event on ${config.siteConfiguration.siteName}`,
          config,
          req,
          features,
          event,
          tags,
          externalLinks,
          startTs,
          endTs,
          gcalUrl,
          lock,
          attendance: lock ? null : await loadAttendance(event, req.session?.user, isStaff),
          globalImage: await getGlobalImage(),
          announcementWeb: await getWebAnnouncement(),
        })
      );
    } catch (err) {
      console.error("[Events] detail error:", err);
      res.header("content-type", "text/html; charset=utf-8").send(
        await app.view("session/error", {
          pageTitle: "Error",
          pageDescription: "Error loading event",
          config,
          req,
          error: err,
          features,
          globalImage: await getGlobalImage(),
          announcementWeb: await getWebAnnouncement(),
        })
      );
    }
  });

  // ============================================================================
  // Say you are going, or that you no longer are
  // ============================================================================
  app.post("/events/:slug/rsvp", async (req, res) => {
    if (!await isFeatureWebRouteEnabled(app, features.events, req, res, features)) return;

    const page = `/events/${encodeURIComponent(req.params.slug)}`;
    const user = req.session?.user;
    if (!user?.userId) return res.redirect(`/login?returnTo=${encodeURIComponent(page)}`);
    if (!allowUserAction(req, res, "eventRsvp", page)) return;

    try {
      const viewerRanks = viewerRankSlugs(req);
      const isStaff = Boolean(user.isStaff);
      const event = await getPublishedEventBySlug(req.params.slug, viewerRanks, isStaff);
      if (!event) {
        setBannerCookie("danger", "Event not found.", res);
        return res.redirect("/events");
      }

      if (req.body?.going !== "1") {
        await removeAttendee(event.eventId, user.userId);
        setBannerCookie("success", "You are no longer on the list for this event.", res);
      } else if (resolveEventAccess(event, viewerRanks, { isStaff }).locked) {
        setBannerCookie("danger", "You do not have access to this event.", res);
      } else if (new Date(event.endAt) <= new Date()) {
        setBannerCookie("warning", "This event has ended.", res);
      } else if (await hasActiveWebBan(user.userId)) {
        setBannerCookie("danger", "You are currently banned and cannot join events.", res);
      } else {
        const willRemind = await addAttendee(event, user.userId);
        setBannerCookie(
          "success",
          willRemind ? "You are going! We will remind you here an hour before it starts." : "You are going!",
          res
        );
      }
    } catch (err) {
      console.error("[Events] RSVP error:", err);
      setBannerCookie("danger", "We could not save that. Please try again.", res);
    }
    return res.redirect(page);
  });

  // Calendar files are fetched by calendar apps with no sign-in, so they show
  // what a signed-out visitor sees: nothing for a hidden event, and the teaser
  // (no description, location or server address) for a rank-locked one.
  const calendarView = (event) => {
    if (!event) return null;
    const access = resolveEventAccess(event, [], { isStaff: false });
    if (!access.visible) return null;
    return access.locked ? redactLockedEvent(event) : event;
  };

  // ============================================================================
  // ICS download for a single event
  // ============================================================================
  app.get("/events/:slug.ics", async (req, res) => {
    if (!features.events) return res.status(404).send("Not found");

    try {
      const event = calendarView(await getPublishedEventBySlug(req.params.slug, [], false));
      if (!event) return res.status(404).send("Not found");

      const siteUrl = config.siteConfiguration?.siteUrl || process.env.siteAddress || "";
      const siteName = config.siteConfiguration?.siteName || "Events";
      const ics = renderSingleEvent(event, siteUrl, siteName);

      res
        .header("content-type", "text/calendar; charset=utf-8")
        .header("content-disposition", `attachment; filename="${event.slug}.ics"`)
        .send(ics);
    } catch (err) {
      console.error("[Events] ICS download error:", err);
      res.status(500).send("Internal server error");
    }
  });

  // ============================================================================
  // Subscribable iCal feed of all upcoming public events
  // ============================================================================
  app.get("/events/feed.ics", async (req, res) => {
    if (!features.events) return res.status(404).send("Not found");

    try {
      const events = await getUpcomingPublishedEvents(100, [], false);
      const publicEvents = events.map(calendarView).filter(Boolean);

      const siteUrl = config.siteConfiguration?.siteUrl || process.env.siteAddress || "";
      const siteName = config.siteConfiguration?.siteName || "Events";
      const ics = renderEventFeed(publicEvents, siteUrl, siteName);

      res
        .header("content-type", "text/calendar; charset=utf-8")
        .header("cache-control", "public, max-age=3600")
        .send(ics);
    } catch (err) {
      console.error("[Events] ICS feed error:", err);
      res.status(500).send("Internal server error");
    }
  });
}
