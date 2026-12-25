/**
 * cron/forumReplyNotifyCron.js
 *
 * Starts the website notifications for forum replies. Purely event-driven, so
 * it has no schedule; it lives here to boot with the other forum wiring.
 */

import { startForumReplyNotify } from "../lib/forums/forumReplyNotify.mjs";

startForumReplyNotify();
