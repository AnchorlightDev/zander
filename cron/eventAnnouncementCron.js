/**
 * Event Announcement Cron
 * Checks every minute for pending event announcements that are due and sends them.
 */

import cron from "node-cron";
import { createRequire } from "module";
import { processDueAnnouncements } from "../services/eventAnnouncementService.js";

const require = createRequire(import.meta.url);
const features = require("../lib/config/features.cjs");

// A run under Discord rate limits can outlast the one-minute interval. Rows
// are only marked sent after they post, so an overlapping run would select
// and post the same pending announcements again.
let running = false;

const eventAnnouncementTask = cron.schedule("*/1 * * * *", async () => {
  if (!features.events) return;
  if (running) return;
  running = true;
  try {
    const results = await processDueAnnouncements();
    if (results.sent > 0 || results.failed > 0) {
      console.log(`[EventAnnouncementCron] Processed: ${results.sent} sent, ${results.failed} failed`);
    }
  } catch (error) {
    console.error("[EventAnnouncementCron] Error:", error);
  } finally {
    running = false;
  }
});

eventAnnouncementTask.start();
