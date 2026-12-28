/**
 * lib/mcp/tools/uploads.mjs
 *
 * Image upload tool, behind zander.web.events.edit or zander.web.announcements.
 * Accepts base64 image data and uploads to Cloudinary, returning a hosted URL
 * that can be used as an event banner, announcement popup image, hologram, etc.
 */

import { isCloudinaryConfigured, uploadImage } from "../../../services/cloudinaryService.js";
import { generateLog } from "../../../api/common.js";
import { ToolError } from "../protocol.mjs";
import { requireAny } from "./helpers.mjs";

const UPLOAD_NODES = [
  "zander.web.events.edit",
  "zander.web.events.review",
  "zander.web.announcements",
  "zander.web.dashboard",
];

const MIME_TO_EXT = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
};

const MAGIC = [
  { bytes: [0x89, 0x50, 0x4e, 0x47], mime: "image/png" },
  { bytes: [0xff, 0xd8, 0xff], mime: "image/jpeg" },
];

function sniffMime(buffer) {
  for (const { bytes, mime } of MAGIC) {
    if (bytes.every((b, i) => buffer[i] === b)) return mime;
  }
  if (buffer.length >= 4 && buffer.toString("ascii", 0, 4) === "GIF8") return "image/gif";
  if (buffer.length >= 12 && buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  return null;
}

const MAX_SIZE = 8 * 1024 * 1024;

const FOLDER_MAP = {
  events: "zander/events",
  announcements: "announcements",
  general: "zander",
};

// Each folder needs its own node, the same as the website upload route
// (api/routes/upload.js FOLDER_RULES).
const FOLDER_NODES = {
  events: ["zander.web.events.edit", "zander.web.events.review"],
  announcements: ["zander.web.announcements"],
  general: ["zander.web.dashboard"],
};

export const uploadTools = [
  {
    name: "upload_image",
    title: "Upload an image",
    permission: UPLOAD_NODES,
    description:
      "Upload a base64-encoded image (PNG, JPG, GIF or WebP, max 8 MB) and get back a hosted URL. " +
      "Use the URL as a bannerUrl, logoUrl, popupImageUrl or hologram image. " +
      "folder chooses the asset group: events, announcements or general.",
    inputSchema: {
      type: "object",
      properties: {
        data: {
          type: "string",
          description:
            "Base64-encoded image data. May include a data URI prefix (data:image/png;base64,...) or be raw base64.",
        },
        folder: {
          type: "string",
          enum: ["events", "announcements", "general"],
          description: "Asset folder (default general).",
        },
        filename: {
          type: "string",
          description: "Optional filename hint (without extension).",
        },
      },
      required: ["data"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
    async handler({ data, folder = "general", filename }, ctx) {
      requireAny(ctx.user, UPLOAD_NODES, "upload images");
      requireAny(ctx.user, FOLDER_NODES[folder] || FOLDER_NODES.general, `upload to the ${FOLDER_NODES[folder] ? folder : "general"} folder`);
      if (!isCloudinaryConfigured()) {
        throw new ToolError("Image uploads are not configured on this server.");
      }

      let raw = data;
      if (raw.startsWith("data:")) {
        const comma = raw.indexOf(",");
        if (comma > 0) raw = raw.slice(comma + 1);
      }
      raw = raw.replace(/\s/g, "");

      let buffer;
      try {
        buffer = Buffer.from(raw, "base64");
      } catch {
        throw new ToolError("Could not decode the base64 data.");
      }
      if (buffer.length === 0) throw new ToolError("The image data is empty.");
      if (buffer.length > MAX_SIZE) throw new ToolError("Image too large (max 8 MB).");

      const mime = sniffMime(buffer);
      if (!mime || !MIME_TO_EXT[mime]) {
        throw new ToolError("The data does not look like a PNG, JPG, GIF or WebP image.");
      }

      const targetFolder = FOLDER_MAP[folder] || "zander";
      try {
        const result = await uploadImage(buffer, { folder: targetFolder });
        await generateLog(ctx.user.userId, "SUCCESS", "UPLOAD", `Uploaded image to ${targetFolder} (MCP)`).catch(() => {});
        return {
          url: result.url,
          publicId: result.publicId,
          width: result.width,
          height: result.height,
          format: result.format || MIME_TO_EXT[mime],
        };
      } catch (error) {
        throw new ToolError(error?.message || "Upload failed.");
      }
    },
  },
];
