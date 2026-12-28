import { describe, it, expect, vi } from "vitest";

vi.mock("../../services/cloudinaryService.js", () => ({
  isCloudinaryConfigured: vi.fn(() => true),
  uploadImage: vi.fn(async (buffer, opts) => ({
    url: "https://res.cloudinary.com/test/image/upload/v1/test.png",
    publicId: "test",
    width: 100,
    height: 100,
    format: "png",
  })),
}));

vi.mock("../../api/common.js", () => ({ generateLog: async () => {} }));

const { uploadTools } = await import("../../lib/mcp/tools/uploads.mjs");
const { isCloudinaryConfigured, uploadImage } = await import("../../services/cloudinaryService.js");

const tool = uploadTools.find((t) => t.name === "upload_image");

const ctx = {
  user: {
    userId: 1,
    username: "tester",
    permissions: ["zander.web.events.edit", "zander.web.announcements", "zander.web.dashboard"],
  },
};

// 1x1 red PNG (smallest valid PNG).
const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==",
  "base64"
);
const PNG_BASE64 = PNG_1X1.toString("base64");

describe("upload_image", () => {
  it("uploads a raw base64 PNG and returns the URL", async () => {
    const result = await tool.handler({ data: PNG_BASE64, folder: "events" }, ctx);
    expect(result.url).toContain("cloudinary");
    expect(uploadImage).toHaveBeenCalledWith(expect.any(Buffer), { folder: "zander/events" });
  });

  it("strips a data URI prefix before decoding", async () => {
    const result = await tool.handler({ data: `data:image/png;base64,${PNG_BASE64}` }, ctx);
    expect(result.url).toContain("cloudinary");
  });

  it("defaults to the general folder", async () => {
    await tool.handler({ data: PNG_BASE64 }, ctx);
    expect(uploadImage).toHaveBeenCalledWith(expect.any(Buffer), { folder: "zander" });
  });

  it("maps the announcements folder", async () => {
    await tool.handler({ data: PNG_BASE64, folder: "announcements" }, ctx);
    expect(uploadImage).toHaveBeenCalledWith(expect.any(Buffer), { folder: "announcements" });
  });

  it("rejects when Cloudinary is not configured", async () => {
    isCloudinaryConfigured.mockReturnValueOnce(false);
    await expect(tool.handler({ data: PNG_BASE64 }, ctx)).rejects.toThrow("not configured");
  });

  it("rejects empty data", async () => {
    await expect(tool.handler({ data: "" }, ctx)).rejects.toThrow();
  });

  it("rejects data exceeding 8 MB", async () => {
    const big = Buffer.alloc(9 * 1024 * 1024).toString("base64");
    await expect(tool.handler({ data: big }, ctx)).rejects.toThrow("8 MB");
  });

  it("rejects unrecognised file types", async () => {
    const notImage = Buffer.from("not an image at all").toString("base64");
    await expect(tool.handler({ data: notImage }, ctx)).rejects.toThrow("PNG, JPG, GIF or WebP");
  });

  it("rejects users without upload permissions", async () => {
    const noPerms = { ...ctx, user: { ...ctx.user, permissions: [] } };
    await expect(tool.handler({ data: PNG_BASE64 }, noPerms)).rejects.toThrow("permission");
  });
});

describe("sniffMime (via handler rejection)", () => {
  it("accepts JPEG magic bytes", async () => {
    // JPEG starts with FF D8 FF
    const jpegHeader = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    const padded = Buffer.concat([jpegHeader, Buffer.alloc(100)]);
    await expect(tool.handler({ data: padded.toString("base64") }, ctx)).resolves.toBeDefined();
  });

  it("accepts GIF magic bytes", async () => {
    const gifHeader = Buffer.from("GIF89a");
    const padded = Buffer.concat([gifHeader, Buffer.alloc(100)]);
    await expect(tool.handler({ data: padded.toString("base64") }, ctx)).resolves.toBeDefined();
  });

  it("accepts WebP magic bytes", async () => {
    const webpHeader = Buffer.alloc(16);
    webpHeader.write("RIFF", 0, "ascii");
    webpHeader.writeUInt32LE(100, 4);
    webpHeader.write("WEBP", 8, "ascii");
    await expect(tool.handler({ data: webpHeader.toString("base64") }, ctx)).resolves.toBeDefined();
  });
});
