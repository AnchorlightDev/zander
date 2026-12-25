/**
 * Media routes on /dashboard/hero. Uploads go over a real socket: the multipart
 * parser and the slow Cloudinary step interact, which inject() would hide.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";
import multipart from "@fastify/multipart";
import cookie from "@fastify/cookie";
import formbody from "@fastify/formbody";

const addMedia = vi.fn();
const uploadImage = vi.fn();
const addBundledImages = vi.fn();
const moveMedia = vi.fn();

vi.mock("../../controllers/heroController.js", () => ({
  addMedia: (...args) => addMedia(...args),
  getProfile: async () => ({ profileId: 7 }),
  listProfiles: vi.fn(),
  createProfile: vi.fn(),
  updateProfile: vi.fn(),
  deleteProfile: vi.fn(),
  deleteMedia: vi.fn(),
  reorderMedia: vi.fn(),
  listBundledImages: vi.fn(),
  addBundledImages: (...args) => addBundledImages(...args),
  moveMedia: (...args) => moveMedia(...args),
}));
vi.mock("../../services/cloudinaryService.js", () => ({
  isCloudinaryConfigured: () => true,
  uploadImage: (...args) => uploadImage(...args),
}));
vi.mock("../../controllers/announcementController.js", () => ({ getWebAnnouncement: vi.fn() }));
vi.mock("../../api/common.js", () => ({
  getGlobalImage: vi.fn(),
  hasPermission: async () => true,
  setBannerCookie: (type, content, res) => {
    res.header("x-type", type);
    res.header("x-content", encodeURIComponent(content));
  },
}));

const { default: heroRoute } = await import("../../routes/dashboard/hero.js");

const png = (size = 64) => {
  const bytes = Buffer.alloc(size);
  bytes.set([0x89, 0x50, 0x4e, 0x47]);
  return bytes;
};

let app;
let base;
beforeAll(async () => {
  app = Fastify();
  await app.register(cookie);
  await app.register(formbody);
  await app.register(multipart, { limits: { fileSize: 8 * 1024 * 1024, files: 1, fields: 10, fieldSize: 1024 } });
  heroRoute(app, {}, null, {}, {});
  base = await app.listen({ port: 0, host: "127.0.0.1" });
});
afterAll(() => app.close());

beforeEach(() => {
  addMedia.mockReset().mockResolvedValue({});
  uploadImage.mockReset().mockImplementation(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
    return { url: "https://cdn.test/x", publicId: "x" };
  });
});

async function upload(files, query = "") {
  const body = new FormData();
  for (const [name, type, bytes] of files) body.append("file", new Blob([bytes], { type }), name);
  const res = await fetch(`${base}/dashboard/hero/profile/7/upload${query}`, { method: "POST", body, redirect: "manual" });
  return { status: res.status, type: res.headers.get("x-type"), content: decodeURIComponent(res.headers.get("x-content")) };
}
const storedNames = () => addMedia.mock.calls.map(([, item]) => item.originalName);

describe("hero multi-file upload", () => {
  it("stores every file, in the order chosen", async () => {
    const names = Array.from({ length: 20 }, (_, i) => `${i}.png`);
    const result = await upload(names.map((name) => [name, "image/png", png()]));
    expect(result).toEqual({ status: 302, type: "success", content: "20 files uploaded." });
    expect(storedNames()).toEqual(names);
  });

  it("stores large files and videos together", async () => {
    const big = 3 * 1024 * 1024;
    const result = await upload([
      ["a.png", "image/png", png(big)],
      ["b.mp4", "video/mp4", Buffer.alloc(big)],
      ["c.png", "image/png", png(big)],
    ]);
    expect(result.content).toBe("3 files uploaded.");
    expect(addMedia.mock.calls.map(([, item]) => item.mediaType)).toEqual(["IMAGE", "VIDEO", "IMAGE"]);
    expect(uploadImage.mock.calls.map(([buffer]) => buffer.length)).toEqual([big, big, big]);
  });

  it("skips bad files and keeps the good ones", async () => {
    uploadImage.mockRejectedValueOnce(new Error("Cloudinary down"));
    vi.spyOn(console, "error").mockImplementationOnce(() => {});
    const result = await upload([
      ["fails.png", "image/png", png()],
      ["huge.png", "image/png", png(8 * 1024 * 1024 + 1)],
      ["notes.txt", "text/plain", Buffer.from("hi")],
      ["fake.png", "image/png", Buffer.from("<svg>not a png</svg>")],
      ["good.png", "image/png", png()],
    ]);
    expect(result.type).toBe("warning");
    expect(result.content).toBe(
      "1 file uploaded. Skipped: fails.png (upload failed); huge.png (larger than 8 MB); notes.txt (not a supported file type); and 1 more."
    );
    expect(storedNames()).toEqual(["good.png"]);
  });

  it("stops at 20 files and says so", async () => {
    const result = await upload(Array.from({ length: 22 }, (_, i) => [`${i}.png`, "image/png", png()]));
    expect(storedNames()).toHaveLength(20);
    expect(result.type).toBe("warning");
    expect(result.content).toContain("files after the first 20");
  });

  it("reports a request with no files", async () => {
    const result = await upload([]);
    expect(result).toMatchObject({ type: "danger", content: "No file provided." });
  });

  it("stores global images in the global set and refuses videos there", async () => {
    const result = await upload(
      [["a.png", "image/png", png()], ["b.mp4", "video/mp4", Buffer.alloc(64)]],
      "?placement=GLOBAL"
    );
    expect(addMedia.mock.calls.map(([, item]) => item.placement)).toEqual(["GLOBAL"]);
    expect(result.content).toBe("1 file uploaded. Skipped: b.mp4 (videos only work on the front page).");
  });
});

describe("hero built-in images and moving", () => {
  async function post(path, fields) {
    const res = await app.inject({
      method: "POST",
      url: `/dashboard/hero/${path}`,
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams(fields).toString(),
    });
    return { type: res.headers["x-type"], content: decodeURIComponent(res.headers["x-content"]) };
  }

  it("adds one or several ticked images to the chosen set", async () => {
    addBundledImages.mockReset().mockImplementation(async (id, placement, files) => files.length);
    await post("profile/7/add-bundled", [["placement", "GLOBAL"], ["files", "a.png"]]);
    const result = await post("profile/7/add-bundled", [["placement", "GLOBAL"], ["files", "a.png"], ["files", "b.png"]]);
    expect(addBundledImages.mock.calls).toEqual([[7, "GLOBAL", ["a.png"]], [7, "GLOBAL", ["a.png", "b.png"]]]);
    expect(result).toEqual({ type: "success", content: "2 images added." });
  });

  it("asks for a choice when nothing is ticked", async () => {
    addBundledImages.mockReset();
    expect((await post("profile/7/add-bundled", [["placement", "GLOBAL"]])).type).toBe("danger");
    expect(addBundledImages).not.toHaveBeenCalled();
  });

  it("moves an item to another profile and set, and rejects a bad target", async () => {
    moveMedia.mockReset().mockResolvedValue(true);
    expect((await post("media/3/move", [["target", "9:GLOBAL"]])).type).toBe("success");
    expect(moveMedia).toHaveBeenCalledWith(3, 9, "GLOBAL");
    expect((await post("media/3/move", [["target", "9:ELSEWHERE"]])).type).toBe("danger");
    expect(moveMedia).toHaveBeenCalledTimes(1);
  });
});
