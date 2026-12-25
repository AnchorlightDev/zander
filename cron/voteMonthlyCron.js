/**
 * Vote Monthly Cron
 * Every hour: once a month has ended, gives its top voters their prizes and
 * posts them in Discord. Hourly so a restart or outage on the 1st only delays
 * it. Does nothing while the Votes module is off.
 */

import cron from "node-cron";
import { createRequire } from "module";
import { processVoteMonth } from "../services/voteMonthlyService.js";

const require = createRequire(import.meta.url);
const features = require("../lib/config/features.cjs");

const voteMonthlyTask = cron.schedule("5 * * * *", async () => {
  if (!features.votes) return;
  try {
    await processVoteMonth();
  } catch (error) {
    console.error("[voteMonthlyCron] Error:", error);
  }
});

voteMonthlyTask.start();
