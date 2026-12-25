import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import ejs from "ejs";
import { MAX_FALLBACK_SLIDES, bundledBannerNames, bundledThumbName, fallbackSlides, liveSlides, photoLibrary, pickActiveProfile, profileSlides, withBannerSizes } from "../../lib/hero/slides.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

const standard = { name: "Standard", isDefault: 1 };
const christmas = { name: "Christmas", isDefault: 0, startMonth: 12, startDay: 1, endMonth: 1, endDay: 5 };
const media = [
  { mediaType: "IMAGE", url: "https://cdn.test/a.jpg" },
  { mediaType: "VIDEO", url: "https://cdn.test/b.mp4" },
  { mediaType: "IMAGE", url: "https://cdn.test/c.jpg" },
];

describe("pickActiveProfile", () => {
  it("uses a seasonal profile inside its window, across new year", () => {
    const profiles = [standard, christmas];
    expect(pickActiveProfile(profiles, new Date(2026, 11, 1))).toBe(christmas);
    expect(pickActiveProfile(profiles, new Date(2027, 0, 5))).toBe(christmas);
    expect(pickActiveProfile(profiles, new Date(2027, 0, 6))).toBe(standard);
  });

  it("falls back to the first profile, then to nothing", () => {
    expect(pickActiveProfile([{ name: "Only" }]).name).toBe("Only");
    expect(pickActiveProfile([])).toBeNull();
  });
});

describe("profileSlides", () => {
  const first = () => 0;
  const globals = [
    { mediaType: "IMAGE", placement: "GLOBAL", url: "https://cdn.test/g1.jpg" },
    { mediaType: "IMAGE", placement: "GLOBAL", url: "https://cdn.test/g2.jpg" },
  ];

  it("shows the front page its own images and videos, in staff's order", () => {
    expect(profileSlides({ media: [...globals, ...media] }, "HOME").map((s) => s.url)).toEqual(media.map((m) => m.url));
  });

  it("shows other banners the global images", () => {
    expect(profileSlides({ media: [...media, ...globals] }, "GLOBAL", first).map((s) => s.url)).toEqual(globals.map((m) => m.url));
  });

  it("falls back to front page images, never videos, when there are no global ones", () => {
    expect(profileSlides({ media }, "GLOBAL", first).map((s) => s.url)).toEqual([media[0].url, media[2].url]);
  });

  it("does not put global images on the front page", () => {
    expect(profileSlides({ media: globals }, "HOME")).toEqual([]);
  });

  it("starts other banners at a random slide, keeping the order", () => {
    expect(profileSlides({ media: globals }, "GLOBAL", () => 0.5).map((s) => s.url)).toEqual([globals[1].url, globals[0].url]);
  });

  it("cannot break out of the CSS url()", () => {
    const [slide] = profileSlides({ media: [{ mediaType: "IMAGE", url: "https://x.test/a');color:red" }] });
    expect(slide.url).toBe("https://x.test/a%27%29;color:red");
  });

  it("copes with no profile", () => {
    expect(profileSlides(null)).toEqual([]);
  });
});

describe("liveSlides", () => {
  it("uses the default profile for a set the seasonal one leaves empty", () => {
    const video = { mediaType: "VIDEO", placement: "HOME", url: "https://cdn.test/snow.mp4" };
    const profiles = [{ ...standard, media }, { ...christmas, media: [video] }];
    const december = new Date(2026, 11, 25);
    expect(liveSlides(profiles, "HOME", december).map((s) => s.url)).toEqual([video.url]);
    expect(liveSlides(profiles, "GLOBAL", december).map((s) => s.url).sort()).toEqual([media[0].url, media[2].url]);
    expect(liveSlides([], "GLOBAL", december)).toEqual([]);
  });
});

describe("fallbackSlides", () => {
  it("uses a handful of distinct bundled images", () => {
    const files = Array.from({ length: 23 }, (_, i) => `image ${i}.png`);
    const urls = fallbackSlides(files).map((s) => s.url);
    expect(urls).toHaveLength(MAX_FALLBACK_SLIDES);
    expect(new Set(urls).size).toBe(MAX_FALLBACK_SLIDES);
    expect(urls[0]).toMatch(/^\/images\/globalImages\/image%20\d+\.png$/);
  });
});

describe("photoLibrary", () => {
  const bundled = [{ file: "a.png", url: "/images/globalImages/a.png", thumb: "/images/globalImageThumbs/a.jpg" }];

  it("offers staff images from every profile, then bundled ones, without videos or repeats", () => {
    const hosted = "https://res.cloudinary.com/demo/image/upload/v1/zander/hero/x.jpg";
    const profiles = [
      { media: [...media, { mediaType: "IMAGE", url: bundled[0].url }] },
      { media: [media[0], { mediaType: "IMAGE", url: hosted }] },
      {},
    ];
    const library = photoLibrary(profiles, bundled);
    expect(library.map((p) => p.url)).toEqual([media[0].url, media[2].url, hosted, bundled[0].url]);
    expect(library[2].thumb).toBe(
      "https://res.cloudinary.com/demo/image/upload/c_fill,w_400,h_200,q_auto,f_auto/v1/zander/hero/x.jpg"
    );
    expect(library[3].thumb).toBe(bundled[0].thumb);
  });
});

describe("withBannerSizes", () => {
  const image = (url) => ({ type: "IMAGE", url });

  it("points bundled images at their screen-size and phone-size copies", () => {
    const slide = withBannerSizes(image("/images/globalImages/Crystal%20House%20%28new%29.png"), () => true);
    expect(slide.url).toBe("/images/globalImageBanners/Crystal%20House%20%28new%29.webp");
    expect(slide.smallUrl).toBe("/images/globalImageBanners/Crystal%20House%20%28new%29.small.webp");
  });

  it("asks Cloudinary for both sizes", () => {
    const slide = withBannerSizes(image("https://res.cloudinary.com/demo/image/upload/v1/x.jpg"), () => false);
    expect(slide.url).toBe("https://res.cloudinary.com/demo/image/upload/c_limit,w_1920,q_auto,f_auto/v1/x.jpg");
    expect(slide.smallUrl).toContain("w_1000");
  });

  it("keeps images it has no copies of, and videos", () => {
    for (const url of ["/images/globalImages/new.png", "https://cdn.test/a.png"]) {
      expect(withBannerSizes(image(url), () => false)).toEqual({ type: "IMAGE", url, smallUrl: url });
    }
    const video = { type: "VIDEO", url: "https://res.cloudinary.com/demo/video/upload/x.mp4" };
    expect(withBannerSizes(video, () => true)).toBe(video);
  });

  it("has copies for every bundled image (scripts/makeBannerCopies.sh)", () => {
    const copies = new Set(readdirSync(join(root, "assets/images/globalImageBanners")));
    const missing = readdirSync(join(root, "assets/images/globalImages"))
      .flatMap((file) => Object.values(bundledBannerNames(file)))
      .filter((name) => !copies.has(name));
    expect(missing).toEqual([]);
  });
});

describe("bundled image thumbnails", () => {
  it("exist for every bundled image", () => {
    const files = readdirSync(join(root, "assets/images/globalImages"));
    const thumbs = new Set(readdirSync(join(root, "assets/images/globalImageThumbs")));
    expect(files.filter((file) => !thumbs.has(bundledThumbName(file)))).toEqual([]);
  });
});

describe("banner templates", () => {
  const render = (view, locals) => ejs.renderFile(join(root, "views", view), locals);
  const slides = profileSlides({ media }, "HOME");

  it("loads only the first slide with the page", async () => {
    const html = await render("partials/bannerSlides.ejs", { slides });
    expect(html).toContain("--slide:url('https://cdn.test/a.jpg')");
    expect(html).toContain('data-src="https://cdn.test/b.mp4"');
    expect(html).toContain('data-src="https://cdn.test/c.jpg"');
    expect(html.match(/hero-slide active/g)).toHaveLength(1);
  });

  it("renders nothing without slides", async () => {
    expect((await render("partials/bannerSlides.ejs", { slides: [] })).trim()).toBe("");
  });

  it("puts rotating slides in the page header banner", async () => {
    const html = await render("partials/miniHeader.ejs", { headerTitle: "Forums", bannerSlides: () => slides });
    expect(html.match(/class="hero-slide[ "]/g)).toHaveLength(3);
  });

  it.each([
    "partials/miniHeader.ejs",
    "modules/index/stats.ejs",
    "modules/index/indexHeroHeader.ejs",
    "modules/play/playHeroHeader.ejs",
    "modules/profile/profileHeader.ejs",
  ])("%s uses the shared slides, not a single image", (view) => {
    const source = readFileSync(join(root, "views", view), "utf8");
    expect(source).toContain("bannerSlides.ejs");
    expect(source).not.toContain("globalImage");
  });
});
