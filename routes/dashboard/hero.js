/**
 * routes/dashboard/hero.js
 *
 * Dashboard page for managing hero media profiles (front page background
 * images and videos, with seasonal date windows).
 */

import { getGlobalImage, hasPermission, setBannerCookie } from "../../api/common.js";
import { getWebAnnouncement } from "../../controllers/announcementController.js";
import {
  listProfiles,
  getProfile,
  createProfile,
  updateProfile,
  deleteProfile,
  addMedia,
  deleteMedia,
  reorderMedia,
} from "../../controllers/heroController.js";
import { isCloudinaryConfigured, uploadImage } from "../../services/cloudinaryService.js";

const PERMISSION_NODE = "zander.web.settings";
const MAX_FILE_SIZE = 8 * 1024 * 1024;

function slugify(name) {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 100);
}

function looksLikeAllowedImage(buffer) {
  if (buffer.length < 12) return false;
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) return true;
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return true;
  if (buffer.toString("ascii", 0, 4) === "GIF8") return true;
  if (buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP") return true;
  return false;
}

export default function dashboardHeroRoute(app, config, db, features, lang) {
  // ── List all profiles ─────────────────────────────────────────────────────
  app.get("/dashboard/hero", async function (req, res) {
    if (!(await hasPermission(PERMISSION_NODE, req, res, features))) return;

    const [profiles, globalImage, announcementWeb] = await Promise.all([
      listProfiles(),
      getGlobalImage(),
      getWebAnnouncement(),
    ]);

    res.header("content-type", "text/html; charset=utf-8").send(
      await app.view("dashboard/hero/index", {
        pageTitle: "Dashboard - Hero Profiles",
        config,
        req,
        features,
        profiles,
        globalImage,
        announcementWeb,
        cloudinaryConfigured: isCloudinaryConfigured(),
      })
    );
  });

  // ── Create profile ────────────────────────────────────────────────────────
  app.post("/dashboard/hero/profile", async function (req, res) {
    if (!(await hasPermission(PERMISSION_NODE, req, res, features))) return;

    const body = req.body;
    const name = String(body.name || "").trim();
    if (!name) {
      setBannerCookie("danger", "Profile name is required.", res);
      return res.redirect("/dashboard/hero");
    }

    const slug = slugify(name);
    const isDefault = body.isDefault === "1" || body.isDefault === "on";
    const startMonth = body.startMonth ? Number(body.startMonth) : null;
    const startDay = body.startDay ? Number(body.startDay) : null;
    const endMonth = body.endMonth ? Number(body.endMonth) : null;
    const endDay = body.endDay ? Number(body.endDay) : null;

    try {
      await createProfile({ name, slug, isDefault, startMonth, startDay, endMonth, endDay });
      setBannerCookie("success", `Profile "${name}" created.`, res);
    } catch (err) {
      console.error("[hero] Create profile error:", err);
      setBannerCookie("danger", "Failed to create profile.", res);
    }
    return res.redirect("/dashboard/hero");
  });

  // ── Update profile ────────────────────────────────────────────────────────
  app.post("/dashboard/hero/profile/:id/update", async function (req, res) {
    if (!(await hasPermission(PERMISSION_NODE, req, res, features))) return;

    const profileId = Number(req.params.id);
    const body = req.body;
    const name = String(body.name || "").trim();
    if (!name) {
      setBannerCookie("danger", "Profile name is required.", res);
      return res.redirect("/dashboard/hero");
    }

    const slug = slugify(name);
    const isDefault = body.isDefault === "1" || body.isDefault === "on";
    const startMonth = body.startMonth ? Number(body.startMonth) : null;
    const startDay = body.startDay ? Number(body.startDay) : null;
    const endMonth = body.endMonth ? Number(body.endMonth) : null;
    const endDay = body.endDay ? Number(body.endDay) : null;

    try {
      await updateProfile(profileId, { name, slug, isDefault, startMonth, startDay, endMonth, endDay });
      setBannerCookie("success", `Profile "${name}" updated.`, res);
    } catch (err) {
      console.error("[hero] Update profile error:", err);
      setBannerCookie("danger", "Failed to update profile.", res);
    }
    return res.redirect("/dashboard/hero");
  });

  // ── Delete profile ────────────────────────────────────────────────────────
  app.post("/dashboard/hero/profile/:id/delete", async function (req, res) {
    if (!(await hasPermission(PERMISSION_NODE, req, res, features))) return;

    try {
      await deleteProfile(Number(req.params.id));
      setBannerCookie("success", "Profile deleted.", res);
    } catch (err) {
      console.error("[hero] Delete profile error:", err);
      setBannerCookie("danger", "Failed to delete profile.", res);
    }
    return res.redirect("/dashboard/hero");
  });

  // ── Upload media (image via Cloudinary) ───────────────────────────────────
  app.post("/dashboard/hero/profile/:id/upload", async function (req, res) {
    if (!(await hasPermission(PERMISSION_NODE, req, res, features))) return;

    const profileId = Number(req.params.id);
    const profile = await getProfile(profileId);
    if (!profile) {
      setBannerCookie("danger", "Profile not found.", res);
      return res.redirect("/dashboard/hero");
    }

    if (!isCloudinaryConfigured()) {
      setBannerCookie("danger", "Image uploads are not configured (Cloudinary).", res);
      return res.redirect("/dashboard/hero");
    }

    let data;
    try {
      data = await req.file();
    } catch {
      setBannerCookie("danger", "No file provided.", res);
      return res.redirect("/dashboard/hero");
    }
    if (!data || !data.file) {
      setBannerCookie("danger", "No file provided.", res);
      return res.redirect("/dashboard/hero");
    }

    const isVideo = data.mimetype && data.mimetype.startsWith("video/");
    const isImage = ["image/png", "image/jpeg", "image/gif", "image/webp"].includes(data.mimetype);

    if (!isImage && !isVideo) {
      data.file.resume();
      setBannerCookie("danger", "Invalid file type. Allowed: PNG, JPG, GIF, WebP, MP4, WebM.", res);
      return res.redirect("/dashboard/hero");
    }

    try {
      const chunks = [];
      let totalSize = 0;
      for await (const chunk of data.file) {
        totalSize += chunk.length;
        if (totalSize > MAX_FILE_SIZE) {
          setBannerCookie("danger", "File too large. Maximum 8 MB.", res);
          return res.redirect("/dashboard/hero");
        }
        chunks.push(chunk);
      }
      const buffer = Buffer.concat(chunks);

      if (isImage && !looksLikeAllowedImage(buffer)) {
        setBannerCookie("danger", "File does not look like a valid image.", res);
        return res.redirect("/dashboard/hero");
      }

      const result = await uploadImage(buffer, {
        folder: "zander/hero",
        resourceType: isVideo ? "video" : "image",
      });

      await addMedia(profileId, {
        mediaType: isVideo ? "VIDEO" : "IMAGE",
        url: result.url,
        cloudinaryId: result.publicId,
        originalName: data.filename || null,
      });

      setBannerCookie("success", `${isVideo ? "Video" : "Image"} uploaded.`, res);
    } catch (err) {
      console.error("[hero] Upload error:", err);
      setBannerCookie("danger", "Upload failed. Please try again.", res);
    }
    return res.redirect("/dashboard/hero");
  });

  // ── Add media by URL ──────────────────────────────────────────────────────
  app.post("/dashboard/hero/profile/:id/add-url", async function (req, res) {
    if (!(await hasPermission(PERMISSION_NODE, req, res, features))) return;

    const profileId = Number(req.params.id);
    const url = String(req.body.url || "").trim();
    const mediaType = req.body.mediaType === "VIDEO" ? "VIDEO" : "IMAGE";

    if (!url) {
      setBannerCookie("danger", "URL is required.", res);
      return res.redirect("/dashboard/hero");
    }

    try {
      await addMedia(profileId, { mediaType, url, originalName: url.split("/").pop() });
      setBannerCookie("success", "Media added.", res);
    } catch (err) {
      console.error("[hero] Add URL error:", err);
      setBannerCookie("danger", "Failed to add media.", res);
    }
    return res.redirect("/dashboard/hero");
  });

  // ── Delete media ──────────────────────────────────────────────────────────
  app.post("/dashboard/hero/media/:id/delete", async function (req, res) {
    if (!(await hasPermission(PERMISSION_NODE, req, res, features))) return;

    try {
      await deleteMedia(Number(req.params.id));
      setBannerCookie("success", "Media removed.", res);
    } catch (err) {
      console.error("[hero] Delete media error:", err);
      setBannerCookie("danger", "Failed to remove media.", res);
    }
    return res.redirect("/dashboard/hero");
  });

  // ── Reorder media (AJAX) ──────────────────────────────────────────────────
  app.post("/dashboard/hero/profile/:id/reorder", async function (req, res) {
    if (!(await hasPermission(PERMISSION_NODE, req, res, features))) return;

    const profileId = Number(req.params.id);
    const ids = req.body.mediaIds;
    if (!Array.isArray(ids)) return res.status(400).send({ success: false });

    try {
      await reorderMedia(profileId, ids.map(Number));
      return res.send({ success: true });
    } catch (err) {
      console.error("[hero] Reorder error:", err);
      return res.status(500).send({ success: false });
    }
  });
}
