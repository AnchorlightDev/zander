/**
 * api/routes/votes.js
 *
 * POST /api/votes: a game server (zander-addon) reports a server list vote.
 * Body: { username, serviceName, timestamp, receivedAt }. Safe to send twice.
 */
import { isFeatureEnabled } from "../common.js";
import { deliverVoteRewards, recordVote } from "../../controllers/voteController.js";
import { parseVote } from "../../lib/votes.mjs";

export default function votesApiRoute(app, config, db, features, lang) {
  app.post("/api/votes", async function (req, res) {
    if (!isFeatureEnabled(features.votes, res, lang)) return res;

    const vote = parseVote(req.body);
    if (!vote) return res.status(400).send({ success: false, message: "That vote has no usable username or service name." });

    const result = await recordVote(vote);
    if (result === "counted") {
      // The vote is saved, so a failure here only delays the reward to the next join.
      await deliverVoteRewards(vote.username).catch((error) => console.error("[votes] Could not deliver rewards:", error.message));
    }
    return res.send({ success: true, result });
  });
}
