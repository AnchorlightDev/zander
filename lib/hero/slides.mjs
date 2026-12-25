/**
 * lib/hero/slides.mjs
 *
 * Pure logic behind the rotating banners: which hero profile is live today, and
 * which slides a banner should show. No database access, so it is unit-testable;
 * storage and caching live in controllers/heroController.js.
 */

// The bundled screenshots are several MB each, so a banner that falls back to
// them rotates through a few rather than the whole folder.
export const MAX_FALLBACK_SLIDES = 5;

function isInWindow(month, day, profile) {
  const today = month * 100 + day;
  const start = profile.startMonth * 100 + profile.startDay;
  const end = profile.endMonth * 100 + profile.endDay;
  if (start <= end) return today >= start && today <= end;
  // wraps across year boundary (e.g. Dec 1 to Jan 5)
  return today >= start || today <= end;
}

/**
 * Pick the profile whose date window covers `now`, falling back to the default.
 * When several seasonal profiles match, the first in the list wins.
 */
export function pickActiveProfile(profiles, now = new Date()) {
  const month = now.getMonth() + 1;
  const day = now.getDate();
  const seasonal = profiles.find(
    (p) =>
      p.startMonth != null && p.startDay != null && p.endMonth != null && p.endDay != null &&
      isInWindow(month, day, p)
  );
  return seasonal || profiles.find((p) => p.isDefault) || profiles[0] || null;
}

function shuffle(list, random) {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** Make a URL safe inside a single-quoted CSS url('...'). */
function cssSafeUrl(url) {
  return String(url).replace(/['"()\\\s]/g, (c) => "%" + c.charCodeAt(0).toString(16).padStart(2, "0").toUpperCase());
}

/**
 * The live profile's media as slides.
 *
 * `HOME` is the front page hero: images and videos, in staff's order.
 * `GLOBAL` is every other banner: images only, from the profile's global set,
 * or from its front page set when it has no global images. It begins at a random
 * slide, so moving between pages does not always show the same first image.
 */
export function profileSlides(profile, placement = "GLOBAL", random = Math.random) {
  const inSet = (set) => (profile?.media || []).filter((item) => item.url && (item.placement || "HOME") === set);
  const toSlide = (item) => ({ type: item.mediaType === "VIDEO" ? "VIDEO" : "IMAGE", url: cssSafeUrl(item.url) });
  if (placement === "HOME") return inSet("HOME").map(toSlide);

  const onlyImages = (items) => items.filter((item) => item.mediaType !== "VIDEO").map(toSlide);
  const globalImages = onlyImages(inSet("GLOBAL"));
  const slides = globalImages.length ? globalImages : onlyImages(inSet("HOME"));
  const start = Math.floor(random() * slides.length);
  return [...slides.slice(start), ...slides.slice(0, start)];
}

/**
 * Slides from the profile that is live today, or from the default profile when
 * the live one has nothing for this banner (a seasonal profile may only fill
 * one of its sets).
 */
export function liveSlides(profiles, placement, now = new Date()) {
  const slides = profileSlides(pickActiveProfile(profiles, now), placement);
  return slides.length ? slides : profileSlides(profiles.find((p) => p.isDefault), placement);
}

/** Public path of a bundled image. */
export function bundledImageUrl(file) {
  return "/images/globalImages/" + encodeURIComponent(file);
}

/** Path of the small copy of a bundled image (400x200, same name as a .jpg). */
export function bundledThumbName(file) {
  return file.replace(/\.[^.]+$/, "") + ".jpg";
}

/** Ask Cloudinary for a resized copy. It cannot resize images hosted elsewhere. */
function cloudinaryCopy(url, transform) {
  return /^https:\/\/res\.cloudinary\.com\//.test(url)
    ? url.replace("/image/upload/", `/image/upload/${transform}/`)
    : url;
}

/** A small version of an image for pickers. */
function thumbnailUrl(url) {
  return cloudinaryCopy(url, "c_fill,w_400,h_200,q_auto,f_auto");
}

/** Names of the screen-size and phone-size copies of a bundled image. */
export function bundledBannerNames(file) {
  const name = file.replace(/\.[^.]+$/, "");
  return { large: `${name}.webp`, small: `${name}.small.webp` };
}

/**
 * Point an image slide at copies sized for a banner: `url` for computers and
 * `smallUrl` for phones. Originals are often several MB. An image with no copies
 * (hosted elsewhere) keeps its own address. `hasCopy(name)` says whether a
 * bundled copy exists.
 */
export function withBannerSizes(slide, hasCopy) {
  if (slide.type !== "IMAGE") return slide;
  const bundled = "/images/globalImages/";
  if (slide.url.startsWith(bundled)) {
    const { large, small } = bundledBannerNames(decodeURIComponent(slide.url.slice(bundled.length)));
    if (!hasCopy(large) || !hasCopy(small)) return { ...slide, smallUrl: slide.url };
    const address = (name) => cssSafeUrl("/images/globalImageBanners/" + encodeURIComponent(name));
    return { ...slide, url: address(large), smallUrl: address(small) };
  }
  return {
    ...slide,
    url: cloudinaryCopy(slide.url, "c_limit,w_1920,q_auto,f_auto"),
    smallUrl: cloudinaryCopy(slide.url, "c_limit,w_1000,q_auto,f_auto"),
  };
}

/**
 * Every photo players can choose from, as { url, thumb }: staff's images from
 * all profiles, then the bundled ones. Each photo appears once.
 */
export function photoLibrary(profiles, bundledImages) {
  const library = new Map(bundledImages.map(({ url, thumb }) => [url, { url, thumb }]));
  const staffPhotos = new Map();
  for (const item of profiles.flatMap((profile) => profile.media || [])) {
    if (item.mediaType === "VIDEO" || !item.url || library.has(item.url)) continue;
    staffPhotos.set(item.url, { url: item.url, thumb: thumbnailUrl(item.url) });
  }
  return [...staffPhotos.values(), ...library.values()];
}

/** One photo as a banner that does not rotate. */
export function singleSlide(url) {
  return [{ type: "IMAGE", url: cssSafeUrl(url) }];
}

/** A few random bundled images as slides, for when no profile media exists. */
export function fallbackSlides(files, random = Math.random) {
  return shuffle(files, random)
    .slice(0, MAX_FALLBACK_SLIDES)
    .map((file) => ({ type: "IMAGE", url: cssSafeUrl(bundledImageUrl(file)) }));
}
