/**
 * controllers/heroController.js
 *
 * CRUD for hero media profiles and their images/videos, plus the cached slides
 * every public banner rotates through.
 *
 * Banners are on nearly every page (error pages included), so profiles are
 * served from memory: refreshed at boot, after any save here, and every
 * REFRESH_MS so other instances pick up edits. `bannerSlides()` is handed to
 * every template through @fastify/view's defaultContext (app.js).
 */

import { existsSync, readdirSync } from "fs";
import { prisma } from "./databaseController.js";
import { globalImageFiles } from "../lib/wrapped/pageAssets.js";
import {
  bundledImageUrl,
  bundledThumbName,
  fallbackSlides,
  liveSlides,
  photoLibrary,
  singleSlide,
  withBannerSizes,
} from "../lib/hero/slides.mjs";

/** Files in assets/images/globalImageBanners (scripts/makeBannerCopies.sh). */
const bannerCopies = new Set(
  existsSync("./assets/images/globalImageBanners") ? readdirSync("./assets/images/globalImageBanners") : []
);

const REFRESH_MS = 60_000;
let cachedProfiles = [];

export async function refreshHeroCache() {
  try {
    cachedProfiles = await listProfiles();
  } catch (error) {
    // Keep serving the last good copy (or the bundled images on a cold start).
    console.error("[hero] Could not refresh profiles:", error.message);
  }
}

let timer = null;
export function startHeroSync() {
  if (timer) return;
  refreshHeroCache();
  timer = setInterval(refreshHeroCache, REFRESH_MS);
  timer.unref?.();
}

/**
 * Slides for one banner from the live profile. "HOME" is the front page hero and
 * may be empty; "GLOBAL" is any other banner and falls back to a few bundled
 * images.
 *
 * `chosenUrl` is a player's own pick, shown on its own. It is ignored once the
 * photo leaves the library, so removing a photo also removes it from profiles.
 */
export function bannerSlides(placement = "GLOBAL", chosenUrl = null) {
  return pickSlides(placement, chosenUrl).map((slide) => withBannerSizes(slide, (name) => bannerCopies.has(name)));
}

function pickSlides(placement, chosenUrl) {
  if (chosenUrl && isLibraryPhoto(chosenUrl)) return singleSlide(chosenUrl);
  const slides = liveSlides(cachedProfiles, placement);
  if (slides.length || placement === "HOME") return slides;
  return fallbackSlides(globalImageFiles());
}

/** Every photo a player can choose for their profile banner, as { url, thumb }. */
export function imageLibrary() {
  return photoLibrary(cachedProfiles, listBundledImages());
}

export function isLibraryPhoto(url) {
  return imageLibrary().some((photo) => photo.url === url);
}

// ── Profiles ────────────────────────────────────────────────────────────────

export async function listProfiles() {
  return prisma.heroProfiles.findMany({
    orderBy: { createdAt: "asc" },
    include: { media: { orderBy: { sortOrder: "asc" } } },
  });
}

export async function getProfile(profileId) {
  return prisma.heroProfiles.findUnique({
    where: { profileId: Number(profileId) },
    include: { media: { orderBy: { sortOrder: "asc" } } },
  });
}

export async function createProfile({ name, slug, isDefault, startMonth, startDay, endMonth, endDay }) {
  if (isDefault) await prisma.heroProfiles.updateMany({ data: { isDefault: 0 } });
  const profile = await prisma.heroProfiles.create({
    data: {
      name,
      slug,
      isDefault: isDefault ? 1 : 0,
      startMonth: startMonth ?? null,
      startDay: startDay ?? null,
      endMonth: endMonth ?? null,
      endDay: endDay ?? null,
    },
  });
  await refreshHeroCache();
  return profile;
}

export async function updateProfile(profileId, { name, slug, isDefault, startMonth, startDay, endMonth, endDay }) {
  if (isDefault) await prisma.heroProfiles.updateMany({ data: { isDefault: 0 } });
  const profile = await prisma.heroProfiles.update({
    where: { profileId: Number(profileId) },
    data: {
      name,
      slug,
      isDefault: isDefault ? 1 : 0,
      startMonth: startMonth ?? null,
      startDay: startDay ?? null,
      endMonth: endMonth ?? null,
      endDay: endDay ?? null,
    },
  });
  await refreshHeroCache();
  return profile;
}

export async function deleteProfile(profileId) {
  await prisma.heroProfiles.delete({ where: { profileId: Number(profileId) } });
  await refreshHeroCache();
}

// ── Media ───────────────────────────────────────────────────────────────────

async function nextSortOrder(profileId) {
  const maxSort = await prisma.heroMedia.aggregate({
    where: { profileId: Number(profileId) },
    _max: { sortOrder: true },
  });
  return (maxSort._max.sortOrder ?? -1) + 1;
}

export async function addMedia(profileId, { placement, mediaType, url, cloudinaryId, originalName }) {
  const media = await prisma.heroMedia.create({
    data: {
      profileId: Number(profileId),
      placement: placement || "HOME",
      mediaType: mediaType || "IMAGE",
      url,
      cloudinaryId: cloudinaryId || null,
      originalName: originalName || null,
      sortOrder: await nextSortOrder(profileId),
    },
  });
  await refreshHeroCache();
  return media;
}

/**
 * The images shipped with the site, as { file, url, thumb }. The thumb is the
 * small copy in assets/images/globalImageThumbs, or the original without one.
 */
export function listBundledImages() {
  return globalImageFiles().map((file) => {
    const url = bundledImageUrl(file);
    const thumbName = bundledThumbName(file);
    const hasThumb = existsSync("./assets/images/globalImageThumbs/" + thumbName);
    return { file, url, thumb: hasThumb ? "/images/globalImageThumbs/" + encodeURIComponent(thumbName) : url };
  });
}

/**
 * Add bundled images to one of a profile's sets, skipping names that do not
 * exist and images already in that set. Returns how many were added.
 */
export async function addBundledImages(profileId, placement, files) {
  const existing = await prisma.heroMedia.findMany({
    where: { profileId: Number(profileId), placement },
    select: { url: true },
  });
  const alreadyAdded = new Set(existing.map((item) => item.url));
  const wanted = new Set(files);
  const toAdd = listBundledImages().filter(({ file, url }) => wanted.has(file) && !alreadyAdded.has(url));
  if (!toAdd.length) return 0;

  const firstSortOrder = await nextSortOrder(profileId);
  await prisma.heroMedia.createMany({
    data: toAdd.map(({ file, url }, i) => ({
      profileId: Number(profileId),
      placement,
      mediaType: "IMAGE",
      url,
      originalName: file,
      sortOrder: firstSortOrder + i,
    })),
  });
  await refreshHeroCache();
  return toAdd.length;
}

/** Move an item to the end of another profile or set. Videos only fit HOME. */
export async function moveMedia(mediaId, profileId, placement) {
  const item = await prisma.heroMedia.findUnique({ where: { mediaId: Number(mediaId) } });
  if (!item) throw new Error("Media not found.");
  if (item.mediaType === "VIDEO" && placement !== "HOME") return false;
  await prisma.heroMedia.update({
    where: { mediaId: Number(mediaId) },
    data: { profileId: Number(profileId), placement, sortOrder: await nextSortOrder(profileId) },
  });
  await refreshHeroCache();
  return true;
}

export async function deleteMedia(mediaId) {
  await prisma.heroMedia.delete({ where: { mediaId: Number(mediaId) } });
  await refreshHeroCache();
}

export async function reorderMedia(profileId, mediaIds) {
  const ops = mediaIds.map((id, i) =>
    prisma.heroMedia.updateMany({
      where: { mediaId: Number(id), profileId: Number(profileId) },
      data: { sortOrder: i },
    })
  );
  await prisma.$transaction(ops);
  await refreshHeroCache();
}
