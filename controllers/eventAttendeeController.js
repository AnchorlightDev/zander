/**
 * controllers/eventAttendeeController.js
 *
 * Who is going to an event, and the reminder sent before it starts.
 */

import { prisma } from "./databaseController.js";
import { createNotificationsForUsers } from "./notificationController.js";

/** How long before the start the reminder goes out. */
export const REMINDER_LEAD_MS = 60 * 60 * 1000;

/**
 * Say someone is going. Saying it twice is harmless.
 * @returns {Promise<boolean>} whether they will get a reminder
 */
export async function addAttendee(event, userId, now = new Date()) {
  // Someone who joins inside the last hour already knows it is about to start.
  const startsSoon = new Date(event.startAt).getTime() - now.getTime() <= REMINDER_LEAD_MS;
  await prisma.event_attendees.upsert({
    where: { eventId_userId: { eventId: event.eventId, userId } },
    create: { eventId: event.eventId, userId, remindedAt: startsSoon ? now : null },
    update: {},
  });
  return !startsSoon;
}

export async function removeAttendee(eventId, userId) {
  await prisma.event_attendees.deleteMany({ where: { eventId, userId } });
}

/** The number going, and whether this visitor is one of them. */
export async function getAttendance(eventId, userId = null) {
  const [count, own] = await Promise.all([
    prisma.event_attendees.count({ where: { eventId } }),
    userId ? prisma.event_attendees.count({ where: { eventId, userId } }) : 0,
  ]);
  return { count, isGoing: own > 0 };
}

/** Names of everyone going, in the order they joined. For hosts and staff. */
export async function getAttendeeList(eventId) {
  const rows = await prisma.event_attendees.findMany({
    where: { eventId },
    orderBy: { createdAt: "asc" },
    select: { userId: true, createdAt: true },
  });
  if (!rows.length) return [];

  const users = await prisma.users.findMany({
    where: { userId: { in: rows.map((row) => row.userId) } },
    select: { userId: true, username: true },
  });
  const names = new Map(users.map((user) => [user.userId, user.username]));
  return rows
    .filter((row) => names.has(row.userId))
    .map((row) => ({ ...row, username: names.get(row.userId) }));
}

/** After an event moves, everyone going is due a new reminder. */
export async function resetReminders(eventId) {
  await prisma.event_attendees.updateMany({ where: { eventId }, data: { remindedAt: null } });
}

/** Remind everyone going to events that start within the next hour. */
export async function sendDueReminders(now = new Date()) {
  const events = await prisma.events.findMany({
    where: {
      status: "published",
      deletedAt: null,
      startAt: { gt: now, lte: new Date(now.getTime() + REMINDER_LEAD_MS) },
      attendees: { some: { remindedAt: null } },
    },
    select: {
      eventId: true,
      title: true,
      slug: true,
      startAt: true,
      attendees: { where: { remindedAt: null }, select: { id: true, userId: true } },
    },
  });

  let sent = 0;
  for (const event of events) {
    const minutes = Math.max(1, Math.round((new Date(event.startAt).getTime() - now.getTime()) / 60_000));
    for (const attendee of event.attendees) {
      // Mark it first, so an overlapping run can never remind someone twice.
      const claimed = await prisma.event_attendees.updateMany({
        where: { id: attendee.id, remindedAt: null },
        data: { remindedAt: now },
      });
      if (!claimed.count) continue;

      try {
        const created = await createNotificationsForUsers([attendee.userId], {
          notificationType: "event_reminder",
          title: `Starting soon: ${event.title}`.slice(0, 255),
          message: `Starts in ${minutes} minute${minutes === 1 ? "" : "s"}.`,
          url: `/events/${event.slug}`,
        });
        if (!created) throw new Error("notification was not saved");
        sent += 1;
      } catch (error) {
        console.error(`[eventReminders] event ${event.eventId} failed:`, error?.message || error);
        // Let the next run try again.
        await prisma.event_attendees.updateMany({ where: { id: attendee.id }, data: { remindedAt: null } });
      }
    }
  }
  return sent;
}
