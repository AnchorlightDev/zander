/**
 * Limits on what one signed-in person can do on the website. Counted per
 * account, so people sharing an internet connection do not block each other.
 */
import { setBannerCookie } from "../api/common.js";
import { hitBucket, secondsUntil, sendTooManyRequests } from "./rateLimiter.mjs";

const MINUTE = 60_000;

/** Action -> how many are allowed in the time window. */
export const USER_LIMITS = {
  forumThread: { max: 5, windowMs: 10 * MINUTE },
  forumReply: { max: 10, windowMs: MINUTE },
  forumEdit: { max: 10, windowMs: MINUTE },
  forumReact: { max: 30, windowMs: MINUTE },
  forumVote: { max: 10, windowMs: MINUTE },
  forumMentionSearch: { max: 60, windowMs: MINUTE },
  forumReport: { max: 5, windowMs: 10 * MINUTE },
  ticketReply: { max: 10, windowMs: MINUTE },
  ticketStatus: { max: 5, windowMs: 5 * MINUTE },
  appeal: { max: 5, windowMs: 60 * MINUTE },
  checkout: { max: 10, windowMs: 10 * MINUTE },
  billingPortal: { max: 10, windowMs: 10 * MINUTE },
  accountSecurity: { max: 10, windowMs: 15 * MINUTE },
  eventRsvp: { max: 10, windowMs: MINUTE },
};

function describeWait(seconds) {
  if (seconds < 60) return `${seconds} second${seconds === 1 ? "" : "s"}`;
  const minutes = Math.ceil(seconds / 60);
  return `${minutes} minute${minutes === 1 ? "" : "s"}`;
}

/**
 * Count one action. Over the limit, this answers the request and returns false.
 *
 * @param {keyof typeof USER_LIMITS} action
 * @param {string} [backTo] page to return to with a banner; leave out for JSON routes
 * @returns {boolean} whether to carry on
 */
export function allowUserAction(req, res, action, backTo) {
  const { max, windowMs } = USER_LIMITS[action];
  const bucket = hitBucket(`user:${action}:${req.session.user.userId}`, windowMs);
  if (bucket.count <= max) return true;

  const message = `You're doing that too often. Please try again in ${describeWait(secondsUntil(bucket.resetAt))}.`;
  if (backTo) {
    setBannerCookie("warning", message, res);
    res.redirect(backTo);
  } else {
    sendTooManyRequests(res, { limit: max, count: bucket.count, resetAt: bucket.resetAt }, message);
  }
  return false;
}
