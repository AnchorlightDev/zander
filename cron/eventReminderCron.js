/**
 * Event Reminder Cron
 * Checks every minute for events about to start and reminds everyone who said
 * they are going.
 */

import cron from "node-cron";
import { createRequire } from "module";
import { sendDueReminders } from "../controllers/eventAttendeeController.js";

const require = createRequire(import.meta.url);
const features = require("../lib/config/features.cjs");

let running = false;

const eventReminderTask = cron.schedule("*/1 * * * *", async () => {
  if (!features.events || running) return;
  running = true;
  try {
    const sent = await sendDueReminders();
    if (sent > 0) console.log(`[EventReminderCron] Sent ${sent} reminder(s)`);
  } catch (error) {
    console.error("[EventReminderCron] Error:", error);
  } finally {
    running = false;
  }
});

eventReminderTask.start();
