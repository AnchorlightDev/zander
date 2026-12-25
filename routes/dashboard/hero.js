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
  listBundledImages,
  addBundledImages,
  moveMedia,
} from "../../controllers/heroController.js";
import { isCloudinaryConfigured, uploadImage } from "../../services/cloudinaryService.js";

const PERMISSION_NODE = "zander.web.settings";
const MAX_FILE_SIZE = 8 * 1024 * 1024;
const MAX_FILES_PER_UPLOAD = 20;
const PLACEMENTS = ["HOME", "GLOBAL"]; // front page hero, every other banner
const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];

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

/**
 * Store one uploaded file and add it to the profile.
 * Returns null on success, or the reason it was skipped. Always reads the file
 * to the end, because the next file in the request cannot arrive until then.
 */
async function storeUploadedFile(profileId, placement, data) {
  const chunks = [];
  for await (const chunk of data.file) chunks.push(chunk);
  const buffer = Buffer.concat(chunks);

  const isVideo = data.mimetype?.startsWith("video/");
  const isImage = IMAGE_TYPES.includes(data.mimetype);
  if (!isImage && !isVideo) return "not a supported file type";
  if (isVideo && placement !== "HOME") return "videos only work on the front page";
  if (data.file.truncated) return "larger than 8 MB";
  if (isImage && !looksLikeAllowedImage(buffer)) return "not a valid image";

  try {
    const result = await uploadImage(buffer, {
      folder: "zander/hero",
      resourceType: isVideo ? "video" : "image",
    });
    await addMedia(profileId, {
      placement,
      mediaType: isVideo ? "VIDEO" : "IMAGE",
      url: result.url,
      cloudinaryId: result.publicId,
      originalName: data.filename || null,
    });
    return null;
  } catch (err) {
    console.error("[hero] Upload error:", err);
    return "upload failed";
  }
}

function readPlacement(value) {
  return PLACEMENTS.includes(value) ? value : "HOME";
}

/** The dashboard notice for a finished upload: { type, message }. */
function describeUpload(uploaded, problems) {
  const added = `${uploaded} ${uploaded === 1 ? "file" : "files"} uploaded.`;
  if (!problems.length) {
    return uploaded ? { type: "success", message: added } : { type: "danger", message: "No file provided." };
  }
  // Notices travel in a cookie, so only the first few problems are spelled out.
  const shown = problems.slice(0, 3).join("; ");
  const more = problems.length > 3 ? `; and ${problems.length - 3} more` : "";
  return { type: uploaded ? "warning" : "danger", message: `${added} Skipped: ${shown}${more}.` };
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
        bundledImages: listBundledImages(),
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

  // ── Upload media (one or more files, via Cloudinary) ──────────────────────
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

    // In the query rather than a form field: fields only reach the server ahead
    // of the files if the form happens to list them first.
    const placement = readPlacement(req.query.placement);
    let uploaded = 0;
    const problems = [];
    try {
      // One file is held in memory at a time. An oversized file is skipped
      // rather than failing the files around it.
      const files = req.files({
        limits: { files: MAX_FILES_PER_UPLOAD, fileSize: MAX_FILE_SIZE },
        throwFileSizeLimit: false,
      });
      for await (const data of files) {
        const problem = await storeUploadedFile(profileId, placement, data);
        if (!problem) uploaded++;
        else problems.push(`${String(data.filename || "file").slice(0, 60)} (${problem})`);
      }
    } catch (err) {
      if (err.code === "FST_FILES_LIMIT") {
        problems.push(`files after the first ${MAX_FILES_PER_UPLOAD}`);
      } else {
        console.error("[hero] Upload error:", err);
        problems.push("the rest of the upload (it was interrupted)");
      }
    }

    const notice = describeUpload(uploaded, problems);
    setBannerCookie(notice.type, notice.message, res);
    return res.redirect("/dashboard/hero");
  });

  // ── Add media by URL ──────────────────────────────────────────────────────
  app.post("/dashboard/hero/profile/:id/add-url", async function (req, res) {
    if (!(await hasPermission(PERMISSION_NODE, req, res, features))) return;

    const profileId = Number(req.params.id);
    const url = String(req.body.url || "").trim();
    const placement = readPlacement(req.body.placement);
    const mediaType = req.body.mediaType === "VIDEO" && placement === "HOME" ? "VIDEO" : "IMAGE";

    if (!url) {
      setBannerCookie("danger", "URL is required.", res);
      return res.redirect("/dashboard/hero");
    }

    try {
      await addMedia(profileId, { placement, mediaType, url, originalName: url.split("/").pop() });
      setBannerCookie("success", "Media added.", res);
    } catch (err) {
      console.error("[hero] Add URL error:", err);
      setBannerCookie("danger", "Failed to add media.", res);
    }
    return res.redirect("/dashboard/hero");
  });

  // ── Add images that ship with the site ────────────────────────────────────
  app.post("/dashboard/hero/profile/:id/add-bundled", async function (req, res) {
    if (!(await hasPermission(PERMISSION_NODE, req, res, features))) return;

    // One ticked box arrives as a string, several as an array.
    const files = [].concat(req.body?.files || []).map(String);
    if (!files.length) {
      setBannerCookie("danger", "Tick at least one image to add.", res);
      return res.redirect("/dashboard/hero");
    }

    try {
      const added = await addBundledImages(Number(req.params.id), readPlacement(req.body.placement), files);
      setBannerCookie("success", added ? `${added} ${added === 1 ? "image" : "images"} added.` : "Those images are already in this set.", res);
    } catch (err) {
      console.error("[hero] Add bundled images error:", err);
      setBannerCookie("danger", "Failed to add images.", res);
    }
    return res.redirect("/dashboard/hero");
  });

  // ── Move media to another profile or set ──────────────────────────────────
  app.post("/dashboard/hero/media/:id/move", async function (req, res) {
    if (!(await hasPermission(PERMISSION_NODE, req, res, features))) return;

    const [profileId, placement] = String(req.body?.target || "").split(":");
    if (!Number(profileId) || !PLACEMENTS.includes(placement)) {
      setBannerCookie("danger", "Choose where to move it.", res);
      return res.redirect("/dashboard/hero");
    }

    try {
      const moved = await moveMedia(Number(req.params.id), Number(profileId), placement);
      if (moved) setBannerCookie("success", "Media moved.", res);
      else setBannerCookie("danger", "Videos only work on the front page.", res);
    } catch (err) {
      console.error("[hero] Move media error:", err);
      setBannerCookie("danger", "Failed to move media.", res);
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
