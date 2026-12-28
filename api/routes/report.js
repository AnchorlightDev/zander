import { MessageBuilder, Webhook } from "discord-webhook-node";
import { sendWebhookMessage } from "../../lib/discord/webhooks.mjs";
import {
  isFeatureEnabled,
  required,
  optional,
  setBannerCookie,
} from "../common.js";
import { Colors } from "discord.js";
import { checkReportedUsername, isSelfReport } from "../../lib/reportUsername.mjs";

/** Discord rejects the whole webhook (400) when an embed field value or title exceeds these. */
export const EMBED_FIELD_MAX_LENGTH = 1024;
export const EMBED_TITLE_MAX_LENGTH = 256;

/**
 * Truncate text for a Discord embed; the full text stays in the dashboard.
 * @param {unknown} value
 * @param {number} max
 */
export function fitEmbedText(value, max = EMBED_FIELD_MAX_LENGTH) {
  const text = value === null || value === undefined || value === "" ? "-" : String(value);
  if (text.length <= max) return text;
  const note = "… (truncated, see dashboard)";
  return text.slice(0, max - note.length) + note;
}

/** Matches reports.reportedUser VARCHAR(30), see prisma/schema.prisma. */
export const REPORTED_USER_MAX_LENGTH = 30;

/** Matches reports.reportReason VARCHAR(100) — see prisma/schema.prisma. */
export const REPORT_REASON_MAX_LENGTH = 100;

/**
 * Fit a report reason into its column without losing what the reporter wrote.
 *
 * reports.reportReason is VARCHAR(100) and MySQL rejects anything longer
 * outright ("Data too long for column 'reportReason'"), which threw away the
 * entire report.  The reason is truncated to fit and the full text is folded
 * into reportReasonEvidence (MEDIUMTEXT) so the moderator still sees all of it.
 *
 * routes/forumRoutes.js already truncates to the same limit before calling the
 * API; this covers the callers that do not — the web form and /report.
 *
 * Pure, so the boundary behaviour is unit-testable without a database.
 *
 * @param {string} rawReason
 * @param {string|null} rawEvidence
 * @returns {{reportReason: string, reportReasonEvidence: string|null}}
 */
export function fitReportReason(rawReason, rawEvidence = null) {
  if (typeof rawReason !== "string" || rawReason.length <= REPORT_REASON_MAX_LENGTH) {
    return { reportReason: rawReason, reportReasonEvidence: rawEvidence };
  }

  return {
    reportReason: rawReason.slice(0, REPORT_REASON_MAX_LENGTH),
    reportReasonEvidence: [`Full reason: ${rawReason}`, rawEvidence]
      .filter(Boolean)
      .join("\n\n"),
  };
}

export default function reportApiRoute(app, config, db, features, lang) {
  const baseEndpoint = "/api/report";

  // TODO: Update docs
  app.get(baseEndpoint + "/get", async function (req, res) {
    if (!isFeatureEnabled(features.report, res, lang)) return;
    const reportedId = optional(req.query, "reportedId");

    try {
      let dbQuery;
      let params = [];

      if (reportedId) {
        dbQuery = "SELECT * FROM reports WHERE reportedId = ?";
        params = [reportedId];
      } else {
        dbQuery = "SELECT * FROM reports";
      }

      const results = await new Promise((resolve, reject) => {
        db.query(dbQuery, params, (error, results) => {
          if (error) return reject(error);
          resolve(results);
        });
      });

      if (!results || !results.length) {
        return res.send({
          success: false,
          message: `There are no reports available.`,
        });
      }

      return res.send({
        success: true,
        data: results,
      });
    } catch (error) {
      console.error(error);
      return res.status(500).send({
        success: false,
        message: `${error}`,
      });
    }
  });

  app.post(baseEndpoint + "/create", async function (req, res) {
    if (!isFeatureEnabled(features.report, res, lang)) return;

    const reporterUser = required(req.body, "reporterUser", res);
    if (res.sent) return;
    const rawReportedUser = required(req.body, "reportedUser", res);
    if (res.sent) return;
    const rawReportReason = required(req.body, "reportReason", res);
    if (res.sent) return;
    const rawReportReasonEvidence = optional(
      req.body,
      "reportReasonEvidence",
      res
    );

    // Keeps the reason inside VARCHAR(100); an over-long one is folded into
    // the evidence field rather than failing the whole insert.
    const { reportReason, reportReasonEvidence } = fitReportReason(
      rawReportReason,
      rawReportReasonEvidence
    );

    const reportPlatform = required(req.body, "reportPlatform", res);
    if (res.sent) return;

    // The web form posts through /redirect/report, which shows alertContent
    // as a banner; in-game and Discord callers read message.
    const reject = (message) =>
      res.status(400).send({ success: false, message, alertType: "danger", alertContent: message });

    const checked = checkReportedUsername(rawReportedUser, reportPlatform);
    if (!checked.ok) return reject(checked.message);
    // A Discord name can be 32 characters; the column holds 30.
    if (checked.username.length > REPORTED_USER_MAX_LENGTH) {
      return reject("That username is too long.");
    }
    if (isSelfReport(reporterUser, checked.username)) {
      return reject("You cannot report yourself.");
    }

    let reportedUser = checked.username;
    if (checked.needsLookup) {
      // The player must have joined the network. Store the name as the network
      // knows it, so reports on "steve" and "Steve" line up in the dashboard.
      try {
        const rows = await new Promise((resolve, reject) => {
          db.query(
            `SELECT username FROM users
              WHERE LOWER(username) = LOWER(?)
              ORDER BY COALESCE(is_placeholder, 0) ASC, userId ASC LIMIT 1`,
            [reportedUser],
            (error, results) => (error ? reject(error) : resolve(results))
          );
        });
        if (!rows?.length) {
          return reject(`No player named ${reportedUser} has joined the network. Check the spelling and try again.`);
        }
        reportedUser = rows[0].username;
      } catch (error) {
        console.error("[api/report#create] Reported user lookup failed", error);
        return res.status(500).send({
          success: false,
          message: "Report has failed, please try again later.",
        });
      }
    }

    try {
      await new Promise((resolve, reject) => {
        db.query(
          `
          INSERT INTO
              reports
          (
              reporterId,
              reportedUser,
              reportReason,
              reportReasonEvidence,
              reportPlatform
          ) VALUES ((
              -- username is not unique: a placeholder row can share a real
              -- player's name. Prefer the real row, as UserGetter.byUsername does.
              SELECT userId FROM users WHERE username=?
              ORDER BY COALESCE(is_placeholder, 0) ASC, userId ASC LIMIT 1
          ), ?, ?, ?, ?)`,
          [
            reporterUser,
            reportedUser,
            reportReason,
            reportReasonEvidence,
            reportPlatform,
          ],
          (error, results) => {
            if (error) return reject(error);
            resolve(results);
          }
        );
      });

      setBannerCookie("success", "Report has been sent.", res);

      const staffChannelHook = new Webhook(
        config.discord.webhooks.staffChannel
      );

      const embed = new MessageBuilder()
        .setTitle(fitEmbedText(`New Report: ${reportedUser}`, EMBED_TITLE_MAX_LENGTH))
        .addField("Report Platform", fitEmbedText(reportPlatform), true)
        .addField("Report By", fitEmbedText(reporterUser), true)
        .addField("Report Reason", fitEmbedText(reportReason))
        .setColor(Colors.Red)
        .setTimestamp();

      if (reportReasonEvidence) {
        embed.addField("Report Evidence", fitEmbedText(reportReasonEvidence));
      }

      const webhookSent = await sendWebhookMessage(
        staffChannelHook,
        embed,
        { context: "api/report#create" }
      );

      if (!webhookSent) {
        // The report row is already saved and visible in the dashboard; telling
        // the reporter to retry would only create duplicates.
        console.error(`[api/report#create] Staff notification failed for report on ${reportedUser}`);
        return res.send({
          success: true,
          message: `Thanks for your submission: ${reportedUser} for ${reportReason}. Staff will review it shortly.`,
        });
      }

      return res.send({
        success: true,
        message: `Thanks for your submission: ${reportedUser} for ${reportReason}.`,
      });
    } catch (error) {
      console.error(error);
      return res.status(500).send({
        success: false,
        message: `Report has failed, please try again later.`,
      });
    }
  });
}
