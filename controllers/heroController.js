/**
 * controllers/heroController.js
 *
 * CRUD for hero media profiles and their images/videos.
 */

import { prisma } from "./databaseController.js";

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
  return prisma.heroProfiles.create({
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
}

export async function updateProfile(profileId, { name, slug, isDefault, startMonth, startDay, endMonth, endDay }) {
  if (isDefault) await prisma.heroProfiles.updateMany({ data: { isDefault: 0 } });
  return prisma.heroProfiles.update({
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
}

export async function deleteProfile(profileId) {
  return prisma.heroProfiles.delete({ where: { profileId: Number(profileId) } });
}

// ── Media ───────────────────────────────────────────────────────────────────

export async function addMedia(profileId, { mediaType, url, cloudinaryId, originalName }) {
  const maxSort = await prisma.heroMedia.aggregate({
    where: { profileId: Number(profileId) },
    _max: { sortOrder: true },
  });
  return prisma.heroMedia.create({
    data: {
      profileId: Number(profileId),
      mediaType: mediaType || "IMAGE",
      url,
      cloudinaryId: cloudinaryId || null,
      originalName: originalName || null,
      sortOrder: (maxSort._max.sortOrder ?? -1) + 1,
    },
  });
}

export async function deleteMedia(mediaId) {
  return prisma.heroMedia.delete({ where: { mediaId: Number(mediaId) } });
}

export async function reorderMedia(profileId, mediaIds) {
  const ops = mediaIds.map((id, i) =>
    prisma.heroMedia.updateMany({
      where: { mediaId: Number(id), profileId: Number(profileId) },
      data: { sortOrder: i },
    })
  );
  return prisma.$transaction(ops);
}

// ── Active profile resolution ───────────────────────────────────────────────

/**
 * Pick the profile whose date window covers today, falling back to the default.
 * Date windows are month+day based and wrap across year boundaries (e.g. Dec 1
 * to Jan 5 works). When multiple seasonal profiles match, the one created first
 * wins.
 */
export async function getActiveProfile() {
  const profiles = await prisma.heroProfiles.findMany({
    include: { media: { orderBy: { sortOrder: "asc" } } },
    orderBy: { createdAt: "asc" },
  });
  if (!profiles.length) return null;

  const now = new Date();
  const m = now.getMonth() + 1;
  const d = now.getDate();

  for (const p of profiles) {
    if (p.startMonth == null || p.startDay == null || p.endMonth == null || p.endDay == null) continue;
    if (isInWindow(m, d, p.startMonth, p.startDay, p.endMonth, p.endDay)) return p;
  }

  return profiles.find((p) => p.isDefault) || profiles[0];
}

function isInWindow(m, d, sm, sd, em, ed) {
  const today = m * 100 + d;
  const start = sm * 100 + sd;
  const end = em * 100 + ed;
  if (start <= end) return today >= start && today <= end;
  // wraps across year boundary (e.g. Dec 1 to Jan 5)
  return today >= start || today <= end;
}
