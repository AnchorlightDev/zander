import { isAllowedUrl } from "../../lib/navigation/menus.mjs";
import { createAnnouncementPost } from "../../controllers/announcementController.js";
import {
  isFeatureEnabled,
  required,
  optional,
  generateLog,
} from "../common.js";

export default function announcementApiRoute(app, config, db, features, lang) {
  const baseEndpoint = "/api/announcement";

  app.get(baseEndpoint + "/get", async function (req, res) {
    if (!isFeatureEnabled(features.announcements, res, lang)) return;
    const announcementId = optional(req.query, "announcementId");
    const announcementType = optional(req.query, "announcementType");
    const enabled = optional(req.query, "enabled");
    // Velocity server name the tip is for. Tips with no targetServers go to
    // every server; targeted tips only to the servers they list. A caller that
    // sends no server (older proxy builds) only gets untargeted tips, so a
    // targeted tip never leaks network-wide.
    const serverRaw = optional(req.query, "server");
    const server = typeof serverRaw === "string" ? serverRaw.trim().toLowerCase() : "";

    try {
      const activeWindowFilter =
        " AND (startDate IS NULL OR startDate <= UTC_TIMESTAMP(3)) AND (endDate IS NULL OR endDate >= UTC_TIMESTAMP(3))";
      // Holograms are an announcement platform but are delivered only through the
      // hub API (GET /api/hologram/messages); the plugins that read this endpoint
      // for tips/MOTDs must never receive hologram rows in an "all" result.
      const excludeHologram =
        " AND (announcementType IS NULL OR announcementType <> 'hologram')";

      let dbQuery;
      let params = [];

      if (announcementId) {
        dbQuery = `SELECT * FROM announcements WHERE announcementId=?;`;
        params = [announcementId];
      } else if (announcementType === "web") {
        dbQuery = `SELECT * FROM announcements WHERE announcementType='web' AND enabled=1${activeWindowFilter} ORDER BY RAND() LIMIT 1;`;
      } else if (announcementType === "popup") {
        dbQuery = `SELECT * FROM announcements WHERE announcementType='popup' AND enabled=1${activeWindowFilter} ORDER BY COALESCE(startDate, updatedDate, UTC_TIMESTAMP(3)) ASC;`;
      } else if (announcementType === "tip") {
        const untargeted = "(targetServers IS NULL OR JSON_LENGTH(targetServers) = 0)";
        if (server && /^[a-z0-9_.-]{1,64}$/.test(server)) {
          dbQuery = `SELECT * FROM announcements WHERE announcementType='tip' AND enabled=1 AND (${untargeted} OR JSON_CONTAINS(targetServers, JSON_QUOTE(?)))${activeWindowFilter} ORDER BY RAND() LIMIT 1;`;
          params = [server];
        } else {
          dbQuery = `SELECT * FROM announcements WHERE announcementType='tip' AND enabled=1 AND ${untargeted}${activeWindowFilter} ORDER BY RAND() LIMIT 1;`;
        }
      } else if (announcementType === "motd") {
        dbQuery = `SELECT * FROM announcements WHERE announcementType='motd' AND enabled=1${activeWindowFilter} ORDER BY RAND() LIMIT 1;`;
      } else if (enabled === "1") {
        dbQuery = `SELECT * FROM announcements WHERE enabled=1${excludeHologram}${activeWindowFilter};`;
      } else if (enabled === "0") {
        dbQuery = `SELECT * FROM announcements WHERE enabled=0${excludeHologram};`;
      } else {
        dbQuery = `SELECT * FROM announcements WHERE 1=1${excludeHologram};`;
      }

      const results = await new Promise((resolve, reject) => {
        db.query(dbQuery, params, (error, results) => {
          if (error) return reject(error);
          resolve(results);
        });
      });

      // An empty result set is a valid state, not a failure. Returning
      // success:false with no `data` key broke every consumer that reads
      // $.data unconditionally — zander-velocity's MOTD refresh logged a
      // PathNotFoundException once a minute whenever no motd announcement was
      // inside its active window. Always return the key, empty if need be.
      if (!results || !results.length) {
        return res.send({
          success: true,
          data: [],
          message: lang.announcement.noAnnouncements,
        });
      }

      return res.send({
        success: true,
        data: results,
      });
    } catch (error) {
      console.error(error);
      if (!res.sent) {
        return res.status(500).send({
          success: false,
          message: `${error}`,
        });
      }
    }
  });

  app.post(baseEndpoint + "/create", async function (req, res) {
    if (!isFeatureEnabled(features.announcements, res, lang)) return;

    const actioningUser = required(req.body, "actioningUser", res);
    if (res.sent) return;
    const enabled = required(req.body, "enabled", res);
    if (res.sent) return;
    const announcementType = required(req.body, "announcementType", res);
    if (res.sent) return;
    const body = optional(req.body, "body", res);
    const colourMessageFormat = optional(req.body, "colourMessageFormat", res);
    const link = optional(req.body, "link", res);
    if (link && !isAllowedUrl(link)) {
      return res.send({ success: false, message: "Link must start with /, https://, http:// or mailto:." });
    }
    const popupButtonText = optional(req.body, "popupButtonText", res);
    const popupImageUrl = optional(req.body, "popupImageUrl", res);
    const startDateRaw = optional(req.body, "startDate", res);
    const endDateRaw = optional(req.body, "endDate", res);
    const timezoneOffset = optional(req.body, "timezoneOffset", res);
    const startDate = normalizeDateTimeInput(
      startDateRaw && startDateRaw.trim() !== "" ? startDateRaw : null,
      timezoneOffset
    );
    const endDate = normalizeDateTimeInput(
      endDateRaw && endDateRaw.trim() !== "" ? endDateRaw : null,
      timezoneOffset
    );

    const now = new Date();

    if (startDate && startDate.getTime() < now.getTime()) {
      return res.send({
        success: false,
        message: "Start date cannot be in the past.",
      });
    }

    if (endDate && endDate.getTime() < now.getTime()) {
      return res.send({
        success: false,
        message: "End date cannot be in the past.",
      });
    }

    if (startDate && endDate && endDate.getTime() < startDate.getTime()) {
      return res.send({
        success: false,
        message: "End date must be after the start date.",
      });
    }

    try {
      // Every announcements row now belongs to a parent post (postId NOT NULL).
      // This single-platform legacy endpoint gets its own one-row post.
      const postId = await createAnnouncementPost({
        title: (body && String(body).slice(0, 120)) || null,
      });
      await new Promise((resolve, reject) => {
        db.query(
          `INSERT INTO announcements (postId, enabled, body, announcementType, link, colourMessageFormat, popupButtonText, popupImageUrl, startDate, endDate, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(3))`,
          [
            postId,
            enabled,
            body,
            announcementType,
            link,
            colourMessageFormat,
            popupButtonText,
            popupImageUrl,
            startDate ? formatDateTimeForDb(startDate) : null,
            endDate ? formatDateTimeForDb(endDate) : null,
          ],
          (error, results) => {
            if (error) return reject(error);
            resolve(results);
          }
        );
      });

      await generateLog(
        actioningUser,
        "SUCCESS",
        "ANNOUNCEMENT",
        `Created ${announcementType}`
      );

      return res.send({
        success: true,
        alertType: "success",
        content: lang.announcement.announcementCreated,
      });
    } catch (error) {
      console.error(error);
      if (!res.sent) {
        return res.status(500).send({
          success: false,
          message: `${error}`,
        });
      }
    }
  });

  app.post(baseEndpoint + "/edit", async function (req, res) {
    if (!isFeatureEnabled(features.announcements, res, lang)) return;

    const actioningUser = required(req.body, "actioningUser", res);
    if (res.sent) return;
    const announcementId = required(req.body, "announcementId", res);
    if (res.sent) return;
    const enabled = required(req.body, "enabled", res);
    if (res.sent) return;
    const announcementType = required(req.body, "announcementType", res);
    if (res.sent) return;
    const body = optional(req.body, "body", res);
    const colourMessageFormat = optional(req.body, "colourMessageFormat", res);
    const link = optional(req.body, "link", res);
    if (link && !isAllowedUrl(link)) {
      return res.send({ success: false, message: "Link must start with /, https://, http:// or mailto:." });
    }
    const popupButtonText = optional(req.body, "popupButtonText", res);
    const popupImageUrl = optional(req.body, "popupImageUrl", res);
    const startDateRaw = optional(req.body, "startDate", res);
    const endDateRaw = optional(req.body, "endDate", res);
    const timezoneOffset = optional(req.body, "timezoneOffset", res);
    const startDate = normalizeDateTimeInput(
      startDateRaw && startDateRaw.trim() !== "" ? startDateRaw : null,
      timezoneOffset
    );
    const endDate = normalizeDateTimeInput(
      endDateRaw && endDateRaw.trim() !== "" ? endDateRaw : null,
      timezoneOffset
    );

    const now = new Date();

    // No past-start check on edit (unlike create): a running announcement's
    // start date is already in the past, and refusing it made every running
    // announcement uneditable without clearing its schedule.

    if (endDate && endDate.getTime() < now.getTime()) {
      return res.send({
        success: false,
        message: "End date cannot be in the past.",
      });
    }

    if (startDate && endDate && endDate.getTime() < startDate.getTime()) {
      return res.send({
        success: false,
        message: "End date must be after the start date.",
      });
    }

    try {
      await new Promise((resolve, reject) => {
        db.query(
          `
            UPDATE announcements
                SET
                    enabled=?,
                    announcementType=?,
                    body=?,
                    colourMessageFormat=?,
                    link=?,
                    popupButtonText=?,
                    popupImageUrl=?,
                    startDate=?,
                    endDate=?
                WHERE announcementId=?;`,
          [
            enabled,
            announcementType,
            body,
            colourMessageFormat,
            link,
            popupButtonText,
            popupImageUrl,
            startDate ? formatDateTimeForDb(startDate) : null,
            endDate ? formatDateTimeForDb(endDate) : null,
            announcementId,
          ],
          (error, results) => {
            if (error) return reject(error);
            resolve(results);
          }
        );
      });

      await generateLog(
        actioningUser,
        "SUCCESS",
        "ANNOUNCEMENT",
        `Edited ${announcementId}`
      );

      return res.send({
        success: true,
        message: lang.announcement.announcementEdited,
      });
    } catch (error) {
      console.error(error);
      if (!res.sent) {
        return res.status(500).send({
          success: false,
          message: `${error}`,
        });
      }
    }
  });

  app.post(baseEndpoint + "/delete", async function (req, res) {
    if (!isFeatureEnabled(features.announcements, res, lang)) return;

    const actioningUser = required(req.body, "actioningUser", res);
    if (res.sent) return;
    const announcementId = required(req.body, "announcementId", res);
    if (res.sent) return;

    try {
      // Read the parent post first: once the row is gone it cannot be found,
      // and the clean-up below must only ever touch this announcement's post.
      const postId = await new Promise((resolve, reject) => {
        db.query(
          `SELECT postId FROM announcements WHERE announcementId=?;`,
          [announcementId],
          (error, results) => {
            if (error) return reject(error);
            resolve(results?.[0]?.postId ?? null);
          }
        );
      });
      await new Promise((resolve, reject) => {
        db.query(
          `DELETE FROM announcements WHERE announcementId=?;`,
          [announcementId],
          (error, results) => {
            if (error) return reject(error);
            resolve(results);
          }
        );
      });
      // Clean up a parent post left with no remaining platform rows.
      await new Promise((resolve, reject) => {
        db.query(
          `DELETE p FROM announcement_posts p
             LEFT JOIN announcements a ON a.postId = p.postId
            WHERE a.announcementId IS NULL AND p.postId = ?;`,
          [postId],
          (error, results) => {
            if (error) return reject(error);
            resolve(results);
          }
        );
      });

      await generateLog(
        actioningUser,
        "WARNING",
        "ANNOUNCEMENT",
        `Deleted ${announcementId}`
      );

      return res.send({
        success: true,
        message: lang.announcement.announcementDeleted,
      });
    } catch (error) {
      console.error(error);
      if (!res.sent) {
        return res.status(500).send({
          success: false,
          message: `${error}`,
        });
      }
    }
  });
}

function normalizeDateTimeInput(value, timezoneOffset) {
  if (!value) return null;

  const offsetMinutes =
    typeof timezoneOffset === "string" || typeof timezoneOffset === "number"
      ? Number(timezoneOffset)
      : null;

  if (!Number.isNaN(offsetMinutes)) {
    const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value);
    if (match) {
      const [, year, month, day, hour, minute] = match;
      const utcMillis =
        Date.UTC(
          Number(year),
          Number(month) - 1,
          Number(day),
          Number(hour),
          Number(minute)
        ) +
        offsetMinutes * 60000;
      return new Date(utcMillis);
    }
  }

  return new Date(value);
}

function formatDateTimeForDb(dateValue) {
  return dateValue.toISOString().slice(0, 19).replace("T", " ");
}
