/**
 * Dashboard Events Routes
 * Provides the admin-facing calendar, list, editor, template management, and approval UI.
 */

import {
  getGlobalImage,
  hasPermission,
  isFeatureWebRouteEnabled,
  setBannerCookie,
  internalApiHeaders,
} from "../../api/common.js";
import { getWebAnnouncement } from "../../controllers/announcementController.js";
import { hasPermission as hasPermissionNode } from "../../lib/discord/permissions.mjs";
import { getEventById } from "../../services/eventService.js";
import { getAttendeeList } from "../../controllers/eventAttendeeController.js";
import {
  computeNextEventDate,
  eventPrefillFromTemplate,
  getDefaultAnnouncements,
  getTemplateById,
  recurrenceDaysOf,
} from "../../services/eventTemplateService.js";
import { getSelectableRanks } from "../../services/rankMetaService.js";
import { enrichHostsWithAvatars } from "../../lib/avatarHelpers.js";
import { sanitizeForumHtml } from "../../lib/htmlSanitize.js";
import { renderDiscordTimestamps } from "../../lib/discordTimestamps.js";

/**
 * Render the dashboard error page instead of letting a route reject.
 *
 * Fastify's default handler answers a rejected route with a bare 500, which
 * the browser shows as a blank page -- the failure is invisible to whoever hit
 * it and the reason only exists in the server log.  These editor routes now
 * depend on LuckPerms (an external database this app does not own) for the
 * rank picker, so "one dependency is down" has to degrade into something
 * readable rather than nothing at all.
 */
/**
 * The site-wide default announcements, or none if they cannot be read -- a
 * missing starting set should not stop anyone creating an event.
 */
async function defaultAnnouncementsOrEmpty(context) {
  try {
    return await getDefaultAnnouncements();
  } catch (error) {
    console.warn(`[dashboard/events] Default announcements unavailable (${context}):`, error.message);
    return [];
  }
}

async function renderRouteError(app, res, error, context, config, features, req) {
  console.error(`[dashboard/events] ${context}:`, error);
  res.status(500).header("content-type", "text/html; charset=utf-8").send(
    await app.view("session/error", {
      pageTitle: "Error",
      pageDescription: `Error loading ${context}`,
      config,
      req,
      error,
      features,
      globalImage: await getGlobalImage(),
      announcementWeb: await getWebAnnouncement(),
    })
  );
}

/**
 * Selectable ranks for the editor's rank picker, never throwing.
 *
 * A LuckPerms outage must not take down event editing: the picker degrades to
 * an empty list (the editor shows an explanatory warning in that case) rather
 * than failing the whole page.
 */
async function selectableRanksOrEmpty(context) {
  try {
    return await getSelectableRanks();
  } catch (error) {
    console.error(`[dashboard/events] rank picker unavailable for ${context}:`, error);
    return [];
  }
}

/** Fetch a URL with the internal API key and parse JSON, returning fallback on error. */
async function fetchJson(fetchFn, url, fallback = null) {
  try {
    const res = await fetchFn(url, {
      headers: internalApiHeaders(),
    });
    return await res.json();
  } catch (error) {
    console.error(`[dashboard/events] fetchJson failed for ${url}:`, error.message);
    return fallback;
  }
}

export default function dashboardEventsSiteRoute(app, fetch, config, db, features, lang) {
  function userCanEditEvent(ev, req) {
    const userPerms = req.session.user?.permissions || [];
    const isCreator = Boolean(ev.creatorId) && Number(ev.creatorId) === Number(req.session.user?.userId);
    const hasReview = hasPermissionNode(userPerms, "zander.web.events.review");
    const hasEdit = hasPermissionNode(userPerms, "zander.web.events.edit");

    // Once approved or published only reviewers may edit; draft/rejected allow editor or reviewer
    if (["approved", "published", "pending_review"].includes(ev.status)) {
      return hasReview;
    }
    // Draft/rejected: reviewers, or editors on their own draft. Drafts with no
    // creator (generated from a recurring template) stay open to any editor.
    return hasReview || (hasEdit && (isCreator || !ev.creatorId));
  }

  function userIsReviewer(req) {
    return hasPermissionNode(req.session.user?.permissions || [], "zander.web.events.review");
  }

  function userIsEditor(req) {
    const userPerms = req.session.user?.permissions || [];
    return hasPermissionNode(userPerms, "zander.web.events.edit") ||
           hasPermissionNode(userPerms, "zander.web.events.review");
  }
  // ============================================================================
  // Calendar View
  // ============================================================================
  app.get("/dashboard/events", async (req, res) => {
    if (!await isFeatureWebRouteEnabled(app, features.events, req, res, features)) return;
    if (!await hasPermission("zander.web.events", req, res, features)) return;

    const [globalImage, announcementWeb] = await Promise.all([
      getGlobalImage(),
      getWebAnnouncement(),
    ]);

    const userPerms = req.session.user?.permissions || [];
    const hasReviewPermission = hasPermissionNode(userPerms, "zander.web.events.review");
    const hasEditPermission = hasPermissionNode(userPerms, "zander.web.events.edit") || hasReviewPermission;

    res.header("content-type", "text/html; charset=utf-8").send(
      await app.view("dashboard/events/events-calendar", {
        pageTitle: "Dashboard - Events Calendar",
        config,
        features,
        req,
        globalImage,
        announcementWeb,
        hasReviewPermission,
        hasEditPermission,
      })
    );
  });

  // ============================================================================
  // List View
  // ============================================================================
  app.get("/dashboard/events/list", async (req, res) => {
    if (!await isFeatureWebRouteEnabled(app, features.events, req, res, features)) return;
    if (!await hasPermission("zander.web.events", req, res, features)) return;

    const statusFilter = req.query.status || "";
    const search = req.query.search || "";
    const showPast = req.query.showPast === "1";

    const DEFAULT_STATUSES = ["draft", "approved", "published"];

    let qs = "";
    if (statusFilter) {
      qs += `&status=${encodeURIComponent(statusFilter)}`;
    } else {
      qs += `&statuses=${encodeURIComponent(DEFAULT_STATUSES.join(","))}`;
    }
    if (!showPast) qs += "&hidePast=1";
    if (search) qs += `&search=${encodeURIComponent(search)}`;

    const fetchURL = `${process.env.siteAddress}/api/events/get?limit=100${qs}`;

    const [apiData, globalImage, announcementWeb] = await Promise.all([
      fetchJson(fetch, fetchURL, { data: [] }),
      getGlobalImage(),
      getWebAnnouncement(),
    ]);

    const userPerms = req.session.user?.permissions || [];
    const hasReviewPermission = hasPermissionNode(userPerms, "zander.web.events.review");
    const hasEditPermission = hasPermissionNode(userPerms, "zander.web.events.edit") || hasReviewPermission;

    res.header("content-type", "text/html; charset=utf-8").send(
      await app.view("dashboard/events/events-list", {
        pageTitle: "Dashboard - Events",
        config,
        features,
        req,
        apiData,
        statusFilter,
        search,
        showPast,
        hasReviewPermission,
        hasEditPermission,
        globalImage,
        announcementWeb,
      })
    );
  });

  // ============================================================================
  // Approval Queue
  // ============================================================================
  app.get("/dashboard/events/review", async (req, res) => {
    if (!await isFeatureWebRouteEnabled(app, features.events, req, res, features)) return;
    if (!await hasPermission("zander.web.events.review", req, res, features)) return;

    const [apiData, globalImage, announcementWeb] = await Promise.all([
      fetchJson(fetch, `${process.env.siteAddress}/api/events/pending-review`, { data: [] }),
      getGlobalImage(),
      getWebAnnouncement(),
    ]);

    res.header("content-type", "text/html; charset=utf-8").send(
      await app.view("dashboard/events/events-review", {
        pageTitle: "Dashboard - Event Review Queue",
        config,
        features,
        req,
        apiData,
        globalImage,
        announcementWeb,
      })
    );
  });

  // ============================================================================
  // Create Event
  // ============================================================================
  app.get("/dashboard/events/create", async (req, res) => {
    if (!await isFeatureWebRouteEnabled(app, features.events, req, res, features)) return;
    if (!await hasPermission("zander.web.events.edit", req, res, features)) return;

    try {
    const [templatesData, selectableRanks, globalImage, announcementWeb] = await Promise.all([
      fetchJson(fetch, `${process.env.siteAddress}/api/events/templates/get`, { data: [] }),
      selectableRanksOrEmpty("create event"),
      getGlobalImage(),
      getWebAnnouncement(),
    ]);

    // ?templateId=N — start the new event pre-filled from a template (the
    // templates page sends master templates here). A recurring template also
    // fills its next date; a master template leaves the date to the organiser.
    // Without a template the event starts with the site-wide default
    // announcements; a template's own announcements replace them.
    let ev = null;
    const templateId = parseInt(req.query.templateId, 10);
    if (templateId) {
      const template = await getTemplateById(templateId);
      if (template) {
        let nextDate = null;
        try {
          nextDate = computeNextEventDate(template);
        } catch {
          nextDate = null;
        }
        try {
          ev = eventPrefillFromTemplate(template, nextDate);
        } catch (prefillError) {
          // A bad default time only costs the pre-filled date, not the form.
          console.warn("[events] Template default times unusable:", prefillError.message);
          ev = eventPrefillFromTemplate(template, null);
        }
      }
    }
    if (!ev) ev = { announcements: await defaultAnnouncementsOrEmpty("create event") };
    // The editor renders the teaser raw; template teasers were stored unsanitised.
    if (ev.teaserDescription) ev.teaserDescription = sanitizeForumHtml(ev.teaserDescription);

    res.header("content-type", "text/html; charset=utf-8").send(
      await app.view("dashboard/events/events-editor", {
        pageTitle: "Dashboard - Create Event",
        selectableRanks,
        config,
        features,
        req,
        mode: "create",
        ev,
        isPublished: false,
        apiEndpoint: "/api/events/create",
        templatesData,
        globalImage,
        announcementWeb,
      })
    );
    } catch (error) {
      await renderRouteError(app, res, error, "the event editor", config, features, req);
    }
  });

  // ============================================================================
  // Edit Event
  // ============================================================================
  app.get("/dashboard/events/edit", async (req, res) => {
    if (!await isFeatureWebRouteEnabled(app, features.events, req, res, features)) return;
    if (!await hasPermission("zander.web.events.edit", req, res, features)) return;

    const eventId = req.query.eventId;
    if (!eventId) return res.redirect("/dashboard/events/list");

    try {
    const [apiData, templatesData, selectableRanks, globalImage, announcementWeb] = await Promise.all([
      fetchJson(fetch, `${process.env.siteAddress}/api/events/single?eventId=${encodeURIComponent(eventId)}`, null),
      fetchJson(fetch, `${process.env.siteAddress}/api/events/templates/get`, { data: [] }),
      selectableRanksOrEmpty("edit event"),
      getGlobalImage(),
      getWebAnnouncement(),
    ]);

    if (!apiData || !apiData.success) {
      setBannerCookie("danger", "Event not found", res);
      return res.redirect("/dashboard/events/list");
    }

    const ev = apiData.data;

    if (!userCanEditEvent(ev, req)) {
      const lockedMsg = ["approved", "published", "pending_review"].includes(ev.status)
        ? "This event is approved or live — only approvers can edit it."
        : "You can only edit your own events.";
      setBannerCookie("danger", lockedMsg, res);
      return res.redirect(`/dashboard/events/view?eventId=${ev.eventId}`);
    }

    const isPublished = ev.status === "published";
    // The editor renders the teaser raw; older rows predate save-time sanitising.
    if (ev.teaserDescription) ev.teaserDescription = sanitizeForumHtml(ev.teaserDescription);

    res.header("content-type", "text/html; charset=utf-8").send(
      await app.view("dashboard/events/events-editor", {
        pageTitle: `Dashboard - Edit Event`,
        selectableRanks,
        config,
        features,
        req,
        mode: "edit",
        ev,
        isPublished,
        apiEndpoint: isPublished ? "/api/events/update-published" : "/api/events/update",
        templatesData,
        globalImage,
        announcementWeb,
      })
    );
    } catch (error) {
      await renderRouteError(app, res, error, "the event editor", config, features, req);
    }
  });

  // ============================================================================
  // View Event (read-only detail with audit log)
  // ============================================================================
  app.get("/dashboard/events/view", async (req, res) => {
    if (!await isFeatureWebRouteEnabled(app, features.events, req, res, features)) return;
    if (!await hasPermission("zander.web.events", req, res, features)) return;

    const eventId = req.query.eventId;
    if (!eventId) return res.redirect("/dashboard/events/list");

    const [apiData, globalImage, announcementWeb] = await Promise.all([
      fetchJson(fetch, `${process.env.siteAddress}/api/events/single?eventId=${encodeURIComponent(eventId)}`, null),
      getGlobalImage(),
      getWebAnnouncement(),
    ]);

    if (!apiData || !apiData.success) {
      setBannerCookie("danger", "Event not found", res);
      return res.redirect("/dashboard/events/list");
    }

    const ev = apiData.data;
    const attendees = await getAttendeeList(ev.eventId).catch((error) => {
      console.error("[dashboard/events] attendee list failed:", error.message);
      return null;
    });
    const statusColors = {
      draft: "secondary", pending_review: "warning", approved: "info",
      published: "success", rejected: "danger", cancelled: "purple", archived: "dark",
    };
    const badgeClass = statusColors[ev.status] || "secondary";
    const isReviewer = userIsReviewer(req);
    // userCanEditEvent already accounts for status; only exclude terminal states
    const canEdit = !["cancelled", "archived"].includes(ev.status) && userCanEditEvent(ev, req);

    // events-view.ejs renders the description unescaped.  New writes are
    // sanitized in eventService, but rows created before that are not, so
    // sanitize again here — sanitizeForumHtml is idempotent.
    ev.description = ev.description ? sanitizeForumHtml(ev.description) : ev.description;
    // Render Discord's <t:...> tokens so the dashboard shows the same times a
    // visitor will see, rather than the raw token text.
    ev.description = renderDiscordTimestamps(ev.description);

    res.header("content-type", "text/html; charset=utf-8").send(
      await app.view("dashboard/events/events-view", {
        pageTitle: `Dashboard - ${ev.title}`,
        config,
        features,
        req,
        ev,
        attendees,
        badgeClass,
        canEdit,
        isReviewer,
        globalImage,
        announcementWeb,
      })
    );
  });

  // ============================================================================
  // Templates List
  // ============================================================================
  app.get("/dashboard/events/templates", async (req, res) => {
    if (!await isFeatureWebRouteEnabled(app, features.events, req, res, features)) return;
    if (!await hasPermission("zander.web.events", req, res, features)) return;

    const [apiData, globalImage, announcementWeb] = await Promise.all([
      fetchJson(fetch, `${process.env.siteAddress}/api/events/templates/get`, { data: [] }),
      getGlobalImage(),
      getWebAnnouncement(),
    ]);

    res.header("content-type", "text/html; charset=utf-8").send(
      await app.view("dashboard/events/events-templates", {
        pageTitle: "Dashboard - Event Templates",
        config,
        features,
        req,
        apiData,
        globalImage,
        announcementWeb,
      })
    );
  });

  // ============================================================================
  // Create Template
  // ============================================================================
  app.get("/dashboard/events/templates/create", async (req, res) => {
    if (!await isFeatureWebRouteEnabled(app, features.events, req, res, features)) return;
    if (!await hasPermission("zander.web.events.edit", req, res, features)) return;

    const [selectableRanks, defaultAnnouncements, globalImage, announcementWeb] = await Promise.all([
      selectableRanksOrEmpty("create template"),
      defaultAnnouncementsOrEmpty("create template"),
      getGlobalImage(),
      getWebAnnouncement(),
    ]);

    const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

    res.header("content-type", "text/html; charset=utf-8").send(
      await app.view("dashboard/events/events-template-editor", {
        pageTitle: "Dashboard - Create Event Template",
        selectableRanks,
        config,
        features,
        req,
        mode: "create",
        tmpl: { announcements: defaultAnnouncements },
        dayNames: DAY_NAMES,
        recDays: [],
        globalImage,
        announcementWeb,
      })
    );
  });

  // ============================================================================
  // Default Announcements (starting set for every new event and template)
  // ============================================================================
  app.get("/dashboard/events/announcement-defaults", async (req, res) => {
    if (!await isFeatureWebRouteEnabled(app, features.events, req, res, features)) return;
    if (!await hasPermission("zander.web.events.review", req, res, features)) return;

    try {
      const [announcements, globalImage, announcementWeb] = await Promise.all([
        getDefaultAnnouncements(),
        getGlobalImage(),
        getWebAnnouncement(),
      ]);

      res.header("content-type", "text/html; charset=utf-8").send(
        await app.view("dashboard/events/events-announcement-defaults", {
          pageTitle: "Dashboard - Default Event Announcements",
          config,
          features,
          req,
          announcements,
          globalImage,
          announcementWeb,
        })
      );
    } catch (error) {
      await renderRouteError(app, res, error, "the default announcements", config, features, req);
    }
  });

  // ============================================================================
  // Preview Event (renders public template regardless of status)
  // ============================================================================
  app.get("/dashboard/events/preview", async (req, res) => {
    if (!await isFeatureWebRouteEnabled(app, features.events, req, res, features)) return;
    if (!await hasPermission("zander.web.events", req, res, features)) return;

    const eventId = req.query.eventId;
    if (!eventId) return res.redirect("/dashboard/events/list");

    try {
      const event = await getEventById(eventId);
      if (!event) {
        setBannerCookie("danger", "Event not found", res);
        return res.redirect("/dashboard/events/list");
      }

      if (!userCanEditEvent(event, req)) {
        setBannerCookie("danger", "You do not have permission to preview this event.", res);
        return res.redirect("/dashboard/events/list");
      }

      event.hosts = await enrichHostsWithAvatars(event.hosts || []);
      // Preview must match the live page, tokens included.
      event.description = renderDiscordTimestamps(event.description);

      const startTs = Math.floor(new Date(event.startAt).getTime() / 1000);
      const endTs = Math.floor(new Date(event.endAt).getTime() / 1000);

      const gcalStart = new Date(event.startAt).toISOString().replace(/[-:]/g, "").replace(".000", "");
      const gcalEnd = new Date(event.endAt).toISOString().replace(/[-:]/g, "").replace(".000", "");
      const gcalUrl = `https://calendar.google.com/calendar/render?action=TEMPLATE&text=${encodeURIComponent(event.title)}&dates=${gcalStart}/${gcalEnd}&details=${encodeURIComponent((event.description || "").slice(0, 500))}&location=${encodeURIComponent(event.locationLabel || event.serverIp || "")}`;

      let tags = [];
      try { tags = Array.isArray(event.tags) ? event.tags : (event.tags ? JSON.parse(event.tags) : []); } catch { tags = []; }

      let externalLinks = [];
      try { externalLinks = Array.isArray(event.externalLinks) ? event.externalLinks : (event.externalLinks ? JSON.parse(event.externalLinks) : []); } catch { externalLinks = []; }

      const [globalImage, announcementWeb] = await Promise.all([
        getGlobalImage(),
        getWebAnnouncement(),
      ]);

      res.header("content-type", "text/html; charset=utf-8").send(
        await app.view("modules/events/events-detail", {
          pageTitle: `Preview: ${event.title}`,
          pageDescription: event.description ? event.description.replace(/<[^>]+>/g, "").slice(0, 200) : `${event.title} — Community event`,
          config,
          req,
          features,
          event,
          tags,
          externalLinks,
          startTs,
          endTs,
          gcalUrl,
          globalImage,
          announcementWeb,
          isPreview: true,
        })
      );
    } catch (err) {
      console.error("[Events] preview error:", err);
      setBannerCookie("danger", "Error loading event preview", res);
      return res.redirect("/dashboard/events/list");
    }
  });

  // ============================================================================
  // Edit Template
  // ============================================================================
  app.get("/dashboard/events/templates/edit", async (req, res) => {
    if (!await isFeatureWebRouteEnabled(app, features.events, req, res, features)) return;
    if (!await hasPermission("zander.web.events.edit", req, res, features)) return;

    const templateId = req.query.templateId;
    if (!templateId) return res.redirect("/dashboard/events/templates");

    const [apiData, selectableRanks, globalImage, announcementWeb] = await Promise.all([
      fetchJson(fetch, `${process.env.siteAddress}/api/events/templates/single?templateId=${encodeURIComponent(templateId)}`, null),
      selectableRanksOrEmpty("edit template"),
      getGlobalImage(),
      getWebAnnouncement(),
    ]);

    if (!apiData || !apiData.success) {
      setBannerCookie("danger", "Template not found", res);
      return res.redirect("/dashboard/events/templates");
    }

    const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
    const tmpl = apiData.data;

    res.header("content-type", "text/html; charset=utf-8").send(
      await app.view("dashboard/events/events-template-editor", {
        pageTitle: "Dashboard - Edit Event Template",
        selectableRanks,
        config,
        features,
        req,
        mode: "edit",
        tmpl,
        dayNames: DAY_NAMES,
        recDays: recurrenceDaysOf(tmpl),
        globalImage,
        announcementWeb,
      })
    );
  });
}
