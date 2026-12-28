import { describe, it, expect, vi, beforeEach } from "vitest";

// upload_image must tie each folder to its own node, the same as the website
// upload route (api/routes/upload.js FOLDER_RULES).
const uploadImage = vi.fn(async () => ({ url: "https://img.test/x.png", publicId: "x", width: 1, height: 1, format: "png" }));
vi.mock("../../services/cloudinaryService.js", () => ({
  isCloudinaryConfigured: () => true,
  uploadImage: (...a) => uploadImage(...a),
}));
vi.mock("../../api/common.js", () => ({ generateLog: async () => {} }));

const { uploadTools } = await import("../../lib/mcp/tools/uploads.mjs");
const tool = uploadTools.find((t) => t.name === "upload_image");

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==";
const as = (...permissions) => ({ user: { userId: 1, username: "tester", permissions } });

beforeEach(() => uploadImage.mockClear());

describe("upload_image folder permissions", () => {
  it("refuses the announcements folder to someone with only zander.web.dashboard", async () => {
    await expect(tool.handler({ data: PNG, folder: "announcements" }, as("zander.web.dashboard"))).rejects.toThrow(/zander\.web\.announcements/);
    expect(uploadImage).not.toHaveBeenCalled();
  });

  it("refuses the events folder to someone with only zander.web.announcements", async () => {
    await expect(tool.handler({ data: PNG, folder: "events" }, as("zander.web.announcements"))).rejects.toThrow(/zander\.web\.events/);
    expect(uploadImage).not.toHaveBeenCalled();
  });

  it("refuses the general folder (the default) to someone with only zander.web.events.edit", async () => {
    await expect(tool.handler({ data: PNG }, as("zander.web.events.edit"))).rejects.toThrow(/zander\.web\.dashboard/);
    expect(uploadImage).not.toHaveBeenCalled();
  });

  it("allows each folder with its own node", async () => {
    await tool.handler({ data: PNG, folder: "announcements" }, as("zander.web.announcements"));
    await tool.handler({ data: PNG, folder: "events" }, as("zander.web.events.review"));
    await tool.handler({ data: PNG, folder: "general" }, as("zander.web.dashboard"));
    expect(uploadImage.mock.calls.map((c) => c[1].folder)).toEqual(["announcements", "zander/events", "zander"]);
  });
});
